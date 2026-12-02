import { Client } from 'pg';

/** Session-scoped locks need a dedicated connection outside the Prisma pool. */
export async function withPostgresSession<T>(
  connectionString: string,
  run: (session: Client) => Promise<T>,
): Promise<T> {
  const session = new Client({
    connectionString,
    connectionTimeoutMillis: 5_000,
  });
  // An idle disconnect emits an error outside the promise of any query.
  session.on('error', () => undefined);
  try {
    await session.connect();
    return await run(session);
  } finally {
    await session.end().catch(() => undefined);
  }
}
