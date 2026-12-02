import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client';
import { spawnCrashWorker } from '../support/spawn-crash-worker';
import { withAdminClient } from '../support/test-database';
import { createTestEnvironment } from '../support/test-environment';

const run = (mode: string, ...args: string[]) =>
  promisify(execFile)(
    process.execPath,
    [
      '-r',
      './test/support/ts-node-prisma-loader.cjs',
      'src/demo/synthetic-demo-main.ts',
      ...args,
    ],
    { env: { ...process.env, NODE_ENV: mode } },
  );

it('populates only an opted-in development database and requires consent to append', async () => {
  const env = await createTestEnvironment();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: env.database.runtimeUrl }),
  });
  try {
    await expect(run('development', '--allow-non-empty')).rejects.toMatchObject(
      {
        stderr: expect.stringContaining(
          'not marked graduate-demo-only',
        ) as string,
      },
    );
    expect(await prisma.staffUser.count()).toBe(0);
    await withAdminClient(env.database.url, (client) =>
      client.query(
        `COMMENT ON DATABASE "${env.database.name}" IS 'graduate-demo-only'`,
      ),
    );
    await expect(run('production', '--allow-non-empty')).rejects.toMatchObject({
      stderr: expect.stringContaining(
        'requires NODE_ENV=development',
      ) as string,
    });
    expect(await prisma.staffUser.count()).toBe(0);
    expect(await readdir(env.storage.path)).toEqual([]);

    const result = await run('development');
    expect(result.stdout).toContain('thesisId');
    const students = await prisma.student.findMany({
      include: {
        selectedPhotoDocument: true,
        enrollments: {
          include: {
            academicSupervisor: true,
            theses: { include: { team: true } },
          },
        },
        qualifications: { include: { documents: true } },
      },
    });
    expect(students).toHaveLength(2);
    expect(
      students.every(
        (student) =>
          student.fullName.startsWith('DEMO') &&
          student.nationalId.startsWith('0000'),
      ),
    ).toBe(true);
    const academic = students.find(({ enrollments }) =>
      enrollments.some(({ enrollmentType }) => enrollmentType === 'MASTER'),
    );
    expect(academic?.selectedPhotoDocument?.mimeType).toBe('image/png');
    expect(academic?.qualifications).toHaveLength(1);
    expect(academic?.qualifications[0].equivalencyStatus).toBe('APPROVED');
    expect(
      academic?.qualifications[0].documents.map(({ mimeType }) => mimeType),
    ).toEqual(['application/pdf']);
    const enrollments = students.flatMap((student) => student.enrollments);
    const master = enrollments.find(
      ({ enrollmentType }) => enrollmentType === 'MASTER',
    );
    expect(master?.theses).toHaveLength(1);
    expect(master?.theses[0].team.map(({ role }) => role).sort()).toEqual([
      'CO_SUPERVISOR',
      'MAIN',
    ]);
    const professional = enrollments.find(
      ({ enrollmentType }) => enrollmentType === 'PROFESSIONAL',
    );
    expect(professional?.academicSupervisor?.affiliation).toBe('INTERNAL');
    expect(
      await prisma.supervisor.count({
        where: { externalApprovalStatus: 'APPROVED' },
      }),
    ).toBe(1);
    expect(
      await prisma.changeHistory.count({
        where: { recordType: 'THESIS', action: 'CREATED', actorKind: 'STAFF' },
      }),
    ).toBe(1);
    expect(await readdir(join(env.storage.path, 'objects'))).toHaveLength(3);
    await expect(run('development')).rejects.toMatchObject({
      stderr: expect.stringContaining('non-empty') as string,
    });
    expect(await prisma.student.count()).toBe(2);
    const writer = await prisma.staffUser.findFirstOrThrow();
    const interruptedKey = 'existing-interrupted-upload';
    const crash = await spawnCrashWorker({
      ...process.env,
      CRASH_CUT_POINT: 'AFTER_STAGING_WRITE',
      WORKER_STAFF_USER_ID: String(writer.id),
      WORKER_STUDENT_ID: String(students[0].id),
      WORKER_IDEMPOTENCY_KEY: interruptedKey,
    });
    expect(crash.signal).toBe('SIGKILL');
    await run('development', '--allow-non-empty');
    expect(await prisma.student.count()).toBe(4);
    expect(
      await prisma.fileOperation.findFirst({
        where: { idempotencyKey: interruptedKey },
      }),
    ).toMatchObject({ status: 'IN_PROGRESS' });
    expect(await readdir(join(env.storage.path, 'staging'))).toHaveLength(1);
  } finally {
    await prisma.$disconnect();
    await env.close();
  }
}, 45_000);
