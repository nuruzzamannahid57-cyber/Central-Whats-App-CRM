import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api.js';
import { Avatar, Badge, Spinner, Empty, Select } from '../ui.jsx';
import { durationShort } from '../format.js';

/**
 * Team view (Admin — own team; Super Admin — every team).
 * Each member's open chats, response times and SLA breaches.
 */
export default function Team() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(30);
  const navigate = useNavigate();

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .get(`/api/analytics/members?days=${days}`)
      .then((data) => alive && setItems(data.items))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [days]);

  const totals = items.reduce(
    (acc, m) => ({
      open: acc.open + m.openChats,
      breaches: acc.breaches + m.breaches,
      sent: acc.sent + m.messagesSent,
    }),
    { open: 0, breaches: 0, sent: 0 }
  );

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-6 lg:px-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-800">👥 Team view</h1>
            <p className="text-sm text-slate-500">Per-member load, first response time and SLA breaches.</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500">Window</span>
            <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-28">
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </Select>
          </div>
        </div>

        <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Card label="Open chats (team)" value={totals.open} />
          <Card label="SLA breaches" value={totals.breaches} tone={totals.breaches > 0 ? 'red' : 'green'} />
          <Card label="Messages sent" value={totals.sent} />
        </div>

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          {loading && (
            <div className="flex justify-center p-10">
              <Spinner />
            </div>
          )}
          {!loading && items.length === 0 && <Empty icon="🧑‍🤝‍🧑" title="No members found" />}
          {!loading && items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Member</th>
                    <th className="px-4 py-3">Team</th>
                    <th className="px-4 py-3 text-right">Open</th>
                    <th className="px-4 py-3 text-right">Pending</th>
                    <th className="px-4 py-3 text-right">Total chats</th>
                    <th className="px-4 py-3 text-right">Avg first reply</th>
                    <th className="px-4 py-3 text-right">Breaches</th>
                    <th className="px-4 py-3 text-right">Sent ({days}d)</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <Avatar name={m.name} size="sm" />
                          <div>
                            <p className="font-medium text-slate-800">{m.name}</p>
                            <p className="text-xs text-slate-400">{m.email}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">{m.teamName || '—'}</td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums">{m.openChats}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-500">{m.pendingChats}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-500">{m.totalChats}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{durationShort(m.avgFrtSec)}</td>
                      <td className="px-4 py-3 text-right">
                        {m.breaches > 0 ? (
                          <Badge color="red">{m.breaches}</Badge>
                        ) : (
                          <span className="text-slate-300">0</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-500">{m.messagesSent}</td>
                      <td className="px-4 py-3 text-right">
                        <button
                          onClick={() => navigate(`/inbox?memberId=${m.id}`)}
                          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                        >
                          View inbox →
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Card({ label, value, tone }) {
  return (
    <div
      className={`rounded-xl border px-4 py-3 ${
        tone === 'red' ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-white text-slate-700'
      }`}
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</p>
      <p className="text-2xl font-black tabular-nums">{value}</p>
    </div>
  );
}
