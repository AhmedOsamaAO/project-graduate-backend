import {
  HttpStatus,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import type { Prisma } from '../generated/prisma/client';
import {
  SupervisorCorrectionGuardRegistry,
  type SupervisorCorrectionContext,
  type SupervisorCorrectionGuard,
} from '../supervisors/supervisor-correction-guard';
import { canLeadThesis } from './thesis-team';

@Injectable()
export class ThesisSupervisorCorrectionGuard
  implements SupervisorCorrectionGuard, OnModuleInit, OnModuleDestroy
{
  readonly name = 'thesis-supervisor';
  private unregister?: () => void;
  constructor(private readonly registry: SupervisorCorrectionGuardRegistry) {}
  onModuleInit() {
    this.unregister = this.registry.register(this);
  }
  onModuleDestroy() {
    this.unregister?.();
  }

  async assertCanCorrect(
    tx: Prisma.TransactionClient,
    { before, next, supervisorId }: SupervisorCorrectionContext,
  ) {
    if (
      before.academicRank === next.academicRank &&
      before.affiliation === next.affiliation
    )
      return;
    if (canLeadThesis(next)) return;

    // An internal co-supervisor becoming external has never held external approval
    // for the retained appointment. Losing approval *after* appointment is allowed.
    const becomingExternal =
      before.affiliation === 'INTERNAL' && next.affiliation === 'EXTERNAL';
    const membership = await tx.thesisSupervisor.findFirst({
      where: { supervisorId, role: becomingExternal ? undefined : 'MAIN' },
      select: { thesisId: true },
      orderBy: { thesisId: 'asc' },
    });
    if (membership)
      throw new ApiError(
        HttpStatus.CONFLICT,
        ERROR_CODES.SUPERVISOR_CORRECTION_CONFLICT,
        'Correct the incompatible thesis appointment before changing this supervisor’s rank or affiliation',
        { thesisId: membership.thesisId },
      );
  }
}
