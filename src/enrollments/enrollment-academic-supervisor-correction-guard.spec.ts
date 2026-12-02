import { ERROR_CODES } from '../common/errors/error-codes';
import {
  AcademicRank,
  SupervisorAffiliation,
  type Prisma,
} from '../generated/prisma/client';
import {
  SupervisorCorrectionGuardRegistry,
  type SupervisorSnapshot,
} from '../supervisors/supervisor-correction-guard';
import {
  createEnrollmentAcademicSupervisorCorrectionGuard,
  EnrollmentAcademicSupervisorCorrectionGuard,
} from './enrollment-academic-supervisor-correction-guard';

function makeSupervisorSnapshot(
  overrides: Partial<SupervisorSnapshot> = {},
): SupervisorSnapshot {
  return {
    id: 7,
    fullName: 'Dr. Tarek Mansour',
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
    ...overrides,
  };
}

describe('EnrollmentAcademicSupervisorCorrectionGuard', () => {
  const guard = createEnrollmentAcademicSupervisorCorrectionGuard();

  it('rejects INTERNAL to EXTERNAL correction with SUPERVISOR_CORRECTION_CONFLICT and enrollmentIds when assigned', async () => {
    const findMany = jest.fn().mockResolvedValue([{ id: 12 }, { id: 19 }]);
    const tx = {
      studentEnrollment: { findMany },
    } as unknown as Prisma.TransactionClient;

    const before = makeSupervisorSnapshot();
    const next = makeSupervisorSnapshot({
      affiliation: SupervisorAffiliation.EXTERNAL,
      departmentId: null,
      workplace: 'Cairo University',
      version: 2,
    });

    let caught: unknown;
    try {
      await guard.assertCanCorrect(tx, {
        supervisorId: before.id,
        before,
        next,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({
      status: 409,
      code: ERROR_CODES.SUPERVISOR_CORRECTION_CONFLICT,
    });
    expect((caught as { getResponse(): unknown }).getResponse()).toMatchObject({
      code: ERROR_CODES.SUPERVISOR_CORRECTION_CONFLICT,
      details: { enrollmentIds: [12, 19] },
    });

    expect(findMany).toHaveBeenCalledWith({
      where: { academicSupervisorId: before.id },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 20,
    });
  });

  it('allows INTERNAL to EXTERNAL correction when no enrollments are assigned', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const tx = {
      studentEnrollment: { findMany },
    } as unknown as Prisma.TransactionClient;

    const before = makeSupervisorSnapshot();
    const next = makeSupervisorSnapshot({
      affiliation: SupervisorAffiliation.EXTERNAL,
      departmentId: null,
      workplace: 'Cairo University',
      version: 2,
    });

    await expect(
      guard.assertCanCorrect(tx, {
        supervisorId: before.id,
        before,
        next,
      }),
    ).resolves.toBeUndefined();
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('allows rank-only and department-only corrections without querying enrollments', async () => {
    const findMany = jest.fn();
    const tx = {
      studentEnrollment: { findMany },
    } as unknown as Prisma.TransactionClient;

    const before = makeSupervisorSnapshot({
      academicRank: AcademicRank.PROFESSOR,
      departmentId: 1,
    });

    await expect(
      guard.assertCanCorrect(tx, {
        supervisorId: before.id,
        before,
        next: makeSupervisorSnapshot({
          academicRank: AcademicRank.ASSOCIATE_LECTURER,
          version: 2,
        }),
      }),
    ).resolves.toBeUndefined();

    await expect(
      guard.assertCanCorrect(tx, {
        supervisorId: before.id,
        before,
        next: makeSupervisorSnapshot({
          departmentId: 2,
          version: 2,
        }),
      }),
    ).resolves.toBeUndefined();

    expect(findMany).not.toHaveBeenCalled();
  });

  it('registers on module init and unregisters on module destroy', async () => {
    const registry = new SupervisorCorrectionGuardRegistry();
    const provider = new EnrollmentAcademicSupervisorCorrectionGuard(registry);
    const findMany = jest.fn().mockResolvedValue([{ id: 33 }]);
    const tx = {
      studentEnrollment: { findMany },
    } as unknown as Prisma.TransactionClient;

    const before = makeSupervisorSnapshot();
    const next = makeSupervisorSnapshot({
      affiliation: SupervisorAffiliation.EXTERNAL,
      departmentId: null,
      workplace: 'External University',
      version: 2,
    });

    provider.onModuleInit();
    await expect(
      registry.assertCanCorrect(tx, {
        supervisorId: before.id,
        before,
        next,
      }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.SUPERVISOR_CORRECTION_CONFLICT,
    });

    provider.onModuleDestroy();
    await expect(
      registry.assertCanCorrect(tx, {
        supervisorId: before.id,
        before,
        next,
      }),
    ).resolves.toBeUndefined();
  });
});
