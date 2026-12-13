import EmbeddedPostgres from 'embedded-postgres';

const pg = new EmbeddedPostgres({
  databaseDir: './.tmp-pg',
  user: 'postgres',
  password: 'postgres',
  port: 5433,
  persistent: false,
});

try {
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('crm_test');
  const client = pg.getPgClient('crm_test');
  await client.connect();
  const res = await client.query('SELECT version(), gen_random_uuid() AS u');
  console.log('OK:', res.rows[0].version.slice(0, 40), res.rows[0].u);
  await client.end();
  await pg.stop();
  console.log('embedded-postgres works');
  process.exit(0);
} catch (err) {
  console.error('FAILED:', err.message);
  try { await pg.stop(); } catch {}
  process.exit(1);
}
