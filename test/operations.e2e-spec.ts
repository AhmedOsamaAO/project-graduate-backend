import { join } from 'node:path';
import { createApplication } from '../src/bootstrap';
import { loadAppConfig } from '../src/config/app-config';
import { runRuntimeSmoke } from '../src/operations/runtime-smoke';
import { withAdminClient } from './support/test-database';
import { createTestEnvironment } from './support/test-environment';

it('checks a running service and refuses missing storage without creating it', async () => {
  const environment = await createTestEnvironment();
  const config = loadAppConfig();
  const app = await createApplication({ config });
  try {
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
    await expect(runRuntimeSmoke(smokeConfig)).rejects.toThrow(
      'HTTP health check failed',
    );
  } finally {
    await app.close();
    await environment.close();
  }
});
import { access } from 'node:fs/promises';
