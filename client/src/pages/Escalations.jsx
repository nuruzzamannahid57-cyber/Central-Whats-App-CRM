import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api.js';
import { connectSocket, useSocketEvent } from '../socket.js';
import { Avatar, Badge, Button, Empty, Spinner, cx, useTick } from '../ui.jsx';
import { countdown, fullTime, timeAgo } from '../format.js';

function CountdownCell({ item }) {
  useTick(item.outcome === 'pending');
  const now = Date.now();

  if (item.outcome !== 'pending') {
    return <span className="text-xs text-slate-400">closed {timeAgo(item.actedAt)} ago</span>;
  }
  if (item.level === 1 && item.countdownDeadline) {
    const remaining = new Date(item.countdownDeadline).getTime() - now;
    const urgent = remaining < 5 * 60 * 1000;
    return (
      <span
        className={cx(
          'font-mono text-sm font-bold tabular-nums',
          remaining <= 0 ? 'text-red-600 sla-pulse' : urgent ? 'text-amber-600' : 'text-slate-700'
        )}
        title="Time left before L2 (Super Admin) is notified"
      >
        L2 in {countdown(remaining)}
      </span>
    );
  }
  // L2 pending → already breached; show elapsed time since breach
  const elapsed = now - new Date(item.breachedAt).getTime();
  return (
    <span className="font-mono text-sm font-bold tabular-nums text-red-600 sla-pulse" title="Time since L2 breach">
      breached {countdown(elapsed)} ago
    </span>
  );
}

export default function Escalations() {
  const [status, setStatus] = useState('pending');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const navigate = useNavigate();

  const fetchList = useCallback(async () => {
    try {
      const data = await api.get(`/api/escalations?status=${status}&pageSize=100`);
      setItems(data.items);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    setLoading(true);
    fetchList();
    connectSocket();
  }, [fetchList]);

  useSocketEvent('sla:updated', fetchList);
  useSocketEvent('escalation:new', fetchList);
  useSocketEvent('conversation:updated', fetchList);

  const pendingL1 = items.filter((i) => i.outcome === 'pending' && i.level === 1).length;
  const pendingL2 = items.filter((i) => i.outcome === 'pending' && i.level === 2).length;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-6 lg:px-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-800">🚨 Escalation Center</h1>
            <p className="text-sm text-slate-500">
              Live list of breached chats. L1 pings the team Admin, L2 pings Super Admins.
            </p>
          </div>
          <div className="flex gap-2">
            {['pending', 'resolved', 'all'].map((s) => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                className={cx(
                  'rounded-lg border px-3 py-1.5 text-xs font-semibold capitalize',
                  status === s
                    ? 'border-emerald-600 bg-emerald-600 text-white'
                    : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50'
                )}
              >
                {s}
              </button>
            ))}
            <Button size="sm" variant="secondary" onClick={fetchList}>
              ↻ Refresh
            </Button>
          </div>
        </div>

        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard label="Pending L1" value={pendingL1} tone="amber" hint="Admins notified" />
          <StatCard label="Pending L2" value={pendingL2} tone="red" hint="Super admins notified" />
          <StatCard label="Total shown" value={items.length} tone="slate" hint={status} />
          <StatCard label="Live" value="●" tone="green" hint="socket updates" />
        </div>

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {loading && (
            <div className="flex justify-center p-10">
              <Spinner />
            </div>
          )}
          {!loading && error && <p className="p-6 text-sm text-red-500">{error}</p>}
          {!loading && !error && items.length === 0 && (
            <Empty
              icon="✅"
              title="No escalations here"
              hint={
                status === 'pending'
                  ? 'Nothing is breached right now. Timers are running — enjoy the calm.'
                  : 'No closed escalations yet.'
              }
            />
          )}
          {!loading && !error && items.length > 0 && (
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Level</th>
                  <th className="px-4 py-3">Customer / chat</th>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3">Notified</th>
                  <th className="px-4 py-3">Countdown</th>
                  <th className="px-4 py-3">Breached at</th>
                  <th className="px-4 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <Badge color={item.level === 2 ? 'red' : 'amber'} pulse={item.outcome === 'pending'}>
                        L{item.level}
                      </Badge>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Avatar name={item.conversation.customer.name || item.conversation.customer.phone} size="sm" />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-800">
                            {item.conversation.customer.name || item.conversation.customer.phone}
                          </p>
                          <p className="truncate text-xs text-slate-400">{item.conversation.customer.phone}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {item.conversation.assigneeName ?? <span className="text-slate-400">unassigned</span>}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {item.notified ? (
                        <>
                          {item.notified.name}
                          <span className="ml-1 text-slate-400">({item.notified.role === 'admin' ? 'admin' : 'super'})</span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <CountdownCell item={item} />
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500" title={fullTime(item.breachedAt)}>
                      {timeAgo(item.breachedAt)} ago
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => navigate(`/inbox/${item.conversation.id}`)}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                      >
                        Open chat →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value, hint, tone }) {
  const tones = {
    amber: 'border-amber-200 bg-amber-50 text-amber-700',
    red: 'border-red-200 bg-red-50 text-red-700',
    green: 'border-emerald-200 bg-emerald-50 text-emerald-700',
    slate: 'border-slate-200 bg-white text-slate-700',
  };
  return (
    <div className={cx('rounded-xl border px-4 py-3', tones[tone])}>
      <p className="text-xs font-semibold uppercase tracking-wide opacity-70">{label}</p>
      <p className="text-2xl font-black tabular-nums">{value}</p>
      <p className="text-[11px] opacity-60">{hint}</p>
    </div>
  );
}
