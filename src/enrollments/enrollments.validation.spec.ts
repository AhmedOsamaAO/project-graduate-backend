import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import {
  DegreeLevel,
  EnrollmentStatus,
  EnrollmentType,
  EquivalencyStatus,
} from '../generated/prisma/client';
import {
  buildEnrollmentOrderBy,
  isEligibleQualifyingEquivalency,
  requiredQualifyingDegreeLevel,
  resolveCreateLifecycleFields,
  resolveStatusTransitionFields,
  resolveUpdatedLifecycleFields,
  validateEnrollmentDate,
  validateEnrollmentStatus,
  validateEnrollmentType,
  validateOfficialNumber,
  validateOptionalBooleanField,
  validateOptionalCancellationReason,
  validateOptionalDateRangeFilter,
  validateOptionalEnrollmentStatusFilter,
  validateOptionalEnrollmentTypeFilter,
  validateOptionalLifecycleDate,
  validateOptionalOfficialNumberFilter,
} from './enrollments.validation';

function expectApiError(
  fn: () => unknown,
  expectedCode: string,
  expectedStatus?: number,
): ApiError {
  try {
    fn();
    throw new Error(`Expected ApiError(${expectedCode}), but succeeded`);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ApiError);
    const apiError = error as ApiError;
    expect(apiError.code).toBe(expectedCode);
    if (expectedStatus !== undefined) {
      expect(apiError.getStatus()).toBe(expectedStatus);
    }
    return apiError;
  }
}

