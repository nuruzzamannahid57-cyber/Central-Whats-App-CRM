import { useCallback, useEffect, useState } from 'react';
import api from '../api.js';
import { Avatar, Badge, Button, Field, Modal, Select, Tabs, Toast, cx, inputCls } from '../ui.jsx';
import { fullTime, timeAgo } from '../format.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CHANNELS = [
  ['inapp', 'In-app bell'],
  ['push', 'Browser push'],
  ['email', 'Email'],
  ['telegram', 'Telegram'],
  ['whatsapp', 'WhatsApp alert'],
];

export default function Settings() {
  const [tab, setTab] = useState('general');
  const [toast, setToast] = useState(null);

  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="border-b border-slate-200 px-4 pt-4 lg:px-8">
        <h1 className="mb-3 text-xl font-bold text-slate-800">⚙️ Settings</h1>
        <Tabs
          tabs={[
            { id: 'general', label: 'SLA & routing' },
            { id: 'whatsapp', label: 'WhatsApp API' },
            { id: 'users', label: 'Users' },
            { id: 'teams', label: 'Teams' },
            { id: 'templates', label: 'Templates' },
            { id: 'audit', label: 'Audit log' },
          ]}
          active={tab}
          onChange={setTab}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-8">
        {tab === 'general' && <GeneralTab toast={setToast} />}
        {tab === 'whatsapp' && <WhatsAppTab />}
        {tab === 'users' && <UsersTab toast={setToast} />}
        {tab === 'teams' && <TeamsTab toast={setToast} />}
        {tab === 'templates' && <TemplatesTab toast={setToast} />}
        {tab === 'audit' && <AuditTab />}
      </div>
      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}

/* ------------------------------------------------------------------ general */

