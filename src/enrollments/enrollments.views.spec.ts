import { EnrollmentStatus, EnrollmentType } from '../generated/prisma/client';
import { enrollmentHistoryAfter, enrollmentView } from './enrollments.views';

describe('enrollments.views', () => {
  const baseRow = {
    id: 21,
    studentId: 9,
    enrollmentType: EnrollmentType.PROFESSIONAL,
    departmentId: 3,
    qualifyingQualificationId: 14,
    officialNumber: '0042/2026',
    enrollmentDate: new Date('2026-10-01T00:00:00.000Z'),
    status: EnrollmentStatus.CANCELLED,
    completionDate: null,
    cancellationDate: new Date('2026-11-15T00:00:00.000Z'),
    cancellationReason: 'Entered in error',
    academicSupervisorId: 5,
    version: 2,
    createdAt: new Date('2026-10-01T09:00:00.000Z'),
    updatedAt: new Date('2026-11-15T12:30:00.000Z'),
    student: { archivedAt: null },
  };

  it('maps enrollment records through an explicit allowlist with YYYY-MM-DD dates and UTC timestamps', () => {
    const view = enrollmentView(baseRow);
    expect(view).toEqual({
      id: 21,
      studentId: 9,
      enrollmentType: 'PROFESSIONAL',
      departmentId: 3,
      qualifyingQualificationId: 14,
      officialNumber: '0042/2026',
      enrollmentDate: '2026-10-01',
      status: 'CANCELLED',
      completionDate: null,
      cancellationDate: '2026-11-15',
      cancellationReason: 'Entered in error',
      academicSupervisorId: 5,
      version: 2,
      createdAt: '2026-10-01T09:00:00.000Z',
      updatedAt: '2026-11-15T12:30:00.000Z',
    });
    expect(view).not.toHaveProperty('student');
  });

  it('includes historicalIntent in history after payload only when true', () => {
    expect(enrollmentHistoryAfter(baseRow, false)).toEqual(
      enrollmentView(baseRow),
    );
    expect(enrollmentHistoryAfter(baseRow, undefined)).not.toHaveProperty(
      'historicalIntent',
    );
    expect(enrollmentHistoryAfter(baseRow, true)).toEqual({
      ...enrollmentView(baseRow),
      historicalIntent: true,
    });
  });
});
