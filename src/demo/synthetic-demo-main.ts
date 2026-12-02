import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { loadAppConfig } from '../config/app-config';
import { loadEnvironment } from '../config/load-environment';
import { withPostgresSession } from '../prisma/postgres-session';
import { PrismaService } from '../prisma/prisma.service';
import { FIXED_OFFICE } from '../reference-data/fixed-office';
import { populateSyntheticDemo } from './synthetic-demo';

class DemoRefusal extends Error {}

const SYNTHETIC_DEMO_LOCK = 52_026;

async function main(): Promise<void> {
  loadEnvironment();
  if (process.env.NODE_ENV !== 'development') {
    throw new DemoRefusal('Synthetic demo requires NODE_ENV=development');
  }
  const args = process.argv.slice(2);
  const allowNonEmpty = args.length === 1 && args[0] === '--allow-non-empty';
  if (args.length > 0 && !allowNonEmpty) {
    throw new DemoRefusal('Usage: npm run demo:seed -- [--allow-non-empty]');
  }
  const config = loadAppConfig();
  await withPostgresSession(config.databaseUrl, async (lock) => {
    const target = await lock.query<{ opted_in: boolean }>(`
      SELECT shobj_description(oid, 'pg_database') = 'graduate-demo-only' AS opted_in
      FROM pg_database WHERE datname = current_database()
    `);
    if (!target.rows[0]?.opted_in) {
      throw new DemoRefusal(
        'Connected database is not marked graduate-demo-only',
      );
    }
    const claim = await lock.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock($1, 0) AS locked',
      [SYNTHETIC_DEMO_LOCK],
    );
    if (!claim.rows[0]?.locked) {
      throw new DemoRefusal('A synthetic demo command is already running');
    }

    const app = await NestFactory.create(
      AppModule.register(config, { backgroundJobs: false }),
      { logger: false, abortOnError: false },
    );
    const prisma = app.get(PrismaService);
    try {
      if (!allowNonEmpty && (await isNonEmpty(prisma))) {
        throw new DemoRefusal(
          'Database is non-empty; pass --allow-non-empty to append synthetic records',
        );
      }
      await app.init();
      const result = await populateSyntheticDemo(app);
      process.stdout.write(`${JSON.stringify({ data: result })}\n`);
    } finally {
      try {
        await app.close();
      } finally {
        await prisma.$disconnect();
      }
    }
  });
}

async function isNonEmpty(prisma: PrismaService): Promise<boolean> {
  const [result] = await prisma.$queryRaw<{ non_empty: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM educational_institution WHERE id <> ${FIXED_OFFICE.institution.id}) OR
      EXISTS (SELECT 1 FROM faculty WHERE id <> ${FIXED_OFFICE.faculty.id}) OR
      EXISTS (SELECT 1 FROM department) OR
      EXISTS (SELECT 1 FROM staff_user) OR
      EXISTS (SELECT 1 FROM staff_session) OR
      EXISTS (SELECT 1 FROM change_history) OR
      EXISTS (SELECT 1 FROM student) OR
      EXISTS (SELECT 1 FROM student_qualification) OR
      EXISTS (SELECT 1 FROM student_enrollment) OR
      EXISTS (SELECT 1 FROM supervisor) OR
      EXISTS (SELECT 1 FROM thesis) OR
      EXISTS (SELECT 1 FROM thesis_supervisor) OR
      EXISTS (SELECT 1 FROM document) OR
      EXISTS (SELECT 1 FROM file_operation) AS non_empty
  `;
  return result.non_empty;
}

void main().catch((error: unknown) => {
  const message =
    error instanceof DemoRefusal
      ? error.message
      : 'Synthetic demo failed; check development configuration, migrations, and storage. A failed run may leave committed demo records.';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
