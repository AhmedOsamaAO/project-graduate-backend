import { HttpStatus } from '@nestjs/common';
import {
  formatCalendarDate,
  isFutureOfficeDate,
  parseCalendarDate,
} from '../common/dates/office-calendar';
import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import type { ValidationDetail } from '../common/errors/validation-details';
import {
  DegreeLevel,
  EnrollmentStatus,
  EnrollmentType,
  EquivalencyStatus,
  type Prisma,
} from '../generated/prisma/client';
import {
  validateOptionalNullableText,
  validateOptionalOfficeDate,
  validateOptionalQueryText,
  validateTrimmedPrintableText,
  validationError,
  type SortDirection,
} from '../students/students.validation';

export const ENROLLMENT_SORT_FIELDS = [
  'enrollmentDate',
  'createdAt',
  'status',
  'enrollmentType',
  'officialNumber',
  'id',
] as const;
export type EnrollmentSortField = (typeof ENROLLMENT_SORT_FIELDS)[number];

const VALID_ENROLLMENT_TYPES = new Set<string>(Object.values(EnrollmentType));
const VALID_ENROLLMENT_STATUSES = new Set<string>(
  Object.values(EnrollmentStatus),
);

export interface ResolvedLifecycleFields {
  readonly status: EnrollmentStatus;
  readonly historicalIntent: boolean;
  readonly completionDate: Date | null;
  readonly cancellationDate: Date | null;
  readonly cancellationReason: string | null;
}

export interface ResolvedUpdatedLifecycleFields {
  readonly completionDate: Date | null;
  readonly cancellationDate: Date | null;
  readonly cancellationReason: string | null;
}

export function requiredQualifyingDegreeLevel(
  enrollmentType: EnrollmentType,
): DegreeLevel {
  return enrollmentType === EnrollmentType.PHD
    ? DegreeLevel.MASTER
    : DegreeLevel.BACHELOR;
}

export function isEligibleQualifyingEquivalency(
  equivalencyStatus: EquivalencyStatus,
): boolean {
  return (
    equivalencyStatus === EquivalencyStatus.NOT_REQUIRED ||
    equivalencyStatus === EquivalencyStatus.APPROVED
  );
}

export function validateEnrollmentType(value: EnrollmentType): EnrollmentType {
  if (typeof value !== 'string' || !VALID_ENROLLMENT_TYPES.has(value)) {
    throw validationError(
      'enrollmentType',
      'enrollmentType must be MASTER, PHD, or PROFESSIONAL',
    );
  }
  return value;
}

export function validateOptionalEnrollmentTypeFilter(
  value: EnrollmentType | undefined,
): EnrollmentType | undefined {
  if (value === undefined) {
    return undefined;
  }
  return validateEnrollmentType(value);
}

export function validateEnrollmentStatus(
  value: EnrollmentStatus,
): EnrollmentStatus {
  if (typeof value !== 'string' || !VALID_ENROLLMENT_STATUSES.has(value)) {
    throw validationError(
      'status',
      'status must be ACTIVE, COMPLETED, or CANCELLED',
    );
  }
  return value;
}

export function validateOptionalEnrollmentStatusFilter(
  value: EnrollmentStatus | undefined,
): EnrollmentStatus | undefined {
  if (value === undefined) {
    return undefined;
  }
  return validateEnrollmentStatus(value);
}

export function validateOfficialNumber(value: string): string {
  return validateTrimmedPrintableText(value, 'officialNumber', 100);
}

export function validateOptionalOfficialNumberFilter(
  value: string | undefined,
): string | undefined {
  return validateOptionalQueryText(value, 'officialNumber', 100);
}

export function validateEnrollmentDate(
  value: string,
  now: Date = new Date(),
): Date {
  if (typeof value !== 'string') {
    throw validationError(
      'enrollmentDate',
      'enrollmentDate must be a YYYY-MM-DD date',
    );
  }
  const parsed = parseCalendarDate(value);
  if (!parsed) {
    throw validationError(
      'enrollmentDate',
      'enrollmentDate must be a valid YYYY-MM-DD calendar date',
    );
  }
  if (isFutureOfficeDate(value, now)) {
    throw validationError(
      'enrollmentDate',
      'enrollmentDate cannot be in the future for Africa/Cairo',
    );
  }
  return parsed;
}

export function validateOptionalLifecycleDate(
  value: string | null | undefined,
  field: 'completionDate' | 'cancellationDate',
  now: Date = new Date(),
): Date | null | undefined {
  return validateOptionalOfficeDate(value, field, now);
}

