import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import {
  appendStaffRecordHistory,
  type ChangeHistoryEntryView,
  type StaffActor,
} from '../change-history/change-history';
import { ChangeHistoryService } from '../change-history/change-history.service';
import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import { createPage, type PageResult } from '../common/http/page';
import type { PageQueryDto } from '../common/http/page-query.dto';
import {
  EnrollmentStatus,
  EnrollmentType,
  SupervisorAffiliation,
  type Prisma,
  type StudentEnrollment,
} from '../generated/prisma/client';
import { isUniqueConstraintError } from '../prisma/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { TransactionRunner } from '../prisma/transaction-runner';
import { FIXED_OFFICE } from '../reference-data/fixed-office';
import { assertLinkedThesesFit } from './thesis-enrollment';
import { qualificationArchivedError } from '../students/qualifications.validation';
import { StudentsService } from '../students/students.service';
import {
  normalizePagination,
  notFoundError,
  validatePositiveInt4,
  validationError,
  type SortDirection,
} from '../students/students.validation';
import {
  academicSupervisorNotInternalError,
  academicSupervisorUnchangedError,
  buildEnrollmentOrderBy,
  enrollmentAcademicSupervisorNotProfessionalError,
  enrollmentAcademicSupervisorTypeConflictError,
  enrollmentDepartmentNotInOperatingFacultyError,
  enrollmentEndedError,
  enrollmentQualificationEquivalencyIneligibleError,
  enrollmentQualificationIneligibleLevelError,
  enrollmentQualificationStudentMismatchError,
  enrollmentStatusUnchangedError,
  isEligibleQualifyingEquivalency,
  requiredQualifyingDegreeLevel,
  resolveCreateLifecycleFields,
  resolveStatusTransitionFields,
  resolveUpdatedLifecycleFields,
  studentActiveEnrollmentExistsError,
  supervisorDeactivatedError,
  validateEnrollmentDate,
  validateEnrollmentType,
  validateOfficialNumber,
  validateOptionalBooleanField,
  validateOptionalCancellationReason,
  validateOptionalDateRangeFilter,
  validateOptionalEnrollmentStatusFilter,
  validateOptionalEnrollmentTypeFilter,
  validateOptionalLifecycleDate,
  validateOptionalOfficialNumberFilter,
  type EnrollmentSortField,
} from './enrollments.validation';
import {
  enrollmentHistoryAfter,
  enrollmentView,
  type EnrollmentView,
} from './enrollments.views';

export const ENROLLMENTS_CLOCK = Symbol('ENROLLMENTS_CLOCK');

export interface EnrollmentClock {
  now(): Date;
}

export interface EnrollmentFilterFields {
  readonly page?: number;
  readonly pageSize?: number;
  readonly status?: EnrollmentStatus;
  readonly enrollmentType?: EnrollmentType;
  readonly departmentId?: number;
  readonly officialNumber?: string;
  readonly enrollmentDateFrom?: string;
  readonly enrollmentDateTo?: string;
  readonly sortBy?: EnrollmentSortField;
  readonly sortOrder?: SortDirection;
}

export interface ListStudentEnrollmentsInput extends EnrollmentFilterFields {
  readonly includeArchivedStudent?: boolean;
}

export interface ListEnrollmentsInput extends EnrollmentFilterFields {
  readonly studentId?: number;
  readonly includeArchivedStudents?: boolean;
}

export interface GetEnrollmentOptions {
  readonly includeArchivedStudent?: boolean;
}

export interface EnrollmentHistoryQueryInput extends Partial<
  Pick<PageQueryDto, 'page' | 'pageSize'>
> {
  readonly includeArchivedStudent?: boolean;
}

export interface CreateEnrollmentInput {
  readonly enrollmentType: EnrollmentType;
  readonly departmentId: number;
  readonly qualifyingQualificationId: number;
  readonly officialNumber: string;
  readonly enrollmentDate: string;
  readonly status?: EnrollmentStatus;
  readonly historicalIntent?: boolean;
  readonly completionDate?: string | null;
  readonly cancellationDate?: string | null;
  readonly cancellationReason?: string | null;
}

