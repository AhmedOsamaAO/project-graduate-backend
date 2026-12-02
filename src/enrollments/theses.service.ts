import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  appendStaffRecordHistory,
  type StaffActor,
} from '../change-history/change-history';
import { ChangeHistoryService } from '../change-history/change-history.service';
import { ApiError } from '../common/errors/api-error';
import { ERROR_CODES } from '../common/errors/error-codes';
import { createPage } from '../common/http/page';
import {
  Prisma,
  type StudentEnrollment,
  type Thesis,
} from '../generated/prisma/client';
import { isUniqueConstraintError } from '../prisma/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { TransactionRunner } from '../prisma/transaction-runner';
import { StudentsService } from '../students/students.service';
import {
  normalizePagination,
  notFoundError,
  validateOptionalOfficeDate,
  validatePositiveInt4,
  validationError,
} from '../students/students.validation';
import { ENROLLMENTS_CLOCK, type EnrollmentClock } from './enrollments.service';
import {
  enrollmentEndedError,
  validateOptionalBooleanField,
} from './enrollments.validation';
import { assertThesisDateInEnrollment } from './thesis-enrollment';
import {
  assertAppointmentEligible,
  assertExactlyOneMain,
  assertTeamFitsEnrollment,
  validateTeam,
  type TeamMember,
} from './thesis-team';
import { validateThesisTitle } from './thesis-title';
import { thesisView } from './theses.views';

interface ThesisFields {
  titleAr: string;
  titleEn: string;
  registrationDate: string;
}
interface HistoricalCommand {
  historicalIntent?: boolean;
}
interface VersionedCommand extends HistoricalCommand {
  expectedVersion: number;
}
interface ThesisQuery {
  includeArchivedStudent?: boolean;
  page?: number;
  pageSize?: number;
}

const teamInclude = {
  team: {
    select: { supervisorId: true, role: true },
    orderBy: { supervisorId: 'asc' },
  },
} as const;
type ThesisWithTeam = Thesis & { team: TeamMember[] };

@Injectable()
export class ThesesService {
  private readonly transactions: TransactionRunner;
  constructor(
    private readonly prisma: PrismaService,
    private readonly students: StudentsService,
    private readonly changeHistory: ChangeHistoryService,
    @Inject(ENROLLMENTS_CLOCK) private readonly clock: EnrollmentClock,
  ) {
    this.transactions = new TransactionRunner(prisma);
  }

