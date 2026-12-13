import { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import api from '../api.js';
import { useRole } from '../auth.jsx';
import { Spinner, Empty, Select, Badge } from '../ui.jsx';
import { durationShort } from '../format.js';

export default function Analytics() {
  const { isMember } = useRole();
  const [summary, setSummary] = useState(null);
  const [series, setSeries] = useState([]);
  const [members, setMembers] = useState([]);
  const [days, setDays] = useState(30);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      api.get('/api/analytics/summary'),
      api.get(`/api/analytics/timeseries?days=${days}`),
      api.get(`/api/analytics/members?days=${days}`),
    ])
      .then(([s, t, m]) => {
        if (!alive) return;
        setSummary(s);
        setSeries(
          t.items.map((row) => ({
            ...row,
            day: new Date(row.day).toLocaleDateString([], { month: 'short', day: 'numeric' }),
          }))
        );
        setMembers(m.items);
      })
      .catch(() => {})
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [days]);

  if (loading && !summary) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-slate-500">
        <Spinner /> Loading analytics…
      </div>
    );
  }
  if (!summary) return <Empty icon="📊" title="Analytics unavailable" />;

  const kpis = [
    {
      label: 'First response (avg)',
      value: durationShort(summary.firstResponseTimeAvgSec),
      sub: `${summary.conversations.total} conversations in scope`,
      tone: 'emerald',
    },
    {
      label: 'Resolution time (avg)',
      value: durationShort(summary.resolutionTimeAvgSec),
      sub: `${summary.resolvedTotal} resolved`,
      tone: 'sky',
    },
    {
      label: 'SLA compliance',
      value: `${summary.sla.compliancePct}%`,
      sub: `${summary.sla.fired} breaches / ${summary.sla.totalTimers} timers`,
      tone: summary.sla.compliancePct >= 90 ? 'emerald' : summary.sla.compliancePct >= 70 ? 'amber' : 'red',
    },
    {
      label: 'Open now',
      value: summary.conversations.open,
      sub: `${summary.conversations.unassigned} unassigned · ${summary.conversations.pending} pending`,
      tone: 'indigo',
    },
    {
      label: 'Messages in / out',
      value: `${summary.messages.inbound} / ${summary.messages.outbound}`,
      sub: `${summary.messages.notes} internal notes`,
      tone: 'slate',
    },
  ];

  const tones = {
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    sky: 'border-sky-200 bg-sky-50 text-sky-800',
    amber: 'border-amber-200 bg-amber-50 text-amber-800',
    red: 'border-red-200 bg-red-50 text-red-800',
    indigo: 'border-indigo-200 bg-indigo-50 text-indigo-800',
    slate: 'border-slate-200 bg-white text-slate-700',
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-6 lg:px-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-800">📊 Analytics</h1>
            <p className="text-sm text-slate-500">
              {isMember ? 'Your personal metrics' : 'Team performance and SLA compliance'}
            </p>
          </div>
          <Select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-36">
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </Select>
        </div>

        {/* KPI cards */}
        <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
          {kpis.map((k) => (
            <div key={k.label} className={`rounded-xl border px-4 py-3 ${tones[k.tone]}`}>
              <p className="text-[11px] font-bold uppercase tracking-wide opacity-70">{k.label}</p>
              <p className="mt-0.5 text-2xl font-black tabular-nums">{k.value}</p>
              <p className="text-[11px] opacity-60">{k.sub}</p>
            </div>
          ))}
        </div>

        {/* Chart */}
        <div className="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="mb-3 text-sm font-bold text-slate-700">Messages & breaches per day</h2>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={series} margin={{ top: 5, right: 8, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="day" tick={{ fontSize: 11 }} stroke="#94a3b8" />
                <YAxis tick={{ fontSize: 11 }} stroke="#94a3b8" allowDecimals={false} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="inbound" name="Inbound" fill="#10b981" radius={[3, 3, 0, 0]} />
                <Bar dataKey="outbound" name="Outbound" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                <Line
                  dataKey="breaches"
                  name="SLA breaches"
                  stroke="#ef4444"
                  strokeWidth={2}
                  dot={{ r: 3 }}
                  yAxisId="y"
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Per-member table */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-bold text-slate-700">Messages per member ({days} days)</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Member</th>
                  <th className="px-4 py-2.5">Team</th>
                  <th className="px-4 py-2.5 text-right">Sent</th>
                  <th className="px-4 py-2.5 text-right">Open chats</th>
                  <th className="px-4 py-2.5 text-right">Avg reply</th>
                  <th className="px-4 py-2.5 text-right">Breaches</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {members.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-medium text-slate-700">{m.name}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-500">{m.teamName || '—'}</td>
                    <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{m.messagesSent}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{m.openChats}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{durationShort(m.avgFrtSec)}</td>
                    <td className="px-4 py-2.5 text-right">
                      {m.breaches > 0 ? <Badge color="red">{m.breaches}</Badge> : <span className="text-slate-300">0</span>}
                    </td>
                  </tr>
                ))}
                {members.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-slate-400">
                      No members in scope
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
