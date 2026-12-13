import { useEffect, useState, useCallback, useRef } from 'react';
import { NavLink, useNavigate, useLocation } from 'react-router-dom';
import { useAuth, useRole } from './auth.jsx';
import { api } from './api.js';
import { useSocketEvent, connectSocket } from './socket.js';
import { Avatar, Badge, cx, useTick } from './ui.jsx';
import { timeAgo, fullTime } from './format.js';

const NAV = [
  { to: '/', label: 'Inbox', icon: '💬', roles: ['super_admin', 'admin', 'member'], end: true },
  { to: '/escalations', label: 'Escalation Center', icon: '🚨', roles: ['super_admin', 'admin', 'member'] },
  { to: '/team', label: 'Team View', icon: '👥', roles: ['admin', 'super_admin'] },
  { to: '/global', label: 'Global View', icon: '🌐', roles: ['super_admin'] },
  { to: '/analytics', label: 'Analytics', icon: '📊', roles: ['super_admin', 'admin', 'member'] },
  { to: '/settings', label: 'Settings', icon: '⚙️', roles: ['super_admin'] },
];

function NotificationBell() {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const ref = useRef(null);
  useTick(open); // refresh relative times while open

  const load = useCallback(async () => {
    try {
      const data = await api.get('/api/notifications?limit=20');
      setItems(data.items);
      setUnread(data.unreadCount);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    load();
    connectSocket();
  }, [load]);

  useSocketEvent('notification:new', (payload) => {
    setUnread((n) => n + 1);
    setItems((prev) => [payload.notification, ...prev].slice(0, 20));
  });

  useEffect(() => {
    const onClick = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  const markAllRead = async () => {
    try {
      const res = await api.post('/api/notifications/read', { all: true });
      setUnread(res.unreadCount);
      setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })));
    } catch {
      /* ignore */
    }
  };

  const openItem = async (n) => {
    if (!n.read_at) {
      try {
        const res = await api.post('/api/notifications/read', { ids: [n.id] });
        setUnread(res.unreadCount);
      } catch {
        /* ignore */
      }
    }
    setOpen(false);
    if (n.conversation_id) navigate(`/inbox/${n.conversation_id}`);
  };

  const navigate = useNavigate();

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
        title="Notifications"
      >
        🔔
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-50 w-96 max-w-[90vw] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
            <span className="text-sm font-semibold text-slate-700">Notifications</span>
            {unread > 0 && (
              <button onClick={markAllRead} className="text-xs font-medium text-emerald-600 hover:underline">
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto">
            {items.length === 0 && (
              <p className="px-4 py-8 text-center text-sm text-slate-400">You're all caught up 🎉</p>
            )}
            {items.map((n) => (
              <button
                key={n.id}
                onClick={() => openItem(n)}
                className={cx(
                  'flex w-full flex-col gap-0.5 border-b border-slate-50 px-4 py-3 text-left hover:bg-slate-50',
                  !n.read_at && 'bg-emerald-50/60'
                )}
              >
                <span className="flex items-center gap-2">
                  <Badge color={n.type === 'sla_l2' ? 'red' : n.type === 'sla_l1' ? 'amber' : 'blue'}>
                    {n.type === 'sla_l1' ? 'L1' : n.type === 'sla_l2' ? 'L2' : n.type}
                  </Badge>
                  <span className="flex-1 truncate text-sm font-medium text-slate-800">{n.title}</span>
                </span>
                {n.body && <span className="line-clamp-2 text-xs text-slate-500">{n.body}</span>}
                <span className="text-[11px] text-slate-400" title={fullTime(n.created_at)}>
                  {timeAgo(n.created_at)}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default function Layout({ children }) {
  const { user, logout } = useAuth();
  const { isSuper, isAdmin } = useRole();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileNav, setMobileNav] = useState(false);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    setMobileNav(false);
  }, [location.pathname]);

  const items = NAV.filter((n) => n.roles.includes(user?.role));

  return (
    <div className="flex h-full">
      {/* Sidebar */}
      <aside
        className={cx(
          'fixed inset-y-0 left-0 z-40 flex w-60 transform flex-col bg-slate-900 text-slate-300 transition-transform lg:static lg:translate-x-0',
          mobileNav ? 'translate-x-0' : '-translate-x-full'
        )}
      >
        <div className="flex items-center gap-2 px-4 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-600 text-lg">💬</span>
          <div>
            <p className="text-sm font-bold text-white">WhatsApp CRM</p>
            <p className="text-[11px] text-slate-400">Shared team inbox</p>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 px-2 py-2">
          {items.map((n) => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.end}
              className={({ isActive }) =>
                cx(
                  'flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                  isActive ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                )
              }
            >
              <span>{n.icon}</span>
              {n.label}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-slate-800 p-3">
          <div className="flex items-center gap-2.5">
            <Avatar name={user?.name} size="sm" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-white">{user?.name}</p>
              <p className="truncate text-[11px] capitalize text-slate-400">
                {user?.role?.replace('_', ' ')}
                {isAdmin && isSuper === false ? ' · one team' : ''}
              </p>
            </div>
            <button
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              title="Sign out"
              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              ⎋
            </button>
          </div>
        </div>
      </aside>

      {mobileNav && (
        <div className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden" onClick={() => setMobileNav(false)} />
      )}

      {/* Main */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-3 lg:px-5">
          <button
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden"
            onClick={() => setMobileNav(true)}
            aria-label="Open menu"
          >
            ☰
          </button>
          <div className="hidden text-sm text-slate-400 sm:block">
            {user?.role === 'super_admin' && 'All teams · 40 members'}
            {user?.role === 'admin' && 'Your team'}
            {user?.role === 'member' && 'Your conversations'}
          </div>
          <div className="flex-1" />
          <NotificationBell />
          <div className="relative hidden sm:block">
            <button
              onClick={() => setMenu((m) => !m)}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-100"
            >
              <Avatar name={user?.name} size="sm" />
              <span className="text-sm font-medium text-slate-700">{user?.name}</span>
            </button>
            {menu && (
              <div className="absolute right-0 top-11 z-50 w-48 rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                <div className="border-b border-slate-100 px-3 py-2">
                  <p className="truncate text-xs font-medium text-slate-700">{user?.email}</p>
                  <p className="text-[11px] capitalize text-slate-400">{user?.role?.replace('_', ' ')}</p>
                </div>
                <button
                  onClick={async () => {
                    await logout();
                    navigate('/login');
                  }}
                  className="w-full px-3 py-2 text-left text-sm text-slate-600 hover:bg-slate-50"
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </header>

        <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
      </div>
    </div>
  );
}
