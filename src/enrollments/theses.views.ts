import { formatCalendarDate } from '../common/dates/office-calendar';
import type { Thesis } from '../generated/prisma/client';
import type { TeamMember } from './thesis-team';

export function thesisView(row: Thesis & { team: TeamMember[] }) {
  return {
    id: row.id,
    enrollmentId: row.enrollmentId,
    titleAr: row.titleAr,
    titleEn: row.titleEn,
    registrationDate: formatCalendarDate(row.registrationDate),
    team: row.team.map(({ supervisorId, role }) => ({ supervisorId, role })),
    withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export type ThesisView = ReturnType<typeof thesisView>;
