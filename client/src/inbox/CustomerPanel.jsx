import { useEffect, useState } from 'react';
import api from '../api.js';
import { Avatar, Badge, Button, Field, inputCls, cx } from '../ui.jsx';
import { STATUS_LABELS, fullTime, timeAgo } from '../format.js';

const STATUS_COLOR = { unassigned: 'slate', open: 'green', pending: 'amber', resolved: 'blue' };

export default function CustomerPanel({ conv, tags, onTagAdd, onTagRemove, canEditTags, canEditCustomer }) {
  const [profile, setProfile] = useState(null);
  const [history, setHistory] = useState([]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', notes: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!conv?.customer?.id) {
      setProfile(null);
      setHistory([]);
      return;
    }
    api
      .get(`/api/customers/${conv.customer.id}`)
      .then((data) => {
        if (!alive) return;
        setProfile(data.customer);
        setHistory(data.conversations || []);
        setForm({
          name: data.customer.name || '',
          email: data.customer.email || '',
          notes: data.customer.notes || '',
        });
      })
      .catch(() => alive && setProfile(null));
    return () => {
      alive = false;
    };
  }, [conv?.customer?.id, conv?.id]);

  if (!conv) return <div className="hidden h-full border-l border-slate-200 bg-white xl:block" />;

  const save = async () => {
    setSaving(true);
    try {
      const data = await api.patch(`/api/customers/${conv.customer.id}`, form);
      setProfile(data.customer);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const attachedTagIds = new Set(conv.tags?.map((t) => t.id));
  const availableTags = tags.filter((t) => !attachedTagIds.has(t.id));

  return (
    <div className="hidden h-full w-80 shrink-0 flex-col overflow-y-auto border-l border-slate-200 bg-white xl:flex">
      {/* Profile */}
      <div className="border-b border-slate-100 p-4 text-center">
        <Avatar name={conv.customer?.name || conv.customer?.phone} size="lg" className="mx-auto" />
        <h3 className="mt-2 text-sm font-bold text-slate-800">{conv.customer?.name || 'Unnamed contact'}</h3>
        <p className="text-xs text-slate-400">{conv.customer?.phone}</p>
        <p className="text-[11px] text-slate-400">WA ID: {conv.customer?.waId}</p>
        <div className="mt-2 flex justify-center gap-1.5">
          <Badge color={STATUS_COLOR[conv.status]}>{STATUS_LABELS[conv.status]}</Badge>
          <Badge color="indigo">{conv.teamName || 'No team'}</Badge>
        </div>
        {canEditCustomer && (
          <Button size="sm" variant="secondary" className="mt-3" onClick={() => setEditing((e) => !e)}>
            {editing ? 'Cancel' : '✏️ Edit profile'}
          </Button>
        )}
      </div>

      {editing && (
        <div className="space-y-3 border-b border-slate-100 p-4">
          <Field label="Name">
            <input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Email">
            <input
              className={inputCls}
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </Field>
          <Field label="Notes">
            <textarea
              className={inputCls}
              rows={3}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </Field>
          <Button size="sm" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
      )}

      {!editing && profile?.notes && (
        <div className="border-b border-slate-100 p-4">
          <h4 className="mb-1 text-xs font-bold uppercase tracking-wide text-slate-400">Notes</h4>
          <p className="whitespace-pre-wrap text-sm text-slate-600">{profile.notes}</p>
        </div>
      )}

      {/* Tags */}
      <div className="border-b border-slate-100 p-4">
        <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Tags</h4>
        <div className="flex flex-wrap gap-1.5">
          {conv.tags?.map((t) => (
            <span
              key={t.id}
              className="group inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold text-white"
              style={{ background: t.color }}
            >
              {t.name}
              {canEditTags && (
                <button onClick={() => onTagRemove(t.id)} className="opacity-60 hover:opacity-100" title="Remove tag">
                  ✕
                </button>
              )}
            </span>
          ))}
          {conv.tags?.length === 0 && <span className="text-xs text-slate-400">No tags</span>}
        </div>
        {canEditTags && availableTags.length > 0 && (
          <select
            className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs focus:outline-none"
            value=""
            onChange={(e) => e.target.value && onTagAdd(e.target.value)}
          >
            <option value="">+ Add tag…</option>
            {availableTags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Conversation meta */}
      <div className="border-b border-slate-100 p-4 text-xs text-slate-600">
        <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Conversation</h4>
        <dl className="space-y-1.5">
          <div className="flex justify-between gap-2">
            <dt className="text-slate-400">Opened</dt>
            <dd>{fullTime(conv.createdAt)}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-slate-400">Last customer msg</dt>
            <dd>{timeAgo(conv.lastIncomingAt)} ago</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-slate-400">Last reply</dt>
            <dd>{conv.lastAgentReplyAt ? `${timeAgo(conv.lastAgentReplyAt)} ago` : '—'}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt className="text-slate-400">Owner</dt>
            <dd className="font-medium">{conv.assignee?.name ?? 'Unassigned'}</dd>
          </div>
          {conv.resolvedAt && (
            <div className="flex justify-between gap-2">
              <dt className="text-slate-400">Resolved</dt>
              <dd>{fullTime(conv.resolvedAt)}</dd>
            </div>
          )}
        </dl>
      </div>

      {/* Chat history across conversations */}
      <div className="p-4">
        <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-400">Customer history</h4>
        <div className="space-y-2">
          {history.map((h) => (
            <div
              key={h.id}
              className={cx(
                'rounded-lg border p-2.5 text-xs',
                h.id === conv.id ? 'border-emerald-300 bg-emerald-50' : 'border-slate-150 bg-slate-50'
              )}
            >
              <div className="flex items-center justify-between">
                <Badge color={STATUS_COLOR[h.status]}>{STATUS_LABELS[h.status]}</Badge>
                <span className="text-[10px] text-slate-400">{timeAgo(h.created_at)} ago</span>
              </div>
              <p className="mt-1 truncate text-slate-600">
                {h.last_message?.body || h.last_message?.kind || 'no messages'}
              </p>
            </div>
          ))}
          {history.length === 0 && <p className="text-xs text-slate-400">No history</p>}
        </div>
      </div>
    </div>
  );
}
