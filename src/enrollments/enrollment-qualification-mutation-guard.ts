import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  QualificationMutationGuardRegistry,
  type QualificationMutationGuard,
} from '../students/qualification-mutation-guard';
import {
  isEligibleQualifyingEquivalency,
  qualificationReferencedByEnrollmentError,
  requiredQualifyingDegreeLevel,
} from './enrollments.validation';

export function createEnrollmentQualificationMutationGuard(): QualificationMutationGuard {
  return {
    name: 'enrollment-qualifying-qualification',
    async assertCanMutate(tx, context): Promise<void> {
      if (context.kind === 'ARCHIVE') {
        const referencing = await tx.studentEnrollment.findFirst({
          where: { qualifyingQualificationId: context.qualificationId },
          select: { id: true },
        });
        if (referencing) {
          throw qualificationReferencedByEnrollmentError(
            'Cannot archive a qualification referenced as the qualifying qualification of an enrollment; select another valid qualifying qualification on the enrollment first',
          );
        }
        return;
      }

      if (
        context.before.degreeLevel === context.next.degreeLevel &&
        context.before.equivalencyStatus === context.next.equivalencyStatus
      ) {
        return;
      }

      const referencingEnrollments = await tx.studentEnrollment.findMany({
        where: { qualifyingQualificationId: context.qualificationId },
        select: { enrollmentType: true },
        distinct: ['enrollmentType'],
      });
      if (referencingEnrollments.length === 0) {
        return;
      }

      const invalidatesEquivalency = !isEligibleQualifyingEquivalency(
        context.next.equivalencyStatus,
      );
      const invalidatesDegreeLevel = referencingEnrollments.some(
        (enrollment) =>
          requiredQualifyingDegreeLevel(enrollment.enrollmentType) !==
          context.next.degreeLevel,
      );
      if (invalidatesEquivalency || invalidatesDegreeLevel) {
        throw qualificationReferencedByEnrollmentError(
          'Cannot change degree level or equivalency status of a referenced qualifying qualification into ineligibility; select another valid qualifying qualification on the affected enrollment first',
        );
      }
    },
  };
}

@Injectable()
export class EnrollmentQualificationMutationGuard
  implements OnModuleInit, OnModuleDestroy
{
  private unregister?: () => void;

  constructor(private readonly registry: QualificationMutationGuardRegistry) {}

  onModuleInit(): void {
    this.unregister = this.registry.register(
      createEnrollmentQualificationMutationGuard(),
    );
  }

  onModuleDestroy(): void {
    this.unregister?.();
    this.unregister = undefined;
  }
}
