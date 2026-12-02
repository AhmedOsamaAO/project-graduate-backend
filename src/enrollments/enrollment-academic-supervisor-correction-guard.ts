import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { SupervisorAffiliation } from '../generated/prisma/client';
import {
  SupervisorCorrectionGuardRegistry,
  type SupervisorCorrectionGuard,
} from '../supervisors/supervisor-correction-guard';
import { academicSupervisorCorrectionConflictError } from './enrollments.validation';

export function createEnrollmentAcademicSupervisorCorrectionGuard(): SupervisorCorrectionGuard {
  return {
    name: 'enrollment-academic-supervisor',
    async assertCanCorrect(tx, context): Promise<void> {
      // Professional academic supervisors may hold any supported rank and any
      // operating-faculty department, so only losing INTERNAL affiliation can
      // leave an existing appointment incompatible.
      if (context.next.affiliation === SupervisorAffiliation.INTERNAL) {
        return;
      }

      const referencing = await tx.studentEnrollment.findMany({
        where: { academicSupervisorId: context.supervisorId },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: 20,
      });
      if (referencing.length > 0) {
        throw academicSupervisorCorrectionConflictError(
          referencing.map((row) => row.id),
        );
      }
    },
  };
}

@Injectable()
export class EnrollmentAcademicSupervisorCorrectionGuard
  implements OnModuleInit, OnModuleDestroy
{
  private unregister?: () => void;

  constructor(private readonly registry: SupervisorCorrectionGuardRegistry) {}

  onModuleInit(): void {
    this.unregister = this.registry.register(
      createEnrollmentAcademicSupervisorCorrectionGuard(),
    );
  }

  onModuleDestroy(): void {
    this.unregister?.();
    this.unregister = undefined;
  }
}