export interface UpdateEnrollmentInput {
  readonly expectedVersion: number;
  readonly enrollmentType?: EnrollmentType;
  readonly departmentId?: number;
  readonly qualifyingQualificationId?: number;
  readonly officialNumber?: string;
  readonly enrollmentDate?: string;
  readonly completionDate?: string | null;
  readonly cancellationDate?: string | null;
  readonly cancellationReason?: string | null;
  readonly historicalIntent?: boolean;
}

export interface ChangeEnrollmentStatusInput {
  readonly expectedVersion: number;
  readonly status: EnrollmentStatus;
  readonly historicalIntent?: boolean;
  readonly completionDate?: string | null;
  readonly cancellationDate?: string | null;
  readonly cancellationReason?: string | null;
}

export interface ChangeAcademicSupervisorInput {
  readonly expectedVersion: number;
  readonly supervisorId: number | null;
  readonly historicalIntent?: boolean;
}

@Injectable()
export class EnrollmentsService {
  private readonly transactions: TransactionRunner;
  private readonly clock: EnrollmentClock;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    private readonly changeHistory: ChangeHistoryService,
    private readonly students: StudentsService,
    @Optional() @Inject(ENROLLMENTS_CLOCK) clock?: EnrollmentClock,
  ) {
    this.transactions = new TransactionRunner(prisma);
    this.clock = clock ?? { now: () => new Date() };
  }

  async listStudentEnrollments(
    studentId: number,
    query: ListStudentEnrollmentsInput = {},
  ): Promise<PageResult<EnrollmentView>> {
    const validStudentId = validatePositiveInt4(studentId, 'studentId');
    const includeArchivedStudent =
      validateOptionalBooleanField(
        query.includeArchivedStudent,
        'includeArchivedStudent',
      ) ?? false;
    const { pagination, where, orderBy } = buildEnrollmentListQuery(
      query,
      validStudentId,
      true,
    );

    const { total, rows } = await this.prisma.$transaction(async (tx) => {
      const student = await tx.student.findUnique({
        where: { id: validStudentId },
        select: { id: true, archivedAt: true },
      });
      if (
        !student ||
        (!includeArchivedStudent && student.archivedAt !== null)
      ) {
        throw notFoundError('Student not found');
      }

      const count = await tx.studentEnrollment.count({ where });
      const items = await tx.studentEnrollment.findMany({
        where,
        orderBy,
        skip: (pagination.page - 1) * pagination.pageSize,
        take: pagination.pageSize,
      });
      return { total: count, rows: items };
    });

    return createPage(
      rows.map(enrollmentView),
      total,
      pagination.page,
      pagination.pageSize,
    );
  }

  async listEnrollments(
    query: ListEnrollmentsInput = {},
  ): Promise<PageResult<EnrollmentView>> {
    const studentId =
      query.studentId !== undefined
        ? validatePositiveInt4(query.studentId, 'studentId')
        : undefined;
    const includeArchivedStudents =
      validateOptionalBooleanField(
        query.includeArchivedStudents,
        'includeArchivedStudents',
      ) ?? false;
    const { pagination, where, orderBy } = buildEnrollmentListQuery(
      query,
      studentId,
      includeArchivedStudents,
    );

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.studentEnrollment.count({ where }),
      this.prisma.studentEnrollment.findMany({
        where,
        orderBy,
        skip: (pagination.page - 1) * pagination.pageSize,
        take: pagination.pageSize,
      }),
    ]);

    return createPage(
      rows.map(enrollmentView),
      total,
      pagination.page,
      pagination.pageSize,
    );
  }

  async getEnrollment(
    id: number,
    options: GetEnrollmentOptions = {},
  ): Promise<EnrollmentView> {
    const validId = validatePositiveInt4(id, 'id');
    const includeArchivedStudent =
      validateOptionalBooleanField(
        options.includeArchivedStudent,
        'includeArchivedStudent',
      ) ?? false;

    const row = await this.prisma.studentEnrollment.findUnique({
      where: { id: validId },
      include: { student: { select: { archivedAt: true } } },
    });
    if (!row || (!includeArchivedStudent && row.student.archivedAt !== null)) {
      throw notFoundError('Enrollment not found');
    }
    return enrollmentView(row);
  }

  async createEnrollment(
    actor: StaffActor,
    studentId: number,
    input: CreateEnrollmentInput,
  ): Promise<EnrollmentView> {
    const validStudentId = validatePositiveInt4(studentId, 'studentId');
    const now = this.clock.now();
    const enrollmentType = validateEnrollmentType(input.enrollmentType);
    const departmentId = validatePositiveInt4(
      input.departmentId,
      'departmentId',
    );
    const qualifyingQualificationId = validatePositiveInt4(
      input.qualifyingQualificationId,
      'qualifyingQualificationId',
    );
    const officialNumber = validateOfficialNumber(input.officialNumber);
    const enrollmentDate = validateEnrollmentDate(input.enrollmentDate, now);
    const lifecycle = resolveCreateLifecycleFields(input, enrollmentDate, now);

    return this.mapActiveEnrollmentUniqueConflict(() =>
      this.transactions.run(
        {
          studentId: validStudentId,
          enrollmentType,
          departmentId,
          qualifyingQualificationId,
          officialNumber,
          enrollmentDate,
          lifecycle,
        },
        async (tx, data) => {
          await this.students.assertActiveStudentInTx(tx, data.studentId);
          await assertOperatingDepartmentInTx(tx, data.departmentId);
          await assertEligibleQualifyingQualificationInTx(
            tx,
            data.qualifyingQualificationId,
            data.studentId,
            data.enrollmentType,
          );
          if (data.lifecycle.status === EnrollmentStatus.ACTIVE) {
            await assertNoOtherActiveEnrollmentInTx(tx, data.studentId);
          }

          const created = await tx.studentEnrollment.create({
            data: {
              studentId: data.studentId,
              enrollmentType: data.enrollmentType,
              departmentId: data.departmentId,
              qualifyingQualificationId: data.qualifyingQualificationId,
              officialNumber: data.officialNumber,
              enrollmentDate: data.enrollmentDate,
              status: data.lifecycle.status,
              completionDate: data.lifecycle.completionDate,
              cancellationDate: data.lifecycle.cancellationDate,
              cancellationReason: data.lifecycle.cancellationReason,
              academicSupervisorId: null,
            },
          });

          await appendStaffRecordHistory(tx, actor, {
            recordType: 'STUDENT_ENROLLMENT',
            recordId: created.id,
            action: 'CREATED',
            before: null,
            after: enrollmentHistoryAfter(
              created,
              data.lifecycle.historicalIntent,
            ),
          });
          return enrollmentView(created);
        },
      ),
    );
  }

  async updateEnrollment(
    actor: StaffActor,
    id: number,
    input: UpdateEnrollmentInput,
  ): Promise<EnrollmentView> {
    const validId = validatePositiveInt4(id, 'id');
    const expectedVersion = validatePositiveInt4(
      input.expectedVersion,
      'expectedVersion',
    );
    const historicalIntent =
      validateOptionalBooleanField(
        input.historicalIntent,
        'historicalIntent',
      ) ?? false;

    if (
      input.enrollmentType === undefined &&
      input.departmentId === undefined &&
      input.qualifyingQualificationId === undefined &&
      input.officialNumber === undefined &&
      input.enrollmentDate === undefined &&
      input.completionDate === undefined &&
      input.cancellationDate === undefined &&
      input.cancellationReason === undefined
    ) {
      throw validationError(
        'body',
        'At least one field to update must be provided',
      );
    }

    const now = this.clock.now();
    const enrollmentType =
      input.enrollmentType !== undefined
        ? validateEnrollmentType(input.enrollmentType)
        : undefined;
    const departmentId =
      input.departmentId !== undefined
        ? validatePositiveInt4(input.departmentId, 'departmentId')
        : undefined;
    const qualifyingQualificationId =
      input.qualifyingQualificationId !== undefined
        ? validatePositiveInt4(
            input.qualifyingQualificationId,
            'qualifyingQualificationId',
          )
        : undefined;
    const officialNumber =
      input.officialNumber !== undefined
        ? validateOfficialNumber(input.officialNumber)
        : undefined;
    const enrollmentDate =
      input.enrollmentDate !== undefined
        ? validateEnrollmentDate(input.enrollmentDate, now)
        : undefined;
    const completionDate = validateOptionalLifecycleDate(
      input.completionDate,
      'completionDate',
      now,
    );
    const cancellationDate = validateOptionalLifecycleDate(
      input.cancellationDate,
      'cancellationDate',
      now,
    );
    const cancellationReason = validateOptionalCancellationReason(
      input.cancellationReason,
    );

    return this.runVersionedMutation(
      validId,
      expectedVersion,
      {
        now,
        historicalIntent,
        enrollmentType,
        departmentId,
        qualifyingQualificationId,
        officialNumber,
        enrollmentDate,
        completionDate,
        cancellationDate,
        cancellationReason,
      },
      async (tx, before, data) => {
        const nextEnrollmentType = data.enrollmentType ?? before.enrollmentType;
        if (
          nextEnrollmentType !== EnrollmentType.PROFESSIONAL &&
          before.academicSupervisorId !== null
        ) {
          throw enrollmentAcademicSupervisorTypeConflictError();
        }

        const nextDepartmentId = data.departmentId ?? before.departmentId;
        const nextQualifyingQualificationId =
          data.qualifyingQualificationId ?? before.qualifyingQualificationId;
        const nextOfficialNumber = data.officialNumber ?? before.officialNumber;
        const nextEnrollmentDate = data.enrollmentDate ?? before.enrollmentDate;

        const nextLifecycle = resolveUpdatedLifecycleFields(
          before,
          {
            completionDate: data.completionDate,
            cancellationDate: data.cancellationDate,
            cancellationReason: data.cancellationReason,
          },
          nextEnrollmentDate,
          data.now,
        );

        if (nextDepartmentId !== before.departmentId) {
          await assertOperatingDepartmentInTx(tx, nextDepartmentId);
        }

        if (
          data.enrollmentType !== undefined ||
          data.enrollmentDate !== undefined ||
          data.completionDate !== undefined ||
          data.cancellationDate !== undefined
        ) {
          await assertLinkedThesesFit(tx, before.id, {
            enrollmentType: nextEnrollmentType,
            enrollmentDate: nextEnrollmentDate,
            ...nextLifecycle,
          });
        }
        if (
          nextQualifyingQualificationId !== before.qualifyingQualificationId ||
          nextEnrollmentType !== before.enrollmentType
        ) {
          await assertEligibleQualifyingQualificationInTx(
            tx,
            nextQualifyingQualificationId,
            before.studentId,
            nextEnrollmentType,
          );
        }

        const after = await tx.studentEnrollment.update({
          where: { id: before.id },
          data: {
            enrollmentType: nextEnrollmentType,
            departmentId: nextDepartmentId,
            qualifyingQualificationId: nextQualifyingQualificationId,
            officialNumber: nextOfficialNumber,
            enrollmentDate: nextEnrollmentDate,
            completionDate: nextLifecycle.completionDate,
            cancellationDate: nextLifecycle.cancellationDate,
            cancellationReason: nextLifecycle.cancellationReason,
            version: { increment: 1 },
          },
        });

        await appendStaffRecordHistory(tx, actor, {
          recordType: 'STUDENT_ENROLLMENT',
          recordId: after.id,
          action: 'UPDATED',
          before: enrollmentView(before),
          after: enrollmentHistoryAfter(after, data.historicalIntent),
        });
        return enrollmentView(after);
      },
    );
  }

  async changeEnrollmentStatus(
    actor: StaffActor,
    id: number,
    input: ChangeEnrollmentStatusInput,
  ): Promise<EnrollmentView> {
    const validId = validatePositiveInt4(id, 'id');
    const expectedVersion = validatePositiveInt4(
      input.expectedVersion,
      'expectedVersion',
    );
    const now = this.clock.now();
    // Pre-validate status, field coherence, and future-date bounds before opening a transaction.
    resolveStatusTransitionFields(input, null, now);

    return this.mapActiveEnrollmentUniqueConflict(() =>
      this.runVersionedMutation(
        validId,
        expectedVersion,
        { now, input },
        async (tx, before, data) => {
          if (before.status === data.input.status) {
            throw enrollmentStatusUnchangedError(before.status);
          }

          const lifecycle = resolveStatusTransitionFields(
            data.input,
            before.enrollmentDate,
            data.now,
          );

          if (lifecycle.status === EnrollmentStatus.ACTIVE) {
            await assertEligibleQualifyingQualificationInTx(
              tx,
              before.qualifyingQualificationId,
              before.studentId,
              before.enrollmentType,
            );
            await assertNoOtherActiveEnrollmentInTx(
              tx,
              before.studentId,
              before.id,
            );
          } else {
            await assertLinkedThesesFit(tx, before.id, {
              ...before,
              ...lifecycle,
            });
          }

          const after = await tx.studentEnrollment.update({
            where: { id: before.id },
            data: {
              status: lifecycle.status,
              completionDate: lifecycle.completionDate,
              cancellationDate: lifecycle.cancellationDate,
              cancellationReason: lifecycle.cancellationReason,
              version: { increment: 1 },
            },
          });

          await appendStaffRecordHistory(tx, actor, {
            recordType: 'STUDENT_ENROLLMENT',
            recordId: after.id,
            action: 'STATUS_CHANGED',
            before: enrollmentView(before),
            after: enrollmentHistoryAfter(after, lifecycle.historicalIntent),
          });
          return enrollmentView(after);
        },
      ),
    );
  }

  async changeAcademicSupervisor(
    actor: StaffActor,
    id: number,
    input: ChangeAcademicSupervisorInput,
  ): Promise<EnrollmentView> {
    const validId = validatePositiveInt4(id, 'id');
    const expectedVersion = validatePositiveInt4(
      input.expectedVersion,
      'expectedVersion',
    );
    if (input.supervisorId === undefined) {
      throw validationError(
        'supervisorId',
        'supervisorId is required (positive integer or null)',
      );
    }
    const supervisorId =
      input.supervisorId === null
        ? null
        : validatePositiveInt4(input.supervisorId, 'supervisorId');
    const historicalIntent =
      validateOptionalBooleanField(
        input.historicalIntent,
        'historicalIntent',
      ) ?? false;

    return this.runVersionedMutation(
      validId,
      expectedVersion,
      { supervisorId, historicalIntent },
      async (tx, before, data) => {
        if (before.enrollmentType !== EnrollmentType.PROFESSIONAL) {
          throw enrollmentAcademicSupervisorNotProfessionalError();
        }
        if (data.supervisorId === before.academicSupervisorId) {
          throw academicSupervisorUnchangedError(before.academicSupervisorId);
        }
        if (
          before.status !== EnrollmentStatus.ACTIVE &&
          !data.historicalIntent
        ) {
          throw enrollmentEndedError();
        }
        if (data.supervisorId !== null) {
          await assertAssignableAcademicSupervisorInTx(tx, data.supervisorId);
        }

        const after = await tx.studentEnrollment.update({
          where: { id: before.id },
          data: {
            academicSupervisorId: data.supervisorId,
            version: { increment: 1 },
          },
        });

        await appendStaffRecordHistory(tx, actor, {
          recordType: 'STUDENT_ENROLLMENT',
          recordId: after.id,
          action: 'UPDATED',
          before: enrollmentView(before),
          after: enrollmentHistoryAfter(after, data.historicalIntent),
        });
        return enrollmentView(after);
      },
    );
  }

  async getEnrollmentHistory(
    id: number,
    query: EnrollmentHistoryQueryInput = {},
  ): Promise<PageResult<ChangeHistoryEntryView>> {
    const validId = validatePositiveInt4(id, 'id');
    const pagination = normalizePagination(query);
    const includeArchivedStudent =
      validateOptionalBooleanField(
        query.includeArchivedStudent,
        'includeArchivedStudent',
      ) ?? false;

    const enrollment = await this.prisma.studentEnrollment.findUnique({
      where: { id: validId },
      select: {
        id: true,
        student: { select: { archivedAt: true } },
      },
    });
    if (
      !enrollment ||
      (!includeArchivedStudent && enrollment.student.archivedAt !== null)
    ) {
      throw notFoundError('Enrollment not found');
    }

    return this.changeHistory.listRecordHistory(
      'STUDENT_ENROLLMENT',
      validId,
      pagination,
      () => Promise.resolve(true),
    );
  }

  private async mapActiveEnrollmentUniqueConflict<T>(
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (error: unknown) {
      if (isUniqueConstraintError(error)) {
        throw studentActiveEnrollmentExistsError();
      }
      throw error;
    }
  }

  private async runVersionedMutation<Payload, Result>(
    id: number,
    expectedVersion: number,
    payload: Payload,
    execute: (
      tx: Prisma.TransactionClient,
      before: StudentEnrollment,
      payload: NoInfer<Payload>,
    ) => Promise<Result>,
  ): Promise<Result> {
    return this.transactions.run(
      { id, expectedVersion, payload },
      async (tx, original) => {
        const target = await tx.studentEnrollment.findUnique({
          where: { id: original.id },
          select: { id: true, studentId: true },
        });
        if (!target) {
          throw notFoundError('Enrollment not found');
        }

        // Lock student FOR SHARE before locking enrollment FOR UPDATE to match QualificationsService lock order.
        await this.students.assertActiveStudentInTx(tx, target.studentId);

        const before = await lockEnrollment(tx, original.id);
        if (!before) {
          throw notFoundError('Enrollment not found');
        }
        if (before.version !== original.expectedVersion) {
          throw new ApiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.STALE_VERSION,
            'Enrollment record has changed; refresh and retry with the current version',
          );
        }
        return execute(tx, before, original.payload);
      },
    );
  }
}

