import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { createApplication } from '../src/bootstrap';
import { loadAppConfig } from '../src/config/app-config';
import { runMigrationSmoke } from '../src/operations/migration-smoke';
import { runRuntimeSmoke } from '../src/operations/runtime-smoke';
import { withAdminClient } from './support/test-database';
import { createTestEnvironment } from './support/test-environment';

it('checks the live installation and rejects a wrong database, broken grants, missing storage, and an absent listener', async () => {
  const environment = await createTestEnvironment();
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  try {
    const config = loadAppConfig();
    const wrongMigrationUrl = new URL(environment.database.url);
    wrongMigrationUrl.pathname = '/postgres';
    await expect(
      runMigrationSmoke(wrongMigrationUrl.toString(), config.databaseUrl),
    ).rejects.toThrow(
      'Migration and runtime connections target different databases',
    );
    await expect(
      runMigrationSmoke(environment.database.url, config.databaseUrl),
    ).resolves.toBeUndefined();

    app = await createApplication({ config });
    await app.listen(0, '127.0.0.1');
    const { port } = new URL(await app.getUrl());
    const smokeConfig = { ...config, host: '127.0.0.1', port: Number(port) };
    await expect(runRuntimeSmoke(smokeConfig)).resolves.toBeUndefined();

    const missing = join(environment.storage.path, 'missing');
    await expect(
      runRuntimeSmoke({ ...smokeConfig, privateStorageRoot: missing }),
    ).rejects.toThrow('Private storage is not readable');
    await expect(access(missing)).rejects.toMatchObject({ code: 'ENOENT' });

    await withAdminClient(environment.database.url, async (owner) => {
      await owner.query('REVOKE INSERT ON student FROM graduate_runtime');
      try {
        await expect(runRuntimeSmoke(smokeConfig)).rejects.toThrow(
          'Runtime database role check failed',
        );
      } finally {
        await owner.query('GRANT INSERT ON student TO graduate_runtime');
      }
    });

    await app.close();
    app = undefined;
    await expect(runRuntimeSmoke(smokeConfig)).rejects.toThrow(
      'HTTP health check failed',
    );
  } finally {
    try {
      await app?.close();
    } finally {
      await environment.close();
    }
  }
});
