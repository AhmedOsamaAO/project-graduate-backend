import { formatCalendarDate } from '../common/dates/office-calendar';
import type { StudentEnrollment } from '../generated/prisma/client';

export type EnrollmentViewSource = Pick<
  StudentEnrollment,
  | 'id'
  | 'studentId'
  | 'enrollmentType'
  | 'departmentId'
  | 'qualifyingQualificationId'
  | 'officialNumber'
  | 'enrollmentDate'
  | 'status'
  | 'completionDate'
  | 'cancellationDate'
  | 'cancellationReason'
  | 'academicSupervisorId'
  | 'version'
  | 'createdAt'
  | 'updatedAt'
>;

/** Explicit allowlist used for both HTTP responses and change-history snapshots. */
export function enrollmentView(row: EnrollmentViewSource) {
  return {
    id: row.id,
    studentId: row.studentId,
    enrollmentType: row.enrollmentType,
    departmentId: row.departmentId,
    qualifyingQualificationId: row.qualifyingQualificationId,
    officialNumber: row.officialNumber,
    enrollmentDate: formatCalendarDate(row.enrollmentDate),
    status: row.status,
    completionDate: row.completionDate
      ? formatCalendarDate(row.completionDate)
      : null,
    cancellationDate: row.cancellationDate
      ? formatCalendarDate(row.cancellationDate)
      : null,
    cancellationReason: row.cancellationReason,
    academicSupervisorId: row.academicSupervisorId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type EnrollmentView = ReturnType<typeof enrollmentView>;

export function enrollmentHistoryAfter(
  row: EnrollmentViewSource,
  historicalIntent?: boolean,
): EnrollmentView & { readonly historicalIntent?: true } {
  const view = enrollmentView(row);
  return historicalIntent === true ? { ...view, historicalIntent: true } : view;
}
