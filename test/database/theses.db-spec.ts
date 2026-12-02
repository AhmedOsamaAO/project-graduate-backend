import type { INestApplication } from '@nestjs/common';
import { createApplication } from '../../src/bootstrap';
import { ThesesService } from '../../src/enrollments/theses.service';
import { EnrollmentsService } from '../../src/enrollments/enrollments.service';
import { SupervisorsService } from '../../src/supervisors/supervisors.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import {
  createTestEnvironment,
  type TestEnvironment,
} from '../support/test-environment';

describe('thesis registration and supervision (PostgreSQL)', () => {
  let env: TestEnvironment;
  let app: INestApplication;
  let db: PrismaService;
  let theses: ThesesService;
  let actor: { staffUserId: number };
  let departmentId: number;
  let nextStudent = 0;
  const titles = {
    titleAr: 'عنوان الرسالة',
    titleEn: 'Thesis title',
    registrationDate: '2025-03-01',
  };
  const main = (supervisorId: number) => ({
    supervisorId,
    role: 'MAIN' as const,
  });
  const co = (supervisorId: number) => ({
    supervisorId,
    role: 'CO_SUPERVISOR' as const,
  });

  beforeAll(async () => {
    env = await createTestEnvironment();
    app = await createApplication();
    db = app.get(PrismaService);
    theses = app.get(ThesesService);
    const staff = await db.staffUser.create({
      data: {
        username: 'thesis.staff',
        fullName: 'Thesis Staff',
        passwordHash: 'unused',
      },
    });
    actor = { staffUserId: staff.id };
    departmentId = (
      await db.department.create({
        data: { name: 'Thesis Studies', facultyId: 1 },
      })
    ).id;
  });
  afterAll(async () => {
    await app?.close();
    await env?.close();
  });

  async function enrollment(
    enrollmentType: 'MASTER' | 'PHD' | 'PROFESSIONAL' = 'MASTER',
  ) {
    const student = await db.student.create({
      data: {
        fullName: 'Thesis Student',
        nationalId: String(++nextStudent).padStart(14, '0'),
      },
    });
    const qualification = await db.studentQualification.create({
      data: {
        studentId: student.id,
        degreeLevel: enrollmentType === 'PHD' ? 'MASTER' : 'BACHELOR',
        equivalencyStatus: 'NOT_REQUIRED',
      },
    });
    return db.studentEnrollment.create({
      data: {
        enrollmentType,
        departmentId,
        studentId: student.id,
        qualifyingQualificationId: qualification.id,
        officialNumber: '001',
        enrollmentDate: new Date('2025-01-01'),
      },
    });
  }

  async function professor() {
    return (
      await db.supervisor.create({
        data: {
          fullName: 'Thesis Supervisor',
          affiliation: 'INTERNAL',
          academicRank: 'PROFESSOR',
          departmentId,
        },
      })
    ).id;
  }

  it('commits only one competing registration and one complete team per expected version', async () => {
    const owner = await enrollment();
    const [originalLead, firstCandidate, secondCandidate] = await Promise.all([
      professor(),
      professor(),
      professor(),
    ]);
    const register = () =>
      theses.register(actor, owner.id, {
        ...titles,
        team: [main(originalLead)],
      });
    const creations = await Promise.allSettled([register(), register()]);
    expect(creations.filter((r) => r.status === 'rejected')).toMatchObject([
      { reason: { code: 'THESIS_ALREADY_REGISTERED' } },
    ]);
    const thesis = creations.find((r) => r.status === 'fulfilled')!.value;
    const edit = (id: number) =>
      theses.replaceTeam(actor, thesis.id, {
        expectedVersion: 1,
        team: [main(id), co(originalLead)],
      });
    const edits = await Promise.allSettled([
      edit(firstCandidate),
      edit(secondCandidate),
    ]);
    expect(edits.filter((r) => r.status === 'rejected')).toMatchObject([
      { reason: { code: 'STALE_VERSION' } },
    ]);
    const winner = edits.find((r) => r.status === 'fulfilled')!.value;
    expect(winner.version).toBe(2);
    expect(winner.team).toHaveLength(2);
    expect(await theses.get(thesis.id)).toEqual(winner);
    const history = await theses.history(thesis.id);
    expect(history.total).toBe(2);
    expect(history.items[0]).toMatchObject({
      before: { team: [main(originalLead)] },
      after: { team: winner.team },
      staffUser: { id: actor.staffUserId },
    });
  });

  it('cannot register a main supervisor concurrently with an incompatible rank correction', async () => {
    const owner = await enrollment();
    const id = await professor();
    const supervisors = app.get(SupervisorsService);
    const results = await Promise.allSettled([
      theses.register(actor, owner.id, { ...titles, team: [main(id)] }),
      supervisors.updateSupervisor(actor, id, {
        expectedVersion: 1,
        academicRank: 'LECTURER',
      }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    if (results[0].status === 'fulfilled') {
      expect(results[1]).toMatchObject({
        reason: { code: 'SUPERVISOR_CORRECTION_CONFLICT' },
      });
    } else {
      expect(results[0]).toMatchObject({
        reason: { code: 'THESIS_SUPERVISOR_INELIGIBLE' },
      });
    }
  });

  it('rejects corrections to enrollment type or dates that invalidate a linked thesis', async () => {
    const owner = await enrollment();
    await theses.register(actor, owner.id, {
      ...titles,
      team: [main(await professor())],
    });
    const enrollments = app.get(EnrollmentsService);
    await expect(
      enrollments.updateEnrollment(actor, owner.id, {
        expectedVersion: 1,
        enrollmentType: 'PROFESSIONAL',
      }),
    ).rejects.toMatchObject({ code: 'THESIS_ENROLLMENT_INELIGIBLE' });
    await expect(
      enrollments.updateEnrollment(actor, owner.id, {
        expectedVersion: 1,
        enrollmentDate: '2025-03-02',
      }),
    ).rejects.toMatchObject({ code: 'THESIS_REGISTRATION_DATE_CONFLICT' });
    await expect(
      enrollments.changeEnrollmentStatus(actor, owner.id, {
        expectedVersion: 1,
        status: 'COMPLETED',
        completionDate: '2025-02-28',
      }),
    ).rejects.toMatchObject({ code: 'THESIS_REGISTRATION_DATE_CONFLICT' });
  });

  it('preserves withdrawn appointments until explicitly corrected with historical intent', async () => {
    const owner = await enrollment();
    const originalLead = await professor();
    const otherLead = await professor();
    const thesis = await theses.register(actor, owner.id, {
      ...titles,
      team: [main(originalLead)],
    });
    const withdrawn = await theses.withdraw(actor, thesis.id, {
      expectedVersion: 1,
    });
    await theses.register(actor, owner.id, {
      ...titles,
      team: [main(otherLead)],
    });
    const supervisors = app.get(SupervisorsService);
    const demote = () =>
      supervisors.updateSupervisor(actor, originalLead, {
        expectedVersion: 1,
        academicRank: 'LECTURER',
      });
    await expect(demote()).rejects.toMatchObject({
      code: 'SUPERVISOR_CORRECTION_CONFLICT',
    });
    await expect(
      theses.correct(actor, thesis.id, {
        expectedVersion: 2,
        titleAr: 'تصحيح',
      }),
    ).rejects.toMatchObject({ code: 'THESIS_WITHDRAWN' });
    const change = { expectedVersion: 2, team: [main(otherLead)] };
    await expect(
      theses.replaceTeam(actor, thesis.id, change),
    ).rejects.toMatchObject({ code: 'THESIS_WITHDRAWN' });
    const corrected = await theses.replaceTeam(actor, thesis.id, {
      ...change,
      historicalIntent: true,
    });
    expect(corrected).toMatchObject({
      version: 3,
      withdrawnAt: withdrawn.withdrawnAt,
      team: change.team,
    });
    expect((await theses.history(thesis.id)).items[0].after).toMatchObject({
      historicalIntent: true,
    });
    await expect(demote()).resolves.toMatchObject({ academicRank: 'LECTURER' });
  });

  it.each(['COMPLETED', 'CANCELLED'] as const)(
    'requires historical intent and a date within a %s enrollment for historical entry',
    async (status) => {
      const owner = await enrollment('PHD');
      const team = [
        main(await professor()),
        co(await professor()),
        co(await professor()),
        co(await professor()),
      ];
      const end = '2025-03-01';
      await app
        .get(EnrollmentsService)
        .changeEnrollmentStatus(actor, owner.id, {
          expectedVersion: 1,
          status,
          ...(status === 'COMPLETED'
            ? { completionDate: end }
            : { cancellationDate: end }),
        });
      const body = { ...titles, team };
      await expect(
        theses.register(actor, owner.id, body),
      ).rejects.toMatchObject({ code: 'ENROLLMENT_ENDED' });
      for (const date of ['2024-12-31', '2025-03-02']) {
        await expect(
          theses.register(actor, owner.id, {
            ...body,
            registrationDate: date,
            historicalIntent: true,
          }),
        ).rejects.toMatchObject({ code: 'THESIS_REGISTRATION_DATE_CONFLICT' });
      }
      const thesis = await theses.register(actor, owner.id, {
        ...body,
        historicalIntent: true,
      });
      expect(thesis.team).toEqual(team);
      const replacement = [main(await professor())];
      await expect(
        theses.replaceTeam(actor, thesis.id, {
          expectedVersion: 1,
          team: replacement,
        }),
      ).rejects.toMatchObject({ code: 'ENROLLMENT_ENDED' });
      await expect(
        theses.replaceTeam(actor, thesis.id, {
          expectedVersion: 1,
          team: replacement,
          historicalIntent: true,
        }),
      ).resolves.toMatchObject({ team: replacement });
      const history = await theses.history(thesis.id);
      expect(history.items.map((row) => row.after)).toEqual([
        expect.objectContaining({ historicalIntent: true }),
        expect.objectContaining({ historicalIntent: true }),
      ]);
    },
  );

  it('retains deactivated members only in their existing roles, and rolls failed edits back with their history', async () => {
    const owner = await enrollment();
    const [lead, retainedCoSupervisor, extraCoSupervisor, alternateLead] =
      await Promise.all([professor(), professor(), professor(), professor()]);
    const team = [main(lead), co(retainedCoSupervisor)];
    const thesis = await theses.register(actor, owner.id, { ...titles, team });
    const supervisors = app.get(SupervisorsService);
    await expect(
      supervisors.updateSupervisor(actor, retainedCoSupervisor, {
        expectedVersion: 1,
        affiliation: 'EXTERNAL',
        workplace: 'Other faculty',
      }),
    ).rejects.toMatchObject({ code: 'SUPERVISOR_CORRECTION_CONFLICT' });
    await supervisors.deactivateSupervisor(actor, retainedCoSupervisor, 1);
    const edit = (expectedVersion: number, members: typeof thesis.team) =>
      theses.replaceTeam(actor, thesis.id, { expectedVersion, team: members });
    await expect(
      edit(1, [main(retainedCoSupervisor), co(lead)]),
    ).rejects.toMatchObject({
      code: 'SUPERVISOR_DEACTIVATED',
    });
    await expect(
      edit(1, [...team, co(extraCoSupervisor), co(alternateLead)]),
    ).rejects.toMatchObject({
      code: 'THESIS_TEAM_SIZE',
    });
    const retained = await edit(1, [...team, co(extraCoSupervisor)]);
    await expect(
      theses.replaceTeam({ staffUserId: 2147483647 }, thesis.id, {
        expectedVersion: 2,
        team: [main(alternateLead)],
      }),
    ).rejects.toThrow();
    expect(await theses.get(thesis.id)).toEqual(retained);
    expect((await theses.history(thesis.id)).total).toBe(2);
    await edit(2, [main(lead)]);
    await expect(edit(3, team)).rejects.toMatchObject({
      code: 'SUPERVISOR_DEACTIVATED',
    });
  });

  it('enforces immutable ownership, unique memberships, a single main row, and preservation at the SQL boundary', async () => {
    const owner = await enrollment();
    const other = await enrollment();
    const lead = await professor();
    const additional = await professor();
    const thesis = await theses.register(actor, owner.id, {
      ...titles,
      team: [main(lead)],
    });
    await expect(
      db.thesis.update({
        where: { id: thesis.id },
        data: { enrollmentId: other.id },
      }),
    ).rejects.toThrow();
    await expect(
      db.thesisSupervisor.create({
        data: { thesisId: thesis.id, ...co(lead) },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      db.thesisSupervisor.create({
        data: { thesisId: thesis.id, ...main(additional) },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      db.thesisSupervisor.create({
        data: { thesisId: thesis.id, ...co(2147483647) },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
    await expect(
      db.thesis.delete({ where: { id: thesis.id } }),
    ).rejects.toThrow();
    expect(await theses.get(thesis.id)).toEqual(thesis);
  });
});
