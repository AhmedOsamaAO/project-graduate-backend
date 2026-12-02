import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { DocumentAvailability, type Prisma } from '../generated/prisma/client';
import { QualificationMutationGuardRegistry } from '../students/qualification-mutation-guard';
import { StudentArchiveGuardRegistry } from '../students/student-archive-guard';
import { documentDeletePendingError } from './documents.validation';

@Injectable()
export class PendingDocumentDeletionGuard
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly unregister: Array<() => void> = [];

  constructor(
    private readonly students: StudentArchiveGuardRegistry,
    private readonly qualifications: QualificationMutationGuardRegistry,
  ) {}

  onModuleInit(): void {
    this.unregister.push(
      this.students.register({
        name: PendingDocumentDeletionGuard.name,
        assertCanArchive: (tx, studentId) =>
          this.assertNoPendingDeletion(tx, { studentId }),
      }),
      this.qualifications.register({
        name: PendingDocumentDeletionGuard.name,
        assertCanMutate: async (tx, context) => {
          if (context.kind === 'ARCHIVE') {
            await this.assertNoPendingDeletion(tx, {
              qualificationId: context.qualificationId,
            });
          }
        },
      }),
    );
  }

  onApplicationShutdown(): void {
    for (const unregister of this.unregister) unregister();
  }

  private async assertNoPendingDeletion(
    tx: Prisma.TransactionClient,
    owner: { studentId: number } | { qualificationId: number },
  ): Promise<void> {
    const pending = await tx.document.findFirst({
      where: { ...owner, availability: DocumentAvailability.DELETE_PENDING },
      select: { id: true },
    });
    if (pending) throw documentDeletePendingError();
  }
}
