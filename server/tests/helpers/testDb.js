import EmbeddedPostgres from 'embedded-postgres';
import net from 'net';

let singleton = null;

async function portFree(port) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    sock.once('connect', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => resolve(true));
  });
}

/**
 * Start the embedded Postgres (fixed port from DATABASE_URL) + run migrations.
 * Shared singleton — call from beforeAll; call stop() from afterAll.
 */
export async function startTestDb() {
  if (singleton) return singleton;

  const url = new URL(process.env.DATABASE_URL);
  const port = Number(url.port || 5439);
  if (!(await portFree(port))) {
    throw new Error(`Test port ${port} is already in use — is another vitest run active?`);
  }

  const pg = new EmbeddedPostgres({
    databaseDir: `./.tmp-pg-${port}`,
    user: url.username,
    password: decodeURIComponent(url.password),
    port,
    persistent: false,
    postgresFlags: ['-c', 'log_min_messages=warning'],
  });

  await pg.initialise();
  await pg.start();
  try {
    await pg.createDatabase(url.pathname.replace('/', ''));
  } catch {
    /* exists */
  }

  const { migrateUp } = await import('../../src/migrate.js');
  await migrateUp();

  singleton = {
    pg,
    async stop() {
      try {
        await pg.stop();
      } catch {
        /* already stopped */
      }
      singleton = null;
    },
  };
  return singleton;
}
