import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  type BeforeApplicationShutdown,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  appendStaffRecordHistory,
  type StaffActor,
} from '../change-history/change-history';
import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import type { AppConfig } from '../config/app-config';
import { APP_BACKGROUND_JOBS, APP_CONFIG } from '../config/app-config.module';
import {
  DocumentAvailability,
  FileOperationKind,
  FileOperationStatus,
  type FileOperation,
  type Prisma,
} from '../generated/prisma/client';
import {
  isDefiniteRollbackDatabaseError,
  isUniqueConstraintError,
} from '../prisma/prisma-errors';
import { withPostgresSession } from '../prisma/postgres-session';
import { PrismaService } from '../prisma/prisma.service';
import { TransactionRunner } from '../prisma/transaction-runner';
import { StudentsService } from '../students/students.service';
import {
  notFoundError,
  studentArchivedError,
  validatePositiveInt4,
} from '../students/students.validation';
import {
  assertActiveStudentQualificationInTx,
  assertSupervisorExistsInTx,
  computeUploadRequestFingerprint,
  idempotencyKeyConflictError,
  uploadInterruptedError,
  validateIdempotencyKey,
} from './documents.validation';
import {
  documentView,
  fileOperationView,
  type DocumentView,
  type FileOperationView,
} from './documents.views';
import { validateFileFormat } from './file-format.validator';
import type { ReceivedUploadFile, UploadSource } from './multipart-upload';
import { PrivateFileStorage } from './private-file-storage';

export const DOCUMENTS_CLOCK = Symbol('DOCUMENTS_CLOCK');
export const FILE_OPERATION_FAULT_HOOK = Symbol('FILE_OPERATION_FAULT_HOOK');

export interface DocumentsClock {
  now(): Date;
}

export type FileOperationFaultCutPoint =
  | 'AFTER_ADMIT'
  | 'AFTER_STAGING_WRITE'
  | 'AFTER_PREPARE_BEFORE_PUBLISH'
  | 'AFTER_CLEANUP_CLAIM_BEFORE_UNLINK'
  | 'AFTER_PUBLISH_BEFORE_RESPONSE'
  | 'AFTER_DELETE_ADMIT'
  | 'AFTER_DELETE_UNLINK'
  | 'BEFORE_DELETE_FINALIZE'
  | 'AFTER_DELETE_FINALIZE';

export interface FileOperationFaultHook {
  onCutPoint(
    cutPoint: FileOperationFaultCutPoint,
    context: { readonly operationId: number },
  ): Promise<void> | void;
}

export type FileExecutionResult =
  | {
      readonly kind: 'COMPLETED';
      readonly operationId: number;
      readonly document: DocumentView;
    }
  | {
      readonly kind: 'PENDING';
      readonly operation: FileOperationView;
    };

interface SanitizedFailure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

// Separate advisory lock namespaces can use the same integer operation IDs.
const DOCUMENT_DELETION_LOCK = 52_025;

type UploadTarget =
  | { readonly ownerKind: 'STUDENT'; readonly studentId: number }
  | { readonly ownerKind: 'SUPERVISOR'; readonly supervisorId: number };

function toOwnerColumns(target: UploadTarget): {
  readonly studentId: number | null;
  readonly supervisorId: number | null;
} {
  return target.ownerKind === 'STUDENT'
    ? { studentId: target.studentId, supervisorId: null }
    : { studentId: null, supervisorId: target.supervisorId };
}

