// Long-running embedded Postgres for local development / live preview.
import EmbeddedPostgres from 'embedded-postgres';

const PORT = Number(process.env.PG_PORT || 5439);
const pg = new EmbeddedPostgres({
  databaseDir: process.env.PG_DIR || `./.tmp-pg-${PORT}`,
  user: 'postgres',
  password: 'postgres',
  port: PORT,
  persistent: true,
  postgresFlags: ['-c', 'log_min_messages=warning'],
});

await pg.initialise();
await pg.start();
try {
  await pg.createDatabase('whatsapp_crm');
} catch {
  /* exists */
}
console.log(`[pg] embedded postgres ready on :${PORT} (db: whatsapp_crm)`);

process.on('SIGTERM', async () => {
  await pg.stop();
  process.exit(0);
});
process.on('SIGINT', async () => {
  await pg.stop();
  process.exit(0);
});

setInterval(() => {}, 1 << 30); // stay alive
