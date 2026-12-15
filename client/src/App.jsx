import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth, useRole } from './auth.jsx';
import Layout from './layout.jsx';
import Login from './pages/Login.jsx';
import Inbox from './pages/Inbox.jsx';
import Escalations from './pages/Escalations.jsx';
import Team from './pages/Team.jsx';
import Global from './pages/Global.jsx';
import Analytics from './pages/Analytics.jsx';
import Settings from './pages/Settings.jsx';
import { Spinner } from './ui.jsx';

function Splash() {
  return (
    <div className="flex h-full items-center justify-center gap-3 text-slate-500">
      <Spinner /> Loading…
    </div>
  );
}

function RequireRole({ roles, children }) {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  if (!roles.includes(user.role)) return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  const { user, boot } = useAuth();
  const { isMember } = useRole();

  if (boot.loading) return <Splash />;

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Inbox />} />
        <Route path="/inbox/:id?" element={<Inbox />} />
        <Route
          path="/escalations"
          element={
            <RequireRole roles={['super_admin', 'admin', 'member']}>
              <Escalations />
            </RequireRole>
          }
        />
        <Route
          path="/team"
          element={
            <RequireRole roles={['super_admin', 'admin']}>
              <Team />
            </RequireRole>
          }
        />
        <Route
          path="/global"
          element={
            <RequireRole roles={['super_admin']}>
              <Global />
            </RequireRole>
          }
        />
        <Route
          path="/analytics"
          element={
            <RequireRole roles={['super_admin', 'admin', 'member']}>
              <Analytics />
            </RequireRole>
          }
        />
        <Route
          path="/settings"
          element={
            <RequireRole roles={['super_admin']}>
              <Settings />
            </RequireRole>
          }
        />
        <Route path="*" element={<Navigate to={isMember ? '/' : '/'} replace />} />
      </Routes>
    </Layout>
  );
}
