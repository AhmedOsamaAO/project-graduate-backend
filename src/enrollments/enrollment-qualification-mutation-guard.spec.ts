import { ERROR_CODES } from '../common/errors/error-codes';
import {
  DegreeLevel,
  EnrollmentType,
  EquivalencyStatus,
  type Prisma,
} from '../generated/prisma/client';
import type { QualificationSnapshot } from '../students/qualification-mutation-guard';
import { createEnrollmentQualificationMutationGuard } from './enrollment-qualification-mutation-guard';

function makeQualificationSnapshot(
  overrides: Partial<QualificationSnapshot> = {},
): QualificationSnapshot {
  return {
    id: 14,
    studentId: 9,
    degreeLevel: DegreeLevel.BACHELOR,
    qualificationName: 'B.Sc. Computer Science',
    institutionId: 1,
    facultyId: 1,
    departmentId: 3,
    graduationYear: 2024,
    overallGrade: 'Very Good',
    equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    equivalencyDecisionNumber: null,
    equivalencyDecisionDate: null,
    archivedAt: null,
    version: 1,
    ...overrides,
  };
}

describe('EnrollmentQualificationMutationGuard', () => {
  const guard = createEnrollmentQualificationMutationGuard();

  it('blocks archiving any qualification referenced by an enrollment (even ended ones)', async () => {
    const tx = {
      studentEnrollment: {
        findFirst: jest.fn().mockResolvedValue({ id: 55 }),
      },
    } as unknown as Prisma.TransactionClient;

    const before = makeQualificationSnapshot();
    await expect(
      guard.assertCanMutate(tx, {
        kind: 'ARCHIVE',
        qualificationId: before.id,
        studentId: before.studentId,
        before,
        archivedAt: new Date('2026-11-28T10:00:00.000Z'),
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.QUALIFICATION_REFERENCED_BY_ENROLLMENT,
    });
  });

  it('allows archiving an unreferenced qualification', async () => {
    const tx = {
      studentEnrollment: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    } as unknown as Prisma.TransactionClient;

    const before = makeQualificationSnapshot();
    await expect(
      guard.assertCanMutate(tx, {
        kind: 'ARCHIVE',
        qualificationId: before.id,
        studentId: before.studentId,
        before,
        archivedAt: new Date('2026-11-28T10:00:00.000Z'),
      }),
    ).resolves.toBeUndefined();
  });

  it('allows metadata-only updates without querying enrollments', async () => {
    const findMany = jest.fn();
    const tx = {
      studentEnrollment: { findMany },
    } as unknown as Prisma.TransactionClient;

    const before = makeQualificationSnapshot();
    const next = makeQualificationSnapshot({
      overallGrade: 'Excellent',
      qualificationName: 'B.Sc. Software Engineering',
      version: 2,
    });

    await expect(
      guard.assertCanMutate(tx, {
        kind: 'UPDATE',
        qualificationId: before.id,
        studentId: before.studentId,
        before,
        next,
      }),
    ).resolves.toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('blocks changing degreeLevel away from what any referencing enrollment requires', async () => {
    const tx = {
      studentEnrollment: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ enrollmentType: EnrollmentType.MASTER }]),
      },
    } as unknown as Prisma.TransactionClient;

    const before = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.BACHELOR,
    });
    const next = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.PROFESSIONAL,
      version: 2,
    });

    await expect(
      guard.assertCanMutate(tx, {
        kind: 'UPDATE',
        qualificationId: before.id,
        studentId: before.studentId,
        before,
        next,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.QUALIFICATION_REFERENCED_BY_ENROLLMENT,
    });
  });

  it('blocks changing equivalencyStatus to an ineligible status when referenced', async () => {
    const tx = {
      studentEnrollment: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ enrollmentType: EnrollmentType.PHD }]),
      },
    } as unknown as Prisma.TransactionClient;

    const before = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.MASTER,
      equivalencyStatus: EquivalencyStatus.APPROVED,
    });
    const next = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.MASTER,
      equivalencyStatus: EquivalencyStatus.REJECTED,
      version: 2,
    });

    await expect(
      guard.assertCanMutate(tx, {
        kind: 'UPDATE',
        qualificationId: before.id,
        studentId: before.studentId,
        before,
        next,
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: ERROR_CODES.QUALIFICATION_REFERENCED_BY_ENROLLMENT,
    });
  });

  it('allows changing equivalencyStatus between NOT_REQUIRED and APPROVED when degreeLevel still matches', async () => {
    const tx = {
      studentEnrollment: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ enrollmentType: EnrollmentType.PHD }]),
      },
    } as unknown as Prisma.TransactionClient;

    const before = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.MASTER,
      equivalencyStatus: EquivalencyStatus.NOT_REQUIRED,
    });
    const next = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.MASTER,
      equivalencyStatus: EquivalencyStatus.APPROVED,
      equivalencyDecisionNumber: 'EQ-2026/1',
      equivalencyDecisionDate: new Date('2026-11-01T00:00:00.000Z'),
      version: 2,
    });

    await expect(
      guard.assertCanMutate(tx, {
        kind: 'UPDATE',
        qualificationId: before.id,
        studentId: before.studentId,
        before,
        next,
      }),
    ).resolves.toBeUndefined();
  });

  it('allows changing degreeLevel or equivalencyStatus when no enrollment references the qualification', async () => {
    const tx = {
      studentEnrollment: {
        findMany: jest.fn().mockResolvedValue([]),
      },
    } as unknown as Prisma.TransactionClient;

    const before = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.BACHELOR,
      equivalencyStatus: EquivalencyStatus.APPROVED,
    });
    const next = makeQualificationSnapshot({
      degreeLevel: DegreeLevel.PROFESSIONAL,
      equivalencyStatus: EquivalencyStatus.PENDING,
      version: 2,
    });

    await expect(
      guard.assertCanMutate(tx, {
        kind: 'UPDATE',
        qualificationId: before.id,
        studentId: before.studentId,
        before,
        next,
      }),
    ).resolves.toBeUndefined();
  });
});