describe('enrollments.validation', () => {
  const cairoNow = new Date('2026-11-28T22:30:00.000Z'); // Cairo date: 2026-11-29
  const enrollmentDate = new Date('2026-10-01T00:00:00.000Z');

  describe('enums and eligibility rules', () => {
    it('validates enrollment types, statuses, and optional filters', () => {
      for (const type of [
        EnrollmentType.MASTER,
        EnrollmentType.PHD,
        EnrollmentType.PROFESSIONAL,
      ]) {
        expect(validateEnrollmentType(type)).toBe(type);
        expect(validateOptionalEnrollmentTypeFilter(type)).toBe(type);
      }
      expect(validateOptionalEnrollmentTypeFilter(undefined)).toBeUndefined();
      expectApiError(
        () => validateEnrollmentType('DIPLOMA' as EnrollmentType),
        ERROR_CODES.VALIDATION_ERROR,
        400,
      );

      for (const status of [
        EnrollmentStatus.ACTIVE,
        EnrollmentStatus.COMPLETED,
        EnrollmentStatus.CANCELLED,
      ]) {
        expect(validateEnrollmentStatus(status)).toBe(status);
        expect(validateOptionalEnrollmentStatusFilter(status)).toBe(status);
      }
      expect(validateOptionalEnrollmentStatusFilter(undefined)).toBeUndefined();
      expectApiError(
        () => validateEnrollmentStatus('SUSPENDED' as EnrollmentStatus),
        ERROR_CODES.VALIDATION_ERROR,
        400,
      );
    });

    it('maps required qualifying degree level and eligible equivalency statuses', () => {
      expect(requiredQualifyingDegreeLevel(EnrollmentType.MASTER)).toBe(
        DegreeLevel.BACHELOR,
      );
      expect(requiredQualifyingDegreeLevel(EnrollmentType.PROFESSIONAL)).toBe(
        DegreeLevel.BACHELOR,
      );
      expect(requiredQualifyingDegreeLevel(EnrollmentType.PHD)).toBe(
        DegreeLevel.MASTER,
      );

      expect(
        isEligibleQualifyingEquivalency(EquivalencyStatus.NOT_REQUIRED),
      ).toBe(true);
      expect(isEligibleQualifyingEquivalency(EquivalencyStatus.APPROVED)).toBe(
        true,
      );
      for (const ineligible of [
        EquivalencyStatus.NOT_ASSESSED,
        EquivalencyStatus.REQUIRED,
        EquivalencyStatus.PENDING,
        EquivalencyStatus.REJECTED,
      ]) {
        expect(isEligibleQualifyingEquivalency(ineligible)).toBe(false);
      }
    });
  });

  describe('officialNumber, dates, cancellationReason, and booleans', () => {
    it('preserves leading zeros and enforces length and printable rules on officialNumber', () => {
      expect(validateOfficialNumber('  00042/2026  ')).toBe('00042/2026');
      expect(validateOptionalOfficialNumberFilter('  00042  ')).toBe('00042');
      expect(validateOptionalOfficialNumberFilter('   ')).toBeUndefined();

      expectApiError(
        () => validateOfficialNumber('   '),
        ERROR_CODES.VALIDATION_ERROR,
      );
      expectApiError(
        () => validateOfficialNumber('1'.repeat(101)),
        ERROR_CODES.VALIDATION_ERROR,
      );
      expectApiError(
        () => validateOfficialNumber('001\n23'),
        ERROR_CODES.VALIDATION_ERROR,
      );
      expectApiError(
        () => validateOptionalOfficialNumberFilter('1'.repeat(101)),
        ERROR_CODES.VALIDATION_ERROR,
      );
    });

    it('validates enrollmentDate and lifecycle dates against Africa/Cairo today', () => {
      // 2026-11-28T22:30:00Z is 2026-11-29 00:30 in Africa/Cairo
      expect(validateEnrollmentDate('2026-11-29', cairoNow).toISOString()).toBe(
        '2026-11-29T00:00:00.000Z',
      );
      expectApiError(
        () => validateEnrollmentDate('2026-11-30', cairoNow),
        ERROR_CODES.VALIDATION_ERROR,
      );
      expectApiError(
        () => validateEnrollmentDate('2025-02-29', cairoNow),
        ERROR_CODES.VALIDATION_ERROR,
      );
      expectApiError(
        () => validateEnrollmentDate(null as unknown as string, cairoNow),
        ERROR_CODES.VALIDATION_ERROR,
      );

      expect(
        validateOptionalLifecycleDate(undefined, 'completionDate', cairoNow),
      ).toBeUndefined();
      expect(
        validateOptionalLifecycleDate(null, 'completionDate', cairoNow),
      ).toBeNull();
      expect(
        validateOptionalLifecycleDate(
          '2026-11-29',
          'completionDate',
          cairoNow,
        )?.toISOString(),
      ).toBe('2026-11-29T00:00:00.000Z');
      expectApiError(
        () =>
          validateOptionalLifecycleDate(
            '2026-11-30',
            'cancellationDate',
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );
    });

    it('validates cancellationReason, date range filters, and optional booleans', () => {
      expect(validateOptionalCancellationReason(undefined)).toBeUndefined();
      expect(validateOptionalCancellationReason(null)).toBeNull();
      expect(validateOptionalCancellationReason('  Student withdrew  ')).toBe(
        'Student withdrew',
      );
      expectApiError(
        () => validateOptionalCancellationReason('   '),
        ERROR_CODES.VALIDATION_ERROR,
      );
      expectApiError(
        () => validateOptionalCancellationReason('r'.repeat(501)),
        ERROR_CODES.VALIDATION_ERROR,
      );

      expect(
        validateOptionalDateRangeFilter('2026-01-01', '2026-10-01'),
      ).toEqual({
        from: new Date('2026-01-01T00:00:00.000Z'),
        to: new Date('2026-10-01T00:00:00.000Z'),
      });
      expectApiError(
        () => validateOptionalDateRangeFilter('2026-10-02', '2026-10-01'),
        ERROR_CODES.VALIDATION_ERROR,
      );

      expect(
        validateOptionalBooleanField(undefined, 'historicalIntent'),
      ).toBeUndefined();
      expect(validateOptionalBooleanField(true, 'historicalIntent')).toBe(true);
      expectApiError(
        () =>
          validateOptionalBooleanField(
            'true' as unknown as boolean,
            'historicalIntent',
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );
    });
  });

  describe('lifecycle field resolution', () => {
    it('validates create lifecycle fields including explicit historical intent and date bounds', () => {
      expect(
        resolveCreateLifecycleFields({}, enrollmentDate, cairoNow),
      ).toEqual({
        status: EnrollmentStatus.ACTIVE,
        historicalIntent: false,
        completionDate: null,
        cancellationDate: null,
        cancellationReason: null,
      });

      expectApiError(
        () =>
          resolveCreateLifecycleFields(
            {
              status: EnrollmentStatus.ACTIVE,
              completionDate: '2026-10-15',
            },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );

      expectApiError(
        () =>
          resolveCreateLifecycleFields(
            {
              status: EnrollmentStatus.COMPLETED,
              completionDate: '2026-10-15',
            },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );

      expect(
        resolveCreateLifecycleFields(
          {
            status: EnrollmentStatus.COMPLETED,
            historicalIntent: true,
            completionDate: '2026-10-01',
          },
          enrollmentDate,
          cairoNow,
        ),
      ).toEqual({
        status: EnrollmentStatus.COMPLETED,
        historicalIntent: true,
        completionDate: enrollmentDate,
        cancellationDate: null,
        cancellationReason: null,
      });

      expect(
        resolveCreateLifecycleFields(
          {
            status: EnrollmentStatus.CANCELLED,
            historicalIntent: true,
            cancellationDate: '2026-11-29',
            cancellationReason: '  Entered by mistake  ',
          },
          enrollmentDate,
          cairoNow,
        ),
      ).toEqual({
        status: EnrollmentStatus.CANCELLED,
        historicalIntent: true,
        completionDate: null,
        cancellationDate: new Date('2026-11-29T00:00:00.000Z'),
        cancellationReason: 'Entered by mistake',
      });

      expectApiError(
        () =>
          resolveCreateLifecycleFields(
            {
              status: EnrollmentStatus.COMPLETED,
              historicalIntent: true,
              completionDate: '2026-09-30',
            },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );

      expectApiError(
        () =>
          resolveCreateLifecycleFields(
            {
              status: EnrollmentStatus.CANCELLED,
              historicalIntent: true,
              cancellationDate: '2026-10-15',
              completionDate: '2026-10-15',
            },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );
    });

    it('resolves status transition fields and clears obsolete values', () => {
      expect(
        resolveStatusTransitionFields(
          { status: EnrollmentStatus.ACTIVE },
          enrollmentDate,
          cairoNow,
        ),
      ).toEqual({
        status: EnrollmentStatus.ACTIVE,
        historicalIntent: false,
        completionDate: null,
        cancellationDate: null,
        cancellationReason: null,
      });

      expect(
        resolveStatusTransitionFields(
          {
            status: EnrollmentStatus.COMPLETED,
            completionDate: '2026-11-01',
            historicalIntent: true,
          },
          enrollmentDate,
          cairoNow,
        ),
      ).toEqual({
        status: EnrollmentStatus.COMPLETED,
        historicalIntent: true,
        completionDate: new Date('2026-11-01T00:00:00.000Z'),
        cancellationDate: null,
        cancellationReason: null,
      });

      expectApiError(
        () =>
          resolveStatusTransitionFields(
            {
              status: EnrollmentStatus.ACTIVE,
              cancellationReason: 'leftover',
            },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );

      expectApiError(
        () =>
          resolveStatusTransitionFields(
            {
              status: EnrollmentStatus.CANCELLED,
              cancellationDate: '2026-09-15',
            },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );
    });

    it('validates lifecycle updates on existing enrollments across enrollmentDate shifts', () => {
      const completedCurrent = {
        status: EnrollmentStatus.COMPLETED,
        completionDate: new Date('2026-11-01T00:00:00.000Z'),
        cancellationDate: null,
        cancellationReason: null,
      };

      expect(
        resolveUpdatedLifecycleFields(
          completedCurrent,
          { completionDate: new Date('2026-11-15T00:00:00.000Z') },
          enrollmentDate,
          cairoNow,
        ),
      ).toEqual({
        completionDate: new Date('2026-11-15T00:00:00.000Z'),
        cancellationDate: null,
        cancellationReason: null,
      });

      // Moving enrollmentDate past existing completionDate fails
      expectApiError(
        () =>
          resolveUpdatedLifecycleFields(
            completedCurrent,
            {},
            new Date('2026-11-05T00:00:00.000Z'),
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );

      // Clearing required completionDate on COMPLETED fails
      expectApiError(
        () =>
          resolveUpdatedLifecycleFields(
            completedCurrent,
            { completionDate: null },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );

      // Setting cancellationReason on ACTIVE fails
      expectApiError(
        () =>
          resolveUpdatedLifecycleFields(
            {
              status: EnrollmentStatus.ACTIVE,
              completionDate: null,
              cancellationDate: null,
              cancellationReason: null,
            },
            { cancellationReason: 'Not cancelled' },
            enrollmentDate,
            cairoNow,
          ),
        ERROR_CODES.VALIDATION_ERROR,
      );
    });
  });

  describe('sorting', () => {
    it('builds deterministic allowlisted sort clauses with id tie-breaker', () => {
      expect(buildEnrollmentOrderBy(undefined, undefined)).toEqual([
        { enrollmentDate: 'desc' },
        { id: 'asc' },
      ]);
      expect(buildEnrollmentOrderBy('officialNumber', 'asc')).toEqual([
        { officialNumber: 'asc' },
        { id: 'asc' },
      ]);
      expect(buildEnrollmentOrderBy('id', 'desc')).toEqual([{ id: 'desc' }]);
      expectApiError(
        () => buildEnrollmentOrderBy('unknown' as unknown as 'id', 'asc'),
        ERROR_CODES.VALIDATION_ERROR,
      );
      expectApiError(
        () => buildEnrollmentOrderBy('id', 'random' as unknown as 'asc'),
        ERROR_CODES.VALIDATION_ERROR,
      );
    });
  });
});
