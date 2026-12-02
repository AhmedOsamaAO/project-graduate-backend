import { PrismaPg } from '@prisma/adapter-pg';
import { constants } from 'node:fs';
import { access, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppConfig } from '../config/app-config';
import { PrivateFileStorage } from '../documents/private-file-storage';
import { PrismaClient } from '../generated/prisma/client';
import { assertRuntimeRole } from '../prisma/runtime-role';
import { assertFixedOfficeHierarchy } from '../reference-data/fixed-office';

export class SmokeCheckError extends Error {}

/** Check the live installation from the service account, without booting another writer. */
export async function runRuntimeSmoke(config: AppConfig): Promise<void> {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: config.databaseUrl,
      connectionTimeoutMillis: 5_000,
      query_timeout: 5_000,
    }),
  });
  try {
    await check('Runtime database role check failed', async () => {
      await assertRuntimeRole(prisma);
      await assertApplicationGrants(prisma);
    });
    await check('Fixed office hierarchy check failed', () =>
      assertFixedOfficeHierarchy(prisma),
    );
    await check('Private storage is not readable', async () => {
      for (const path of [
        config.privateStorageRoot,
        join(config.privateStorageRoot, 'staging'),
        join(config.privateStorageRoot, 'objects'),
      ]) {
        if (!(await lstat(path)).isDirectory()) {
          throw new Error('Expected a real directory');
        }
        await access(path, constants.R_OK | constants.X_OK);
      }

      const sample = await prisma.document.findFirst({
        where: { availability: 'AVAILABLE' },
        orderBy: { id: 'desc' },
        select: { storageKey: true, byteSize: true },
      });
      if (sample) {
        const stream = await new PrivateFileStorage(config).openReadableObject(
          sample.storageKey,
          sample.byteSize,
        );
        // Read one chunk to surface I/O errors and close the stream immediately.
        const reader = stream[Symbol.asyncIterator]();
        try {
          await reader.next();
        } finally {
          await reader.return?.();
        }
      }
    });
  } finally {
    await prisma.$disconnect();
  }

  await check('HTTP health check failed', async () => {
    const host = config.host.includes(':') ? `[${config.host}]` : config.host;
    const origin = config.isProduction
      ? config.frontendOrigins[0]
      : `http://${host}:${config.port}`;
    // Swagger JSON verifies the running HTTP surface without issuing a cookie,
    // touching a session, or adding a public application route.
    const response = await fetch(new URL('/api/docs-json', origin), {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Expected an HTTP success response');
    }
    const document = (await response.json()) as {
      paths?: Record<string, { get?: unknown }>;
    };
    if (!document.paths?.['/api/v1/documents/{id}/download']?.get) {
      throw new Error('Expected the records API OpenAPI document');
    }
  });
}

async function assertApplicationGrants(prisma: PrismaClient): Promise<void> {
  // Keep this list in step with the explicit grants in the migrations.
  const [result] = await prisma.$queryRaw<Array<{ valid: boolean }>>`
    WITH expected(name, can_update, can_delete, has_sequence) AS (
      VALUES
        ('staff_user', true, false, true),
        ('staff_session', true, true, true),
        ('change_history', false, false, true),
        ('educational_institution', true, true, true),
        ('faculty', true, true, true),
        ('department', true, true, true),
        ('student', true, false, true),
        ('student_qualification', true, false, true),
        ('document', true, false, true),
        ('file_operation', true, false, true),
        ('supervisor', true, false, true),
        ('student_enrollment', true, false, true),
        ('thesis', true, false, true),
        ('thesis_supervisor', false, true, false)
    )
    SELECT bool_and(
      has_table_privilege('public.' || name, 'SELECT')
      AND has_table_privilege('public.' || name, 'INSERT')
      AND has_table_privilege('public.' || name, 'UPDATE') = can_update
      AND has_table_privilege('public.' || name, 'DELETE') = can_delete
      AND NOT has_table_privilege('public.' || name, 'TRUNCATE')
      AND NOT has_table_privilege('public.' || name, 'TRIGGER')
      AND NOT has_any_column_privilege('public.' || name, 'REFERENCES')
      AND has_any_column_privilege('public.' || name, 'UPDATE') = can_update
      AND CASE WHEN has_sequence THEN (
        has_sequence_privilege('public.' || name || '_id_seq', 'USAGE')
        AND has_sequence_privilege('public.' || name || '_id_seq', 'SELECT')
        AND NOT has_sequence_privilege('public.' || name || '_id_seq', 'UPDATE')
      ) ELSE true END
    ) AS valid FROM expected
  `;
  if (!result?.valid) {
    throw new Error('Application privileges differ from migration grants');
  }
}

async function check(
  message: string,
  work: () => Promise<void>,
): Promise<void> {
  try {
    await work();
  } catch {
    throw new SmokeCheckError(message);
  }
}