export function validateOptionalCalendarDateFilter(
  value: string | undefined,
  field: 'enrollmentDateFrom' | 'enrollmentDateTo',
): Date | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw validationError(field, `${field} must be a YYYY-MM-DD date`);
  }
  const parsed = parseCalendarDate(value);
  if (!parsed) {
    throw validationError(
      field,
      `${field} must be a valid YYYY-MM-DD calendar date`,
    );
  }
  return parsed;
}

export function validateOptionalDateRangeFilter(
  fromValue: string | undefined,
  toValue: string | undefined,
): { readonly from?: Date; readonly to?: Date } {
  const from = validateOptionalCalendarDateFilter(
    fromValue,
    'enrollmentDateFrom',
  );
  const to = validateOptionalCalendarDateFilter(toValue, 'enrollmentDateTo');
  if (from !== undefined && to !== undefined && from > to) {
    throw validationError(
      'enrollmentDateTo',
      'enrollmentDateTo cannot be earlier than enrollmentDateFrom',
    );
  }
  return { from, to };
}

export function validateOptionalCancellationReason(
  value: string | null | undefined,
): string | null | undefined {
  return validateOptionalNullableText(value, 'cancellationReason', 500);
}

export function validateOptionalBooleanField(
  value: boolean | undefined,
  field: string,
): boolean | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'boolean') {
    throw validationError(field, `${field} must be a boolean`);
  }
  return value;
}

function throwValidationDetailsIfAny(details: ValidationDetail[]): void {
  if (details.length > 0) {
    throw new ApiError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      'Validation failed',
      details,
    );
  }
}

function validateEndDateBounds(
  details: ValidationDetail[],
  field: 'completionDate' | 'cancellationDate',
  endDate: Date,
  enrollmentDateStr: string | null,
  now: Date,
): void {
  const endDateStr = formatCalendarDate(endDate);
  if (enrollmentDateStr !== null && endDateStr < enrollmentDateStr) {
    details.push({
      field,
      message: `${field} cannot be earlier than enrollmentDate`,
    });
  }
  if (isFutureOfficeDate(endDateStr, now)) {
    details.push({
      field,
      message: `${field} cannot be in the future for Africa/Cairo`,
    });
  }
}

function resolveTargetLifecycleFields(
  targetStatus: EnrollmentStatus,
  fields: {
    readonly completionDate: Date | null;
    readonly cancellationDate: Date | null;
    readonly cancellationReason: string | null;
  },
  enrollmentDate: Date | null,
  now: Date,
): ResolvedUpdatedLifecycleFields {
  const enrollmentDateStr = enrollmentDate
    ? formatCalendarDate(enrollmentDate)
    : null;
  const details: ValidationDetail[] = [];

  if (
    targetStatus !== EnrollmentStatus.COMPLETED &&
    fields.completionDate !== null
  ) {
    details.push({
      field: 'completionDate',
      message: 'completionDate is only allowed when status is COMPLETED',
    });
  }
  if (
    targetStatus !== EnrollmentStatus.CANCELLED &&
    fields.cancellationDate !== null
  ) {
    details.push({
      field: 'cancellationDate',
      message: 'cancellationDate is only allowed when status is CANCELLED',
    });
  }
  if (
    targetStatus !== EnrollmentStatus.CANCELLED &&
    fields.cancellationReason !== null
  ) {
    details.push({
      field: 'cancellationReason',
      message: 'cancellationReason is only allowed when status is CANCELLED',
    });
  }

  if (targetStatus === EnrollmentStatus.COMPLETED) {
    if (fields.completionDate === null) {
      details.push({
        field: 'completionDate',
        message: 'completionDate is required when status is COMPLETED',
      });
    } else {
      validateEndDateBounds(
        details,
        'completionDate',
        fields.completionDate,
        enrollmentDateStr,
        now,
      );
    }
  } else if (targetStatus === EnrollmentStatus.CANCELLED) {
    if (fields.cancellationDate === null) {
      details.push({
        field: 'cancellationDate',
        message: 'cancellationDate is required when status is CANCELLED',
      });
    } else {
      validateEndDateBounds(
        details,
        'cancellationDate',
        fields.cancellationDate,
        enrollmentDateStr,
        now,
      );
    }
  }

  throwValidationDetailsIfAny(details);

  return {
    completionDate:
      targetStatus === EnrollmentStatus.COMPLETED
        ? fields.completionDate
        : null,
    cancellationDate:
      targetStatus === EnrollmentStatus.CANCELLED
        ? fields.cancellationDate
        : null,
    cancellationReason:
      targetStatus === EnrollmentStatus.CANCELLED
        ? fields.cancellationReason
        : null,
  };
}

