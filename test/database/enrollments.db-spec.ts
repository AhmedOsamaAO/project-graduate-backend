import { PrismaPg } from '@prisma/adapter-pg';
import { ChangeHistoryService } from '../../src/change-history/change-history.service';
import { ApiError } from '../../src/common/errors/api-error';
import { ERROR_CODES } from '../../src/common/errors/error-codes';
import { createEnrollmentAcademicSupervisorCorrectionGuard } from '../../src/enrollments/enrollment-academic-supervisor-correction-guard';
import { createEnrollmentQualificationMutationGuard } from '../../src/enrollments/enrollment-qualification-mutation-guard';
import { EnrollmentsService } from '../../src/enrollments/enrollments.service';
import {
  AcademicRank,
  DegreeLevel,
  EnrollmentStatus,
  EnrollmentType,
  EquivalencyStatus,
  InstitutionType,
  PrismaClient,
  SupervisorAffiliation,
} from '../../src/generated/prisma/client';
import { PrismaService } from '../../src/prisma/prisma.service';
import { FIXED_OFFICE } from '../../src/reference-data/fixed-office';
import { ReferenceDataService } from '../../src/reference-data/reference-data.service';
import { StaffAccounts } from '../../src/staff-access/staff-accounts';
import { QualificationMutationGuardRegistry } from '../../src/students/qualification-mutation-guard';
import { QualificationsService } from '../../src/students/qualifications.service';
import { StudentArchiveGuardRegistry } from '../../src/students/student-archive-guard';
import { StudentsService } from '../../src/students/students.service';
import { SupervisorCorrectionGuardRegistry } from '../../src/supervisors/supervisor-correction-guard';
import { SupervisorsService } from '../../src/supervisors/supervisors.service';
import {
  createTestDatabase,
  withAdminClient,
  type TestDatabase,
} from '../support/test-database';