  async register(
    actor: StaffActor,
    enrollmentId: number,
    input: ThesisFields & HistoricalCommand & { team: TeamMember[] },
  ) {
    validatePositiveInt4(enrollmentId, 'enrollmentId');
    const command = {
      titleAr: validateThesisTitle(input.titleAr, 'titleAr'),
      titleEn: validateThesisTitle(input.titleEn, 'titleEn'),
      registrationDate: this.registrationDate(input.registrationDate),
      team: validateTeam(input.team),
      historicalIntent: validateOptionalBooleanField(
        input.historicalIntent,
        'historicalIntent',
      ),
    };
    return this.transactions.run(command, async (tx, data) => {
      const enrollment = await this.mutableEnrollment(tx, enrollmentId);
      assertHistoricalIntentIfEnded(enrollment.status, data.historicalIntent);
      assertThesisDateInEnrollment(data.registrationDate, enrollment);
      await assertTeamInTx(tx, enrollment, data.team, []);
      let created: ThesisWithTeam;
      try {
        created = await tx.thesis.create({
          data: {
            enrollmentId,
            titleAr: data.titleAr,
            titleEn: data.titleEn,
            registrationDate: data.registrationDate,
            team: { createMany: { data: data.team } },
          },
          include: teamInclude,
        });
      } catch (error) {
        if (!isUniqueConstraintError(error)) throw error;
        throw new ApiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.THESIS_ALREADY_REGISTERED,
          'Withdraw the existing thesis before registering a replacement',
        );
      }
      return recordThesisChange(
        tx,
        actor,
        'CREATED',
        null,
        created,
        data.historicalIntent,
      );
    });
  }

  async replaceTeam(
    actor: StaffActor,
    id: number,
    input: VersionedCommand & { team: TeamMember[] },
  ) {
    const team = validateTeam(input.team);
    return this.update(
      actor,
      id,
      input,
      'UPDATED',
      async (tx, before, enrollment) => {
        await assertTeamInTx(tx, enrollment, team, before.team);
        // Remove the old MAIN before inserting its replacement. No other transaction
        // observes these intermediate rows, and a failed history append rolls it all back.
        await tx.thesisSupervisor.deleteMany({ where: { thesisId: id } });
        return { team: { createMany: { data: team } } };
      },
    );
  }

  async correct(
    actor: StaffActor,
    id: number,
    input: VersionedCommand & Partial<ThesisFields>,
  ) {
    const { titleAr, titleEn, registrationDate } = input;
    if (
      titleAr === undefined &&
      titleEn === undefined &&
      registrationDate === undefined
    ) {
      throw validationError(
        'body',
        'Supply a title or registration date to correct',
      );
    }
    const fields = {
      titleAr:
        titleAr === undefined
          ? undefined
          : validateThesisTitle(titleAr, 'titleAr'),
      titleEn:
        titleEn === undefined
          ? undefined
          : validateThesisTitle(titleEn, 'titleEn'),
      registrationDate:
        registrationDate === undefined
          ? undefined
          : this.registrationDate(registrationDate),
    };
    return this.update(
      actor,
      id,
      input,
      'UPDATED',
      (_tx, before, enrollment) => {
        assertThesisDateInEnrollment(
          fields.registrationDate ?? before.registrationDate,
          enrollment,
        );
        return fields;
      },
    );
  }

  async withdraw(actor: StaffActor, id: number, input: VersionedCommand) {
    return this.update(actor, id, input, 'WITHDRAWN', (_tx, before) => {
      if (before.withdrawnAt)
        throw new ApiError(
          HttpStatus.CONFLICT,
          ERROR_CODES.THESIS_ALREADY_WITHDRAWN,
          'Thesis is already withdrawn',
        );
      return { withdrawnAt: this.clock.now() };
    });
  }

  async get(
    id: number,
    query: Pick<ThesisQuery, 'includeArchivedStudent'> = {},
  ) {
    validatePositiveInt4(id, 'id');
    const row = await this.prisma.$transaction(
      (tx) =>
        tx.thesis.findFirst({
          where: { id, enrollment: visibleEnrollment(query) },
          include: teamInclude,
        }),
      { isolationLevel: 'RepeatableRead' },
    );
    if (!row) throw notFoundError('Thesis not found');
    return thesisView(row);
  }

  async list(
    enrollmentId: number,
    query: ThesisQuery & { includeWithdrawn?: boolean } = {},
  ) {
    validatePositiveInt4(enrollmentId, 'enrollmentId');
    const { page, pageSize } = normalizePagination(query);
    const includeWithdrawn = validateOptionalBooleanField(
      query.includeWithdrawn,
      'includeWithdrawn',
    );
    const where = {
      enrollmentId,
      withdrawnAt: includeWithdrawn ? undefined : null,
    };
    return this.prisma.$transaction(
      async (tx) => {
        const owner = await tx.studentEnrollment.findFirst({
          where: { id: enrollmentId, ...visibleEnrollment(query) },
          select: { id: true },
        });
        if (!owner) throw notFoundError('Enrollment not found');
        const total = await tx.thesis.count({ where });
        const rows = await tx.thesis.findMany({
          where,
          include: teamInclude,
          orderBy: { id: 'desc' },
          take: pageSize,
          skip: (page - 1) * pageSize,
        });
        return createPage(rows.map(thesisView), total, page, pageSize);
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async history(id: number, query: ThesisQuery = {}) {
    validatePositiveInt4(id, 'id');
    const pagination = normalizePagination(query);
    const thesis = await this.prisma.thesis.findFirst({
      where: { id, enrollment: visibleEnrollment(query) },
      select: { id: true },
    });
    if (!thesis) throw notFoundError('Thesis not found');
    return this.changeHistory.listRecordHistory('THESIS', id, pagination, () =>
      Promise.resolve(true),
    );
  }

  private registrationDate(value: string) {
    const date = validateOptionalOfficeDate(
      value,
      'registrationDate',
      this.clock.now(),
    );
    if (!date)
      throw validationError(
        'registrationDate',
        'Registration date is required',
      );
    return date;
  }

  private async mutableEnrollment(tx: Prisma.TransactionClient, id: number) {
    const enrollment = await tx.studentEnrollment.findUnique({ where: { id } });
    if (!enrollment) throw notFoundError('Enrollment not found');
    await this.students.assertActiveStudentInTx(tx, enrollment.studentId);
    await tx.$queryRaw`SELECT id FROM student_enrollment WHERE id = ${id} FOR SHARE`;
    return enrollment;
  }

  private update(
    actor: StaffActor,
    id: number,
    input: VersionedCommand,
    action: 'UPDATED' | 'WITHDRAWN',
    changes: (
      tx: Prisma.TransactionClient,
      before: ThesisWithTeam,
      enrollment: StudentEnrollment,
    ) => Prisma.ThesisUpdateInput | Promise<Prisma.ThesisUpdateInput>,
  ) {
    validatePositiveInt4(id, 'id');
    const expectedVersion = validatePositiveInt4(
      input.expectedVersion,
      'expectedVersion',
    );
    const historicalIntent = validateOptionalBooleanField(
      input.historicalIntent,
      'historicalIntent',
    );
    return this.transactions.run(
      { expectedVersion, historicalIntent },
      async (tx, command) => {
        const target = await tx.thesis.findUnique({
          where: { id },
          select: { enrollmentId: true },
        });
        if (!target) throw notFoundError('Thesis not found');
        const enrollment = await this.mutableEnrollment(
          tx,
          target.enrollmentId,
        );
        await tx.$queryRaw`SELECT id FROM thesis WHERE id = ${id} FOR UPDATE`;
        const before = await tx.thesis.findUniqueOrThrow({
          where: { id },
          include: teamInclude,
        });
        if (before.version !== command.expectedVersion)
          throw new ApiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.STALE_VERSION,
            'Thesis has changed; refresh and retry with its current version',
          );
        assertHistoricalIntentIfEnded(
          enrollment.status,
          command.historicalIntent,
        );
        if (
          action === 'UPDATED' &&
          before.withdrawnAt &&
          !command.historicalIntent
        ) {
          throw new ApiError(
            HttpStatus.CONFLICT,
            ERROR_CODES.THESIS_WITHDRAWN,
            'Correcting a withdrawn thesis requires historicalIntent=true',
          );
        }
        const data = await changes(tx, before, enrollment);
        const after = await tx.thesis.update({
          where: { id },
          data: { ...data, version: { increment: 1 } },
          include: teamInclude,
        });
        return recordThesisChange(
          tx,
          actor,
          action,
          before,
          after,
          command.historicalIntent,
        );
      },
    );
  }
}

function visibleEnrollment(
  query: Pick<ThesisQuery, 'includeArchivedStudent'>,
): Prisma.StudentEnrollmentWhereInput {
  return validateOptionalBooleanField(
    query.includeArchivedStudent,
    'includeArchivedStudent',
  )
    ? {}
    : { student: { archivedAt: null } };
}

function assertHistoricalIntentIfEnded(
  status: StudentEnrollment['status'],
  historicalIntent?: boolean,
) {
  if (status !== 'ACTIVE' && !historicalIntent) throw enrollmentEndedError();
}

async function assertTeamInTx(
  tx: Prisma.TransactionClient,
  enrollment: StudentEnrollment,
  team: TeamMember[],
  current: TeamMember[],
) {
  assertTeamFitsEnrollment(enrollment.enrollmentType, team.length);
  assertExactlyOneMain(team);
  const ids = team.map((member) => member.supervisorId);
  const supervisors = await tx.supervisor.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      affiliation: true,
      academicRank: true,
      deactivatedAt: true,
      externalApprovalStatus: true,
    },
  });
  for (const member of team) {
    const supervisor = supervisors.find(
      (row) => row.id === member.supervisorId,
    );
    if (!supervisor) throw notFoundError('Supervisor not found');
    const previous = current.find(
      (row) => row.supervisorId === member.supervisorId,
    );
    assertAppointmentEligible(supervisor, member.role, previous?.role);
  }
}

async function recordThesisChange(
  tx: Prisma.TransactionClient,
  actor: StaffActor,
  action: 'CREATED' | 'UPDATED' | 'WITHDRAWN',
  before: ThesisWithTeam | null,
  after: ThesisWithTeam,
  historicalIntent?: boolean,
) {
  const view = thesisView(after);
  await appendStaffRecordHistory(tx, actor, {
    recordType: 'THESIS',
    recordId: after.id,
    action,
    before: before ? thesisView(before) : null,
    after: historicalIntent ? { ...view, historicalIntent } : view,
  });
  return view;
}
