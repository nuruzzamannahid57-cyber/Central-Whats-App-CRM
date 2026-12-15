import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api.js';
import { useSocketEvent, connectSocket } from '../socket.js';
import { Avatar, Badge, Button, Empty, Spinner, cx } from '../ui.jsx';
import { STATUS_LABELS, durationShort, timeAgo } from '../format.js';

/**
 * Global view (Super Admin): all 40 members across all teams, with a
 * per-member inbox viewer — click a member to inspect their conversations.
 */
export default function Global() {
  const [members, setMembers] = useState([]);
  const [selected, setSelected] = useState(null);
  const [chats, setChats] = useState([]);
  const [loadingChats, setLoadingChats] = useState(false);
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  const loadMembers = useCallback(async () => {
    try {
      const data = await api.get(`/api/analytics/members?days=${days}`);
      setMembers(data.items);
      setSelected((sel) => sel ?? data.items[0]?.id ?? null);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    connectSocket();
  }, []);

  useSocketEvent('conversation:updated', () => {
    if (selected) loadChats(selected);
  });

  const loadChats = useCallback(async (memberId) => {
    setLoadingChats(true);
    try {
      const data = await api.get(`/api/conversations?memberId=${memberId}&pageSize=50`);
      setChats(data.items);
    } catch {
      setChats([]);
    } finally {
      setLoadingChats(false);
    }
  }, []);

  useEffect(() => {
    if (selected) loadChats(selected);
    else setChats([]);
  }, [selected, loadChats]);

  const byTeam = members.reduce((acc, m) => {
    const key = m.teamName || 'No team';
    (acc[key] ||= []).push(m);
    return acc;
  }, {});

  const current = members.find((m) => m.id === selected);

  return (
    <div className="flex h-full min-h-0">
      {/* Members rail */}
      <div className="flex w-full min-w-0 shrink-0 flex-col border-r border-slate-200 bg-white md:w-80">
        <div className="border-b border-slate-100 px-4 py-3.5">
          <h1 className="text-base font-bold text-slate-800">🌐 Global view</h1>
          <p className="text-xs text-slate-500">
            {members.length} active members · click to inspect their inbox
          </p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading && (
            <div className="flex justify-center p-8">
              <Spinner />
            </div>
          )}
          {Object.entries(byTeam).map(([team, list]) => (
            <div key={team}>
              <p className="sticky top-0 bg-slate-50 px-4 py-1.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                {team} · {list.length}
              </p>
              {list.map((m) => (
                <button
                  key={m.id}
                  onClick={() => setSelected(m.id)}
                  className={cx(
                    'flex w-full items-center gap-2.5 px-4 py-2.5 text-left hover:bg-slate-50',
                    selected === m.id && 'bg-emerald-50'
                  )}
                >
                  <Avatar name={m.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-700">{m.name}</p>
                    <p className="text-[11px] text-slate-400">{m.email}</p>
                  </div>
                  <div className="flex flex-col items-end gap-0.5">
                    <span
                      className={cx(
                        'rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                        m.openChats > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-400'
                      )}
                    >
                      {m.openChats} open
                    </span>
                    {m.breaches > 0 && (
                      <span className="rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-600">
                        {m.breaches} L1
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      {/* Per-member inbox viewer */}
      <div className="hidden min-w-0 flex-1 flex-col bg-slate-50 md:flex">
        {!current ? (
          <Empty icon="🧑‍💻" title="Select a member" />
        ) : (
          <>
            <div className="flex items-center gap-3 border-b border-slate-200 bg-white px-5 py-3">
              <Avatar name={current.name} />
              <div className="min-w-0 flex-1">
                <p className="font-bold text-slate-800">{current.name}</p>
                <p className="text-xs text-slate-400">
                  {current.teamName} · {durationShort(current.avgFrtSec)} avg first reply · {current.messagesSent} sent
                </p>
              </div>
              <Button size="sm" variant="secondary" onClick={() => navigate(`/inbox?memberId=${current.id}`)}>
                Open full inbox →
              </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              {loadingChats && (
                <div className="flex justify-center p-8">
                  <Spinner />
                </div>
              )}
              {!loadingChats && chats.length === 0 && (
                <Empty icon="📭" title="No conversations" hint="This member has no chats in the current scope." />
              )}
              <div className="grid gap-3 lg:grid-cols-2">
                {chats.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => navigate(`/inbox/${c.id}`)}
                    className="rounded-xl border border-slate-200 bg-white p-3.5 text-left shadow-sm transition hover:border-emerald-300 hover:shadow"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-slate-800">
                        {c.customer?.name || c.customer?.phone}
                      </span>
                      <span className="text-[11px] text-slate-400">{timeAgo(c.lastMessageAt)}</span>
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-xs text-slate-500">
                      {c.lastMessage?.body || c.lastMessage?.kind || '…'}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <Badge
                        color={
                          c.status === 'open' ? 'green' : c.status === 'pending' ? 'amber' : c.status === 'resolved' ? 'blue' : 'slate'
                        }
                      >
                        {STATUS_LABELS[c.status]}
                      </Badge>
                      {c.slaStatus === 'breached_l2' && <Badge color="red" pulse>L2</Badge>}
                      {c.slaStatus === 'breached_l1' && <Badge color="amber" pulse>L1</Badge>}
                      {c.slaStatus === 'waiting' && <Badge color="blue">SLA</Badge>}
                      {c.unreadCount > 0 && <Badge color="purple">{c.unreadCount} new</Badge>}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
