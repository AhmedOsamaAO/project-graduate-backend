import 'reflect-metadata';
import { ConfigurationError, loadAppConfig } from '../config/app-config';
import { loadEnvironment } from '../config/load-environment';
import { runRuntimeSmoke, SmokeCheckError } from './runtime-smoke';

async function main(): Promise<void> {
  loadEnvironment();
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
