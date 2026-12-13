import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import api, { setTokens, clearTokens, getAccessToken } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [boot, setBoot] = useState({ loading: true, data: null });

  const loadBootstrap = useCallback(async () => {
    if (!getAccessToken()) {
      setBoot({ loading: false, data: null });
      return null;
    }
    try {
      const data = await api.get('/api/bootstrap');
      setUser(data.user);
      setBoot({ loading: false, data });
      return data;
    } catch (err) {
      if (err.status === 401) {
        clearTokens();
        setUser(null);
      }
      setBoot({ loading: false, data: null });
      return null;
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  const login = useCallback(
    async (email, password) => {
      const data = await api.post('/api/auth/login', { email, password });
      setTokens(data);
      setUser(data.user);
      const bootData = await loadBootstrap();
      return bootData?.user ?? data.user;
    },
    [loadBootstrap]
  );

  const logout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout', { refreshToken: localStorage.getItem('refreshToken') });
    } catch {
      /* ignore */
    }
    clearTokens();
    setUser(null);
    setBoot({ loading: false, data: null });
  }, []);

  const value = { user, boot, login, logout, refreshBoot: loadBootstrap };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Convenience: current user's role helpers. */
export function useRole() {
  const { user } = useAuth();
  return {
    role: user?.role,
    isSuper: user?.role === 'super_admin',
    isAdmin: user?.role === 'admin',
    isMember: user?.role === 'member',
  };
}
