import 'reflect-metadata';
import { ConfigurationError, loadAppConfig } from '../config/app-config';
import { loadEnvironment } from '../config/load-environment';
import { runMigrationSmoke } from './migration-smoke';
import { runRuntimeSmoke, SmokeCheckError } from './runtime-smoke';

async function main(): Promise<void> {
  loadEnvironment();
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--migrations') {
    const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
    const runtimeUrl = process.env.DATABASE_URL?.trim();
    if (!migrationUrl || !runtimeUrl) {
      throw new ConfigurationError(
        'Set MIGRATION_DATABASE_URL and DATABASE_URL in the operator environment',
      );
    }
    await runMigrationSmoke(migrationUrl, runtimeUrl);
    process.stdout.write(
      'Migration smoke passed: migration state is current on the runtime database\n',
    );
    return;
  }
  if (args.length !== 0) {
    throw new ConfigurationError('Usage: npm run smoke [-- --migrations]');
  }
  await runRuntimeSmoke(loadAppConfig());
  process.stdout.write(
    'Runtime smoke passed: database role, fixed hierarchy, private storage, HTTP health\n',
  );
}

void main().catch((error: unknown) => {
  const message =
    error instanceof SmokeCheckError || error instanceof ConfigurationError
      ? error.message
      : 'Check runtime configuration and database availability';
  process.stderr.write(`Runtime smoke failed: ${message}\n`);
  process.exitCode = 1;
});