function parseRawLifecycleFields(
  input: {
    readonly completionDate?: string | null;
    readonly cancellationDate?: string | null;
    readonly cancellationReason?: string | null;
    readonly historicalIntent?: boolean;
  },
  now: Date,
) {
  return {
    historicalIntent:
      validateOptionalBooleanField(
        input.historicalIntent,
        'historicalIntent',
      ) ?? false,
    completionDate:
      validateOptionalLifecycleDate(
        input.completionDate,
        'completionDate',
        now,
      ) ?? null,
    cancellationDate:
      validateOptionalLifecycleDate(
        input.cancellationDate,
        'cancellationDate',
        now,
      ) ?? null,
    cancellationReason:
      validateOptionalCancellationReason(input.cancellationReason) ?? null,
  };
}

function resolveLifecyclePipeline(
  status: EnrollmentStatus,
  input: {
    readonly historicalIntent?: boolean;
    readonly completionDate?: string | null;
    readonly cancellationDate?: string | null;
    readonly cancellationReason?: string | null;
  },
  enrollmentDate: Date | null,
  now: Date,
): ResolvedLifecycleFields {
  const parsed = parseRawLifecycleFields(input, now);
  const resolved = resolveTargetLifecycleFields(
    status,
    {
      completionDate: parsed.completionDate,
      cancellationDate: parsed.cancellationDate,
      cancellationReason: parsed.cancellationReason,
    },
    enrollmentDate,
    now,
  );
  return {
    status,
    historicalIntent: parsed.historicalIntent,
    ...resolved,
  };
}

export function resolveCreateLifecycleFields(
  input: {
    readonly status?: EnrollmentStatus;
    readonly historicalIntent?: boolean;
    readonly completionDate?: string | null;
    readonly cancellationDate?: string | null;
    readonly cancellationReason?: string | null;
  },
  enrollmentDate: Date,
  now: Date = new Date(),
): ResolvedLifecycleFields {
  const status =
    input.status !== undefined
      ? validateEnrollmentStatus(input.status)
      : EnrollmentStatus.ACTIVE;
  if (
    status !== EnrollmentStatus.ACTIVE &&
    validateOptionalBooleanField(input.historicalIntent, 'historicalIntent') !==
      true
  ) {
    throw validationError(
      'historicalIntent',
      'historicalIntent must be true when registering an enrollment directly as COMPLETED or CANCELLED',
    );
  }
  return resolveLifecyclePipeline(status, input, enrollmentDate, now);
}

export function resolveStatusTransitionFields(
  input: {
    readonly status: EnrollmentStatus;
    readonly historicalIntent?: boolean;
    readonly completionDate?: string | null;
    readonly cancellationDate?: string | null;
    readonly cancellationReason?: string | null;
  },
  enrollmentDate: Date | null,
  now: Date = new Date(),
): ResolvedLifecycleFields {
  const status = validateEnrollmentStatus(input.status);
  return resolveLifecyclePipeline(status, input, enrollmentDate, now);
}

export function resolveUpdatedLifecycleFields(
  current: {
    readonly status: EnrollmentStatus;
    readonly completionDate: Date | null;
    readonly cancellationDate: Date | null;
    readonly cancellationReason: string | null;
  },
  patch: {
    readonly completionDate?: Date | null;
    readonly cancellationDate?: Date | null;
    readonly cancellationReason?: string | null;
  },
  nextEnrollmentDate: Date,
  now: Date = new Date(),
): ResolvedUpdatedLifecycleFields {
  const details: ValidationDetail[] = [];
  if (
    current.status !== EnrollmentStatus.COMPLETED &&
    patch.completionDate !== undefined
  ) {
    details.push({
      field: 'completionDate',
      message: 'completionDate can only be updated when status is COMPLETED',
    });
  }
  if (
    current.status !== EnrollmentStatus.CANCELLED &&
    patch.cancellationDate !== undefined
  ) {
    details.push({
      field: 'cancellationDate',
      message: 'cancellationDate can only be updated when status is CANCELLED',
    });
  }
  if (
    current.status !== EnrollmentStatus.CANCELLED &&
    patch.cancellationReason !== undefined
  ) {
    details.push({
      field: 'cancellationReason',
      message:
        'cancellationReason can only be updated when status is CANCELLED',
    });
  }
  throwValidationDetailsIfAny(details);

  return resolveTargetLifecycleFields(
    current.status,
    {
      completionDate:
        patch.completionDate !== undefined
          ? patch.completionDate
          : current.completionDate,
      cancellationDate:
        patch.cancellationDate !== undefined
          ? patch.cancellationDate
          : current.cancellationDate,
      cancellationReason:
        patch.cancellationReason !== undefined
          ? patch.cancellationReason
          : current.cancellationReason,
    },
    nextEnrollmentDate,
    now,
  );
}

