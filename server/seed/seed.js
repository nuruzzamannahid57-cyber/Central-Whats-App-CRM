/**
 * Seed script: 1 Super Admin, 3 Admins (3 teams), 40 Members, tags, templates,
 * settings and demo conversations (incl. SLA breaches) for a realistic inbox.
 *
 *   npm run seed            # idempotent — skips anything that already exists
 *   npm run seed -- --force # also wipes previously seeded demo conversations
 */
import { migrateUp } from '../src/migrate.js';
import { pool, one, query, many } from '../src/db.js';
import { hashPassword } from '../src/services/authService.js';
import { DEFAULTS } from '../src/services/settings.js';
import { addOpenMs } from '../src/utils/businessHours.js';
import logger from '../src/utils/logger.js';

const SUPER_PASSWORD = process.env.SEED_SUPER_ADMIN_PASSWORD || 'SuperAdmin123!';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'Admin123!';
const MEMBER_PASSWORD = process.env.SEED_MEMBER_PASSWORD || 'Member123!';

const force = process.argv.includes('--force');

const TEAMS = [
  { name: 'Sales', slug: 'sales' },
  { name: 'Customer Support', slug: 'support' },
  { name: 'Onboarding & Success', slug: 'success' },
];

const FIRST = [
  'Aisha', 'Rahim', 'Nadia', 'Tanvir', 'Farhan', 'Sadia', 'Imran', 'Mehnaz', 'Kamal', 'Rumana',
  'Shakib', 'Tania', 'Arif', 'Nusrat', 'Jubayer', 'Mim', 'Hasan', 'Keya', 'Sabbir', 'Eva',
  'Rafi', 'Molly', 'Shanto', 'Priya', 'Rasel', 'Lamia', 'Naeem', 'Sara', 'Tuhin', 'Zara',
  'Bijoy', 'Anika', 'Shuvo', 'Rima', 'Fahim', 'Nila', 'Mansur', 'Tasnim', 'Rakib', 'Henna',
];
const LAST = [
  'Islam', 'Ahmed', 'Khan', 'Hossain', 'Rahman', 'Chowdhury', 'Uddin', 'Sarker', 'Miah', 'Das',
  'Bhowmik', 'Mollah', 'Sheikh', 'Talukder', 'Munshi', 'Sikder', 'Kazi', 'Mridha', 'Howlader', 'Sohel',
  'Jaman', 'Biswas', 'Gazi', 'Pramanik', 'Sana', 'Fakir', 'Dewan', 'Patwari', 'Mia', 'Bepari',
];

const CUSTOMERS = [
  { name: 'Rafiq Hossain', phone: '+8801711000001' },
  { name: 'Emma Wilson', phone: '+8801711000002' },
  { name: 'Nasima Akter', phone: '+8801711000003' },
  { name: 'David Chen', phone: '+8801711000004' },
  { name: 'Kabir Ahmed', phone: '+8801711000005' },
  { name: 'Sophia Martins', phone: '+8801711000006' },
  { name: 'Jannatul Ferdous', phone: '+8801711000007' },
  { name: 'Michael Brown', phone: '+8801711000008' },
  { name: 'Shahin Alam', phone: '+8801711000009' },
  { name: 'Olivia Taylor', phone: '+8801711000010' },
  { name: 'Farida Begum', phone: '+8801711000011' },
  { name: 'Ahmed Raza', phone: '+8801711000012' },
  { name: 'Tania Sultana', phone: '+8801711000013' },
  { name: 'Liam Johnson', phone: '+8801711000014' },
  { name: 'Mizanur Rahman', phone: '+8801711000015' },
  { name: 'Chloe Nguyen', phone: '+8801711000016' },
];

const TAGS = [
  { name: 'VIP', color: '#f59e0b' },
  { name: 'Urgent', color: '#ef4444' },
  { name: 'Billing', color: '#10b981' },
  { name: 'Feedback', color: '#8b5cf6' },
  { name: 'Follow-up', color: '#3b82f6' },
];

