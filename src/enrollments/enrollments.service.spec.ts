import { ChangeHistoryService } from '../change-history/change-history.service';
import { ERROR_CODES } from '../common/errors/error-codes';
import {
  AcademicRank,
  DegreeLevel,
  EnrollmentStatus,
  EnrollmentType,
  EquivalencyStatus,
  ExternalApprovalStatus,
  Prisma,
  SupervisorAffiliation,
  type Department,
  type HistoryAction,
  type HistoryActorKind,
  type HistoryRecordType,
  type Student,
  type StudentEnrollment,
  type StudentQualification,
  type Supervisor,
} from '../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { StudentArchiveGuardRegistry } from '../students/student-archive-guard';
import { StudentsService } from '../students/students.service';
import { EnrollmentsService } from './enrollments.service';

interface HistoryRow {
  id: number;
  recordType: HistoryRecordType;
  recordId: number | null;
  action: HistoryAction;
  actorKind: HistoryActorKind;
  staffUserId: number | null;
  operatorAttribution: string | null;
  occurredAt: Date;
  before: unknown;
  after: unknown;
}

function adapterError(code: string) {
  return Object.assign(new Error(`Adapter error ${code}`), {
    cause: { originalCode: code },
  });
}

function createFakeEnrollmentsPrisma() {
  const baseNow = new Date('2026-11-28T10:00:00.000Z');
  let tick = 0;
  const nextTimestamp = () => new Date(baseNow.getTime() + ++tick * 1000);

  let state = {
    departments: [
      {
        id: 1,
        facultyId: 1,
        name: 'Computer Science',
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 2,
        facultyId: 1,
        name: 'Information Systems',
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 9,
        facultyId: 2,
        name: 'External Engineering Dept',
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
    ] as Department[],
    students: [
      {
        id: 1,
        fullName: 'Active Student',
        nationalId: '29901011234567',
        phone: null,
        birthDate: null,
        address: null,
        militaryStatus: null,
        selectedPhotoDocumentId: null,
        archivedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 2,
        fullName: 'Other Student',
        nationalId: '29901011234568',
        phone: null,
        birthDate: null,
        address: null,
        militaryStatus: null,
        selectedPhotoDocumentId: null,
        archivedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 3,
        fullName: 'Archived Student',
        nationalId: '29901011234569',
        phone: null,
        birthDate: null,
        address: null,
        militaryStatus: null,
        selectedPhotoDocumentId: null,
        archivedAt: baseNow,
        version: 2,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
    ] as Student[],
    qualifications: [
      {
        id: 10,
        studentId: 1,
        degreeLevel: DegreeLevel.BACHELOR,
        qualificationName: 'B.Sc. CS',
        institutionId: 1,
        facultyId: 1,
        departmentId: 1,
        graduationYear: 2023,
        overallGrade: 'Very Good',
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
        equivalencyDecisionNumber: null,
        equivalencyDecisionDate: null,
        archivedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 11,
        studentId: 1,
        degreeLevel: DegreeLevel.MASTER,
        qualificationName: 'M.Sc. CS',
        institutionId: 1,
        facultyId: 1,
        departmentId: 1,
        graduationYear: 2025,
        overallGrade: 'Excellent',
        equivalencyStatus: EquivalencyStatus.APPROVED,
        equivalencyDecisionNumber: 'EQ-2025/12',
        equivalencyDecisionDate: new Date('2025-06-01T00:00:00.000Z'),
        archivedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 12,
        studentId: 1,
        degreeLevel: DegreeLevel.BACHELOR,
        qualificationName: 'Archived B.Sc.',
        institutionId: 1,
        facultyId: 1,
        departmentId: 1,
        graduationYear: 2022,
        overallGrade: null,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
        equivalencyDecisionNumber: null,
        equivalencyDecisionDate: null,
        archivedAt: baseNow,
        version: 2,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 13,
        studentId: 1,
        degreeLevel: DegreeLevel.BACHELOR,
        qualificationName: 'Pending Equiv B.Sc.',
        institutionId: 2,
        facultyId: 2,
        departmentId: 9,
        graduationYear: 2024,
        overallGrade: null,
        equivalencyStatus: EquivalencyStatus.PENDING,
        equivalencyDecisionNumber: null,
        equivalencyDecisionDate: null,
        archivedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 20,
        studentId: 2,
        degreeLevel: DegreeLevel.BACHELOR,
        qualificationName: 'Other Student B.Sc.',
        institutionId: 1,
        facultyId: 1,
        departmentId: 1,
        graduationYear: 2023,
        overallGrade: null,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
        equivalencyDecisionNumber: null,
        equivalencyDecisionDate: null,
        archivedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
    ] as StudentQualification[],
    enrollments: [] as StudentEnrollment[],
    supervisors: [
      {
        id: 1,
        fullName: 'Dr. Internal Professor',
        academicRank: AcademicRank.PROFESSOR,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: 1,
        workplace: null,
        phone: null,
        email: null,
        nationalId: null,
        externalApprovalStatus: null,
        externalRejectionReason: null,
        deactivatedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 2,
        fullName: 'Dr. Internal Associate Lecturer',
        academicRank: AcademicRank.ASSOCIATE_LECTURER,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: 2,
        workplace: null,
        phone: null,
        email: null,
        nationalId: null,
        externalApprovalStatus: null,
        externalRejectionReason: null,
        deactivatedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 3,
        fullName: 'Dr. External Approved',
        academicRank: AcademicRank.PROFESSOR,
        affiliation: SupervisorAffiliation.EXTERNAL,
        departmentId: null,
        workplace: 'Cairo University',
        phone: null,
        email: null,
        nationalId: null,
        externalApprovalStatus: ExternalApprovalStatus.APPROVED,
        externalRejectionReason: null,
        deactivatedAt: null,
        version: 1,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
      {
        id: 4,
        fullName: 'Dr. Internal Deactivated',
        academicRank: AcademicRank.LECTURER,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: 1,
        workplace: null,
        phone: null,
        email: null,
        nationalId: null,
        externalApprovalStatus: null,
        externalRejectionReason: null,
        deactivatedAt: baseNow,
        version: 2,
        createdAt: baseNow,
        updatedAt: baseNow,
      },
    ] as Supervisor[],
    history: [] as HistoryRow[],
    nextEnrollmentId: 1,
    nextHistoryId: 1,
  };

  let queuedRetryErrors: Error[] = [];
  const staffUsers = new Map([
    [10, { id: 10, username: 'staff.one', fullName: 'Staff One' }],
  ]);

  const matchesEnrollmentWhere = (
    row: StudentEnrollment,
    where: Record<string, unknown> = {},
    working = state,
  ): boolean => {
    if ('id' in where) {
      if (typeof where.id === 'number' && row.id !== where.id) {
        return false;
      }
      if (
        typeof where.id === 'object' &&
        where.id !== null &&
        'not' in where.id &&
        row.id === (where.id as { not: number }).not
      ) {
        return false;
      }
    }
    if ('studentId' in where && row.studentId !== where.studentId) {
      return false;
    }
    if ('status' in where && row.status !== where.status) {
      return false;
    }
    if (
      'enrollmentType' in where &&
      row.enrollmentType !== where.enrollmentType
    ) {
      return false;
    }
    if ('departmentId' in where && row.departmentId !== where.departmentId) {
      return false;
    }
    if ('officialNumber' in where && typeof where.officialNumber === 'object') {
      const needle = (
        where.officialNumber as { contains: string }
      ).contains.toLowerCase();
      if (!row.officialNumber.toLowerCase().includes(needle)) {
        return false;
      }
    }
    if ('enrollmentDate' in where && typeof where.enrollmentDate === 'object') {
      const range = where.enrollmentDate as { gte?: Date; lte?: Date };
      if (range.gte && row.enrollmentDate < range.gte) return false;
      if (range.lte && row.enrollmentDate > range.lte) return false;
    }
    if ('student' in where && typeof where.student === 'object') {
      const studentFilter = where.student as { archivedAt: null };
      const owner = working.students.find((s) => s.id === row.studentId);
      if (!owner) return false;
      if (studentFilter.archivedAt === null && owner.archivedAt !== null) {
        return false;
      }
    }
    return true;
  };

  const makeClient = (getWorking: () => typeof state) => ({
    $queryRaw: () => Promise.resolve([]),
    thesis: { findMany: () => Promise.resolve([]) },
    department: {
      findUnique: ({ where }: { where: { id: number } }) =>
        Promise.resolve(
          getWorking().departments.find((row) => row.id === where.id) ?? null,
        ),
    },
    student: {
      findUnique: ({ where }: { where: { id: number } }) =>
        Promise.resolve(
          getWorking().students.find((row) => row.id === where.id) ?? null,
        ),
    },
    studentQualification: {
      findUnique: ({ where }: { where: { id: number } }) =>
        Promise.resolve(
          getWorking().qualifications.find((row) => row.id === where.id) ??
            null,
        ),
    },
    supervisor: {
      findUnique: ({ where }: { where: { id: number } }) =>
        Promise.resolve(
          getWorking().supervisors.find((row) => row.id === where.id) ?? null,
        ),
    },
    studentEnrollment: {
      count: ({ where = {} }: { where?: Record<string, unknown> }) => {
        const w = getWorking();
        return Promise.resolve(
          w.enrollments.filter((row) => matchesEnrollmentWhere(row, where, w))
            .length,
        );
      },
      findMany: ({
        where = {},
        skip = 0,
        take = 20,
      }: {
        where?: Record<string, unknown>;
        skip?: number;
        take?: number;
      }) => {
        const w = getWorking();
        const filtered = w.enrollments
          .filter((row) => matchesEnrollmentWhere(row, where, w))
          .slice(skip, skip + take);
        return Promise.resolve(filtered);
      },
      findFirst: ({ where = {} }: { where?: Record<string, unknown> }) => {
        const w = getWorking();
        return Promise.resolve(
          w.enrollments.find((row) => matchesEnrollmentWhere(row, where, w)) ??
            null,
        );
      },
      findUnique: ({
        where,
        include,
        select,
      }: {
        where: { id: number };
        include?: { student?: unknown };
        select?: { student?: unknown };
      }) => {
        const w = getWorking();
        const row = w.enrollments.find((item) => item.id === where.id) ?? null;
        if (!row) return Promise.resolve(null);
        if (include?.student || select?.student) {
          const student = w.students.find((s) => s.id === row.studentId)!;
          return Promise.resolve({
            ...row,
            student: { archivedAt: student.archivedAt },
          });
        }
        return Promise.resolve(row);
      },
      create: ({
        data,
      }: {
        data: Omit<
          StudentEnrollment,
          'id' | 'version' | 'createdAt' | 'updatedAt'
        >;
      }) => {
        const w = getWorking();
        if (
          data.status === EnrollmentStatus.ACTIVE &&
          w.enrollments.some(
            (e) =>
              e.studentId === data.studentId &&
              e.status === EnrollmentStatus.ACTIVE,
          )
        ) {
          return Promise.reject(adapterError('23505'));
        }
        const now = nextTimestamp();
        const created: StudentEnrollment = {
          id: w.nextEnrollmentId++,
          studentId: data.studentId,
          enrollmentType: data.enrollmentType,
          departmentId: data.departmentId,
          qualifyingQualificationId: data.qualifyingQualificationId,
          officialNumber: data.officialNumber,
          enrollmentDate: data.enrollmentDate,
          status: data.status,
          completionDate: data.completionDate,
          cancellationDate: data.cancellationDate,
          cancellationReason: data.cancellationReason,
          academicSupervisorId: data.academicSupervisorId,
          version: 1,
          createdAt: now,
          updatedAt: now,
        };
        w.enrollments.push(created);
        return Promise.resolve(created);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: number };
        data: Record<string, unknown>;
      }) => {
        const w = getWorking();
        const index = w.enrollments.findIndex((item) => item.id === where.id);
        if (index === -1) {
          throw new Error('Missing enrollment row');
        }
        const current = w.enrollments[index];
        const nextStatus =
          (data.status as EnrollmentStatus | undefined) ?? current.status;
        if (
          nextStatus === EnrollmentStatus.ACTIVE &&
          w.enrollments.some(
            (e) =>
              e.id !== current.id &&
              e.studentId === current.studentId &&
              e.status === EnrollmentStatus.ACTIVE,
          )
        ) {
          return Promise.reject(adapterError('23505'));
        }
        const updated: StudentEnrollment = {
          ...current,
          enrollmentType:
            (data.enrollmentType as EnrollmentType | undefined) ??
            current.enrollmentType,
          departmentId:
            (data.departmentId as number | undefined) ?? current.departmentId,
          qualifyingQualificationId:
            (data.qualifyingQualificationId as number | undefined) ??
            current.qualifyingQualificationId,
          officialNumber:
            (data.officialNumber as string | undefined) ??
            current.officialNumber,
          enrollmentDate:
            (data.enrollmentDate as Date | undefined) ?? current.enrollmentDate,
          status: nextStatus,
          completionDate:
            'completionDate' in data
              ? (data.completionDate as Date | null)
              : current.completionDate,
          cancellationDate:
            'cancellationDate' in data
              ? (data.cancellationDate as Date | null)
              : current.cancellationDate,
          cancellationReason:
            'cancellationReason' in data
              ? (data.cancellationReason as string | null)
              : current.cancellationReason,
          academicSupervisorId:
            'academicSupervisorId' in data
              ? (data.academicSupervisorId as number | null)
              : current.academicSupervisorId,
          version: current.version + 1,
          updatedAt: nextTimestamp(),
        };
        w.enrollments[index] = updated;
        return Promise.resolve(updated);
      },
    },
    changeHistory: {
      create: ({
        data,
      }: {
        data: {
          recordType: HistoryRecordType;
          recordId: number | null;
          action: HistoryAction;
          actorKind: HistoryActorKind;
          staffUserId?: number;
          operatorAttribution?: string;
          before: unknown;
          after: unknown;
        };
      }) => {
        const w = getWorking();
        const created: HistoryRow = {
          id: w.nextHistoryId++,
          recordType: data.recordType,
          recordId: data.recordId,
          action: data.action,
          actorKind: data.actorKind,
          staffUserId: data.staffUserId ?? null,
          operatorAttribution: data.operatorAttribution ?? null,
          occurredAt: nextTimestamp(),
          before: data.before === Prisma.DbNull ? null : data.before,
          after: data.after === Prisma.DbNull ? null : data.after,
        };
        w.history.push(created);
        return Promise.resolve(created);
      },
      count: ({
        where,
      }: {
        where: { recordType: HistoryRecordType; recordId: number };
      }) =>
        Promise.resolve(
          getWorking().history.filter(
            (row) =>
              row.recordType === where.recordType &&
              row.recordId === where.recordId,
          ).length,
        ),
      findMany: ({
        where,
        skip = 0,
        take = 20,
      }: {
        where: { recordType: HistoryRecordType; recordId: number };
        skip?: number;
        take?: number;
      }) => {
        const rows = getWorking()
          .history.filter(
            (row) =>
              row.recordType === where.recordType &&
              row.recordId === where.recordId,
          )
          .sort((a, b) => b.id - a.id)
          .slice(skip, skip + take)
          .map((row) => ({
            ...row,
            staffUser:
              row.staffUserId !== null
                ? (staffUsers.get(row.staffUserId) ?? null)
                : null,
          }));
        return Promise.resolve(rows);
      },
    },
  });

  const rootClient = makeClient(() => state);

  return {
    ...rootClient,
    $transaction: async <T>(
      arg:
        | ((tx: ReturnType<typeof makeClient>) => Promise<T>)
        | Array<Promise<unknown>>,
    ): Promise<T> => {
      if (Array.isArray(arg)) {
        return (await Promise.all(arg)) as unknown as T;
      }
      const working = structuredClone(state);
      const txClient = makeClient(() => working);
      const result = await arg(txClient);
      const retryError = queuedRetryErrors.shift();
      if (retryError) {
        throw retryError;
      }
      state = working;
      return result;
    },
    queueRetryErrors: (...errors: Error[]) => {
      queuedRetryErrors = [...errors];
    },
    setAcademicSupervisorId: (enrollmentId: number, supervisorId: number) => {
      const row = state.enrollments.find((e) => e.id === enrollmentId);
      if (row) {
        row.academicSupervisorId = supervisorId;
      }
    },
    getState: () => state,
  };
}

describe('EnrollmentsService', () => {
  const actor = { staffUserId: 10 };
  const fixedNow = new Date('2026-11-28T12:00:00.000Z');

  function buildService() {
    const fakePrisma = createFakeEnrollmentsPrisma();
    const changeHistory = new ChangeHistoryService(
      fakePrisma as unknown as PrismaService,
    );
    const students = new StudentsService(
      fakePrisma as unknown as PrismaService,
      changeHistory,
      new StudentArchiveGuardRegistry(),
      { now: () => fixedNow },
    );
    const service = new EnrollmentsService(
      fakePrisma as unknown as PrismaService,
      changeHistory,
      students,
      { now: () => fixedNow },
    );
    return { fakePrisma, service };
  }

  it('creates an ACTIVE enrollment, preserves leading zeros, and enforces qualification, student, and department rules', async () => {
    const { fakePrisma, service } = buildService();

    const created = await service.createEnrollment(actor, 1, {
      enrollmentType: EnrollmentType.MASTER,
      departmentId: 1,
      qualifyingQualificationId: 10,
      officialNumber: '  00123/2026  ',
      enrollmentDate: '2026-10-01',
    });

    expect(created).toMatchObject({
      studentId: 1,
      enrollmentType: EnrollmentType.MASTER,
      departmentId: 1,
      qualifyingQualificationId: 10,
      officialNumber: '00123/2026',
      enrollmentDate: '2026-10-01',
      status: EnrollmentStatus.ACTIVE,
      completionDate: null,
      cancellationDate: null,
      cancellationReason: null,
      academicSupervisorId: null,
      version: 1,
    });

    // Second ACTIVE enrollment fails
    await expect(
      service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.PHD,
        departmentId: 1,
        qualifyingQualificationId: 11,
        officialNumber: '00124/2026',
        enrollmentDate: '2026-10-15',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.STUDENT_ACTIVE_ENROLLMENT_EXISTS,
    });

    // Archived student blocked
    await expect(
      service.createEnrollment(actor, 3, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: 1,
        qualifyingQualificationId: 10,
        officialNumber: '00125/2026',
        enrollmentDate: '2026-10-15',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.STUDENT_ARCHIVED,
    });

    // External department blocked
    await expect(
      service.createEnrollment(actor, 2, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: 9,
        qualifyingQualificationId: 20,
        officialNumber: '00126/2026',
        enrollmentDate: '2026-10-15',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ENROLLMENT_DEPARTMENT_NOT_IN_OPERATING_FACULTY,
    });

    // Cross-student qualification blocked
    await expect(
      service.createEnrollment(actor, 2, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: 1,
        qualifyingQualificationId: 10,
        officialNumber: '00127/2026',
        enrollmentDate: '2026-10-15',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ENROLLMENT_QUALIFICATION_STUDENT_MISMATCH,
    });

    // Archived qualification blocked
    await expect(
      service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: 1,
        qualifyingQualificationId: 12,
        officialNumber: '00128/2026',
        enrollmentDate: '2026-10-15',
        status: EnrollmentStatus.COMPLETED,
        historicalIntent: true,
        completionDate: '2026-11-01',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.QUALIFICATION_ARCHIVED,
    });

    // Ineligible degree level (BACHELOR for PHD) blocked
    await expect(
      service.createEnrollment(actor, 2, {
        enrollmentType: EnrollmentType.PHD,
        departmentId: 1,
        qualifyingQualificationId: 20,
        officialNumber: '00129/2026',
        enrollmentDate: '2026-10-15',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ENROLLMENT_QUALIFICATION_INELIGIBLE_LEVEL,
    });

    // Ineligible equivalency (PENDING) blocked
    await expect(
      service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: 1,
        qualifyingQualificationId: 13,
        officialNumber: '00130/2026',
        enrollmentDate: '2026-10-15',
        status: EnrollmentStatus.CANCELLED,
        historicalIntent: true,
        cancellationDate: '2026-11-01',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ENROLLMENT_QUALIFICATION_EQUIVALENCY_INELIGIBLE,
    });

    expect(fakePrisma.getState().history).toHaveLength(1);
    expect(fakePrisma.getState().history[0]).toMatchObject({
      recordType: 'STUDENT_ENROLLMENT',
      action: 'CREATED',
    });
  });

  it('supports historical COMPLETED/CANCELLED creation, status transitions, clearing obsolete fields, and history recording', async () => {
    const { fakePrisma, service } = buildService();

    // Direct historical entry with duplicate officialNumber
    const historical = await service.createEnrollment(actor, 1, {
      enrollmentType: EnrollmentType.PROFESSIONAL,
      departmentId: 1,
      qualifyingQualificationId: 10,
      officialNumber: '00123/2026',
      enrollmentDate: '2025-09-01',
      status: EnrollmentStatus.COMPLETED,
      historicalIntent: true,
      completionDate: '2026-06-30',
    });
    expect(historical.status).toBe(EnrollmentStatus.COMPLETED);
    expect(fakePrisma.getState().history[0].after).toMatchObject({
      historicalIntent: true,
      completionDate: '2026-06-30',
    });

    // Status unchanged fails
    await expect(
      service.changeEnrollmentStatus(actor, historical.id, {
        expectedVersion: historical.version,
        status: EnrollmentStatus.COMPLETED,
        completionDate: '2026-06-30',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ENROLLMENT_STATUS_UNCHANGED,
    });

    // Correct status to CANCELLED clears completionDate on current row while history preserves it
    const cancelled = await service.changeEnrollmentStatus(
      actor,
      historical.id,
      {
        expectedVersion: historical.version,
        status: EnrollmentStatus.CANCELLED,
        cancellationDate: '2026-07-15',
        cancellationReason: 'Wrong completion entry',
        historicalIntent: true,
      },
    );
    expect(cancelled).toMatchObject({
      status: EnrollmentStatus.CANCELLED,
      completionDate: null,
      cancellationDate: '2026-07-15',
      cancellationReason: 'Wrong completion entry',
      version: 2,
    });

    // Returning to ACTIVE checks eligibility and clears cancellation fields
    const reactivated = await service.changeEnrollmentStatus(
      actor,
      cancelled.id,
      {
        expectedVersion: cancelled.version,
        status: EnrollmentStatus.ACTIVE,
      },
    );
    expect(reactivated).toMatchObject({
      status: EnrollmentStatus.ACTIVE,
      completionDate: null,
      cancellationDate: null,
      cancellationReason: null,
      version: 3,
    });

    const historyPage = await service.getEnrollmentHistory(historical.id);
    expect(historyPage.items).toHaveLength(3);
    expect(historyPage.items[0].action).toBe('STATUS_CHANGED');
    expect(historyPage.items[0].before).toMatchObject({
      status: 'CANCELLED',
      cancellationDate: '2026-07-15',
      cancellationReason: 'Wrong completion entry',
    });
    expect(historyPage.items[0].after).toMatchObject({
      status: 'ACTIVE',
      cancellationDate: null,
      cancellationReason: null,
    });
  });

  it('rejects empty patches, stale versions, and type changes away from PROFESSIONAL when academicSupervisorId is set', async () => {
    const { fakePrisma, service } = buildService();
    const enrollment = await service.createEnrollment(actor, 1, {
      enrollmentType: EnrollmentType.PROFESSIONAL,
      departmentId: 1,
      qualifyingQualificationId: 10,
      officialNumber: '007',
      enrollmentDate: '2026-09-01',
    });

    await expect(
      service.updateEnrollment(actor, enrollment.id, {
        expectedVersion: enrollment.version,
        historicalIntent: true,
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
    });

    await expect(
      service.updateEnrollment(actor, enrollment.id, {
        expectedVersion: 99,
        officialNumber: '008',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.STALE_VERSION,
    });

    fakePrisma.setAcademicSupervisorId(enrollment.id, 77);
    await expect(
      service.updateEnrollment(actor, enrollment.id, {
        expectedVersion: enrollment.version,
        enrollmentType: EnrollmentType.MASTER,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.ENROLLMENT_ACADEMIC_SUPERVISOR_TYPE_CONFLICT,
    });
  });

  it('retries up to 3 attempts on serialization conflicts and preserves expectedVersion', async () => {
    const { fakePrisma, service } = buildService();
    const enrollment = await service.createEnrollment(actor, 1, {
      enrollmentType: EnrollmentType.MASTER,
      departmentId: 1,
      qualifyingQualificationId: 10,
      officialNumber: '001',
      enrollmentDate: '2026-09-01',
    });

    // Two failures then succeed on 3rd attempt
    fakePrisma.queueRetryErrors(adapterError('40001'), adapterError('40P01'));
    const updated = await service.updateEnrollment(actor, enrollment.id, {
      expectedVersion: 1,
      officialNumber: '002',
    });
    expect(updated.officialNumber).toBe('002');
    expect(updated.version).toBe(2);

    // Three failures exhaust retries -> 409 RETRYABLE_CONFLICT
    fakePrisma.queueRetryErrors(
      adapterError('40001'),
      adapterError('40001'),
      adapterError('40001'),
    );
    await expect(
      service.updateEnrollment(actor, enrollment.id, {
        expectedVersion: 2,
        officialNumber: '003',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.RETRYABLE_CONFLICT,
    });
    expect((await service.getEnrollment(enrollment.id)).version).toBe(2);
  });

  it('hides archived students enrollments by default unless includeArchivedStudent/Students is true', async () => {
    const { fakePrisma, service } = buildService();
    const created = await service.createEnrollment(actor, 1, {
      enrollmentType: EnrollmentType.MASTER,
      departmentId: 1,
      qualifyingQualificationId: 10,
      officialNumber: '0099',
      enrollmentDate: '2026-09-01',
    });

    // Archive student 1 directly in fake state
    fakePrisma.getState().students[0].archivedAt = new Date();

    await expect(service.getEnrollment(created.id)).rejects.toMatchObject({
      status: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
    await expect(
      service.getEnrollment(created.id, { includeArchivedStudent: true }),
    ).resolves.toMatchObject({ id: created.id });

    await expect(service.listStudentEnrollments(1)).rejects.toMatchObject({
      status: 404,
    });
    const studentPage = await service.listStudentEnrollments(1, {
      includeArchivedStudent: true,
    });
    expect(studentPage.items).toHaveLength(1);

    expect((await service.listEnrollments()).items).toHaveLength(0);
    expect(
      (await service.listEnrollments({ includeArchivedStudents: true })).items,
    ).toHaveLength(1);
  });

  describe('changeAcademicSupervisor', () => {
    it('assigns, replaces, and clears an internal active supervisor of any rank on an ACTIVE PROFESSIONAL enrollment', async () => {
      const { service } = buildService();
      const enrollment = await service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: 1,
        qualifyingQualificationId: 10,
        officialNumber: 'PROF-01',
        enrollmentDate: '2026-09-01',
      });
      expect(enrollment.academicSupervisorId).toBeNull();

      const assigned = await service.changeAcademicSupervisor(
        actor,
        enrollment.id,
        {
          expectedVersion: enrollment.version,
          supervisorId: 1,
        },
      );
      expect(assigned.academicSupervisorId).toBe(1);
      expect(assigned.version).toBe(2);

      // Replace with an ASSOCIATE_LECTURER internal supervisor
      const replaced = await service.changeAcademicSupervisor(
        actor,
        enrollment.id,
        {
          expectedVersion: assigned.version,
          supervisorId: 2,
        },
      );
      expect(replaced.academicSupervisorId).toBe(2);
      expect(replaced.version).toBe(3);

      // Clear assignment
      const cleared = await service.changeAcademicSupervisor(
        actor,
        enrollment.id,
        {
          expectedVersion: replaced.version,
          supervisorId: null,
        },
      );
      expect(cleared.academicSupervisorId).toBeNull();
      expect(cleared.version).toBe(4);

      const history = await service.getEnrollmentHistory(enrollment.id);
      expect(history.items).toHaveLength(4);
      expect(history.items[0]).toMatchObject({
        action: 'UPDATED',
        before: { academicSupervisorId: 2 },
        after: { academicSupervisorId: null },
      });
    });

    it('rejects non-PROFESSIONAL enrollments, external/deactivated/missing supervisors, unchanged supervisorId, and invalid input', async () => {
      const { service } = buildService();
      const master = await service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: 1,
        qualifyingQualificationId: 10,
        officialNumber: 'MSC-01',
        enrollmentDate: '2026-09-01',
      });

      await expect(
        service.changeAcademicSupervisor(actor, master.id, {
          expectedVersion: master.version,
          supervisorId: 1,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.ENROLLMENT_ACADEMIC_SUPERVISOR_TYPE_CONFLICT,
      });

      const prof = await service.createEnrollment(actor, 2, {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: 1,
        qualifyingQualificationId: 20,
        officialNumber: 'PROF-02',
        enrollmentDate: '2026-09-01',
      });

      await expect(
        service.changeAcademicSupervisor(actor, prof.id, {
          expectedVersion: prof.version,
          supervisorId: undefined as unknown as number | null,
        }),
      ).rejects.toMatchObject({
        status: 400,
        code: ERROR_CODES.VALIDATION_ERROR,
      });

      await expect(
        service.changeAcademicSupervisor(actor, prof.id, {
          expectedVersion: prof.version,
          supervisorId: null,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.ACADEMIC_SUPERVISOR_UNCHANGED,
      });

      await expect(
        service.changeAcademicSupervisor(actor, prof.id, {
          expectedVersion: prof.version,
          supervisorId: 3, // External
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.ACADEMIC_SUPERVISOR_NOT_INTERNAL,
      });

      await expect(
        service.changeAcademicSupervisor(actor, prof.id, {
          expectedVersion: prof.version,
          supervisorId: 4, // Deactivated
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.SUPERVISOR_DEACTIVATED,
      });

      await expect(
        service.changeAcademicSupervisor(actor, prof.id, {
          expectedVersion: prof.version,
          supervisorId: 9999,
        }),
      ).rejects.toMatchObject({
        status: 404,
        code: ERROR_CODES.NOT_FOUND,
      });

      const assigned = await service.changeAcademicSupervisor(actor, prof.id, {
        expectedVersion: prof.version,
        supervisorId: 1,
      });
      await expect(
        service.changeAcademicSupervisor(actor, prof.id, {
          expectedVersion: assigned.version,
          supervisorId: 1,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.ACADEMIC_SUPERVISOR_UNCHANGED,
      });
    });

    it('requires historicalIntent=true for ended enrollments and still enforces eligibility rules', async () => {
      const { service } = buildService();
      const ended = await service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: 1,
        qualifyingQualificationId: 10,
        officialNumber: 'PROF-ENDED',
        enrollmentDate: '2026-09-01',
        status: EnrollmentStatus.COMPLETED,
        completionDate: '2026-11-01',
        historicalIntent: true,
      });

      await expect(
        service.changeAcademicSupervisor(actor, ended.id, {
          expectedVersion: ended.version,
          supervisorId: 1,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.ENROLLMENT_ENDED,
      });

      // Historical correction still rejects deactivated supervisors
      await expect(
        service.changeAcademicSupervisor(actor, ended.id, {
          expectedVersion: ended.version,
          supervisorId: 4,
          historicalIntent: true,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.SUPERVISOR_DEACTIVATED,
      });

      const assigned = await service.changeAcademicSupervisor(actor, ended.id, {
        expectedVersion: ended.version,
        supervisorId: 1,
        historicalIntent: true,
      });
      expect(assigned.academicSupervisorId).toBe(1);

      // Clearing an ended enrollment without historicalIntent is also rejected
      await expect(
        service.changeAcademicSupervisor(actor, ended.id, {
          expectedVersion: assigned.version,
          supervisorId: null,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.ENROLLMENT_ENDED,
      });

      const cleared = await service.changeAcademicSupervisor(actor, ended.id, {
        expectedVersion: assigned.version,
        supervisorId: null,
        historicalIntent: true,
      });
      expect(cleared.academicSupervisorId).toBeNull();

      const history = await service.getEnrollmentHistory(ended.id);
      expect(history.items[0].after).toMatchObject({
        academicSupervisorId: null,
        historicalIntent: true,
      });
    });

    it('enforces stale version and blocks archived students until restored', async () => {
      const { fakePrisma, service } = buildService();
      const enrollment = await service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: 1,
        qualifyingQualificationId: 10,
        officialNumber: 'PROF-ARCH',
        enrollmentDate: '2026-09-01',
      });

      await expect(
        service.changeAcademicSupervisor(actor, enrollment.id, {
          expectedVersion: 99,
          supervisorId: 1,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.STALE_VERSION,
      });

      fakePrisma.getState().students[0].archivedAt = fixedNow;
      await expect(
        service.changeAcademicSupervisor(actor, enrollment.id, {
          expectedVersion: enrollment.version,
          supervisorId: 1,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.STUDENT_ARCHIVED,
      });
    });

    it('preserves an existing assignment after supervisor deactivation, allows clearing it, and blocks re-adding it', async () => {
      const { fakePrisma, service } = buildService();
      const enrollment = await service.createEnrollment(actor, 1, {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: 1,
        qualifyingQualificationId: 10,
        officialNumber: 'PROF-SURV',
        enrollmentDate: '2026-09-01',
      });

      const assigned = await service.changeAcademicSupervisor(
        actor,
        enrollment.id,
        {
          expectedVersion: enrollment.version,
          supervisorId: 1,
        },
      );

      // Deactivate supervisor 1 directly in fake state
      fakePrisma.getState().supervisors[0].deactivatedAt = fixedNow;

      // Normal enrollment update and status transition succeed and preserve assignment
      const patched = await service.updateEnrollment(actor, enrollment.id, {
        expectedVersion: assigned.version,
        officialNumber: 'PROF-SURV-2',
      });
      expect(patched.academicSupervisorId).toBe(1);

      const completed = await service.changeEnrollmentStatus(
        actor,
        enrollment.id,
        {
          expectedVersion: patched.version,
          status: EnrollmentStatus.COMPLETED,
          completionDate: '2026-11-10',
        },
      );
      expect(completed.academicSupervisorId).toBe(1);

      const reactivated = await service.changeEnrollmentStatus(
        actor,
        enrollment.id,
        {
          expectedVersion: completed.version,
          status: EnrollmentStatus.ACTIVE,
        },
      );
      expect(reactivated.academicSupervisorId).toBe(1);

      // Clearing a deactivated supervisor succeeds
      const cleared = await service.changeAcademicSupervisor(
        actor,
        enrollment.id,
        {
          expectedVersion: reactivated.version,
          supervisorId: null,
        },
      );
      expect(cleared.academicSupervisorId).toBeNull();

      // Re-adding the same deactivated supervisor is a new appointment and is rejected
      await expect(
        service.changeAcademicSupervisor(actor, enrollment.id, {
          expectedVersion: cleared.version,
          supervisorId: 1,
        }),
      ).rejects.toMatchObject({
        status: 409,
        code: ERROR_CODES.SUPERVISOR_DEACTIVATED,
      });
    });
  });
});
