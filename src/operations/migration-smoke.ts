import { execFileSync } from 'node:child_process';
import { withPostgresSession } from '../prisma/postgres-session';
import { SmokeCheckError } from './runtime-smoke';

export async function assertSameSmokeDatabase(
  migrationUrl: string,
  runtimeUrl: string,
): Promise<void> {
  const [migration, runtime] = await Promise.all([
    databaseIdentity(migrationUrl),
    databaseIdentity(runtimeUrl),
  ]);
  if (migration !== runtime) {
    throw new SmokeCheckError(
      'Migration and runtime connections target different databases',
    );
  }
}

function databaseIdentity(connectionString: string): Promise<string> {
  return withPostgresSession(connectionString, async (client) => {
    const { rows } = await client.query<{ identity: string }>(`
      SELECT jsonb_build_array(
        current_database(),
        oid,
        current_setting('port'),
        extract(epoch FROM pg_postmaster_start_time())
      )::text AS identity
      FROM pg_database WHERE datname = current_database()
    `);
    return rows[0].identity;
  });
}

export async function runMigrationSmoke(
  migrationUrl: string,
  runtimeUrl: string,
): Promise<void> {
  const schema = new URL(migrationUrl).searchParams.get('schema');
  if (schema !== null && schema !== 'public') {
    throw new SmokeCheckError(
      'The migration connection must target the public schema',
    );
  }
  await assertSameSmokeDatabase(migrationUrl, runtimeUrl);
  try {
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'migrate',
        'status',
        '--config',
        'prisma7.config.ts',
      ],
      {
        env: { ...process.env, MIGRATION_DATABASE_URL: migrationUrl },
        stdio: 'ignore',
        timeout: 30_000,
      },
    );
  } catch {
    throw new SmokeCheckError(
      'Migration status failed; inspect npm run prisma:status in the operator environment',
    );
  }
}