const TEMPLATES = [
  {
    name: 'sla_alert',
    language: 'en',
    category: 'UTILITY',
    header: 'SLA escalation alert',
    body: '*{{1}}*\n{{2}}\nOpen the CRM to act now.',
    footer: 'WhatsApp CRM',
    buttons: [{ type: 'reply', text: 'Open inbox', value: 'open_inbox' }],
  },
  {
    name: 'order_confirmation',
    language: 'en',
    category: 'UTILITY',
    header: 'Order confirmed',
    body: 'Hi {{1}}, your order #{{2}} has been confirmed and will arrive within 3 working days.',
    buttons: [],
  },
  {
    name: 'welcome_message',
    language: 'en',
    category: 'UTILITY',
    body: 'Welcome to our service! Reply here any time — a team member will get back to you shortly.',
    buttons: [{ type: 'reply', text: 'Talk to sales', value: 'sales' }],
  },
  {
    name: 'payment_reminder',
    language: 'en',
    category: 'UTILITY',
    body: 'Hi {{1}}, this is a friendly reminder that invoice {{2}} is due on {{3}}. Thank you!',
    buttons: [],
  },
];

const MIN = 60_000;

async function ensureTeam({ name, slug }) {
  const row = await one(`INSERT INTO teams (name, slug) VALUES ($1, $2)
    ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING *`, [name, slug]);
  return row;
}