export function buildEnrollmentOrderBy(
  sortBy: EnrollmentSortField | undefined,
  sortOrder: SortDirection | undefined,
): Prisma.StudentEnrollmentOrderByWithRelationInput[] {
  const field = sortBy ?? 'enrollmentDate';
  if (!ENROLLMENT_SORT_FIELDS.includes(field)) {
    throw validationError('sortBy', 'Unsupported sortBy field');
  }
  const direction = sortOrder ?? 'desc';
  if (direction !== 'asc' && direction !== 'desc') {
    throw validationError('sortOrder', 'sortOrder must be asc or desc');
  }
  if (field === 'id') {
    return [{ id: direction }];
  }
  return [{ [field]: direction }, { id: 'asc' }];
}

export function enrollmentDepartmentNotInOperatingFacultyError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_DEPARTMENT_NOT_IN_OPERATING_FACULTY,
    'Enrollment department must belong to the operating faculty',
  );
}

export function enrollmentQualificationStudentMismatchError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_QUALIFICATION_STUDENT_MISMATCH,
    'Qualifying qualification must belong to the enrolled student',
  );
}

export function enrollmentQualificationIneligibleLevelError(
  enrollmentType: EnrollmentType,
  actualLevel: DegreeLevel,
): ApiError {
  const requiredLevel = requiredQualifyingDegreeLevel(enrollmentType);
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_QUALIFICATION_INELIGIBLE_LEVEL,
    `${enrollmentType} enrollment requires a ${requiredLevel} qualifying qualification, got ${actualLevel}`,
  );
}

export function enrollmentQualificationEquivalencyIneligibleError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_QUALIFICATION_EQUIVALENCY_INELIGIBLE,
    'Qualifying qualification equivalency status must be NOT_REQUIRED or APPROVED',
  );
}

export function studentActiveEnrollmentExistsError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.STUDENT_ACTIVE_ENROLLMENT_EXISTS,
    'Student already has an ACTIVE enrollment',
  );
}

export function enrollmentStatusUnchangedError(
  status: EnrollmentStatus,
): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_STATUS_UNCHANGED,
    `Enrollment status is already ${status}`,
  );
}

export function enrollmentAcademicSupervisorTypeConflictError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_ACADEMIC_SUPERVISOR_TYPE_CONFLICT,
    'Enrollment type cannot change away from PROFESSIONAL while an academic supervisor is assigned',
  );
}

export function enrollmentAcademicSupervisorNotProfessionalError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_ACADEMIC_SUPERVISOR_TYPE_CONFLICT,
    'Academic supervisors can only be assigned to PROFESSIONAL enrollments',
  );
}

export function academicSupervisorUnchangedError(
  supervisorId: number | null,
): ApiError {
  const message =
    supervisorId === null
      ? 'Enrollment does not currently have an academic supervisor assigned'
      : `Enrollment already has academic supervisor ${supervisorId} assigned`;
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ACADEMIC_SUPERVISOR_UNCHANGED,
    message,
  );
}

export function enrollmentEndedError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ENROLLMENT_ENDED,
    'Enrollment has ended; genuinely new appointments are not allowed. Submit historicalIntent=true only to correct the historical record.',
  );
}

export function academicSupervisorNotInternalError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.ACADEMIC_SUPERVISOR_NOT_INTERNAL,
    'Academic supervisor must be an INTERNAL supervisor',
  );
}

export function supervisorDeactivatedError(): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.SUPERVISOR_DEACTIVATED,
    'Deactivated supervisor cannot receive new appointments',
  );
}

export function academicSupervisorCorrectionConflictError(
  enrollmentIds: readonly number[],
): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.SUPERVISOR_CORRECTION_CONFLICT,
    'Supervisor is the current academic supervisor of a PROFESSIONAL enrollment and must remain INTERNAL; clear or replace that appointment first',
    { enrollmentIds },
  );
}

export function qualificationReferencedByEnrollmentError(
  message: string,
): ApiError {
  return new ApiError(
    HttpStatus.CONFLICT,
    ERROR_CODES.QUALIFICATION_REFERENCED_BY_ENROLLMENT,
    message,
  );
}
