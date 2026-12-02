import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import type { Prisma, StudentEnrollment } from '../generated/prisma/client';
import { assertTeamFitsEnrollment } from './thesis-team';

type EnrollmentBounds = Pick<
  StudentEnrollment,
  'enrollmentDate' | 'completionDate' | 'cancellationDate'
>;

export function assertThesisDateInEnrollment(
  date: Date,
  enrollment: EnrollmentBounds,
) {
  const end = enrollment.completionDate ?? enrollment.cancellationDate;
  if (date < enrollment.enrollmentDate || (end && date > end)) {
    throw new ApiError(
      HttpStatus.CONFLICT,
      ERROR_CODES.THESIS_REGISTRATION_DATE_CONFLICT,
      'Thesis registration must fall within the enrollment dates',
    );
  }
}

/** An enrollment correction cannot rewrite or invalidate a linked thesis. */
export async function assertLinkedThesesFit(
  tx: Prisma.TransactionClient,
  enrollmentId: number,
  next: EnrollmentBounds & Pick<StudentEnrollment, 'enrollmentType'>,
) {
  const theses = await tx.thesis.findMany({
    where: { enrollmentId },
    select: { registrationDate: true, _count: { select: { team: true } } },
  });
  for (const thesis of theses) {
    assertThesisDateInEnrollment(thesis.registrationDate, next);
    assertTeamFitsEnrollment(next.enrollmentType, thesis._count.team);
  }
}