function GeneralTab({ toast }) {
  const [form, setForm] = useState(null);
  const [meta, setMeta] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/api/settings').then((data) => {
      setMeta(data);
      setForm({
        routing_mode: data.settings.routing_mode,
        sla_enabled: data.settings.sla_enabled,
        sla_l1_minutes: data.settings.sla_l1_minutes,
        sla_l2_minutes: data.settings.sla_l2_minutes,
        business_hours: data.settings.business_hours,
        holidays: (data.settings.holidays || []).join('\n'),
        notify_channels: data.settings.notify_channels,
        default_team_id: data.settings.default_team_id || '',
      });
    });
  }, []);

  if (!form) return <p className="text-sm text-slate-400">Loading…</p>;

  const save = async () => {
    setSaving(true);
    try {
      await api.put('/api/settings', {
        routing_mode: form.routing_mode,
        sla_enabled: form.sla_enabled,
        sla_l1_minutes: Number(form.sla_l1_minutes),
        sla_l2_minutes: Number(form.sla_l2_minutes),
        business_hours: form.business_hours,
        holidays: form.holidays
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        notify_channels: form.notify_channels,
        default_team_id: form.default_team_id || null,
      });
      toast('Settings saved', 'ok');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const bh = form.business_hours;
  const toggleDay = (d) => {
    const days = new Set(bh.days);
    if (days.has(d)) days.delete(d);
    else days.add(d);
    setForm({ ...form, business_hours: { ...bh, days: [...days].sort() } });
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <Section title="Auto-assignment (routing)" desc="How new conversations find an owner. Returning customers always stick to their previous member.">
        <div className="grid gap-2 sm:grid-cols-3">
          {[
            ['round_robin', '🔄 Round robin', 'Cycle through active members'],
            ['least_busy', '📉 Least busy', 'Fewest open chats wins'],
            ['manual', '🧺 Manual claim', 'Land in the Unassigned queue'],
          ].map(([v, label, hint]) => (
            <button
              key={v}
              onClick={() => setForm({ ...form, routing_mode: v })}
              className={cx(
                'rounded-xl border p-3 text-left',
                form.routing_mode === v ? 'border-emerald-500 bg-emerald-50' : 'border-slate-200 hover:bg-slate-50'
              )}
            >
              <p className="text-sm font-bold text-slate-700">{label}</p>
              <p className="text-xs text-slate-500">{hint}</p>
            </button>
          ))}
        </div>
        <Field label="Default team for new customers">
          <Select value={form.default_team_id} onChange={(e) => setForm({ ...form, default_team_id: e.target.value })}>
            <option value="">First team (by creation)</option>
            <TeamOptions />
          </Select>
        </Field>
      </Section>

      <Section title="SLA timers" desc="L1 notifies the team Admin, L2 notifies Super Admins (30 min counted from the L1 notification).">
        <label className="mb-3 flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={form.sla_enabled}
            onChange={(e) => setForm({ ...form, sla_enabled: e.target.checked })}
            className="h-4 w-4 accent-emerald-600"
          />
          SLA engine enabled
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="L1 — member missed (minutes)" hint="Notify team Admin after this long">
            <input
              type="number"
              min="0.1"
              step="0.1"
              className={inputCls}
              value={form.sla_l1_minutes}
              onChange={(e) => setForm({ ...form, sla_l1_minutes: e.target.value })}
            />
          </Field>
          <Field label="L2 — admin missed (minutes)" hint="Counted from the moment the Admin was notified">
            <input
              type="number"
              min="0.1"
              step="0.1"
              className={inputCls}
              value={form.sla_l2_minutes}
              onChange={(e) => setForm({ ...form, sla_l2_minutes: e.target.value })}
            />
          </Field>
        </div>
      </Section>

      <Section title="Working hours & holidays" desc="When enabled, SLA timers pause outside business hours and on holidays.">
        <label className="mb-3 flex items-center gap-2 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={bh.enabled}
            onChange={(e) => setForm({ ...form, business_hours: { ...bh, enabled: e.target.checked } })}
            className="h-4 w-4 accent-emerald-600"
          />
          Pause timers outside business hours
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Timezone">
            <input
              className={inputCls}
              value={bh.timezone}
              onChange={(e) => setForm({ ...form, business_hours: { ...bh, timezone: e.target.value } })}
            />
          </Field>
          <Field label="Start">
            <input
              type="time"
              className={inputCls}
              value={bh.start}
              onChange={(e) => setForm({ ...form, business_hours: { ...bh, start: e.target.value } })}
            />
          </Field>
          <Field label="End">
            <input
              type="time"
              className={inputCls}
              value={bh.end}
              onChange={(e) => setForm({ ...form, business_hours: { ...bh, end: e.target.value } })}
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {DAYS.map((d, i) => (
            <button
              key={d}
              onClick={() => toggleDay(i)}
              className={cx(
                'rounded-lg border px-2.5 py-1.5 text-xs font-semibold',
                bh.days.includes(i) ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-200 text-slate-400'
              )}
            >
              {d}
            </button>
          ))}
        </div>
        <Field label="Holidays (one YYYY-MM-DD per line)">
          <textarea
            className={cx(inputCls, 'font-mono text-xs')}
            rows={3}
            value={form.holidays}
            onChange={(e) => setForm({ ...form, holidays: e.target.value })}
            placeholder={'2026-12-25\n2027-01-01'}
          />
        </Field>
      </Section>

      <Section title="Escalation channels" desc="How L1/L2 alerts are delivered in addition to the in-app bell.">
        <div className="flex flex-wrap gap-3">
          {CHANNELS.map(([v, label]) => (
            <label key={v} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600">
              <input
                type="checkbox"
                checked={form.notify_channels.includes(v)}
                onChange={(e) =>
                  setForm({
                    ...form,
                    notify_channels: e.target.checked
                      ? [...form.notify_channels, v]
                      : form.notify_channels.filter((c) => c !== v),
                  })
                }
                className="h-4 w-4 accent-emerald-600"
              />
              {label}
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-slate-400">
          Channel credentials come from environment variables (VAPID_*, SMTP_URL, TELEGRAM_BOT_TOKEN, ALERT_PHONE_NUMBER)
          — see README.
        </p>
      </Section>

      <div className="flex justify-end">
        <Button onClick={save} disabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </Button>
      </div>
    </div>
  );
}

function TeamOptions() {
  const [teams, setTeams] = useState([]);
  useEffect(() => {
    api.get('/api/teams').then((d) => setTeams(d.items)).catch(() => {});
  }, []);
  return teams.map((t) => (
    <option key={t.id} value={t.id}>
      {t.name}
    </option>
  ));
}

function Section({ title, desc, children }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-sm font-bold text-slate-800">{title}</h2>
      {desc && <p className="mb-3 mt-0.5 text-xs text-slate-500">{desc}</p>}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

/* --------------------------------------------------------------- whatsapp */

function WhatsAppTab() {
  const [data, setData] = useState(null);
  useEffect(() => {
    api.get('/api/settings').then(setData).catch(() => {});
  }, []);
  if (!data) return <p className="text-sm text-slate-400">Loading…</p>;

  const rows = [
    ['Configured', data.whatsapp.configured ? '✅ yes' : '❌ no — set env vars'],
    ['Phone number ID', data.whatsapp.phoneNumberId || '—'],
    ['Access token', data.whatsapp.token || '—'],
    ['App secret (signature)', data.whatsapp.appSecretSet ? '✅ set' : '❌ missing (webhooks reject in prod)'],
    ['Verify token', data.whatsapp.verifyTokenSet ? '✅ set' : '❌ missing'],
    ['Graph API version', data.whatsapp.graphVersion],
    ['Queue driver', data.queueDriver === 'bullmq' ? 'BullMQ (Redis) — production' : 'memory (dev/test)'],
    ['Web Push', data.notifications.webPush ? '✅ enabled' : 'off'],
    ['Email (SMTP)', data.notifications.email ? '✅ enabled' : 'off'],
    ['Telegram', data.notifications.telegram ? '✅ enabled' : 'off'],
    ['WhatsApp alert number', data.notifications.whatsappAlert ? '✅ enabled' : 'off'],
  ];

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Section
        title="WhatsApp Business Cloud API"
        desc="Credentials are read from environment variables — never stored in the database. See README for the full Meta app setup guide."
      >
        <dl className="divide-y divide-slate-100 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-4 py-2">
              <dt className="text-slate-500">{k}</dt>
              <dd className="font-medium text-slate-700">{v}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section title="Environment variables" desc={`${data.whatsapp.source}`}>
        <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-emerald-300">
{`WA_PHONE_NUMBER_ID=...
WA_TOKEN=EAAB...
WA_APP_SECRET=...
WA_VERIFY_TOKEN=...
REDIS_URL=redis://...
QUEUE_DRIVER=bullmq`}
        </pre>
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------------ users */

function UsersTab({ toast }) {
  const [items, setItems] = useState([]);
  const [teams, setTeams] = useState([]);
  const [editing, setEditing] = useState(null); // null | 'new' | user
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get('/api/users?includeInactive=1').then((d) => setItems(d.items)).catch(() => {});
    api.get('/api/teams').then((d) => setTeams(d.items)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const openNew = () => {
    setForm({ email: '', name: '', password: '', role: 'member', teamId: teams[0]?.id || '', phone: '' });
    setEditing('new');
  };
  const openEdit = (u) => {
    setForm({ ...u, password: '' });
    setEditing(u);
  };

  const save = async () => {
    setBusy(true);
    try {
      if (editing === 'new') {
        await api.post('/api/users', {
          email: form.email,
          name: form.name,
          password: form.password,
          role: form.role,
          teamId: form.role === 'super_admin' ? null : form.teamId,
          phone: form.phone || null,
        });
        toast('User created', 'ok');
      } else {
        const payload = { name: form.name, isActive: form.isActive, phone: form.phone || null };
        if (form.password) payload.password = form.password;
        await api.patch(`/api/users/${editing.id}`, payload);
        toast('User updated', 'ok');
      }
      setEditing(null);
      load();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const deactivate = async (u) => {
    if (!confirm(`Deactivate ${u.name}? Their open chats move to the Unassigned queue.`)) return;
    try {
      await api.del(`/api/users/${u.id}`);
      toast('User deactivated', 'ok');
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-slate-500">
          {items.length} users · 1 super admin, 3 admins, 40 members after seeding
        </p>
        <Button onClick={openNew}>+ Invite user</Button>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Team</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Last login</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      <Avatar name={u.name} size="sm" />
                      <div>
                        <p className="font-medium text-slate-700">{u.name}</p>
                        <p className="text-xs text-slate-400">{u.email}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge
                      color={u.role === 'super_admin' ? 'purple' : u.role === 'admin' ? 'blue' : 'slate'}
                    >
                      {u.role.replace('_', ' ')}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{u.teamName || '—'}</td>
                  <td className="px-4 py-2.5">
                    <Badge color={u.isActive ? 'green' : 'red'}>{u.isActive ? 'active' : 'disabled'}</Badge>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">
                    {u.lastLoginAt ? timeAgo(u.lastLoginAt) + ' ago' : 'never'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      onClick={() => openEdit(u)}
                      className="mr-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                      Edit
                    </button>
                    {u.isActive && (
                      <button
                        onClick={() => deactivate(u)}
                        className="rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                      >
                        Deactivate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'Invite user' : 'Edit user'}>
        <div className="space-y-3">
          <Field label="Name">
            <input className={inputCls} value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Email">
            <input
              className={inputCls}
              type="email"
              value={form.email ?? ''}
              disabled={editing !== 'new'}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </Field>
          {editing === 'new' && (
            <>
              <Field label="Role">
                <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                  <option value="member">Member (sees only assigned chats)</option>
                  <option value="admin">Admin (one team)</option>
                  <option value="super_admin">Super Admin (everything)</option>
                </Select>
              </Field>
              {form.role !== 'super_admin' && (
                <Field label="Team">
                  <Select value={form.teamId} onChange={(e) => setForm({ ...form, teamId: e.target.value })}>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </>
          )}
          <Field label={editing === 'new' ? 'Password (min 8 chars)' : 'New password (leave blank to keep)'}>
            <input
              className={inputCls}
              type="password"
              value={form.password ?? ''}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ teams */

function TeamsTab({ toast }) {
  const [items, setItems] = useState([]);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get('/api/teams').then((d) => setItems(d.items)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    setBusy(true);
    try {
      if (editing === 'new') {
        await api.post('/api/teams', { name: form.name, slug: form.slug });
        toast('Team created', 'ok');
      } else {
        await api.patch(`/api/teams/${editing.id}`, { name: form.name, slug: form.slug });
        toast('Team updated', 'ok');
      }
      setEditing(null);
      load();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-slate-500">Each admin manages exactly one team.</p>
        <Button
          onClick={() => {
            setForm({ name: '', slug: '' });
            setEditing('new');
          }}
        >
          + New team
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((t) => (
          <div key={t.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-bold text-slate-800">{t.name}</h3>
                <p className="text-xs text-slate-400">/{t.slug}</p>
              </div>
              <button
                onClick={() => {
                  setForm({ name: t.name, slug: t.slug });
                  setEditing(t);
                }}
                className="text-xs font-medium text-emerald-600 hover:underline"
              >
                Edit
              </button>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs">
              <Stat label="Admins" value={t.admin_count} />
              <Stat label="Members" value={t.member_count} />
              <Stat label="Open" value={t.open_chats} />
            </div>
          </div>
        ))}
      </div>

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing === 'new' ? 'New team' : 'Edit team'}>
        <div className="space-y-3">
          <Field label="Name">
            <input className={inputCls} value={form.name ?? ''} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Slug (lowercase, dashes)">
            <input
              className={inputCls}
              value={form.slug ?? ''}
              onChange={(e) => setForm({ ...form, slug: e.target.value })}
              placeholder="sales"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy || !form.name || !form.slug}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-lg bg-slate-50 py-2">
      <p className="text-sm font-black text-slate-700">{value}</p>
      <p className="text-[10px] uppercase tracking-wide text-slate-400">{label}</p>
    </div>
  );
}

/* -------------------------------------------------------------- templates */

function TemplatesTab({ toast }) {
  const [items, setItems] = useState([]);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.get('/api/templates').then((d) => setItems(d.items)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const save = async () => {
    setBusy(true);
    try {
      const payload = {
        name: form.name,
        language: form.language || 'en',
        category: form.category || 'UTILITY',
        header: form.header || null,
        body: form.body,
        footer: form.footer || null,
        buttons: form.buttons || [],
        isActive: form.is_active !== false,
      };
      if (editing === 'new') await api.post('/api/templates', payload);
      else await api.put(`/api/templates/${editing.id}`, payload);
      toast('Template saved', 'ok');
      setEditing(null);
      load();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (t) => {
    if (!confirm(`Delete template ${t.name}?`)) return;
    try {
      await api.del(`/api/templates/${t.id}`);
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  return (
    <div className="mx-auto max-w-4xl">
      <div className="mb-4 flex items-center justify-between">
        <p className="text-sm text-slate-500">
          Quick-reply templates. The name must match an <strong>approved</strong> WhatsApp template in Meta Business
          Manager — required outside the 24h window.
        </p>
        <Button
          onClick={() => {
            setForm({ name: '', language: 'en', category: 'UTILITY', body: '', is_active: true });
            setEditing('new');
          }}
        >
          + New template
        </Button>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Lang</th>
              <th className="px-4 py-3">Body</th>
              <th className="px-4 py-3">Active</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((t) => (
              <tr key={t.id} className="hover:bg-slate-50/70">
                <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-700">{t.name}</td>
                <td className="px-4 py-2.5 text-xs">{t.language}</td>
                <td className="max-w-md truncate px-4 py-2.5 text-xs text-slate-500">{t.body}</td>
                <td className="px-4 py-2.5">
                  <Badge color={t.is_active ? 'green' : 'slate'}>{t.is_active ? 'active' : 'off'}</Badge>
                </td>
                <td className="px-4 py-2.5 text-right">
                  <button
                    onClick={() => {
                      setForm(t);
                      setEditing(t);
                    }}
                    className="mr-2 text-xs font-medium text-emerald-600 hover:underline"
                  >
                    Edit
                  </button>
                  <button onClick={() => remove(t)} className="text-xs font-medium text-red-500 hover:underline">
                    Delete
                  </button>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                  No templates yet
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <Modal open={!!editing} onClose={() => setEditing(null)} wide title={editing === 'new' ? 'New template' : 'Edit template'}>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Name (snake_case)">
              <input
                className={inputCls}
                value={form.name ?? ''}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="order_confirmation"
              />
            </Field>
            <Field label="Language">
              <input
                className={inputCls}
                value={form.language ?? 'en'}
                onChange={(e) => setForm({ ...form, language: e.target.value })}
              />
            </Field>
            <Field label="Category">
              <Select value={form.category ?? 'UTILITY'} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                <option>UTILITY</option>
                <option>MARKETING</option>
                <option>AUTHENTICATION</option>
              </Select>
            </Field>
          </div>
          <Field label="Header (optional)">
            <input className={inputCls} value={form.header ?? ''} onChange={(e) => setForm({ ...form, header: e.target.value })} />
          </Field>
          <Field label="Body — use {{1}}, {{2}} for variables" hint="Must match the approved Meta template body exactly.">
            <textarea
              className={inputCls}
              rows={4}
              value={form.body ?? ''}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
            />
          </Field>
          <Field label="Footer (optional)">
            <input className={inputCls} value={form.footer ?? ''} onChange={(e) => setForm({ ...form, footer: e.target.value })} />
          </Field>
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input
              type="checkbox"
              checked={form.is_active !== false}
              onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
              className="h-4 w-4 accent-emerald-600"
            />
            Active (visible in the composer)
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy || !form.name || !form.body}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ audit */

function AuditTab() {
  const [items, setItems] = useState([]);
  const [action, setAction] = useState('');
  const [days, setDays] = useState(14);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams({ days: String(days), page: String(page) });
    if (action) params.set('action', action);
    api
      .get(`/api/audit?${params}`)
      .then((d) => {
        setItems(d.items);
        setTotal(d.total);
      })
      .catch(() => {});
  }, [action, days, page]);

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={action} onChange={(e) => { setPage(1); setAction(e.target.value); }} className="w-48">
          <option value="">All actions</option>
          {[
            'login', 'logout', 'view_conversation', 'send_message', 'create_note', 'claim',
            'reassign', 'status_change', 'settings_update', 'user_create', 'user_update',
            'user_deactivate', 'team_create', 'template_create', 'update_customer',
          ].map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </Select>
        <Select value={days} onChange={(e) => { setPage(1); setDays(Number(e.target.value)); }} className="w-36">
          <option value={7}>Last 7 days</option>
          <option value={14}>Last 14 days</option>
          <option value={30}>Last 30 days</option>
        </Select>
        <span className="text-xs text-slate-400">{total} entries</span>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3">When</th>
                <th className="px-4 py-3">Who</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Entity</th>
                <th className="px-4 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50/70">
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-500" title={fullTime(a.created_at)}>
                    {timeAgo(a.created_at)} ago
                  </td>
                  <td className="px-4 py-2.5 text-xs">
                    <span className="font-medium text-slate-700">{a.user_name ?? 'system'}</span>
                    {a.user_role && <span className="ml-1 text-slate-400">({a.user_role})</span>}
                  </td>
                  <td className="px-4 py-2.5">
                    <Badge
                      color={
                        a.action.includes('login')
                          ? 'blue'
                          : a.action.includes('reassign') || a.action.includes('settings')
                            ? 'purple'
                          : a.action.includes('send') || a.action.includes('view')
                            ? 'green'
                            : 'slate'
                      }
                    >
                      {a.action}
                    </Badge>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                    {a.entity_type}
                    {a.entity_id ? `:${String(a.entity_id).slice(0, 8)}…` : ''}
                  </td>
                  <td className="max-w-xs truncate px-4 py-2.5 text-xs text-slate-400">
                    {typeof a.meta === 'object' ? JSON.stringify(a.meta) : String(a.meta)}
                  </td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-400">
                    No audit entries
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between border-t border-slate-100 px-4 py-2.5">
          <button
            disabled={page === 1}
            onClick={() => setPage((p) => p - 1)}
            className="rounded border border-slate-200 px-2.5 py-1 text-xs disabled:opacity-40"
          >
            ← Prev
          </button>
          <span className="text-xs text-slate-400">Page {page}</span>
          <button
            disabled={page * 50 >= total}
            onClick={() => setPage((p) => p + 1)}
            className="rounded border border-slate-200 px-2.5 py-1 text-xs disabled:opacity-40"
          >
            Next →
          </button>
        </div>
      </div>
    </div>
  );
}