@Injectable()
export class FileOperationExecutor
  implements OnModuleInit, OnModuleDestroy, BeforeApplicationShutdown
{
  private readonly logger = new Logger(FileOperationExecutor.name);
  private readonly transactions: TransactionRunner;
  private readonly clock: DocumentsClock;
  private readonly faultHook: FileOperationFaultHook;
  private readonly executorId = randomUUID();
  private readonly inFlightIds = new Set<number>();
  private readonly activeTasks = new Set<Promise<unknown>>();

  private reconciliationInFlight: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private shuttingDown = false;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly storage: PrivateFileStorage,
    private readonly students: StudentsService,
    @Optional() @Inject(DOCUMENTS_CLOCK) clock?: DocumentsClock,
    @Optional()
    @Inject(FILE_OPERATION_FAULT_HOOK)
    faultHook?: FileOperationFaultHook,
    @Optional()
    @Inject(APP_BACKGROUND_JOBS)
    private readonly backgroundJobs = true,
  ) {
    this.transactions = new TransactionRunner(prisma);
    this.clock = clock ?? { now: () => new Date() };
    this.faultHook = faultHook ?? { onCutPoint: () => undefined };
  }

  async onModuleInit(): Promise<void> {
    this.shuttingDown = false;
    await this.storage.ensureDirectories();
    if (!this.backgroundJobs) return;
    await this.reconcileNow({ includeForeignActive: true });

    const intervalMs =
      this.config.fileOperationReconciliationIntervalSeconds * 1000;
    this.timer = setInterval(() => {
      void this.runPeriodicSweep();
    }, intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopTimer();
    await this.drain();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopTimer();
    await this.drain();
  }

  async drain(): Promise<void> {
    while (
      this.activeTasks.size > 0 ||
      this.reconciliationInFlight !== undefined
    ) {
      const pending: Array<Promise<unknown>> = [...this.activeTasks];
      if (this.reconciliationInFlight) {
        pending.push(this.reconciliationInFlight);
      }
      await Promise.allSettled(pending);
    }
  }

  async reconcileNow(
    options: { readonly includeForeignActive?: boolean } = {},
  ): Promise<void> {
    if (this.reconciliationInFlight) {
      await this.reconciliationInFlight;
    }

    const includeForeignActive = options.includeForeignActive ?? false;
    const run = this.executeReconciliation(includeForeignActive).finally(() => {
      if (this.reconciliationInFlight === run) {
        this.reconciliationInFlight = undefined;
      }
    });
    this.reconciliationInFlight = run;
    await run;
  }

  executeStudentUpload(
    actor: StaffActor,
    studentId: number,
    idempotencyKey: string,
    source: UploadSource,
  ): Promise<FileExecutionResult> {
    const validStudentId = validatePositiveInt4(studentId, 'studentId');
    return this.enqueueUpload(
      actor,
      { ownerKind: 'STUDENT', studentId: validStudentId },
      idempotencyKey,
      source,
    );
  }

  executeSupervisorUpload(
    actor: StaffActor,
    supervisorId: number,
    idempotencyKey: string,
    source: UploadSource,
  ): Promise<FileExecutionResult> {
    const validSupervisorId = validatePositiveInt4(
      supervisorId,
      'supervisorId',
    );
    return this.enqueueUpload(
      actor,
      { ownerKind: 'SUPERVISOR', supervisorId: validSupervisorId },
      idempotencyKey,
      source,
    );
  }

  private enqueueUpload(
    actor: StaffActor,
    target: UploadTarget,
    idempotencyKey: string,
    source: UploadSource,
  ): Promise<FileExecutionResult> {
    const validKey = validateIdempotencyKey(idempotencyKey);

    if (this.shuttingDown) {
      return Promise.reject(
        new ApiError(
          HttpStatus.SERVICE_UNAVAILABLE,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          'Service is shutting down and cannot accept new uploads',
        ),
      );
    }

    return this.track(this.runUpload(actor, target, validKey, source));
  }

  executeDeletion(admit: () => Promise<number>): Promise<FileExecutionResult> {
    if (this.shuttingDown) {
      return Promise.reject(
        new ApiError(
          HttpStatus.SERVICE_UNAVAILABLE,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          'Service is shutting down and cannot accept file deletions',
        ),
      );
    }
    return this.track(this.runDeletion(admit));
  }

  private track<T>(task: Promise<T>): Promise<T> {
    const work = task.finally(() => {
      this.activeTasks.delete(work);
    });
    this.activeTasks.add(work);
    return work;
  }

  private async runDeletion(
    admit: () => Promise<number>,
  ): Promise<FileExecutionResult> {
    const operationId = await admit();
    await this.triggerCutPoint('AFTER_DELETE_ADMIT', operationId);
    const lookup = { where: { id: operationId } };
    let operation = await this.prisma.fileOperation.findUniqueOrThrow(lookup);
    if (operation.status !== FileOperationStatus.COMPLETED) {
      await this.tryExecuteDeletion(operationId);
      operation = await this.prisma.fileOperation.findUniqueOrThrow(lookup);
    }
    if (
      operation.status === FileOperationStatus.COMPLETED &&
      operation.documentId !== null
    ) {
      const document = await this.prisma.document.findUniqueOrThrow({
        where: { id: operation.documentId },
      });
      return {
        kind: 'COMPLETED',
        operationId,
        document: documentView(document),
      };
    }
    return { kind: 'PENDING', operation: fileOperationView(operation) };
  }

  private async tryExecuteDeletion(operationId: number): Promise<void> {
    if (this.inFlightIds.has(operationId)) return;
    this.inFlightIds.add(operationId);

    // A session lock survives transaction boundaries and releases on process
    // death, so neither a lease timeout nor a startup sweep steals live work.
    try {
      await withPostgresSession(this.config.databaseUrl, async (session) => {
        const result = await session.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock($1, $2) AS locked',
          [DOCUMENT_DELETION_LOCK, operationId],
        );
        if (!result.rows[0].locked) return;

        // Persist the token on the lock-holding session. Later writes on the
        // Prisma pool are fenced if another executor takes over after a loss.
        const token = randomBytes(32).toString('hex');
        const claimed = await session.query(
          `UPDATE file_operation SET claim_token = $2, updated_at = now()
           WHERE id = $1 AND kind = 'DELETE' AND status = 'IN_PROGRESS'`,
          [operationId, token],
        );
        if (claimed.rowCount === 1) {
          await this.executeClaimedDeletion(session, operationId, token);
        }
      });
    } catch {
      this.logger.warn(
        `Could not execute pending deletion operation ${operationId}`,
      );
    } finally {
      this.inFlightIds.delete(operationId);
    }
  }

  private async executeClaimedDeletion(
    session: Client,
    operationId: number,
    claimToken: string,
  ): Promise<void> {
    const operation = await this.prisma.fileOperation.findUniqueOrThrow({
      where: { id: operationId },
      include: { document: true },
    });
    if (
      operation.status !== FileOperationStatus.IN_PROGRESS ||
      operation.claimToken !== claimToken
    )
      return;

    const { document, storageKey } = operation;
    let unlinkStarted = operation.deleteUnlinkStarted;
    try {
      if (
        document?.availability !== DocumentAvailability.DELETE_PENDING ||
        document.storageKey !== storageKey
      )
        throw new Error('Deletion intent does not match the pending document');

      // Check presence again before opening the crash-recovery window. A
      // missing file with no possibly-executed unlink is an integrity incident.
      await this.storage.verifyObjectForDeletion(
        storageKey,
        document.byteSize,
        unlinkStarted,
      );
      // This write also checks that our lock-holding session is still alive.
      const marked = await session.query(
        'UPDATE file_operation SET delete_unlink_started = true, updated_at = now() WHERE id = $1 AND claim_token = $2',
        [operationId, claimToken],
      );
      if (marked.rowCount !== 1) return;
      unlinkStarted = true;
      try {
        await this.storage.unlinkObjectForDeletion(
          storageKey,
          operation.deleteUnlinkStarted,
        );
      } catch (error: unknown) {
        // A definite rejection of the first unlink does not explain future
        // absence. Retain the marker if an earlier attempt may have succeeded.
        if (error instanceof ApiError && !operation.deleteUnlinkStarted) {
          unlinkStarted = false;
        }
        throw error;
      }
      await this.triggerCutPoint('AFTER_DELETE_UNLINK', operationId);
      // Flush even if a recovering executor found that the file was absent.
      await this.storage.flushObjectsDirectory();
      await this.triggerCutPoint('BEFORE_DELETE_FINALIZE', operationId);
      await session.query('SELECT 1');
      await this.finalizeDeletion(operationId, claimToken, document.id);
      await this.triggerCutPoint('AFTER_DELETE_FINALIZE', operationId);
    } catch (error: unknown) {
      const failureCode =
        error instanceof ApiError &&
        error.code === ERROR_CODES.FILE_STORAGE_INTEGRITY
          ? error.code
          : ERROR_CODES.FILE_STORAGE_UNAVAILABLE;
      this.logger.warn(
        `Deletion operation ${operationId} remains pending (${failureCode})`,
      );
      await this.prisma.fileOperation.updateMany({
        where: {
          id: operationId,
          status: FileOperationStatus.IN_PROGRESS,
          claimToken,
        },
        data: {
          claimToken: null,
          deleteUnlinkStarted: unlinkStarted,
          errorStatus: HttpStatus.SERVICE_UNAVAILABLE,
          errorCode: failureCode,
          errorMessage:
            failureCode === ERROR_CODES.FILE_STORAGE_INTEGRITY
              ? 'The expected document file could not be verified; storage needs inspection'
              : 'Deletion could not be completed; the operation remains retryable',
        },
      });
    }
  }

  private async finalizeDeletion(
    operationId: number,
    claimToken: string,
    documentId: number,
  ): Promise<void> {
    // This timestamp records the tombstone, not the time of the physical unlink.
    const completedAt = this.clock.now();
    await this.transactions.run(completedAt, async (tx, now) => {
      const operation = await lockFileOperation(tx, operationId);
      if (
        operation?.status !== FileOperationStatus.IN_PROGRESS ||
        operation.claimToken !== claimToken
      )
        return;
      const before = await tx.document.findUniqueOrThrow({
        where: {
          id: documentId,
          availability: DocumentAvailability.DELETE_PENDING,
        },
      });
      const after = await tx.document.update({
        where: { id: documentId },
        data: {
          availability: DocumentAvailability.DELETED,
          deletedAt: now,
          deletedByStaffUserId: operation.requestedByStaffUserId,
          version: { increment: 1 },
        },
      });
      await appendStaffRecordHistory(
        tx,
        { staffUserId: operation.requestedByStaffUserId },
        {
          recordType: 'DOCUMENT',
          recordId: documentId,
          action: 'DELETED',
          before: documentView(before),
          after: documentView(after),
          operationCorrelation: `file-operation:${operationId}:delete`,
        },
      );
      await tx.fileOperation.update({
        where: { id: operationId },
        data: {
          status: FileOperationStatus.COMPLETED,
          claimToken: null,
          completedAt: now,
          errorStatus: null,
          errorCode: null,
          errorMessage: null,
        },
      });
    });
  }

  private stopTimer(): void {
    this.shuttingDown = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private async runPeriodicSweep(): Promise<void> {
    if (this.shuttingDown) {
      return;
    }
    try {
      await this.reconcileNow({ includeForeignActive: false });
    } catch (error: unknown) {
      const name = error instanceof Error ? error.name : 'UnknownError';
      this.logger.error(`File operation reconciliation sweep failed (${name})`);
    }
  }

  private async runUpload(
    actor: StaffActor,
    target: UploadTarget,
    idempotencyKey: string,
    source: UploadSource,
  ): Promise<FileExecutionResult> {
    const existing = await this.prisma.fileOperation.findUnique({
      where: {
        requestedByStaffUserId_kind_idempotencyKey: {
          requestedByStaffUserId: actor.staffUserId,
          kind: FileOperationKind.UPLOAD,
          idempotencyKey,
        },
      },
    });
    if (existing) {
      return this.resolveExistingUploadOperation(existing, target, source);
    }

    if (target.ownerKind === 'STUDENT') {
      const studentCheck = await this.prisma.student.findUnique({
        where: { id: target.studentId },
        select: { id: true, archivedAt: true },
      });
      if (!studentCheck) {
        throw notFoundError('Student not found');
      }
      if (studentCheck.archivedAt !== null) {
        throw studentArchivedError(
          'Archived student must be restored before uploading documents',
        );
      }
    } else {
      const supervisorCheck = await this.prisma.supervisor.findUnique({
        where: { id: target.supervisorId },
        select: { id: true },
      });
      if (!supervisorCheck) {
        throw notFoundError('Supervisor not found');
      }
    }

    const stagingKey = this.storage.generateKey();
    const storageKey = this.storage.generateKey();
    const claimToken = randomBytes(32).toString('hex');
    const admitted = await this.admitUploadOperation({
      actor,
      target,
      idempotencyKey,
      stagingKey,
      storageKey,
      claimToken,
    });

    if (!admitted.freshlyCreated) {
      return this.resolveExistingUploadOperation(
        admitted.operation,
        target,
        source,
      );
    }

    const operation = admitted.operation;
    this.inFlightIds.add(operation.id);
    let enteredPublish = false;

    try {
      await this.triggerCutPoint('AFTER_ADMIT', operation.id);

      const received = await this.streamAndHashStagingFile(stagingKey, source);
      const requestFingerprint = this.computeReceivedFingerprint(
        target,
        received,
      );

      await this.persistFingerprintAndRenewLease(
        operation.id,
        claimToken,
        requestFingerprint,
      );
      await this.triggerCutPoint('AFTER_STAGING_WRITE', operation.id);

      const validated = await validateFileFormat(
        this.storage.stagingPath(stagingKey),
        received.documentType,
        this.config.uploadMaxBytes,
      );

      await this.storage.promoteStagingToObject(stagingKey, storageKey);
      await this.triggerCutPoint('AFTER_PREPARE_BEFORE_PUBLISH', operation.id);

      enteredPublish = true;
      const published = await this.publishDocumentTransaction({
        actor,
        operationId: operation.id,
        claimToken,
        target,
        storageKey,
        requestFingerprint,
        received,
        mimeType: validated.mimeType,
        byteSize: validated.byteSize,
      });

      await this.triggerCutPoint('AFTER_PUBLISH_BEFORE_RESPONSE', operation.id);

      return {
        kind: 'COMPLETED',
        operationId: operation.id,
        document: published,
      };
    } catch (error: unknown) {
      if (
        enteredPublish &&
        !(error instanceof ApiError) &&
        !isDefiniteRollbackDatabaseError(error)
      ) {
        const resolved = await this.probeAmbiguousPublishCommit(operation.id);
        if (resolved) {
          return resolved;
        }
        throw new ApiError(
          HttpStatus.SERVICE_UNAVAILABLE,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          'Upload outcome is temporarily unavailable; check operation status or retry with the same Idempotency-Key',
          { operationId: operation.id },
        );
      }

      const sanitized = sanitizeOperationFailure(error);
      await this.cleanupFailedUpload(
        operation.id,
        claimToken,
        stagingKey,
        storageKey,
        sanitized,
      );

      if (error instanceof ApiError) {
        throw error;
      }
      throw new ApiError(sanitized.status, sanitized.code, sanitized.message, {
        operationId: operation.id,
      });
    } finally {
      this.inFlightIds.delete(operation.id);
    }
  }

  private async admitUploadOperation(input: {
    readonly actor: StaffActor;
    readonly target: UploadTarget;
    readonly idempotencyKey: string;
    readonly stagingKey: string;
    readonly storageKey: string;
    readonly claimToken: string;
  }): Promise<
    | { readonly freshlyCreated: true; readonly operation: FileOperation }
    | { readonly freshlyCreated: false; readonly operation: FileOperation }
  > {
    const leaseExpiresAt = this.nextLeaseExpiry();

    try {
      const created = await this.prisma.fileOperation.create({
        data: {
          kind: FileOperationKind.UPLOAD,
          status: FileOperationStatus.IN_PROGRESS,
          requestedByStaffUserId: input.actor.staffUserId,
          ...toOwnerColumns(input.target),
          idempotencyKey: input.idempotencyKey,
          stagingKey: input.stagingKey,
          storageKey: input.storageKey,
          executorId: this.executorId,
          claimToken: input.claimToken,
          leaseExpiresAt,
        },
      });
      return { freshlyCreated: true, operation: created };
    } catch (error: unknown) {
      if (isUniqueConstraintError(error)) {
        const raced = await this.prisma.fileOperation.findUnique({
          where: {
            requestedByStaffUserId_kind_idempotencyKey: {
              requestedByStaffUserId: input.actor.staffUserId,
              kind: FileOperationKind.UPLOAD,
              idempotencyKey: input.idempotencyKey,
            },
          },
        });
        if (raced) {
          return { freshlyCreated: false, operation: raced };
        }
      }
      throw error;
    }
  }

  private async resolveExistingUploadOperation(
    existing: FileOperation,
    target: UploadTarget,
    source: UploadSource,
  ): Promise<FileExecutionResult> {
    const received = await source.hashWithoutStoring(
      this.config.uploadMaxBytes,
    );
    const incomingFingerprint = this.computeReceivedFingerprint(
      target,
      received,
    );

    const expectedOwner = toOwnerColumns(target);
    if (
      existing.studentId !== expectedOwner.studentId ||
      existing.supervisorId !== expectedOwner.supervisorId
    ) {
      throw idempotencyKeyConflictError();
    }
    if (
      existing.requestFingerprint !== null &&
      existing.requestFingerprint !== incomingFingerprint
    ) {
      throw idempotencyKeyConflictError();
    }

    if (
      existing.status === FileOperationStatus.COMPLETED &&
      existing.documentId !== null
    ) {
      const document = await this.prisma.document.findUnique({
        where: { id: existing.documentId },
      });
      if (!document) {
        throw new ApiError(
          HttpStatus.SERVICE_UNAVAILABLE,
          ERROR_CODES.SERVICE_UNAVAILABLE,
          'Completed upload document record is temporarily unavailable',
        );
      }
      return {
        kind: 'COMPLETED',
        operationId: existing.id,
        document: documentView(document),
      };
    }

    if (
      existing.status === FileOperationStatus.IN_PROGRESS ||
      existing.status === FileOperationStatus.CLEANUP_PENDING
    ) {
      return {
        kind: 'PENDING',
        operation: fileOperationView(existing),
      };
    }

    throw new ApiError(
      existing.errorStatus ?? HttpStatus.CONFLICT,
      existing.errorCode ?? ERROR_CODES.UPLOAD_INTERRUPTED,
      existing.errorMessage ??
        'Upload operation was interrupted before publication',
      { operationId: existing.id },
    );
  }

  private async streamAndHashStagingFile(
    stagingKey: string,
    source: UploadSource,
  ): Promise<ReceivedUploadFile> {
    const handle = await this.storage.openExclusiveStagingFile(stagingKey);
    try {
      return await source.streamToStaging(async (chunk) => {
        if (chunk.length > 0) {
          await handle.write(chunk);
        }
      }, this.config.uploadMaxBytes);
    } finally {
      await this.storage.fsyncAndClose(handle);
    }
  }

  private async persistFingerprintAndRenewLease(
    operationId: number,
    claimToken: string,
    requestFingerprint: string,
  ): Promise<void> {
    const leaseExpiresAt = this.nextLeaseExpiry();
    const updated = await this.prisma.fileOperation.updateMany({
      where: {
        id: operationId,
        status: FileOperationStatus.IN_PROGRESS,
        claimToken,
      },
      data: {
        requestFingerprint,
        leaseExpiresAt,
      },
    });
    if (updated.count === 0) {
      throw uploadInterruptedError(
        'Upload claim was superseded before validation',
      );
    }
  }

  private async publishDocumentTransaction(input: {
    readonly actor: StaffActor;
    readonly operationId: number;
    readonly claimToken: string;
    readonly target: UploadTarget;
    readonly storageKey: string;
    readonly requestFingerprint: string;
    readonly received: ReceivedUploadFile;
    readonly mimeType: string;
    readonly byteSize: number;
  }): Promise<DocumentView> {
    const publishNow = this.clock.now();

    return this.transactions.run(
      { publishNow },
      async (tx, { publishNow: now }) => {
        const op = await lockFileOperation(tx, input.operationId);
        if (!op) {
          throw uploadInterruptedError('File operation record disappeared');
        }
        if (
          op.status === FileOperationStatus.COMPLETED &&
          op.documentId !== null
        ) {
          const existingDoc = await tx.document.findUnique({
            where: { id: op.documentId },
          });
          if (existingDoc) {
            return documentView(existingDoc);
          }
        }
        if (
          op.status !== FileOperationStatus.IN_PROGRESS ||
          op.claimToken !== input.claimToken
        ) {
          throw uploadInterruptedError(
            'Upload claim was superseded before publication',
          );
        }

        if (input.target.ownerKind === 'STUDENT') {
          await this.students.assertActiveStudentInTx(
            tx,
            input.target.studentId,
          );

          if (input.received.qualificationId !== null) {
            await tx.$queryRaw`SELECT id FROM student_qualification WHERE id = ${input.received.qualificationId} FOR SHARE`;
            await assertActiveStudentQualificationInTx(
              tx,
              input.received.qualificationId,
              input.target.studentId,
              'Archived qualification must be restored before attaching documents',
            );
          }
        } else {
          await tx.$queryRaw`SELECT id FROM supervisor WHERE id = ${input.target.supervisorId} FOR SHARE`;
          await assertSupervisorExistsInTx(tx, input.target.supervisorId);
        }

        const created = await tx.document.create({
          data: {
            ...toOwnerColumns(input.target),
            qualificationId: input.received.qualificationId,
            documentType: input.received.documentType,
            description: input.received.description,
            originalFileName: input.received.originalFileName,
            storageKey: input.storageKey,
            mimeType: input.mimeType,
            byteSize: input.byteSize,
            uploadedAt: now,
            archivedAt: null,
            availability: DocumentAvailability.AVAILABLE,
          },
        });

        const view = documentView(created);
        await appendStaffRecordHistory(tx, input.actor, {
          recordType: 'DOCUMENT',
          recordId: created.id,
          action: 'CREATED',
          before: null,
          after: view,
          operationCorrelation: `file-operation:${input.operationId}:upload`,
        });

        await tx.fileOperation.update({
          where: { id: input.operationId },
          data: {
            status: FileOperationStatus.COMPLETED,
            documentId: created.id,
            requestFingerprint: input.requestFingerprint,
            completedAt: now,
            claimToken: null,
            executorId: null,
            leaseExpiresAt: null,
          },
        });

        return view;
      },
    );
  }

  private async probeAmbiguousPublishCommit(
    operationId: number,
  ): Promise<FileExecutionResult | null> {
    const op = await this.prisma.fileOperation
      .findUnique({ where: { id: operationId } })
      .catch(() => null);
    if (
      op?.status === FileOperationStatus.COMPLETED &&
      op.documentId !== null
    ) {
      const document = await this.prisma.document
        .findUnique({ where: { id: op.documentId } })
        .catch(() => null);
      if (document) {
        return {
          kind: 'COMPLETED',
          operationId: op.id,
          document: documentView(document),
        };
      }
    }
    return null;
  }

  private async cleanupFailedUpload(
    operationId: number,
    expectedClaimToken: string,
    stagingKey: string,
    storageKey: string,
    failure: SanitizedFailure,
  ): Promise<void> {
    const cleanupToken = randomBytes(32).toString('hex');
    const leaseExpiresAt = this.nextLeaseExpiry();

    const claimed = await this.transactions
      .run(undefined, async (tx) => {
        const op = await lockFileOperation(tx, operationId);
        if (
          !op ||
          op.status !== FileOperationStatus.IN_PROGRESS ||
          op.claimToken !== expectedClaimToken
        ) {
          return false;
        }
        await tx.fileOperation.update({
          where: { id: op.id },
          data: {
            status: FileOperationStatus.CLEANUP_PENDING,
            executorId: this.executorId,
            claimToken: cleanupToken,
            leaseExpiresAt,
            errorStatus: failure.status,
            errorCode: failure.code,
            errorMessage: failure.message,
          },
        });
        return true;
      })
      .catch(() => false);

    if (!claimed) {
      return;
    }

    await this.finalizeClaimedCleanup({
      operationId,
      cleanupToken,
      stagingKey,
      storageKey,
      fallbackFailure: failure,
    });
  }

  private async executeReconciliation(
    includeForeignActive: boolean,
  ): Promise<void> {
    const now = this.clock.now();
    const candidates = await this.prisma.fileOperation.findMany({
      where: {
        status: {
          in: [
            FileOperationStatus.IN_PROGRESS,
            FileOperationStatus.CLEANUP_PENDING,
          ],
        },
      },
      orderBy: [{ kind: 'desc' }, { id: 'asc' }],
    });

    for (const candidate of candidates) {
      if (candidate.kind === FileOperationKind.DELETE) {
        await this.tryExecuteDeletion(candidate.id);
        continue;
      }
      if (this.inFlightIds.has(candidate.id)) {
        continue;
      }
      if (!this.isOperationReclaimable(candidate, now, includeForeignActive)) {
        continue;
      }

      const recoveryToken = randomBytes(32).toString('hex');
      const claimed = await this.claimOperationForCleanup(
        candidate.id,
        recoveryToken,
        includeForeignActive,
      );
      if (!claimed) {
        continue;
      }

      await this.finalizeClaimedCleanup({
        operationId: claimed.id,
        cleanupToken: recoveryToken,
        stagingKey: claimed.stagingKey,
        storageKey: claimed.storageKey,
        fallbackFailure: {
          status: claimed.errorStatus ?? HttpStatus.CONFLICT,
          code: claimed.errorCode ?? ERROR_CODES.UPLOAD_INTERRUPTED,
          message:
            claimed.errorMessage ??
            'Upload operation was interrupted before publication',
        },
      });
    }
  }

  private async claimOperationForCleanup(
    operationId: number,
    recoveryToken: string,
    includeForeignActive: boolean,
  ): Promise<FileOperation | null> {
    const now = this.clock.now();
    const leaseExpiresAt = this.nextLeaseExpiry(now);

    return this.transactions.run(undefined, async (tx) => {
      if (this.inFlightIds.has(operationId)) {
        return null;
      }
      const op = await lockFileOperation(tx, operationId);
      if (
        !op ||
        op.kind !== FileOperationKind.UPLOAD ||
        (op.status !== FileOperationStatus.IN_PROGRESS &&
          op.status !== FileOperationStatus.CLEANUP_PENDING)
      ) {
        return null;
      }
      if (!this.isOperationReclaimable(op, now, includeForeignActive)) {
        return null;
      }

      return tx.fileOperation.update({
        where: { id: op.id },
        data: {
          status: FileOperationStatus.CLEANUP_PENDING,
          executorId: this.executorId,
          claimToken: recoveryToken,
          leaseExpiresAt,
          ...(op.errorCode === null
            ? {
                errorStatus: HttpStatus.CONFLICT,
                errorCode: ERROR_CODES.UPLOAD_INTERRUPTED,
                errorMessage:
                  'Upload operation was interrupted before publication',
              }
            : {}),
        },
      });
    });
  }

  private async finalizeClaimedCleanup(input: {
    readonly operationId: number;
    readonly cleanupToken: string;
    readonly stagingKey: string | null;
    readonly storageKey: string;
    readonly fallbackFailure: SanitizedFailure;
  }): Promise<void> {
    await this.triggerCutPoint(
      'AFTER_CLEANUP_CLAIM_BEFORE_UNLINK',
      input.operationId,
    );

    if (input.stagingKey !== null) {
      await this.storage
        .removeArtifactIfExists('staging', input.stagingKey)
        .catch((err: unknown) => {
          const name = err instanceof Error ? err.name : 'UnknownError';
          this.logger.warn(`Failed to remove staging artifact (${name})`);
          throw err;
        });
    }

    const referencedDocument = await this.prisma.document.findUnique({
      where: { storageKey: input.storageKey },
      select: { id: true },
    });
    if (referencedDocument === null) {
      await this.storage
        .removeArtifactIfExists('objects', input.storageKey)
        .catch((err: unknown) => {
          const name = err instanceof Error ? err.name : 'UnknownError';
          this.logger.warn(`Failed to remove unreferenced artifact (${name})`);
          throw err;
        });
    }

    const completedAt = this.clock.now();
    await this.transactions.run(undefined, async (tx) => {
      const op = await lockFileOperation(tx, input.operationId);
      if (
        !op ||
        op.status !== FileOperationStatus.CLEANUP_PENDING ||
        op.claimToken !== input.cleanupToken
      ) {
        return;
      }
      await tx.fileOperation.update({
        where: { id: op.id },
        data: {
          status: FileOperationStatus.FAILED,
          completedAt,
          claimToken: null,
          executorId: null,
          leaseExpiresAt: null,
          errorStatus: op.errorStatus ?? input.fallbackFailure.status,
          errorCode: op.errorCode ?? input.fallbackFailure.code,
          errorMessage: op.errorMessage ?? input.fallbackFailure.message,
        },
      });
    });
  }

  private nextLeaseExpiry(now = this.clock.now()): Date {
    return new Date(
      now.getTime() + this.config.fileOperationLeaseSeconds * 1000,
    );
  }

  private isOperationReclaimable(
    op: Pick<FileOperation, 'leaseExpiresAt' | 'executorId'>,
    now: Date,
    includeForeignActive: boolean,
  ): boolean {
    const isExpired =
      op.leaseExpiresAt === null ||
      op.leaseExpiresAt.getTime() <= now.getTime();
    const isForeignOnStartup =
      includeForeignActive && op.executorId !== this.executorId;
    return isExpired || isForeignOnStartup;
  }

  private computeReceivedFingerprint(
    target: UploadTarget,
    received: ReceivedUploadFile,
  ): string {
    return computeUploadRequestFingerprint({
      ...toOwnerColumns(target),
      documentType: received.documentType,
      qualificationId: received.qualificationId,
      description: received.description,
      originalFileName: received.originalFileName,
      byteSize: received.byteSize,
      contentSha256: received.contentSha256,
    });
  }

  private async triggerCutPoint(
    cutPoint: FileOperationFaultCutPoint,
    operationId: number,
  ): Promise<void> {
    await this.faultHook.onCutPoint(cutPoint, { operationId });
  }
}

async function lockFileOperation(
  tx: Prisma.TransactionClient,
  id: number,
): Promise<FileOperation | null> {
  await tx.$queryRaw`SELECT id FROM file_operation WHERE id = ${id} FOR UPDATE`;
  return tx.fileOperation.findUnique({ where: { id } });
}

function sanitizeOperationFailure(error: unknown): SanitizedFailure {
  if (error instanceof ApiError) {
    const message = error.message.trim().slice(0, 300) || 'Upload failed';
    return {
      status: error.getStatus(),
      code: error.code,
      message,
    };
  }
  return {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.SERVICE_UNAVAILABLE,
    message: 'Upload failed before completion',
  };
}
