import { useState } from 'react';
import { Avatar, Badge, cx, Spinner } from '../ui.jsx';
import { STATUS_LABELS, shortDate, timeAgo } from '../format.js';

function SlaBadge({ conv }) {
  const s = conv.slaStatus;
  if (s === 'breached_l2') return <Badge color="red" pulse>L2</Badge>;
  if (s === 'breached_l1') return <Badge color="amber" pulse>L1</Badge>;
  if (s === 'waiting' && conv.pendingEscalation) return <Badge color="amber">⏳ SLA</Badge>;
  if (s === 'waiting') return <Badge color="blue">SLA</Badge>;
  return null;
}

const STATUS_COLOR = {
  unassigned: 'slate',
  open: 'green',
  pending: 'amber',
  resolved: 'blue',
};

export default function ConversationList({
  items,
  loading,
  selectedId,
  onSelect,
  filters,
  setFilters,
  members,
  tags,
  showMemberFilter,
  onClaimFilter,
}) {
  const [q, setQ] = useState(filters.q ?? '');

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));

  return (
    <div className="flex h-full min-h-0 flex-col border-r border-slate-200 bg-white">
      {/* Filters */}
      <div className="space-y-2 border-b border-slate-100 p-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && set({ q })}
          placeholder="Search name or phone…"
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm focus:border-emerald-500 focus:bg-white focus:outline-none"
        />
        <div className="flex flex-wrap gap-1.5">
          {['all', 'unassigned', 'open', 'pending', 'resolved'].map((s) => (
            <button
              key={s}
              onClick={() => set({ status: s === 'all' ? '' : s })}
              className={cx(
                'rounded-full border px-2.5 py-1 text-[11px] font-semibold capitalize transition-colors',
                (filters.status || 'all') === s
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              )}
            >
              {STATUS_LABELS[s] ?? 'All'}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            ['', 'Any SLA'],
            ['waiting', 'SLA running'],
            ['breached', 'Breached'],
            ['none', 'No SLA'],
          ].map(([v, label]) => (
            <button
              key={v}
              onClick={() => set({ sla: v })}
              className={cx(
                'rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors',
                (filters.sla ?? '') === v
                  ? 'border-indigo-500 bg-indigo-500 text-white'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              )}
            >
              {label}
            </button>
          ))}
          {onClaimFilter && (
            <button
              onClick={() => set({ unassignedOnly: filters.unassignedOnly ? '' : '1' })}
              className={cx(
                'rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors',
                filters.unassignedOnly
                  ? 'border-amber-500 bg-amber-500 text-white'
                  : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
              )}
            >
              🧺 Claim queue
            </button>
          )}
        </div>
        <div className="flex gap-1.5">
          {showMemberFilter && (
            <select
              value={filters.memberId || ''}
              onChange={(e) => set({ memberId: e.target.value })}
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-xs focus:outline-none"
            >
              <option value="">All members</option>
              <option value="mine">Only mine</option>
              {members
                .filter((m) => m.role === 'member')
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          )}
          <select
            value={filters.tagId || ''}
            onChange={(e) => set({ tagId: e.target.value })}
            className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] focus:outline-none"
          >
            <option value="">Any tag</option>
            {tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* List */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && items.length === 0 && (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        )}
        {!loading && items.length === 0 && (
          <p className="px-4 py-10 text-center text-sm text-slate-400">No conversations match these filters.</p>
        )}
        {items.map((c) => (
          <button
            key={c.id}
            onClick={() => onSelect(c.id)}
            className={cx(
              'flex w-full gap-3 border-b border-slate-50 px-3 py-3 text-left transition-colors',
              selectedId === c.id ? 'bg-emerald-50' : 'hover:bg-slate-50'
            )}
          >
            <div className="relative">
              <Avatar name={c.customer?.name || c.customer?.phone} />
              {c.assignedTo && (
                <span
                  className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white bg-emerald-500"
                  title={`Assigned to ${c.assignee?.name ?? 'member'}`}
                />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className={cx('truncate text-sm', c.unreadCount > 0 ? 'font-bold text-slate-900' : 'font-medium text-slate-700')}>
                  {c.customer?.name || c.customer?.phone}
                </span>
                <span className="shrink-0 text-[11px] text-slate-400">{shortDate(c.lastMessageAt)}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs text-slate-500">
                  {c.lastMessage?.direction === 'outbound' && '↩ '}
                  {c.lastMessage?.kind === 'note' && '📝 '}
                  {c.lastMessage?.body || (c.lastMessage?.kind === 'audio' ? '🎙 Voice note' : c.lastMessage?.kind === 'image' ? '📷 Image' : c.lastMessage?.kind || '…')}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                <Badge color={STATUS_COLOR[c.status]}>{STATUS_LABELS[c.status]}</Badge>
                <SlaBadge conv={c} />
                {c.tags?.map((t) => (
                  <span
                    key={t.id}
                    className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-white"
                    style={{ background: t.color }}
                  >
                    {t.name}
                  </span>
                ))}
                {c.unreadCount > 0 && (
                  <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[10px] font-bold text-white">
                    {c.unreadCount}
                  </span>
                )}
              </div>
            </div>
          </button>
        ))}
      </div>

      <div className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-400">
        {items.length} conversation{items.length === 1 ? '' : 's'}
        {timeAgo && ''}
      </div>
    </div>
  );
}