async function ensureUser({ email, name, password, role, teamId, phone }) {
  const existing = await one(`SELECT id FROM users WHERE lower(email) = lower($1)`, [email]);
  if (existing) return one(`SELECT * FROM users WHERE id = $1`, [existing.id]);
  return one(
    `INSERT INTO users (email, name, password_hash, role, team_id, phone)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [email, name, await hashPassword(password), role, teamId ?? null, phone ?? null]
  );
}

async function ensureTag({ name, color }) {
  return one(`INSERT INTO tags (name, color) VALUES ($1, $2)
    ON CONFLICT (name) DO UPDATE SET color = EXCLUDED.color RETURNING *`, [name, color]);
}

async function ensureTemplate(t) {
  return one(
    `INSERT INTO templates (name, language, category, header, body, footer, buttons, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL)
     ON CONFLICT (name, language) DO UPDATE SET body = EXCLUDED.body RETURNING *`,
    [t.name, t.language, t.category, t.header ?? null, t.body, t.footer ?? null, JSON.stringify(t.buttons ?? [])]
  );
}

async function ensureSettings(defaultTeamId) {
  const entries = {
    ...DEFAULTS,
    default_team_id: defaultTeamId,
  };
  for (const [key, value] of Object.entries(entries)) {
    await query(
      `INSERT INTO settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO NOTHING`,
      [key, JSON.stringify(value)]
    );
  }
}

async function seedDemoData({ teams, membersByTeam, admins, superAdmin, tags }) {
  const existing = await one(`SELECT COUNT(*)::int AS n FROM conversations`);
  if (existing.n > 0 && !force) {
    logger.info('conversations already present — skipping demo chats (use --force to wipe & reseed)');
    return;
  }
  if (existing.n > 0 && force) {
    await query(`DELETE FROM conversations`); // cascades messages, assignments, timers, escalations
    await query(`DELETE FROM customers`);
    await query(`DELETE FROM webhook_events`);
    await query(`DELETE FROM notifications WHERE type LIKE 'sla_%' OR type = 'assignment'`);
    logger.info('wiped previous demo conversations');
  }

  const now = Date.now();
  const allMembers = membersByTeam.flat();

  // Helper: insert a message with an explicit timestamp
  const insertMsg = async (convId, { direction, kind = 'text', body, senderId = null, status, minutesAgo, wamid, internal = false }) =>
    one(
      `INSERT INTO messages (conversation_id, direction, kind, body, sender_id, status, is_internal, wamid, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() - ($9 || ' minutes')::interval)
       RETURNING *`,
      [convId, direction, kind, body, senderId, status, internal, wamid ?? null, String(minutesAgo)]
    );

  const plans = [
    // status, unread, minutesAgo(first inbound), firstReplyAfter(min), tagIdx, sla
    { status: 'open', unread: 2, firstIn: 40, replyAfter: 6, tag: 1, sla: 'waiting', convo: 0 },
    { status: 'open', unread: 0, firstIn: 240, replyAfter: 9, tag: 0, sla: 'none', convo: 1 },
    { status: 'pending', unread: 0, firstIn: 1500, replyAfter: 4, tag: 3, sla: 'none', convo: 2 },
    { status: 'resolved', unread: 0, firstIn: 4000, replyAfter: 11, tag: null, sla: 'none', convo: 3 },
    { status: 'open', unread: 1, firstIn: 25, replyAfter: null, tag: 1, sla: 'breached_l1', convo: 4 },
    { status: 'open', unread: 3, firstIn: 8, replyAfter: null, tag: null, sla: 'waiting', convo: 5 },
    { status: 'unassigned', unread: 1, firstIn: 15, replyAfter: null, tag: null, sla: 'waiting', convo: 6 },
    { status: 'resolved', unread: 0, firstIn: 8000, replyAfter: 3, tag: 4, sla: 'none', convo: 7 },
    { status: 'pending', unread: 0, firstIn: 3000, replyAfter: 14, tag: 2, sla: 'none', convo: 8 },
    { status: 'open', unread: 0, firstIn: 120, replyAfter: 7, tag: null, sla: 'none', convo: 9 },
    { status: 'open', unread: 4, firstIn: 5, replyAfter: null, tag: 1, sla: 'breached_l2', convo: 10 },
    { status: 'resolved', unread: 0, firstIn: 6000, replyAfter: 8, tag: null, sla: 'none', convo: 11 },
    { status: 'open', unread: 0, firstIn: 90, replyAfter: 12, tag: 3, sla: 'none', convo: 12 },
    { status: 'unassigned', unread: 2, firstIn: 3, replyAfter: null, tag: null, sla: 'waiting', convo: 13 },
    { status: 'open', unread: 0, firstIn: 400, replyAfter: 5, tag: 0, sla: 'none', convo: 14 },
    { status: 'pending', unread: 0, firstIn: 2000, replyAfter: 10, tag: 4, sla: 'none', convo: 15 },
  ];

  const sampleTexts = [
    ['Hi, I need help with my order', 'Sure! I can help with that — one moment please.'],
    ['Is the promo still valid?', 'Yes, the promo runs until the end of this month.'],
    ['I was charged twice for invoice 4471', 'Thanks for flagging — I am checking the payment now.'],
    ['Can I change my delivery address?', 'Absolutely, please share the new address and I will update it.'],
    ['The app crashes when I open settings', 'Sorry about that! Which device and app version are you on?'],
    ['Hello, anyone there?', 'Hi! Thanks for reaching out — how can I help today?'],
    ['I want to upgrade my plan', 'Great! Let me send you the available plan options.'],
    ['My package has not arrived', 'I am sorry for the delay — let me track it for you right away.'],
  ];

  for (const plan of plans) {
    const customerInfo = CUSTOMERS[plan.convo % CUSTOMERS.length];
    const customer = await one(
      `INSERT INTO customers (wa_id, name, phone, email, last_seen_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, now() - ($5 || ' minutes')::interval, now() - ($5 || ' minutes')::interval, now())
       ON CONFLICT (wa_id) DO UPDATE SET name = EXCLUDED.name, last_seen_at = EXCLUDED.last_seen_at
       RETURNING *`,
      [customerInfo.phone.replace('+', ''), customerInfo.name, customerInfo.phone,
       `${customerInfo.name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`, String(plan.firstIn)]
    );

    // Distribute across teams; unassigned plan has no assignee.
    const teamIdx = plan.convo % 3;
    const team = teams[teamIdx];
    const member = membersByTeam[teamIdx][plan.convo % membersByTeam[teamIdx].length];
    const assignedTo = plan.status === 'unassigned' ? null : member.id;

    const conv = await one(
      `INSERT INTO conversations
         (customer_id, team_id, assigned_to, status, sla_status, unread_count,
          last_message_at, last_incoming_at, last_agent_reply_at, resolved_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6,
               now() - ($7 || ' minutes')::interval,
               now() - ($7 || ' minutes')::interval,
               $8::timestamptz,
               $9::timestamptz,
               now() - ($10 || ' minutes')::interval)
       RETURNING *`,
      [
        customer.id,
        team.id,
        assignedTo,
        plan.status,
        plan.sla,
        plan.unread,
        String(plan.firstIn),
        plan.replyAfter != null ? new Date(now - plan.firstIn * MIN + plan.replyAfter * MIN).toISOString() : null,
        plan.status === 'resolved' ? new Date(now - plan.firstIn * MIN + 120 * MIN).toISOString() : null,
        String(plan.firstIn),
      ]
    );

    if (assignedTo) {
      await query(
        `INSERT INTO assignments (conversation_id, member_id, assigned_by, source)
         VALUES ($1, $2, NULL, $3)`,
        [conv.id, assignedTo, plan.status === 'unassigned' ? 'manual_claim' : 'round_robin']
      );
    }

    const [t1, t2] = sampleTexts[plan.convo % sampleTexts.length];
    await insertMsg(conv.id, { direction: 'inbound', body: t1, status: 'received', minutesAgo: plan.firstIn });
    if (plan.replyAfter != null) {
      await insertMsg(conv.id, {
        direction: 'outbound', body: t2, senderId: assignedTo, status: 'read', minutesAgo: plan.firstIn - plan.replyAfter,
      });
      if (plan.status === 'pending' || plan.status === 'resolved') {
        await insertMsg(conv.id, {
          direction: 'inbound', body: 'Perfect, thank you!', status: 'received', minutesAgo: Math.max(1, plan.firstIn - plan.replyAfter - 30),
        });
      }
    }
    // A newer inbound for the unread ones
    if (plan.unread > 0 && plan.replyAfter == null) {
      await insertMsg(conv.id, { direction: 'inbound', body: 'Hello? Are you there?', status: 'received', minutesAgo: plan.firstIn });
    }

    if (plan.tag != null && tags[plan.tag]) {
      await query(`INSERT INTO conversation_tags (conversation_id, tag_id, created_by) VALUES ($1, $2, $3)
        ON CONFLICT DO NOTHING`, [conv.id, tags[plan.tag].id, superAdmin.id]);
    }

    // ----- SLA fixtures -----
    if (plan.sla === 'waiting') {
      const deadline = addOpenMs(now, 15 * MIN, DEFAULTS.business_hours);
      await query(
        `INSERT INTO sla_timers (conversation_id, level, status, deadline_at, job_id)
         VALUES ($1, 1, 'running', $2, NULL)`,
        [conv.id, new Date(deadline)]
      );
    }
    if (plan.sla === 'breached_l1') {
      const admin = admins[teamIdx];
      const fired = await one(
        `INSERT INTO sla_timers (conversation_id, level, status, started_at, deadline_at)
         VALUES ($1, 1, 'fired', now() - ($2 || ' minutes')::interval, now() - ($2 || ' minutes')::interval)
         RETURNING id`,
        [conv.id, String(Math.max(2, plan.firstIn - 10))]
      );
      const esc = await one(
        `INSERT INTO escalations (conversation_id, sla_timer_id, level, notified_user_id, breached_at)
         VALUES ($1, $2, 1, $3, now() - ($4 || ' minutes')::interval) RETURNING *`,
        [conv.id, fired.id, admin.id, String(Math.max(2, plan.firstIn - 10))]
      );
      const l2Deadline = addOpenMs(now, 18 * MIN, DEFAULTS.business_hours);
      const l2 = await one(
        `INSERT INTO sla_timers (conversation_id, level, status, deadline_at)
         VALUES ($1, 2, 'running', $2) RETURNING id`,
        [conv.id, new Date(l2Deadline)]
      );
      await query(`UPDATE sla_timers SET job_id = $2 WHERE id = $1`, [fired.id, `seed-${fired.id}`]);
      await query(`UPDATE sla_timers SET job_id = $2 WHERE id = $1`, [l2.id, `seed-${l2.id}`]);
      await query(
        `INSERT INTO notifications (user_id, type, title, body, conversation_id, level)
         VALUES ($1, 'sla_l1', $2, $3, $4, 1)`,
        [admin.id, 'SLA L1 — customer waiting too long',
         `${customerInfo.name} has been waiting ${plan.firstIn} minutes for a reply.`, conv.id]
      );
      void esc;
    }
    if (plan.sla === 'breached_l2') {
      const admin = admins[teamIdx];
      const fired1 = await one(
        `INSERT INTO sla_timers (conversation_id, level, status, started_at, deadline_at)
         VALUES ($1, 1, 'fired', now() - ($2 || ' minutes')::interval, now() - ($2 || ' minutes')::interval)
         RETURNING id`,
        [conv.id, String(plan.firstIn + 15)]
      );
      await one(
        `INSERT INTO escalations (conversation_id, sla_timer_id, level, notified_user_id, breached_at, outcome)
         VALUES ($1, $2, 1, $3, now() - ($4 || ' minutes')::interval, 'pending')`,
        [conv.id, fired1.id, admin.id, String(Math.max(2, plan.firstIn - 10))]
      );
      const fired2 = await one(
        `INSERT INTO sla_timers (conversation_id, level, status, started_at, deadline_at)
         VALUES ($1, 2, 'fired', now() - ($2 || ' minutes')::interval, now() - ($2 || ' minutes')::interval)
         RETURNING id`,
        [conv.id, String(Math.max(1, plan.firstIn - 40))]
      );
      for (const superAdminRow of [superAdmin]) {
        await one(
          `INSERT INTO escalations (conversation_id, sla_timer_id, level, notified_user_id, breached_at, outcome)
           VALUES ($1, $2, 2, $3, now() - ($4 || ' minutes')::interval, 'pending')`,
          [conv.id, fired2.id, superAdminRow.id, String(Math.max(1, plan.firstIn - 40))]
        );
        await query(
          `INSERT INTO notifications (user_id, type, title, body, conversation_id, level)
           VALUES ($1, 'sla_l2', $2, $3, $4, 2)`,
          [superAdminRow.id, 'SLA L2 — escalation overdue',
           `Admin did not act within 30 minutes for ${customerInfo.name}.`, conv.id]
        );
      }
    }
  }

  // A couple of internal notes
  const firstConv = await one(`SELECT id FROM conversations ORDER BY created_at LIMIT 1`);
  if (firstConv) {
    await insertMsg(firstConv.id, {
      direction: 'outbound', kind: 'note', body: 'Customer is a long-time VIP — prioritize.',
      senderId: admins[0].id, status: 'sent', minutesAgo: 20, internal: true,
    });
  }

  // Audit trail sample
  await query(
    `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, meta, ip, created_at)
     VALUES ($1, 'login', 'user', $2, '{}', '127.0.0.1', now() - interval '1 day'),
            ($1, 'settings_update', 'settings', NULL, '{"changed":["routing_mode"]}', '127.0.0.1', now() - interval '12 hours')`,
    [superAdmin.id, superAdmin.id]
  );
}

export async function main() {
  console.log('Running migrations…');
  await migrateUp();

  console.log('Seeding teams…');
  const teams = [];
  for (const t of TEAMS) teams.push(await ensureTeam(t));

  console.log('Seeding users (1 super admin, 3 admins, 40 members)…');
  const superAdmin = await ensureUser({
    email: 'super@crm.test', name: 'Sarah Superadmin', password: SUPER_PASSWORD, role: 'super_admin',
  });
  const admins = [];
  for (let i = 0; i < TEAMS.length; i++) {
    admins.push(
      await ensureUser({
        email: `admin${i + 1}@crm.test`,
        name: `${TEAMS[i].name} Admin`,
        password: ADMIN_PASSWORD,
        role: 'admin',
        teamId: teams[i].id,
      })
    );
  }

  const membersByTeam = [[], [], []];
  let created = 0;
  for (let i = 0; i < 40; i++) {
    const teamIdx = i % 3;
    const user = await ensureUser({
      email: `member${String(i + 1).padStart(2, '0')}@crm.test`,
      name: `${FIRST[i]} ${LAST[i % LAST.length]}`,
      password: MEMBER_PASSWORD,
      role: 'member',
      teamId: teams[teamIdx].id,
    });
    membersByTeam[teamIdx].push(user);
    const existed = await one(`SELECT created_at FROM users WHERE id = $1`, [user.id]);
    if (existed) created += 1;
  }

  console.log('Seeding tags, templates, settings…');
  const tags = [];
  for (const t of TAGS) tags.push(await ensureTag(t));
  for (const t of TEMPLATES) await ensureTemplate(t);
  await ensureSettings(teams[0].id);

  console.log('Seeding demo conversations…');
  await seedDemoData({ teams, membersByTeam, admins, superAdmin, tags });

  const counts = await one(`
    SELECT (SELECT COUNT(*)::int FROM users WHERE role='super_admin') AS supers,
           (SELECT COUNT(*)::int FROM users WHERE role='admin') AS admins,
           (SELECT COUNT(*)::int FROM users WHERE role='member') AS members,
           (SELECT COUNT(*)::int FROM conversations) AS convs,
           (SELECT COUNT(*)::int FROM messages) AS msgs,
           (SELECT COUNT(*)::int FROM escalations) AS esc
  `);

  console.log('\n✅ Seed complete');
  console.log('──────────────────────────────────────────────');
  console.log(`  users: ${counts.supers} super admin, ${counts.admins} admins, ${counts.members} members`);
  console.log(`  demo:  ${counts.convs} conversations, ${counts.msgs} messages, ${counts.esc} escalations`);
  console.log('──────────────────────────────────────────────');
  console.log('  Logins (password in .env: SEED_*):');
  console.log(`    Super Admin : super@crm.test        / ${SUPER_PASSWORD}`);
  console.log(`    Admins      : admin1..3@crm.test    / ${ADMIN_PASSWORD}   (one per team)`);
  console.log(`    Members     : member01..40@crm.test / ${MEMBER_PASSWORD}`);
  console.log('──────────────────────────────────────────────\n');
}

// Run when executed directly (`npm run seed`), stay silent when imported.
const isMain = process.argv[1] && process.argv[1].endsWith('seed/seed.js');
if (isMain) {
  main()
    .then(() => pool.end())
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exit(1);
    });
}
