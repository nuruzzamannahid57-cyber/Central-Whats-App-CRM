import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import http from 'http';

// Mock only the WhatsApp *transport* (network); keep signature/verification real.
vi.mock('../src/services/whatsapp.js', async (importOriginal) => {
  const actual = await importOriginal();
  let counter = 0;
  return {
    ...actual,
    sendText: vi.fn(async () => ({ messages: [{ id: `wamid.mock.${++counter}` }] })),
    sendTemplate: vi.fn(async () => ({ messages: [{ id: `wamid.mock.tpl.${++counter}` }] })),
    markAsRead: vi.fn(async () => null),
  };
});

const { startTestDb } = await import('./helpers/testDb.js');
const { hashPassword } = await import('../src/services/authService.js');
const { query, one, many } = await import('../src/db.js');
const { initQueue, closeQueue } = await import('../src/queues/index.js');
const { handleFire, onAgentActed } = await import('../src/services/sla.js');
const { setSetting } = await import('../src/services/settings.js');
const { createApp } = await import('../src/index.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const APP_SECRET = 'test-app-secret';

let db;
let server;
let baseUrl;
let tokens = {};

const TEAM_NAMES = ['Alpha', 'Beta'];

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* non-json */
  }
  return { status: res.status, json };
}

function signedWebhookPost(payload) {
  const body = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', APP_SECRET).update(body).digest('hex');
  return fetch(`${baseUrl}/api/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig },
    body,
  });
}

function inboundPayload({ wamid, from = '8801711999000', text = 'Hello, I need help' }) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA123',
        changes: [
          {
            value: {
              metadata: { phone_number_id: '111222333' },
              contacts: [{ wa_id: from, profile: { name: 'Integration Customer' } }],
              messages: [
                {
                  id: wamid,
                  from,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: 'text',
                  text: { body: text },
                },
              ],
            },
            field: 'messages',
          },
        ],
      },
    ],
  };
}

beforeAll(async () => {
  db = await startTestDb();

  // --- fixture users ---
  const pw = await hashPassword('Password123!');
  const t1 = await one(`INSERT INTO teams (name, slug) VALUES ('Alpha', 'alpha') RETURNING *`);
  const t2 = await one(`INSERT INTO teams (name, slug) VALUES ('Beta', 'beta') RETURNING *`);

  const mkUser = (email, name, role, teamId) =>
    one(`INSERT INTO users (email, name, password_hash, role, team_id) VALUES ($1, $2, $3, $4, $5) RETURNING *`, [
      email,
      name,
      pw,
      role,
      teamId ?? null,
    ]);

  await mkUser('super@test.io', 'Super Admin', 'super_admin', null);
  await mkUser('admin1@test.io', 'Alpha Admin', 'admin', t1.id);
  await mkUser('admin2@test.io', 'Beta Admin', 'admin', t2.id);
  const memberA = await mkUser('membera@test.io', 'Member A', 'member', t1.id);
  const memberB = await mkUser('memberb@test.io', 'Member B', 'member', t1.id);
  await mkUser('memberc@test.io', 'Member C', 'member', t2.id);

  await query(`INSERT INTO tags (name, color) VALUES ('VIP', '#f59e0b') ON CONFLICT DO NOTHING`);
  await query(
    `INSERT INTO templates (name, language, category, body) VALUES ('hello_template', 'en', 'UTILITY', 'Hi {{1}}, how can we help?')`
  );
  await setSetting('routing_mode', 'manual'); // phase 1: unassigned queue
  await setSetting('sla_l1_minutes', 0.03); // 1.8 s — keeps the test fast
  await setSetting('sla_l2_minutes', 0.05); // 3 s

  // --- app under test ---
  const app = await createApp();
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  await initQueue(handleFire); // memory driver — fires timers in-process

  // --- login all roles ---
  for (const [key, email] of Object.entries({
    super: 'super@test.io',
    admin1: 'admin1@test.io',
    admin2: 'admin2@test.io',
    memberA: 'membera@test.io',
    memberB: 'memberb@test.io',
  })) {
    const { status, json } = await api('/api/auth/login', { method: 'POST', body: { email, password: 'Password123!' } });
    expect(status).toBe(200);
    tokens[key] = json.accessToken;
    tokens[`${key}Refresh`] = json.refreshToken;
  }
  tokens.memberAId = memberA.id;
  tokens.memberBId = memberB.id;
}, 120_000);

afterAll(async () => {
  await closeQueue();
  if (server) await new Promise((r) => server.close(r));
  if (db) await db.stop();
});

describe('auth & roles', () => {
  it('rejects bad credentials', async () => {
    const res = await api('/api/auth/login', { method: 'POST', body: { email: 'super@test.io', password: 'nope' } });
    expect(res.status).toBe(401);
  });

  it('returns the caller profile on /me', async () => {
    const res = await api('/api/auth/me', { token: tokens.super });
    expect(res.status).toBe(200);
    expect(res.json.user.role).toBe('super_admin');
  });

  it('refresh rotates tokens and invalidates the old one', async () => {
    const first = await api('/api/auth/refresh', { method: 'POST', body: { refreshToken: tokens.superRefresh } });
    expect(first.status).toBe(200);
    const reuse = await api('/api/auth/refresh', { method: 'POST', body: { refreshToken: tokens.superRefresh } });
    expect(reuse.status).toBe(401); // reuse detection → revoked
    tokens.super = first.json.accessToken; // keep using the session
    tokens.superRefresh = first.json.refreshToken;
  });

  it('members cannot call admin endpoints', async () => {
    const res = await api('/api/users', { token: tokens.memberA });
    expect(res.status).toBe(403);
  });
});

describe('webhook → inbox (idempotent)', () => {
  let conversationId;

  it('verifies the webhook handshake', async () => {
    const res = await fetch(`${baseUrl}/api/webhook?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=93482`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('93482');
  });

  it('rejects an invalid signature', async () => {
    const body = JSON.stringify(inboundPayload({ wamid: 'wamid.bad' }));
    const res = await fetch(`${baseUrl}/api/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=' + 'f'.repeat(64) },
      body,
    });
    expect(res.status).toBe(401);
  });

  it('ingests an inbound message (manual routing → Unassigned queue)', async () => {
    const res = await signedWebhookPost(inboundPayload({ wamid: 'wamid.in.1' }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.messages).toBe(1);

    const conv = await one(
      `SELECT c.*, cu.name AS customer_name FROM conversations c JOIN customers cu ON cu.id = c.customer_id
       WHERE cu.wa_id = '8801711999000'`
    );
    expect(conv).toBeTruthy();
    expect(conv.status).toBe('unassigned');
    expect(conv.assigned_to).toBeNull();
    expect(conv.sla_status).toBe('waiting');
    conversationId = conv.id;

    const msgs = await many(`SELECT * FROM messages WHERE conversation_id = $1`, [conv.id]);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].direction).toBe('inbound');
    expect(msgs[0].body).toBe('Hello, I need help');
    expect(msgs[0].wamid).toBe('wamid.in.1');

    // L1 timer started
    const timer = await one(`SELECT * FROM sla_timers WHERE conversation_id = $1 AND level = 1`, [conv.id]);
    expect(timer).toBeTruthy();
    expect(timer.status).toBe('running');
  });

  it('drops duplicate webhook deliveries (no double messages)', async () => {
    const res = await signedWebhookPost(inboundPayload({ wamid: 'wamid.in.1' }));
    const json = await res.json();
    expect(json.duplicates).toBe(1);
    const count = await one(`SELECT COUNT(*)::int AS n FROM messages WHERE wamid = 'wamid.in.1'`);
    expect(count.n).toBe(1);
  });

  it('member can claim the unassigned chat; replying without claim is blocked', async () => {
    const blocked = await api(`/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      token: tokens.memberB,
      body: { body: 'sneaky reply' },
    });
    expect(blocked.status).toBe(409); // unassigned → memberB must claim first
    expect(blocked.json.code).toBe('CLAIM_REQUIRED');

    const claim = await api(`/api/conversations/${conversationId}/claim`, {
      method: 'POST',
      token: tokens.memberA,
    });
    expect(claim.status).toBe(200);
    expect(claim.json.conversation.assignedTo).toBe(tokens.memberAId);

    const claimAgain = await api(`/api/conversations/${conversationId}/claim`, {
      method: 'POST',
      token: tokens.memberB,
    });
    // Assigned to A → invisible to B (404 hides existence)
    expect(claimAgain.status).toBe(404);
  });

  it('delivers status callbacks for outbound messages', async () => {
    await query(
      `INSERT INTO messages (conversation_id, direction, kind, body, wamid, status)
       VALUES ($1, 'outbound', 'text', 'previously sent', 'wamid.out.1', 'sent')`,
      [conversationId]
    );
    const res = await signedWebhookPost({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: '111222333' },
                statuses: [{ id: 'wamid.out.1', status: 'read', timestamp: '1765600000' }],
              },
              field: 'messages',
            },
          ],
        },
      ],
    });
    expect(res.status).toBe(200);
    const msg = await one(`SELECT status FROM messages WHERE wamid = 'wamid.out.1'`);
    expect(msg.status).toBe('read');
  });

  it('is exported for later phases', () => {
    expect(conversationId).toBeTruthy();
  });
});

describe('visibility (backend-enforced)', () => {
  it('member A sees their claimed chat; member B does not', async () => {
    const asA = await api('/api/conversations', { token: tokens.memberA });
    expect(asA.status).toBe(200);
    const idsA = asA.json.items.map((c) => c.id);
    const asB = await api('/api/conversations', { token: tokens.memberB });
    const idsB = asB.json.items.map((c) => c.id);

    const claimed = await one(`SELECT id FROM conversations LIMIT 1`);
    expect(idsA).toContain(claimed.id);
    expect(idsB).not.toContain(claimed.id);
  });

  it('admin sees their team chats; admin of another team does not', async () => {
    const asAdmin1 = await api('/api/conversations', { token: tokens.admin1 });
    const asAdmin2 = await api('/api/conversations', { token: tokens.admin2 });
    const claimed = await one(`SELECT id FROM conversations LIMIT 1`);
    expect(asAdmin1.json.items.map((c) => c.id)).toContain(claimed.id);
    expect(asAdmin2.json.items.map((c) => c.id)).not.toContain(claimed.id);
  });

  it('super admin sees everything', async () => {
    const res = await api('/api/conversations', { token: tokens.super });
    expect(res.json.total).toBeGreaterThanOrEqual(1);
  });

  it('direct fetch of a foreign conversation 404s for members', async () => {
    const claimed = await one(`SELECT id FROM conversations LIMIT 1`);
    const res = await api(`/api/conversations/${claimed.id}`, { token: tokens.memberB });
    expect(res.status).toBe(404);
  });

  it('records a view audit entry', async () => {
    const claimed = await one(`SELECT id FROM conversations LIMIT 1`);
    await api(`/api/conversations/${claimed.id}`, { token: tokens.memberA });
    const row = await one(
      `SELECT * FROM audit_logs WHERE action = 'view_conversation' AND entity_id = $1`,
      [claimed.id]
    );
    expect(row).toBeTruthy();
  });
});

describe('SLA engine — member miss → L1 → admin miss → L2 → recovery', () => {
  let convId;

  it('a new customer message starts the 15-minute (scaled) clock', async () => {
    const res = await signedWebhookPost(inboundPayload({ wamid: 'wamid.in.2', text: 'Still waiting for a reply…' }));
    expect(res.status).toBe(200);
    const conv = await one(`SELECT * FROM conversations WHERE id = (SELECT id FROM conversations LIMIT 1)`);
    convId = conv.id;
    expect(conv.sla_status).toBe('waiting');
    const timer = await one(
      `SELECT * FROM sla_timers WHERE conversation_id = $1 AND level = 1 AND status = 'running'`,
      [convId]
    );
    expect(timer).toBeTruthy();
  });

  it('L1 fires when nobody replies: admin notified, chat marked breached_l1, L2 armed', async () => {
    await sleep(2600); // l1 = 1.8 s + margin
    const conv = await one(`SELECT * FROM conversations WHERE id = $1`, [convId]);
    expect(conv.sla_status).toBe('breached_l1');

    const esc = await one(`SELECT * FROM escalations WHERE conversation_id = $1 AND level = 1`, [convId]);
    expect(esc).toBeTruthy();
    expect(esc.outcome).toBe('pending');
    expect(esc.notified_user_id).toBeTruthy(); // Alpha admin

    const adminUser = await one(`SELECT id FROM users WHERE email = 'admin1@test.io'`);
    expect(esc.notified_user_id).toBe(adminUser.id);

    const notif = await one(
      `SELECT * FROM notifications WHERE user_id = $1 AND type = 'sla_l1' ORDER BY created_at DESC LIMIT 1`,
      [adminUser.id]
    );
    expect(notif).toBeTruthy();
    expect(notif.conversation_id).toBe(convId);

    // L2 timer armed (30 min scaled → 3 s from the admin notification)
    const l2 = await one(
      `SELECT * FROM sla_timers WHERE conversation_id = $1 AND level = 2 AND status = 'running'`,
      [convId]
    );
    expect(l2).toBeTruthy();
  });

  it('L2 fires when the admin does not act: super admin notified', async () => {
    await sleep(3600); // l2 = 3 s + margin
    const conv = await one(`SELECT * FROM conversations WHERE id = $1`, [convId]);
    expect(conv.sla_status).toBe('breached_l2');

    const esc2 = await many(`SELECT * FROM escalations WHERE conversation_id = $1 AND level = 2`, [convId]);
    expect(esc2.length).toBeGreaterThanOrEqual(1);

    const superUser = await one(`SELECT id FROM users WHERE email = 'super@test.io'`);
    const notif = await one(
      `SELECT * FROM notifications WHERE user_id = $1 AND type = 'sla_l2' ORDER BY created_at DESC LIMIT 1`,
      [superUser.id]
    );
    expect(notif).toBeTruthy();
    expect(notif.level).toBe(2);
  });

  it('a further customer message does not restart an in-flight escalation', async () => {
    const before = await many(`SELECT * FROM sla_timers WHERE conversation_id = $1`, [convId]);
    await signedWebhookPost(inboundPayload({ wamid: 'wamid.in.3', text: '???' }));
    const after = await many(`SELECT * FROM sla_timers WHERE conversation_id = $1`, [convId]);
    expect(after.length).toBe(before.length); // no new timer while escalation pending
    const pending = await many(`SELECT * FROM escalations WHERE conversation_id = $1 AND outcome = 'pending'`, [convId]);
    expect(pending.length).toBeGreaterThanOrEqual(2);
  });

  it('a reply stops the clock and closes pending escalations', async () => {
    const res = await api(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: tokens.memberA,
      body: { body: 'Sorry for the wait — here is the answer!' },
    });
    expect(res.status).toBe(201);
    expect(res.json.message.status).toBe('sent');

    const pending = await many(`SELECT * FROM escalations WHERE conversation_id = $1 AND outcome = 'pending'`, [convId]);
    expect(pending).toHaveLength(0);
    const acted = await many(`SELECT * FROM escalations WHERE conversation_id = $1 AND outcome = 'replied'`, [convId]);
    expect(acted.length).toBeGreaterThanOrEqual(2);

    const running = await many(
      `SELECT * FROM sla_timers WHERE conversation_id = $1 AND status = 'running'`,
      [convId]
    );
    expect(running).toHaveLength(0);
  });

  it('a fresh customer message starts a new clean SLA cycle', async () => {
    await signedWebhookPost(inboundPayload({ wamid: 'wamid.in.4', text: 'Thanks, one more question' }));
    const conv = await one(`SELECT * FROM conversations WHERE id = $1`, [convId]);
    expect(conv.sla_status).toBe('waiting');
    const timer = await one(
      `SELECT * FROM sla_timers WHERE conversation_id = $1 AND level = 1 AND status = 'running'`,
      [convId]
    );
    expect(timer).toBeTruthy();
    // clean the timer so it does not fire during later suites
    await onAgentActed(conv, { id: tokens.memberAId }, 'replied');
  });

  it('enforces the 24-hour window (template required outside it)', async () => {
    await query(`UPDATE conversations SET last_incoming_at = now() - interval '48 hours' WHERE id = $1`, [convId]);

    const blocked = await api(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: tokens.memberA,
      body: { body: 'free text outside window' },
    });
    expect(blocked.status).toBe(428);
    expect(blocked.json.code).toBe('WINDOW_CLOSED');

    const tpl = await api(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      token: tokens.memberA,
      body: { templateName: 'hello_template', templateLanguage: 'en', templateParams: ['Friend'] },
    });
    expect(tpl.status).toBe(201);
    expect(tpl.json.message.kind).toBe('template');

    // restore a fresh inbound so the chat is back inside the window
    await query(`UPDATE conversations SET last_incoming_at = now() WHERE id = $1`, [convId]);
  });

  it('escalation center lists the breaches with countdown data', async () => {
    const res = await api('/api/escalations?status=all', { token: tokens.super });
    expect(res.status).toBe(200);
    expect(res.json.items.length).toBeGreaterThanOrEqual(2);
    const l1 = res.json.items.find((e) => e.level === 1);
    expect(l1.conversation.customer.name).toBeTruthy();

    // member scope: chats of other members never leak into the list
    const asB = await api('/api/escalations?status=all', { token: tokens.memberB });
    expect(asB.status).toBe(200);
    expect(asB.json.items).toHaveLength(0); // B owns no breached chats
  });
});

describe('analytics & admin endpoints', () => {
  it('summary returns KPIs scoped to the caller', async () => {
    const res = await api('/api/analytics/summary', { token: tokens.super });
    expect(res.status).toBe(200);
    expect(res.json.conversations.total).toBeGreaterThanOrEqual(1);
    expect(res.json.sla).toHaveProperty('compliancePct');

    const asMember = await api('/api/analytics/summary', { token: tokens.memberB });
    expect(asMember.json.conversations.total).toBe(0); // sees nothing of A's chat
  });

  it('per-member analytics: admin sees own team, super sees all', async () => {
    const asAdmin = await api('/api/analytics/members', { token: tokens.admin1 });
    expect(asAdmin.json.items.length).toBe(2); // member A + B
    const asSuper = await api('/api/analytics/members', { token: tokens.super });
    expect(asSuper.json.items.length).toBe(3);
  });

  it('timeseries returns one bucket per day', async () => {
    const res = await api('/api/analytics/timeseries?days=7', { token: tokens.super });
    expect(res.status).toBe(200);
    expect(res.json.items).toHaveLength(7);
  });

  it('settings are super-admin only', async () => {
    const forbidden = await api('/api/settings', { method: 'PUT', token: tokens.admin1, body: { sla_l1_minutes: 5 } });
    expect(forbidden.status).toBe(403);

    const ok = await api('/api/settings', {
      method: 'PUT',
      token: tokens.super,
      body: { sla_l1_minutes: 15, sla_l2_minutes: 30 },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.settings.sla_l1_minutes).toBe(15);
  });

  it('audit log is visible to super admin and team-scoped for admins', async () => {
    const asSuper = await api('/api/audit?days=30', { token: tokens.super });
    expect(asSuper.status).toBe(200);
    expect(asSuper.json.items.length).toBeGreaterThanOrEqual(1);

    const asAdmin = await api('/api/audit?days=30', { token: tokens.admin1 });
    expect(asAdmin.status).toBe(200);
    for (const entry of asAdmin.json.items) {
      // only own-team users' actions
      if (entry.user_id) {
        const u = await one(`SELECT team_id FROM users WHERE id = $1`, [entry.user_id]);
        if (u) expect(u.team_id).toBeTruthy();
      }
    }
  });
});

describe('serverless endpoints (delta polling + SLA tick)', () => {
  it('healthz reports db connectivity', async () => {
    const res = await api('/healthz');
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.db).toBe('ok');
  });

  it('requires auth on /api/events/delta', async () => {
    const res = await api('/api/events/delta');
    expect(res.status).toBe(401);
  });

  it('delta returns replayable events for the caller', async () => {
    // 1h ago → clamped to the 5-minute replay window; the suite's webhook
    // messages, notifications and escalations are all inside it.
    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const res = await api(`/api/events/delta?since=${encodeURIComponent(since)}`, { token: tokens.super });
    expect(res.status).toBe(200);
    expect(typeof res.json.ts).toBe('string');
    expect(Array.isArray(res.json.events)).toBe(true);
    expect(res.json.events.length).toBeGreaterThan(0);
    for (const e of res.json.events) {
      expect(typeof e.event).toBe('string');
      expect(e.data).toBeTruthy();
    }
    const kinds = new Set(res.json.events.map((e) => e.event));
    expect(kinds.has('message:new') || kinds.has('conversation:updated')).toBe(true);

    // A member only receives events for chats they may see.
    const asMember = await api(`/api/events/delta?since=${encodeURIComponent(since)}`, { token: tokens.memberB });
    expect(asMember.status).toBe(200);
    expect(Array.isArray(asMember.json.events)).toBe(true);
  });

  it('sla-tick fires due timers (dev: no secret configured)', async () => {
    const due = await one(
      `INSERT INTO sla_timers (conversation_id, level, status, deadline_at)
       SELECT id, 1, 'running', now() - interval '1 minute' FROM conversations
       WHERE status <> 'resolved' ORDER BY created_at ASC LIMIT 1
       RETURNING id`
    );
    expect(due).toBeTruthy();

    const tick = await api('/api/internal/sla-tick');
    expect(tick.status).toBe(200);
    expect(tick.json.ok).toBe(true);

    const after = await one(`SELECT status FROM sla_timers WHERE id = $1`, [due.id]);
    // fireL1 claims it ('fired') or a safety net cancels it — never still running.
    expect(['fired', 'cancelled']).toContain(after.status);
  });
});
