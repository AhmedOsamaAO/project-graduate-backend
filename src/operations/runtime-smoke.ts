import { PrismaPg } from '@prisma/adapter-pg';
import {
  API_DOCUMENT_PATH,
  API_INSTANCE_HEADER,
} from '../common/http/http-health';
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
      const storage = new PrivateFileStorage(config);
      await storage.assertReadableDirectories();
      const sample = await prisma.document.findFirst({
        where: { availability: 'AVAILABLE' },
        orderBy: { id: 'desc' },
        select: { storageKey: true, byteSize: true },
      });
      if (sample) {
        const stream = await storage.openReadableObject(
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
    const instance = await probeHttp(`http://${host}:${config.port}`);
    if (
      config.isProduction &&
      (await probeHttp(config.frontendOrigins[0])) !== instance
    ) {
      throw new Error('HTTPS proxy is not serving the local instance');
    }
  });
}

async function probeHttp(origin: string): Promise<string> {
  // Swagger JSON is served without issuing a cookie or touching a session.
  const response = await fetch(new URL(API_DOCUMENT_PATH, origin), {
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  const instance = response.headers.get(API_INSTANCE_HEADER);
  if (!response.ok || !instance) {
    await response.body?.cancel();
    throw new Error('Expected an HTTP success response from the records API');
  }
  const document = (await response.json()) as {
    paths?: Record<string, { get?: unknown }>;
  };
  if (!document.paths?.['/api/v1/documents/{id}/download']?.get) {
    throw new Error('Expected the records API OpenAPI document');
  }
  return instance;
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