function buildEnrollmentListQuery(
  query: EnrollmentFilterFields,
  studentId: number | undefined,
  includeArchivedStudents: boolean,
) {
  const pagination = normalizePagination(query);
  const status = validateOptionalEnrollmentStatusFilter(query.status);
  const enrollmentType = validateOptionalEnrollmentTypeFilter(
    query.enrollmentType,
  );
  const departmentId =
    query.departmentId !== undefined
      ? validatePositiveInt4(query.departmentId, 'departmentId')
      : undefined;
  const officialNumber = validateOptionalOfficialNumberFilter(
    query.officialNumber,
  );
  const { from, to } = validateOptionalDateRangeFilter(
    query.enrollmentDateFrom,
    query.enrollmentDateTo,
  );
  const orderBy = buildEnrollmentOrderBy(query.sortBy, query.sortOrder);

  const where: Prisma.StudentEnrollmentWhereInput = {
    ...(studentId !== undefined ? { studentId } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(enrollmentType !== undefined ? { enrollmentType } : {}),
    ...(departmentId !== undefined ? { departmentId } : {}),
    ...(officialNumber !== undefined
      ? { officialNumber: { contains: officialNumber, mode: 'insensitive' } }
      : {}),
    ...(from !== undefined || to !== undefined
      ? {
          enrollmentDate: {
            ...(from !== undefined ? { gte: from } : {}),
            ...(to !== undefined ? { lte: to } : {}),
          },
        }
      : {}),
    ...(!includeArchivedStudents ? { student: { archivedAt: null } } : {}),
  };

  return { pagination, where, orderBy };
}

async function lockEnrollment(
  tx: Prisma.TransactionClient,
  id: number,
): Promise<StudentEnrollment | null> {
  await tx.$queryRaw`SELECT id FROM student_enrollment WHERE id = ${id} FOR UPDATE`;
  return tx.studentEnrollment.findUnique({ where: { id } });
}

async function assertOperatingDepartmentInTx(
  tx: Prisma.TransactionClient,
  departmentId: number,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM department WHERE id = ${departmentId} FOR SHARE`;
  const department = await tx.department.findUnique({
    where: { id: departmentId },
    select: { id: true, facultyId: true },
  });
  if (!department) {
    throw notFoundError('Department not found');
  }
  if (department.facultyId !== FIXED_OFFICE.faculty.id) {
    throw enrollmentDepartmentNotInOperatingFacultyError();
  }
}

async function assertAssignableAcademicSupervisorInTx(
  tx: Prisma.TransactionClient,
  supervisorId: number,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM supervisor WHERE id = ${supervisorId} FOR SHARE`;
  const supervisor = await tx.supervisor.findUnique({
    where: { id: supervisorId },
    select: {
      id: true,
      affiliation: true,
      deactivatedAt: true,
    },
  });
  if (!supervisor) {
    throw notFoundError('Supervisor not found');
  }
  if (supervisor.affiliation !== SupervisorAffiliation.INTERNAL) {
    throw academicSupervisorNotInternalError();
  }
  // Historical corrections must still satisfy appointment eligibility rules,
  // so deactivated supervisors cannot be newly appointed even historically.
  if (supervisor.deactivatedAt !== null) {
    throw supervisorDeactivatedError();
  }
}

async function assertEligibleQualifyingQualificationInTx(
  tx: Prisma.TransactionClient,
  qualificationId: number,
  studentId: number,
  enrollmentType: EnrollmentType,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM student_qualification WHERE id = ${qualificationId} FOR SHARE`;
  const qualification = await tx.studentQualification.findUnique({
    where: { id: qualificationId },
    select: {
      id: true,
      studentId: true,
      degreeLevel: true,
      equivalencyStatus: true,
      archivedAt: true,
    },
  });
  if (!qualification) {
    throw notFoundError('Qualifying qualification not found');
  }
  if (qualification.studentId !== studentId) {
    throw enrollmentQualificationStudentMismatchError();
  }
  if (qualification.archivedAt !== null) {
    throw qualificationArchivedError(
      'Archived qualification cannot be used as an enrollment qualifying qualification until restored',
    );
  }
  if (
    qualification.degreeLevel !== requiredQualifyingDegreeLevel(enrollmentType)
  ) {
    throw enrollmentQualificationIneligibleLevelError(
      enrollmentType,
      qualification.degreeLevel,
    );
  }
  if (!isEligibleQualifyingEquivalency(qualification.equivalencyStatus)) {
    throw enrollmentQualificationEquivalencyIneligibleError();
  }
}

async function assertNoOtherActiveEnrollmentInTx(
  tx: Prisma.TransactionClient,
  studentId: number,
  excludeEnrollmentId?: number,
): Promise<void> {
  const existing = await tx.studentEnrollment.findFirst({
    where: {
      studentId,
      status: EnrollmentStatus.ACTIVE,
      ...(excludeEnrollmentId !== undefined
        ? { id: { not: excludeEnrollmentId } }
        : {}),
    },
    select: { id: true },
  });
  if (existing) {
    throw studentActiveEnrollmentExistsError();
  }
}
