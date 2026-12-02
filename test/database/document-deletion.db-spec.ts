import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { AppModule } from '../../src/app.module';
import { loadAppConfig } from '../../src/config/app-config';
import { DocumentsService } from '../../src/documents/documents.service';
import {
  FileOperationExecutor,
  type FileOperationFaultCutPoint,
} from '../../src/documents/file-operation-executor';
import {
  createBufferUploadSource,
  createSupervisorBufferUploadSource,
} from '../../src/documents/multipart-upload';
import { PrivateFileStorage } from '../../src/documents/private-file-storage';
import { PrismaService } from '../../src/prisma/prisma.service';
import { StaffAccounts } from '../../src/staff-access/staff-accounts';
import { QualificationsService } from '../../src/students/qualifications.service';
import { StudentsService } from '../../src/students/students.service';
import { SupervisorsService } from '../../src/supervisors/supervisors.service';
import { buildValidPdf } from '../support/document-fixtures';
import { spawnCrashWorker } from '../support/spawn-crash-worker';
import { withAdminClient } from '../support/test-database';
import {
  createTestEnvironment,
  type TestEnvironment,
} from '../support/test-environment';

describe('permanent document deletion on PostgreSQL and private storage', () => {
  let env: TestEnvironment;
  let app: INestApplicationContext;
  let actor: { staffUserId: number };
  let documents: DocumentsService;
  let students: StudentsService;
  let qualifications: QualificationsService;

  async function start() {
    app = await NestFactory.createApplicationContext(
      AppModule.register(loadAppConfig()),
      {
        logger: false,
        abortOnError: false,
      },
    );
    documents = app.get(DocumentsService);
    students = app.get(StudentsService);
    qualifications = app.get(QualificationsService);
  }

  beforeEach(async () => {
    env = await createTestEnvironment();
    await start();
    const staff = await new StaffAccounts(app.get(PrismaService)).provision(
      { attribution: 'Deletion DB test' },
      {
        username: 'deletion.staff',
        fullName: 'Deletion Test Staff',
        password: 'valid deletion test password',
      },
    );
    actor = { staffUserId: staff.id };
  });

  afterEach(async () => {
    await app?.close();
    await env?.close();
  });

  async function createArchivedStudentDocument(nationalId = '00000000002599') {
    const student = await students.createStudent(actor, {
      fullName: 'Deletion Test Student',
      nationalId,
    });
    const qualification = await qualifications.createQualification(
      actor,
      student.id,
      { degreeLevel: 'BACHELOR' },
    );
    const upload = await documents.uploadStudentDocument(
      actor,
      student.id,
      `upload-${student.id}`,
      createBufferUploadSource({
        documentType: 'TRANSCRIPT',
        qualificationId: qualification.id,
        originalFileName: 'test-transcript.pdf',
        content: buildValidPdf(),
      }),
    );
    if (upload.kind !== 'COMPLETED')
      throw new Error('Expected a completed upload');
    const document = await documents.archiveDocument(
      actor,
      upload.document.id,
      upload.document.version,
    );
    return { student, qualification, document };
  }

  async function crashDeletion(
    cutPoint: FileOperationFaultCutPoint,
    id: number,
    version: number,
    key: string,
  ) {
    const exit = await spawnCrashWorker({
      ...process.env,
      CRASH_CUT_POINT: cutPoint,
      WORKER_STAFF_USER_ID: String(actor.staffUserId),
      WORKER_DOCUMENT_ID: String(id),
      WORKER_DOCUMENT_VERSION: String(version),
      WORKER_IDEMPOTENCY_KEY: key,
    });
    expect(exit).toMatchObject({
      signal: 'SIGKILL',
      code: null,
      ...(exit.signal !== 'SIGKILL' ? { output: '' } : {}),
    });
  }

  it.each([
    'AFTER_DELETE_ADMIT',
    'AFTER_DELETE_UNLINK',
    'BEFORE_DELETE_FINALIZE',
    'AFTER_DELETE_FINALIZE',
  ] as const)(
    'recovers from SIGKILL at %s without duplicating history or losing attribution',
    async (cutPoint) => {
      const { document, student, qualification } =
        await createArchivedStudentDocument();
      const key = 'crash-delete';
      const command = {
        confirmDocumentId: document.id,
        expectedVersion: document.version,
      };
      await crashDeletion(cutPoint, document.id, document.version, key);
      expect(await readdir(join(env.storage.path, 'objects'))).toHaveLength(
        cutPoint === 'AFTER_DELETE_ADMIT' ? 1 : 0,
      );
      const beforeRestart = await documents.getDocument(document.id, {
        includeArchived: true,
      });
      const beforeStatus = await documents.getFileOperationByKey(
        actor,
        'DELETE',
        key,
      );
      const alreadyFinalized = cutPoint === 'AFTER_DELETE_FINALIZE';
      expect(beforeStatus.status).toBe(
        alreadyFinalized ? 'COMPLETED' : 'IN_PROGRESS',
      );
      expect(beforeRestart.availability).toBe(
        alreadyFinalized ? 'DELETED' : 'DELETE_PENDING',
      );
      const beforeHistory = await documents.getDocumentHistory(document.id, {
        includeArchived: true,
      });
      expect(
        beforeHistory.items.filter(({ action }) => action === 'DELETED'),
      ).toHaveLength(alreadyFinalized ? 1 : 0);

      await app.close();
      const restartingAt = Date.now();
      await start();
      expect(await readdir(join(env.storage.path, 'objects'))).toEqual([]);
      const tombstone = await documents.getDocument(document.id, {
        includeArchived: true,
      });
      const operation = await documents.getFileOperationByKey(
        actor,
        'DELETE',
        key,
      );
      expect(tombstone).toMatchObject({
        availability: 'DELETED',
        deletedAt: operation.completedAt,
        deletedByStaffUserId: actor.staffUserId,
      });
      if (alreadyFinalized) {
        expect(tombstone.deletedAt).toBe(beforeRestart.deletedAt);
      } else {
        expect(Date.parse(tombstone.deletedAt ?? '')).toBeGreaterThanOrEqual(
          restartingAt,
        );
      }
      expect(operation).toMatchObject({
        status: 'COMPLETED',
        id: beforeStatus.id,
        failureCode: null,
      });
      expect(
        await documents.permanentlyDeleteDocument(
          actor,
          document.id,
          key,
          command,
        ),
      ).toEqual({
        kind: 'COMPLETED',
        operationId: operation.id,
        document: tombstone,
      });
      await expect(
        documents.permanentlyDeleteDocument(actor, document.id, key, {
          ...command,
          expectedVersion: tombstone.version,
        }),
      ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_CONFLICT' });
      const history = await documents.getDocumentHistory(document.id, {
        includeArchived: true,
      });
      const deletions = history.items.filter(
        ({ action }) => action === 'DELETED',
      );
      expect(deletions).toHaveLength(1);
      expect(deletions[0].actorKind).toBe('STAFF');
      expect(deletions[0].staffUser?.id).toBe(actor.staffUserId);
      expect(await students.getStudent(student.id)).toEqual(student);
      expect(await qualifications.getQualification(qualification.id)).toEqual(
        qualification,
      );
    },
  );

  it('treats missing files before the first possible unlink as integrity incidents', async () => {
    const { document, student, qualification } =
      await createArchivedStudentDocument();
    const command = {
      confirmDocumentId: document.id,
      expectedVersion: document.version,
    };
    const [file] = await readdir(join(env.storage.path, 'objects'));
    const live = join(env.storage.path, 'objects', file);
    const displaced = join(env.storage.path, 'displaced.pdf');
    await rename(live, displaced);
    await expect(
      documents.permanentlyDeleteDocument(
        actor,
        document.id,
        'fresh-delete',
        command,
      ),
    ).rejects.toMatchObject({ code: 'FILE_STORAGE_INTEGRITY' });
    await expect(
      documents.getFileOperationByKey(actor, 'DELETE', 'fresh-delete'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(
      await documents.getDocument(document.id, { includeArchived: true }),
    ).toEqual(document);
    await rename(displaced, live);

    await crashDeletion(
      'AFTER_DELETE_ADMIT',
      document.id,
      document.version,
      'admitted-delete',
    );
    await rename(live, displaced);
    const pending = await documents.permanentlyDeleteDocument(
      actor,
      document.id,
      'admitted-delete',
      command,
    );
    expect(pending).toMatchObject({
      kind: 'PENDING',
      operation: {
        status: 'IN_PROGRESS',
        failureCode: 'FILE_STORAGE_INTEGRITY',
        completedAt: null,
      },
    });
    const current = await documents.getDocument(document.id, {
      includeArchived: true,
    });
    await expect(
      documents.restoreDocument(actor, document.id, current.version),
    ).rejects.toMatchObject({ code: 'DOCUMENT_DELETE_PENDING' });
    await expect(
      documents.resolveDocumentDownload(document.id, { includeArchived: true }),
    ).rejects.toMatchObject({ code: 'DOCUMENT_DELETE_PENDING' });
    await expect(
      students.archiveStudent(actor, student.id, student.version),
    ).rejects.toMatchObject({ code: 'DOCUMENT_DELETE_PENDING' });
    await expect(
      qualifications.archiveQualification(
        actor,
        qualification.id,
        qualification.version,
      ),
    ).rejects.toMatchObject({ code: 'DOCUMENT_DELETE_PENDING' });
    await rename(displaced, live);
    await app.get(FileOperationExecutor).reconcileNow();
    expect(
      await documents.getFileOperationByKey(actor, 'DELETE', 'admitted-delete'),
    ).toMatchObject({ status: 'COMPLETED', failureCode: null });
  });

  it('replays concurrent requests with the same key without a second deletion', async () => {
    const { document } = await createArchivedStudentDocument();
    const command = {
      confirmDocumentId: document.id,
      expectedVersion: document.version,
    };
    const responses = await Promise.all([
      documents.permanentlyDeleteDocument(
        actor,
        document.id,
        'same-key',
        command,
      ),
      documents.permanentlyDeleteDocument(
        actor,
        document.id,
        'same-key',
        command,
      ),
    ]);
    const completed = await documents.permanentlyDeleteDocument(
      actor,
      document.id,
      'same-key',
      command,
    );
    expect(completed.kind).toBe('COMPLETED');
    if (completed.kind !== 'COMPLETED') throw new Error('Expected completion');
    for (const response of responses) {
      if (response.kind === 'COMPLETED') {
        expect(response).toEqual(completed);
      } else {
        expect(response.operation.id).toBe(completed.operationId);
      }
    }
    const history = await documents.getDocumentHistory(document.id, {
      includeArchived: true,
    });
    expect(
      history.items.filter(({ action }) => action === 'DELETED'),
    ).toHaveLength(1);
  });

  it.each(['student', 'qualification'] as const)(
    'serializes deletion admission against concurrent %s archive',
    async (parent) => {
      const { document, student, qualification } =
        await createArchivedStudentDocument();
      // Hold the request after durable admission and real unlink so any
      // competing archive must see pending instead of a completed deletion.
      let release!: () => void;
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const storage = app.get(PrivateFileStorage);
      const spy = jest
        .spyOn(storage, 'flushObjectsDirectory')
        .mockImplementationOnce(async () => {
          await blocked;
          spy.mockRestore();
          await storage.flushObjectsDirectory();
        });
      try {
        const deletion = documents.permanentlyDeleteDocument(
          actor,
          document.id,
          'racing-delete',
          {
            confirmDocumentId: document.id,
            expectedVersion: document.version,
          },
        );
        const deletionOutcome = Promise.allSettled([deletion]);
        const archive =
          parent === 'student'
            ? students.archiveStudent(actor, student.id, student.version)
            : qualifications.archiveQualification(
                actor,
                qualification.id,
                qualification.version,
              );
        const [archived] = await Promise.allSettled([archive]);
        release();
        const [deleted] = await deletionOutcome;
        if (archived.status === 'fulfilled') {
          expect(deleted.status).toBe('rejected');
          expect(await readdir(join(env.storage.path, 'objects'))).toHaveLength(
            1,
          );
        } else {
          expect(archived.reason).toMatchObject({
            code: 'DOCUMENT_DELETE_PENDING',
          });
          expect(deleted).toMatchObject({
            status: 'fulfilled',
            value: { kind: 'COMPLETED' },
          });
        }
      } finally {
        release();
        spy.mockRestore();
      }
    },
  );

  it('leaves the original file available when either parent is already archived', async () => {
    const { document, student, qualification } =
      await createArchivedStudentDocument();
    const command = {
      confirmDocumentId: document.id,
      expectedVersion: document.version,
    };
    const archivedQualification = await qualifications.archiveQualification(
      actor,
      qualification.id,
      qualification.version,
    );
    await expect(
      documents.permanentlyDeleteDocument(
        actor,
        document.id,
        'archive-first',
        command,
      ),
    ).rejects.toMatchObject({ code: 'QUALIFICATION_ARCHIVED' });
    await qualifications.restoreQualification(
      actor,
      qualification.id,
      archivedQualification.version,
    );
    await students.archiveStudent(actor, student.id, student.version);
    await expect(
      documents.permanentlyDeleteDocument(
        actor,
        document.id,
        'archive-first',
        command,
      ),
    ).rejects.toMatchObject({ code: 'STUDENT_ARCHIVED' });
    expect(await readdir(join(env.storage.path, 'objects'))).toHaveLength(1);
    await expect(
      documents.getFileOperationByKey(actor, 'DELETE', 'archive-first'),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('allows another executor to finish if the first executor loses its database claim', async () => {
    const { document, student, qualification } =
      await createArchivedStudentDocument();
    const command = {
      confirmDocumentId: document.id,
      expectedVersion: document.version,
    };
    const storage = app.get(PrivateFileStorage);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reachedFlush!: () => void;
    const flushStarted = new Promise<void>((resolve) => {
      reachedFlush = resolve;
    });
    const flush = jest
      .spyOn(storage, 'flushObjectsDirectory')
      .mockImplementationOnce(async () => {
        reachedFlush();
        await blocked;
        await storage.flushObjectsDirectory();
      });
    const request = documents.permanentlyDeleteDocument(
      actor,
      document.id,
      'lost-claim',
      command,
    );
    let recovery: INestApplicationContext | undefined;
    try {
      await Promise.race([
        flushStarted,
        request.then(() => {
          throw new Error('Expected the deletion to reach the flush barrier');
        }),
      ]);
      const pending = await documents.getFileOperationByKey(
        actor,
        'DELETE',
        'lost-claim',
      );
      await expect(
        students.archiveStudent(actor, student.id, student.version),
      ).rejects.toMatchObject({ code: 'DOCUMENT_DELETE_PENDING' });
      await expect(
        qualifications.archiveQualification(
          actor,
          qualification.id,
          qualification.version,
        ),
      ).rejects.toMatchObject({ code: 'DOCUMENT_DELETE_PENDING' });
      // Startup and HTTP requests may both reconcile. Before the connection
      // loss, even another app startup must leave this live claim untouched.
      recovery = await NestFactory.createApplicationContext(
        AppModule.register(loadAppConfig()),
        {
          logger: false,
          abortOnError: false,
        },
      );
      expect(
        await recovery.get(DocumentsService).getFileOperation(pending.id),
      ).toMatchObject({ status: 'IN_PROGRESS' });
      await expect(
        withAdminClient(env.database.runtimeUrl, async (client) => {
          const { rows } = await client.query<{ terminated: boolean }>(
            `SELECT pg_terminate_backend(pid, 5000) AS terminated
           FROM pg_locks WHERE locktype = 'advisory' AND objid = $1 AND granted
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
            [pending.id],
          );
          return rows;
        }),
      ).resolves.toEqual([{ terminated: true }]);
      await recovery.get(FileOperationExecutor).reconcileNow();
      expect(await documents.getFileOperation(pending.id)).toMatchObject({
        status: 'COMPLETED',
        failureCode: null,
      });
      release();
      expect(await request).toMatchObject({
        kind: 'COMPLETED',
        operationId: pending.id,
      });
      const history = await documents.getDocumentHistory(document.id, {
        includeArchived: true,
      });
      expect(
        history.items.filter(({ action }) => action === 'DELETED'),
      ).toHaveLength(1);
    } finally {
      release();
      await request.catch(() => undefined);
      flush.mockRestore();
      await recovery?.close();
    }
  });

  it('keeps a supervisor deletion retryable when directory flush fails after unlink', async () => {
    const supervisor = await app
      .get(SupervisorsService)
      .createSupervisor(actor, {
        fullName: 'Deletion Test Supervisor',
        academicRank: 'PROFESSOR',
        affiliation: 'EXTERNAL',
        workplace: 'Synthetic workplace',
      });
    const upload = await documents.uploadSupervisorDocument(
      actor,
      supervisor.id,
      'upload-evidence',
      createSupervisorBufferUploadSource({
        originalFileName: 'evidence.pdf',
        content: buildValidPdf(),
      }),
    );
    if (upload.kind !== 'COMPLETED')
      throw new Error('Expected a completed upload');
    const document = await documents.archiveDocument(
      actor,
      upload.document.id,
      upload.document.version,
    );
    const flush = jest
      .spyOn(app.get(PrivateFileStorage), 'flushObjectsDirectory')
      .mockRejectedValueOnce(new Error('writeback failed'));
    const command = {
      confirmDocumentId: document.id,
      expectedVersion: document.version,
    };
    try {
      const result = await documents.permanentlyDeleteDocument(
        actor,
        document.id,
        'delete-evidence',
        command,
      );
      expect(result).toMatchObject({
        kind: 'PENDING',
        operation: {
          supervisorId: supervisor.id,
          status: 'IN_PROGRESS',
          failureCode: 'FILE_STORAGE_UNAVAILABLE',
        },
      });
      expect(await readdir(join(env.storage.path, 'objects'))).toEqual([]);
      expect(
        await documents.getDocument(document.id, { includeArchived: true }),
      ).toMatchObject({ availability: 'DELETE_PENDING', deletedAt: null });
      expect(
        await documents.permanentlyDeleteDocument(
          actor,
          document.id,
          'delete-evidence',
          command,
        ),
      ).toMatchObject({
        kind: 'COMPLETED',
        document: { supervisorId: supervisor.id, availability: 'DELETED' },
      });
      expect(flush).toHaveBeenCalledTimes(2);
      expect(
        await app.get(SupervisorsService).getSupervisor(supervisor.id),
      ).toEqual(supervisor);
    } finally {
      flush.mockRestore();
    }
  });
});
