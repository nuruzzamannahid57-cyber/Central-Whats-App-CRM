// Runs the seed script against a throwaway embedded Postgres, then verifies counts.
import EmbeddedPostgres from 'embedded-postgres';

const PORT = 5441;
process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${PORT}/seedtest`;
process.env.QUEUE_DRIVER = 'memory';
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

const pg = new EmbeddedPostgres({
  databaseDir: `./.tmp-pg-seed`,
  user: 'postgres',
  password: 'postgres',
  port: PORT,
  persistent: false,
  postgresFlags: ['-c', 'log_min_messages=warning'],
});

await pg.initialise();
await pg.start();
try {
  await pg.createDatabase('seedtest');
} catch {
  /* exists */
}

try {
  const { main } = await import('../seed/seed.js');
  await main();

  const { pool, one } = await import('../src/db.js');
  const counts = await one(`
    SELECT (SELECT COUNT(*)::int FROM users WHERE role='super_admin') supers,
           (SELECT COUNT(*)::int FROM users WHERE role='admin') admins,
           (SELECT COUNT(*)::int FROM users WHERE role='member') members,
           (SELECT COUNT(*)::int FROM teams) teams,
           (SELECT COUNT(*)::int FROM conversations) convs,
           (SELECT COUNT(*)::int FROM messages) msgs,
           (SELECT COUNT(*)::int FROM escalations) esc,
           (SELECT COUNT(*)::int FROM sla_timers) timers,
           (SELECT COUNT(*)::int FROM tags) tags,
           (SELECT COUNT(*)::int FROM templates) templates
  `);
  console.log('SEED COUNTS:', JSON.stringify(counts, null, 2));

  const ok =
    counts.supers === 1 &&
    counts.admins === 3 &&
    counts.members === 40 &&
    counts.teams === 3 &&
    counts.convs >= 10 &&
    counts.msgs >= 20 &&
    counts.esc >= 3 &&
    counts.timers >= 5 &&
    counts.tags === 5 &&
    counts.templates === 4;

  await pool.end();
  if (!ok) {
    console.error('SEED VERIFY FAILED');
    process.exitCode = 1;
  } else {
    console.log('SEED VERIFY OK');
  }
} finally {
  await pg.stop();
}
process.exit(process.exitCode ?? 0);