describe('enrollments and qualifying qualification protection (db)', () => {
  let database: TestDatabase;
  let prisma: PrismaClient;
  let referenceData: ReferenceDataService;
  let studentsService: StudentsService;
  let qualificationsService: QualificationsService;
  let supervisorsService: SupervisorsService;
  let enrollmentsService: EnrollmentsService;
  let mutationGuards: QualificationMutationGuardRegistry;
  let supervisorCorrectionGuards: SupervisorCorrectionGuardRegistry;
  let unregisterGuard: (() => void) | undefined;
  let unregisterSupervisorGuard: (() => void) | undefined;
  let currentNow = new Date('2026-11-28T12:00:00.000Z');
  let staffUserId: number;
  let operatingDeptId: number;
  let externalFacultyId: number;
  let externalDeptId: number;

  beforeAll(async () => {
    database = await createTestDatabase();
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: database.runtimeUrl }),
    });
    const historyService = new ChangeHistoryService(
      prisma as unknown as PrismaService,
    );
    referenceData = new ReferenceDataService(
      prisma as unknown as PrismaService,
      historyService,
    );
    studentsService = new StudentsService(
      prisma as unknown as PrismaService,
      historyService,
      new StudentArchiveGuardRegistry(),
      { now: () => currentNow },
    );
    mutationGuards = new QualificationMutationGuardRegistry();
    unregisterGuard = mutationGuards.register(
      createEnrollmentQualificationMutationGuard(),
    );
    qualificationsService = new QualificationsService(
      prisma as unknown as PrismaService,
      historyService,
      studentsService,
      mutationGuards,
      { now: () => currentNow },
    );
    supervisorCorrectionGuards = new SupervisorCorrectionGuardRegistry();
    unregisterSupervisorGuard = supervisorCorrectionGuards.register(
      createEnrollmentAcademicSupervisorCorrectionGuard(),
    );
    supervisorsService = new SupervisorsService(
      prisma as unknown as PrismaService,
      historyService,
      supervisorCorrectionGuards,
      { now: () => currentNow },
    );
    enrollmentsService = new EnrollmentsService(
      prisma as unknown as PrismaService,
      historyService,
      studentsService,
      { now: () => currentNow },
    );

    const accounts = new StaffAccounts(prisma);
    const staff = await accounts.provision(
      { attribution: 'enrollments db test' },
      {
        username: 'enrollments.db.staff',
        fullName: 'Enrollments DB Staff',
        password: 'enrollments db valid password',
      },
    );
    staffUserId = staff.id;

    const csDept = await referenceData.createDepartment(
      { staffUserId },
      { facultyId: FIXED_OFFICE.faculty.id, name: 'CS Enrollments Dept' },
    );
    operatingDeptId = csDept.id;

    const extInst = await referenceData.createInstitution(
      { staffUserId },
      {
        name: 'External Enrollment University',
        institutionType: InstitutionType.PUBLIC_UNIVERSITY,
      },
    );
    const extFac = await referenceData.createFaculty(
      { staffUserId },
      { institutionId: extInst.id, name: 'External Engineering Faculty' },
    );
    externalFacultyId = extFac.id;
    const extDept = await referenceData.createDepartment(
      { staffUserId },
      { facultyId: extFac.id, name: 'External Dept' },
    );
    externalDeptId = extDept.id;
  });

  afterEach(() => {
    currentNow = new Date('2026-11-28T12:00:00.000Z');
  });

  afterAll(async () => {
    unregisterSupervisorGuard?.();
    unregisterGuard?.();
    await prisma?.$disconnect();
    await database?.drop();
  });

  it('enforces student_enrollment constraints, composite FK, partial unique index, triggers, and runtime privileges', async () => {
    const studentA = await studentsService.createStudent(
      { staffUserId },
      { fullName: 'Schema Student A', nationalId: '29901011234101' },
    );
    const studentB = await studentsService.createStudent(
      { staffUserId },
      { fullName: 'Schema Student B', nationalId: '29901011234102' },
    );
    const qualA = await qualificationsService.createQualification(
      { staffUserId },
      studentA.id,
      {
        degreeLevel: DegreeLevel.BACHELOR,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
      },
    );
    const qualB = await qualificationsService.createQualification(
      { staffUserId },
      studentB.id,
      {
        degreeLevel: DegreeLevel.BACHELOR,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
      },
    );
    const internalSup = await supervisorsService.createSupervisor(
      { staffUserId },
      {
        fullName: 'Prof. Schema Sup',
        academicRank: AcademicRank.PROFESSOR,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: operatingDeptId,
      },
    );

    await withAdminClient(database.url, async (admin) => {
      const { rows: columns } = await admin.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'student_enrollment'
         ORDER BY ordinal_position`,
      );
      expect(columns.map((row) => row.column_name)).toEqual([
        'id',
        'student_id',
        'enrollment_type',
        'department_id',
        'qualifying_qualification_id',
        'official_number',
        'enrollment_date',
        'status',
        'completion_date',
        'cancellation_date',
        'cancellation_reason',
        'academic_supervisor_id',
        'version',
        'created_at',
        'updated_at',
      ]);

      const badSqlStatements = [
        // Blank official_number
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '   ', '2026-10-01', CURRENT_TIMESTAMP)`,
        // Blank cancellation_reason
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, status, cancellation_date, cancellation_reason, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '001', '2026-10-01', 'CANCELLED', '2026-10-15', '   ', CURRENT_TIMESTAMP)`,
        // academic_supervisor_id on non-PROFESSIONAL
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, academic_supervisor_id, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '001', '2026-10-01', ${internalSup.id}, CURRENT_TIMESTAMP)`,
        // ACTIVE with completion_date
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, status, completion_date, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '001', '2026-10-01', 'ACTIVE', '2026-10-10', CURRENT_TIMESTAMP)`,
        // COMPLETED without completion_date
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, status, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '001', '2026-10-01', 'COMPLETED', CURRENT_TIMESTAMP)`,
        // COMPLETED with completion_date < enrollment_date
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, status, completion_date, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '001', '2026-10-10', 'COMPLETED', '2026-10-01', CURRENT_TIMESTAMP)`,
        // CANCELLED with cancellation_date < enrollment_date
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, status, cancellation_date, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '001', '2026-10-10', 'CANCELLED', '2026-10-01', CURRENT_TIMESTAMP)`,
        // Composite FK rejects cross-student qualifying qualification
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualB.id}, '001', '2026-10-01', CURRENT_TIMESTAMP)`,
        // Operating faculty trigger rejects department outside faculty 1
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${externalDeptId}, ${qualA.id}, '001', '2026-10-01', CURRENT_TIMESTAMP)`,
        // version <= 0
        `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, version, updated_at)
         VALUES (${studentA.id}, 'MASTER', ${operatingDeptId}, ${qualA.id}, '001', '2026-10-01', 0, CURRENT_TIMESTAMP)`,
      ];

      for (const sql of badSqlStatements) {
        await expect(admin.query(sql)).rejects.toThrow();
      }
    });

    const enrollmentDept = await referenceData.createDepartment(
      { staffUserId },
      { facultyId: FIXED_OFFICE.faculty.id, name: 'Protected Enrollment Dept' },
    );

    const activeEnrollment = await enrollmentsService.createEnrollment(
      { staffUserId },
      studentA.id,
      {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: enrollmentDept.id,
        qualifyingQualificationId: qualA.id,
        officialNumber: '00123/2026',
        enrollmentDate: '2026-10-01',
      },
    );

    // Partial unique index enforces at most one ACTIVE enrollment per student at SQL level too
    await withAdminClient(database.url, async (admin) => {
      await expect(
        admin.query(
          `INSERT INTO student_enrollment (student_id, enrollment_type, department_id, qualifying_qualification_id, official_number, enrollment_date, status, updated_at)
           VALUES ($1, 'PROFESSIONAL', $2, $3, '00999/2026', '2026-10-05', 'ACTIVE', CURRENT_TIMESTAMP)`,
          [studentA.id, enrollmentDept.id, qualA.id],
        ),
      ).rejects.toMatchObject({ code: '23505' });

      // Immutable owner trigger blocks changing student_id
      await expect(
        admin.query(
          `UPDATE student_enrollment SET student_id = $1 WHERE id = $2`,
          [studentB.id, activeEnrollment.id],
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });

    // Referenced department cannot be deleted or reparented outside operating faculty
    await expect(
      referenceData.deleteDepartment(
        { staffUserId },
        enrollmentDept.id,
        enrollmentDept.version,
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.RECORD_IN_USE });
    await expect(
      referenceData.updateDepartment({ staffUserId }, enrollmentDept.id, {
        expectedVersion: enrollmentDept.version,
        facultyId: externalFacultyId,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.RECORD_IN_USE });

    // Graduate runtime role cannot DELETE or TRUNCATE student_enrollment
    await expect(
      prisma.$executeRaw`DELETE FROM student_enrollment WHERE id = ${activeEnrollment.id}`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRawUnsafe('TRUNCATE TABLE student_enrollment'),
    ).rejects.toThrow();
  });

  it('allows duplicate leading-zero official numbers, preserves obsolete lifecycle values in history, creates no qualification on completion, and rolls back atomically', async () => {
    const studentOne = await studentsService.createStudent(
      { staffUserId },
      { fullName: 'Duplicate Number One', nationalId: '29801011234103' },
    );
    const studentTwo = await studentsService.createStudent(
      { staffUserId },
      { fullName: 'Duplicate Number Two', nationalId: '29801011234104' },
    );
    const qualOne = await qualificationsService.createQualification(
      { staffUserId },
      studentOne.id,
      {
        degreeLevel: DegreeLevel.BACHELOR,
        equivalencyStatus: EquivalencyStatus.APPROVED,
        equivalencyDecisionNumber: 'EQ-100',
        equivalencyDecisionDate: '2025-05-01',
      },
    );
    const qualTwo = await qualificationsService.createQualification(
      { staffUserId },
      studentTwo.id,
      {
        degreeLevel: DegreeLevel.BACHELOR,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
      },
    );

    const first = await enrollmentsService.createEnrollment(
      { staffUserId },
      studentOne.id,
      {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptId,
        qualifyingQualificationId: qualOne.id,
        officialNumber: '00077',
        enrollmentDate: '2026-09-01',
      },
    );
    const second = await enrollmentsService.createEnrollment(
      { staffUserId },
      studentTwo.id,
      {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: operatingDeptId,
        qualifyingQualificationId: qualTwo.id,
        officialNumber: '00077',
        enrollmentDate: '2026-09-01',
      },
    );
    expect(first.officialNumber).toBe('00077');
    expect(second.officialNumber).toBe('00077');

    // Complete first enrollment -> creates no awarded qualification
    const completed = await enrollmentsService.changeEnrollmentStatus(
      { staffUserId },
      first.id,
      {
        expectedVersion: first.version,
        status: EnrollmentStatus.COMPLETED,
        completionDate: '2026-11-10',
      },
    );
    expect(completed.completionDate).toBe('2026-11-10');
    expect(
      (await qualificationsService.listStudentQualifications(studentOne.id))
        .total,
    ).toBe(1);

    // Correct to CANCELLED then back to ACTIVE: obsolete fields cleared on row, preserved in history
    const cancelled = await enrollmentsService.changeEnrollmentStatus(
      { staffUserId },
      completed.id,
      {
        expectedVersion: completed.version,
        status: EnrollmentStatus.CANCELLED,
        cancellationDate: '2026-11-12',
        cancellationReason: 'Correction note',
        historicalIntent: true,
      },
    );
    expect(cancelled.completionDate).toBeNull();

    const reactivated = await enrollmentsService.changeEnrollmentStatus(
      { staffUserId },
      cancelled.id,
      {
        expectedVersion: cancelled.version,
        status: EnrollmentStatus.ACTIVE,
      },
    );
    expect(reactivated.cancellationDate).toBeNull();
    expect(reactivated.cancellationReason).toBeNull();

    const history = await enrollmentsService.getEnrollmentHistory(first.id);
    expect(history.items.map((h) => h.action)).toEqual([
      'STATUS_CHANGED',
      'STATUS_CHANGED',
      'STATUS_CHANGED',
      'CREATED',
    ]);
    expect(history.items[1].before).toMatchObject({
      status: 'COMPLETED',
      completionDate: '2026-11-10',
    });
    expect(history.items[0].before).toMatchObject({
      status: 'CANCELLED',
      cancellationDate: '2026-11-12',
      cancellationReason: 'Correction note',
    });

    // Atomic rollback on change_history failure
    await withAdminClient(database.url, async (admin) => {
      await admin.query(
        'REVOKE INSERT ON change_history FROM graduate_runtime',
      );
      try {
        await expect(
          enrollmentsService.updateEnrollment({ staffUserId }, reactivated.id, {
            expectedVersion: reactivated.version,
            officialNumber: '99999',
          }),
        ).rejects.toThrow();

        expect(
          await enrollmentsService.getEnrollment(reactivated.id),
        ).toMatchObject({
          officialNumber: '00077',
          version: reactivated.version,
        });
      } finally {
        await admin.query('GRANT INSERT ON change_history TO graduate_runtime');
      }
    });
  });

  it('serializes competing ACTIVE enrollment creations and return-to-ACTIVE status corrections', async () => {
    const student = await studentsService.createStudent(
      { staffUserId },
      { fullName: 'Active Race Student', nationalId: '29701011234105' },
    );
    const bachelor = await qualificationsService.createQualification(
      { staffUserId },
      student.id,
      {
        degreeLevel: DegreeLevel.BACHELOR,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
      },
    );
    const master = await qualificationsService.createQualification(
      { staffUserId },
      student.id,
      {
        degreeLevel: DegreeLevel.MASTER,
        equivalencyStatus: EquivalencyStatus.APPROVED,
        equivalencyDecisionNumber: 'EQ-2026/9',
        equivalencyDecisionDate: '2026-01-10',
      },
    );

    const createRace = await Promise.allSettled([
      enrollmentsService.createEnrollment({ staffUserId }, student.id, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptId,
        qualifyingQualificationId: bachelor.id,
        officialNumber: 'ACT-01',
        enrollmentDate: '2026-10-01',
      }),
      enrollmentsService.createEnrollment({ staffUserId }, student.id, {
        enrollmentType: EnrollmentType.PHD,
        departmentId: operatingDeptId,
        qualifyingQualificationId: master.id,
        officialNumber: 'ACT-02',
        enrollmentDate: '2026-10-01',
      }),
    ]);

    expect(createRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const createRejected = createRace.find((r) => r.status === 'rejected');
    expect(createRejected?.status).toBe('rejected');
    if (createRejected?.status === 'rejected') {
      expect(createRejected.reason).toBeInstanceOf(ApiError);
      expect([
        ERROR_CODES.STUDENT_ACTIVE_ENROLLMENT_EXISTS,
        ERROR_CODES.RETRYABLE_CONFLICT,
      ]).toContain((createRejected.reason as ApiError).code);
    }

    const activeRows = await prisma.studentEnrollment.findMany({
      where: { studentId: student.id, status: EnrollmentStatus.ACTIVE },
    });
    expect(activeRows).toHaveLength(1);

    // End the active enrollment, create another ended one, then race returning both to ACTIVE
    const endedOne = await enrollmentsService.changeEnrollmentStatus(
      { staffUserId },
      activeRows[0].id,
      {
        expectedVersion: activeRows[0].version,
        status: EnrollmentStatus.CANCELLED,
        cancellationDate: '2026-10-15',
      },
    );
    const endedTwo = await enrollmentsService.createEnrollment(
      { staffUserId },
      student.id,
      {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: operatingDeptId,
        qualifyingQualificationId: bachelor.id,
        officialNumber: 'HIST-02',
        enrollmentDate: '2025-09-01',
        status: EnrollmentStatus.COMPLETED,
        historicalIntent: true,
        completionDate: '2026-06-01',
      },
    );

    const reactivateRace = await Promise.allSettled([
      enrollmentsService.changeEnrollmentStatus({ staffUserId }, endedOne.id, {
        expectedVersion: endedOne.version,
        status: EnrollmentStatus.ACTIVE,
      }),
      enrollmentsService.changeEnrollmentStatus({ staffUserId }, endedTwo.id, {
        expectedVersion: endedTwo.version,
        status: EnrollmentStatus.ACTIVE,
      }),
    ]);
    expect(reactivateRace.filter((r) => r.status === 'fulfilled')).toHaveLength(
      1,
    );
    const activeAfterReactivate = await prisma.studentEnrollment.findMany({
      where: { studentId: student.id, status: EnrollmentStatus.ACTIVE },
    });
    expect(activeAfterReactivate).toHaveLength(1);
  });

  it('prevents qualification invalidation (archive, level change, equivalency change) racing enrollment creation', async () => {
    // Run repeated concurrent pairs across all three invalidation modes so the DB never lands in an inconsistent state.
    for (const mode of ['ARCHIVE', 'LEVEL', 'EQUIVALENCY'] as const) {
      for (let iteration = 0; iteration < 3; iteration++) {
        const student = await studentsService.createStudent(
          { staffUserId },
          {
            fullName: `Race Guard ${mode} ${iteration}`,
            nationalId: `2960${mode === 'ARCHIVE' ? '1' : mode === 'LEVEL' ? '2' : '3'}01123400${iteration}`,
          },
        );
        const qual = await qualificationsService.createQualification(
          { staffUserId },
          student.id,
          {
            degreeLevel: DegreeLevel.BACHELOR,
            equivalencyStatus: EquivalencyStatus.APPROVED,
            equivalencyDecisionNumber: `EQ-${mode}-${iteration}`,
            equivalencyDecisionDate: '2026-01-01',
          },
        );

        const invalidationPromise =
          mode === 'ARCHIVE'
            ? qualificationsService.archiveQualification(
                { staffUserId },
                qual.id,
                qual.version,
              )
            : mode === 'LEVEL'
              ? qualificationsService.updateQualification(
                  { staffUserId },
                  qual.id,
                  {
                    expectedVersion: qual.version,
                    degreeLevel: DegreeLevel.MASTER,
                  },
                )
              : qualificationsService.updateQualification(
                  { staffUserId },
                  qual.id,
                  {
                    expectedVersion: qual.version,
                    equivalencyStatus: EquivalencyStatus.REJECTED,
                  },
                );

        const enrollmentPromise = enrollmentsService.createEnrollment(
          { staffUserId },
          student.id,
          {
            enrollmentType: EnrollmentType.MASTER,
            departmentId: operatingDeptId,
            qualifyingQualificationId: qual.id,
            officialNumber: `RACE-${mode}-${iteration}`,
            enrollmentDate: '2026-10-01',
            status: EnrollmentStatus.COMPLETED,
            historicalIntent: true,
            completionDate: '2026-11-01',
          },
        );

        const [invalidationOutcome, enrollmentOutcome] =
          await Promise.allSettled([invalidationPromise, enrollmentPromise]);

        // Both must NEVER succeed simultaneously
        expect(
          invalidationOutcome.status === 'fulfilled' &&
            enrollmentOutcome.status === 'fulfilled',
        ).toBe(false);

        const persistedEnrollment = await prisma.studentEnrollment.findFirst({
          where: { qualifyingQualificationId: qual.id },
        });
        const persistedQual =
          await prisma.studentQualification.findUniqueOrThrow({
            where: { id: qual.id },
          });

        if (persistedEnrollment) {
          expect(persistedQual.archivedAt).toBeNull();
          expect(persistedQual.degreeLevel).toBe(DegreeLevel.BACHELOR);
          expect(persistedQual.equivalencyStatus).toBe(
            EquivalencyStatus.APPROVED,
          );
        }
      }
    }
  });

  it('serializes student archival racing enrollment creation, enforces stale versions, and respects Africa/Cairo dates', async () => {
    const student = await studentsService.createStudent(
      { staffUserId },
      { fullName: 'Archive Race Student', nationalId: '29505051234109' },
    );
    const qual = await qualificationsService.createQualification(
      { staffUserId },
      student.id,
      {
        degreeLevel: DegreeLevel.BACHELOR,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
      },
    );

    const [archiveOutcome, createOutcome] = await Promise.allSettled([
      studentsService.archiveStudent(
        { staffUserId },
        student.id,
        student.version,
      ),
      enrollmentsService.createEnrollment({ staffUserId }, student.id, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptId,
        qualifyingQualificationId: qual.id,
        officialNumber: 'ARC-001',
        enrollmentDate: '2026-10-01',
      }),
    ]);

    expect(archiveOutcome.status).toBe('fulfilled');
    if (createOutcome.status === 'rejected') {
      expect([
        ERROR_CODES.STUDENT_ARCHIVED,
        ERROR_CODES.RETRYABLE_CONFLICT,
      ]).toContain((createOutcome.reason as ApiError).code);
    }

    const archivedStudent = await studentsService.getStudent(student.id, {
      includeArchived: true,
    });
    await studentsService.restoreStudent(
      { staffUserId },
      student.id,
      archivedStudent.version,
    );

    // Ensure one enrollment exists for stale-version & Cairo boundary test
    const existingList = await enrollmentsService.listStudentEnrollments(
      student.id,
    );
    const target =
      existingList.items[0] ??
      (await enrollmentsService.createEnrollment({ staffUserId }, student.id, {
        enrollmentType: EnrollmentType.MASTER,
        departmentId: operatingDeptId,
        qualifyingQualificationId: qual.id,
        officialNumber: 'ARC-002',
        enrollmentDate: '2026-10-01',
      }));

    // Competing updates -> one wins, one gets STALE_VERSION
    const updateRace = await Promise.allSettled([
      enrollmentsService.updateEnrollment({ staffUserId }, target.id, {
        expectedVersion: target.version,
        officialNumber: 'WIN-A',
      }),
      enrollmentsService.updateEnrollment({ staffUserId }, target.id, {
        expectedVersion: target.version,
        officialNumber: 'WIN-B',
      }),
    ]);
    expect(updateRace.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(updateRace.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: ERROR_CODES.STALE_VERSION },
    });

    // Africa/Cairo midnight boundary: 2026-11-28T22:00:00.000Z is 2026-11-29 in Cairo
    currentNow = new Date('2026-11-28T22:00:00.000Z');
    const latest = await enrollmentsService.getEnrollment(target.id);
    const updatedToday = await enrollmentsService.updateEnrollment(
      { staffUserId },
      latest.id,
      {
        expectedVersion: latest.version,
        enrollmentDate: '2026-11-29',
      },
    );
    expect(updatedToday.enrollmentDate).toBe('2026-11-29');

    await expect(
      enrollmentsService.updateEnrollment({ staffUserId }, updatedToday.id, {
        expectedVersion: updatedToday.version,
        enrollmentDate: '2026-11-30',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_ERROR });
  });

  it('assigns, replaces, and clears professional academic supervisors, survives deactivation, and enforces the correction guard and stale versions', async () => {
    const student = await studentsService.createStudent(
      { staffUserId },
      { fullName: 'Professional Sup Student', nationalId: '29506061234111' },
    );
    const bachelor = await qualificationsService.createQualification(
      { staffUserId },
      student.id,
      {
        degreeLevel: DegreeLevel.BACHELOR,
        equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
      },
    );

    const profEnrollment = await enrollmentsService.createEnrollment(
      { staffUserId },
      student.id,
      {
        enrollmentType: EnrollmentType.PROFESSIONAL,
        departmentId: operatingDeptId,
        qualifyingQualificationId: bachelor.id,
        officialNumber: 'PROF-DB-01',
        enrollmentDate: '2026-09-01',
      },
    );

    const supOne = await supervisorsService.createSupervisor(
      { staffUserId },
      {
        fullName: 'Dr. Internal One',
        academicRank: AcademicRank.PROFESSOR,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: operatingDeptId,
      },
    );
    const supTwo = await supervisorsService.createSupervisor(
      { staffUserId },
      {
        fullName: 'Dr. Internal Two',
        academicRank: AcademicRank.ASSOCIATE_LECTURER,
        affiliation: SupervisorAffiliation.INTERNAL,
        departmentId: operatingDeptId,
      },
    );

    // Assign and replace
    const assigned = await enrollmentsService.changeAcademicSupervisor(
      { staffUserId },
      profEnrollment.id,
      { expectedVersion: profEnrollment.version, supervisorId: supOne.id },
    );
    expect(assigned.academicSupervisorId).toBe(supOne.id);
    expect(assigned.version).toBe(2);

    // Stale version rejected
    await expect(
      enrollmentsService.changeAcademicSupervisor(
        { staffUserId },
        profEnrollment.id,
        { expectedVersion: profEnrollment.version, supervisorId: supTwo.id },
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.STALE_VERSION });

    const replaced = await enrollmentsService.changeAcademicSupervisor(
      { staffUserId },
      profEnrollment.id,
      { expectedVersion: assigned.version, supervisorId: supTwo.id },
    );
    expect(replaced.academicSupervisorId).toBe(supTwo.id);

    // Rank correction on assigned supervisor succeeds (any rank allowed)
    const rankCorrected = await supervisorsService.updateSupervisor(
      { staffUserId },
      supTwo.id,
      {
        expectedVersion: supTwo.version,
        academicRank: AcademicRank.LECTURER,
      },
    );
    expect(rankCorrected.academicRank).toBe(AcademicRank.LECTURER);

    // Affiliation correction INTERNAL -> EXTERNAL is blocked by the guard
    await expect(
      supervisorsService.updateSupervisor({ staffUserId }, supTwo.id, {
        expectedVersion: rankCorrected.version,
        affiliation: SupervisorAffiliation.EXTERNAL,
        workplace: 'Other University',
      }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.SUPERVISOR_CORRECTION_CONFLICT,
    });
    const unchangedSupTwo = await supervisorsService.getSupervisor(supTwo.id);
    expect(unchangedSupTwo.version).toBe(rankCorrected.version);
    expect(unchangedSupTwo.affiliation).toBe(SupervisorAffiliation.INTERNAL);

    // Deactivation survival: existing assignment remains intact and enrollment mutations work
    const deactivatedSupTwo = await supervisorsService.deactivateSupervisor(
      { staffUserId },
      supTwo.id,
      unchangedSupTwo.version,
    );
    expect(deactivatedSupTwo.deactivatedAt).not.toBeNull();

    const completed = await enrollmentsService.changeEnrollmentStatus(
      { staffUserId },
      profEnrollment.id,
      {
        expectedVersion: replaced.version,
        status: EnrollmentStatus.COMPLETED,
        completionDate: '2026-11-15',
      },
    );
    expect(completed.academicSupervisorId).toBe(supTwo.id);

    // Ended enrollment requires historicalIntent to clear
    await expect(
      enrollmentsService.changeAcademicSupervisor(
        { staffUserId },
        profEnrollment.id,
        { expectedVersion: completed.version, supervisorId: null },
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.ENROLLMENT_ENDED });

    const cleared = await enrollmentsService.changeAcademicSupervisor(
      { staffUserId },
      profEnrollment.id,
      {
        expectedVersion: completed.version,
        supervisorId: null,
        historicalIntent: true,
      },
    );
    expect(cleared.academicSupervisorId).toBeNull();

    // Re-adding the deactivated supervisor is a new appointment and is rejected
    await expect(
      enrollmentsService.changeAcademicSupervisor(
        { staffUserId },
        profEnrollment.id,
        {
          expectedVersion: cleared.version,
          supervisorId: supTwo.id,
          historicalIntent: true,
        },
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.SUPERVISOR_DEACTIVATED });

    // Once cleared, EXTERNAL correction on supTwo succeeds
    const nowExternal = await supervisorsService.updateSupervisor(
      { staffUserId },
      supTwo.id,
      {
        expectedVersion: deactivatedSupTwo.version,
        affiliation: SupervisorAffiliation.EXTERNAL,
        workplace: 'Other University',
      },
    );
    expect(nowExternal.affiliation).toBe(SupervisorAffiliation.EXTERNAL);

    // Verify history rows recorded for the enrollment
    const history = await enrollmentsService.getEnrollmentHistory(
      profEnrollment.id,
    );
    expect(history.items.map((item) => item.action)).toEqual([
      'UPDATED',
      'STATUS_CHANGED',
      'UPDATED',
      'UPDATED',
      'CREATED',
    ]);
    expect(history.items[0].after).toMatchObject({
      academicSupervisorId: null,
      historicalIntent: true,
    });
  });

  it('serializes racing assignment against INTERNAL->EXTERNAL supervisor correction', async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const student = await studentsService.createStudent(
        { staffUserId },
        {
          fullName: `Race Sup Student ${attempt}`,
          nationalId: `295070712341${String(attempt).padStart(2, '0')}`,
        },
      );
      const bachelor = await qualificationsService.createQualification(
        { staffUserId },
        student.id,
        {
          degreeLevel: DegreeLevel.BACHELOR,
          equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
        },
      );
      const enrollment = await enrollmentsService.createEnrollment(
        { staffUserId },
        student.id,
        {
          enrollmentType: EnrollmentType.PROFESSIONAL,
          departmentId: operatingDeptId,
          qualifyingQualificationId: bachelor.id,
          officialNumber: `RACE-SUP-${attempt}`,
          enrollmentDate: '2026-09-01',
        },
      );
      const supervisor = await supervisorsService.createSupervisor(
        { staffUserId },
        {
          fullName: `Dr. Race Supervisor ${attempt}`,
          academicRank: AcademicRank.PROFESSOR,
          affiliation: SupervisorAffiliation.INTERNAL,
          departmentId: operatingDeptId,
        },
      );

      const outcomes = await Promise.allSettled([
        enrollmentsService.changeAcademicSupervisor(
          { staffUserId },
          enrollment.id,
          { expectedVersion: enrollment.version, supervisorId: supervisor.id },
        ),
        supervisorsService.updateSupervisor({ staffUserId }, supervisor.id, {
          expectedVersion: supervisor.version,
          affiliation: SupervisorAffiliation.EXTERNAL,
          workplace: 'External Race University',
        }),
      ]);

      expect(outcomes.some((o) => o.status === 'fulfilled')).toBe(true);

      const latestEnrollment = await enrollmentsService.getEnrollment(
        enrollment.id,
      );
      const latestSupervisor = await supervisorsService.getSupervisor(
        supervisor.id,
      );
      // Never leave an EXTERNAL supervisor assigned as an enrollment's academic supervisor
      expect(
        latestSupervisor.affiliation === SupervisorAffiliation.EXTERNAL &&
          latestEnrollment.academicSupervisorId === supervisor.id,
      ).toBe(false);
    }
  });
});
