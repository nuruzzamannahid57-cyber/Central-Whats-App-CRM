import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, getAccessToken } from './api.js';

let socket = null;
const listeners = new Map(); // event -> Set<handler>

const EVENTS = [
  'message:new',
  'message:status',
  'conversation:updated',
  'notification:new',
  'sla:updated',
  'escalation:new',
  'typing',
];

// ---- polling fallback (serverless deploys have no Socket.IO) ---------------
// While the socket is not connected we poll /api/events/delta and replay the
// returned events through the same listener bus, so UI code is identical.
let pollTimer = null;
let lastPollTs = null;

function dispatch(event, data) {
  for (const fn of listeners.get(event) ?? []) {
    try {
      fn(data);
    } catch (err) {
      console.error('socket handler error', err);
    }
  }
}

async function pollTick() {
  if (socket?.connected || !getAccessToken()) return;
  try {
    const suffix = lastPollTs ? `?since=${encodeURIComponent(lastPollTs)}` : '';
    const data = await api.get(`/api/events/delta${suffix}`);
    if (!data?.ts) return;
    lastPollTs = data.ts; // only advance on success
    for (const e of data.events ?? []) dispatch(e.event, e.data);
  } catch {
    /* network blip / 401 — retry next tick */
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(pollTick, 4000);
  pollTick(); // immediate first beat
}

function ensureSocket() {
  if (socket) return socket;
  socket = io('/', {
    auth: { token: getAccessToken() },
    autoConnect: false,
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 8000,
  });

  // Bridge socket events to plain JS listeners (stable across React renders).
  for (const ev of EVENTS) {
    socket.on(ev, (data) => dispatch(ev, data));
  }
  socket.on('connect', () => {
    socket.auth = { token: getAccessToken() };
  });
  return socket;
}

export function connectSocket() {
  const s = ensureSocket();
  s.auth = { token: getAccessToken() };
  if (!s.connected) s.connect();
  startPolling(); // no-op once the socket is up (pollTick skips while connected)
  return s;
}

export function disconnectSocket() {
  if (socket) socket.disconnect();
}

export function emitSocket(event, payload, ack) {
  ensureSocket().emit(event, payload, ack);
}

/** Subscribe to a socket event for the lifetime of the component. */
export function useSocketEvent(event, handler) {
  const ref = useRef(handler);
  ref.current = handler;

  useEffect(() => {
    const fn = (data) => ref.current(data);
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => {
      listeners.get(event)?.delete(fn);
    };
  }, [event]);
}

/** true while the socket is connected (re-renders on changes). */
export function useSocketConnected() {
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const s = connectSocket();
    const on = () => setConnected(true);
    const off = () => setConnected(false);
    s.on('connect', on);
    s.on('disconnect', off);
    setConnected(s.connected);
    return () => {
      s.off('connect', on);
      s.off('disconnect', off);
    };
  }, []);
  return connected;
}
