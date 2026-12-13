import { Server } from 'socket.io';
import Redis from 'ioredis';
import jwt from 'jsonwebtoken';
import config from '../config.js';
import logger from '../utils/logger.js';
import { one } from '../db.js';

const CHANNEL = 'crm:events';

let io = null;
let pub = null;
let sub = null;

/**
 * API process: Socket.IO server + redis subscriber (and publisher).
 * Worker process: publisher only (initPublisher) — worker events travel over
 * Redis channel `crm:events` and are re-emitted by the API's subscriber.
 * Memory queue driver (no Redis): direct in-process emit.
 */
export function initSockets(httpServer) {
  io = new Server(httpServer, {
    cors: { origin: true, credentials: false }, // JWT handshake auth, no cookies
    pingTimeout: 25_000,
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;
      if (!token) return next(new Error('unauthorized'));
      const payload = jwt.verify(token, config.jwt.secret);
      if (payload.typ !== 'access') return next(new Error('unauthorized'));
      const user = await one(`SELECT id, name, role, team_id, is_active FROM users WHERE id = $1`, [payload.sub]);
      if (!user || !user.is_active) return next(new Error('unauthorized'));
      socket.data.user = {
        id: user.id,
        name: user.name,
        role: user.role,
        teamId: user.team_id,
      };
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    if (user.teamId) socket.join(`team:${user.teamId}`);
    if (user.role === 'super_admin') socket.join('superadmins');
    socket.join('staff');

    // Typing presence inside a conversation (staff-to-staff only).
    socket.on('typing', ({ conversationId, isTyping }) => {
      if (!conversationId) return;
      socket.to(`conv:${conversationId}`).emit('typing', {
        conversationId,
        userId: user.id,
        name: user.name,
        isTyping: !!isTyping,
      });
    });

    // Join a conversation room (visibility re-checked server-side).
    socket.on('conversation:join', async (conversationId, ack) => {
      try {
        const conv = await one(`SELECT id, team_id, assigned_to, status FROM conversations WHERE id = $1`, [
          conversationId,
        ]);
        if (!conv) return ack?.({ ok: false });
        const visible =
          user.role === 'super_admin' ||
          (user.role === 'admin' && conv.team_id === user.teamId) ||
          (user.role === 'member' && (conv.assigned_to === user.id || conv.status === 'unassigned'));
        if (!visible) return ack?.({ ok: false });
        socket.join(`conv:${conversationId}`);
        ack?.({ ok: true });
      } catch {
        ack?.({ ok: false });
      }
    });

    socket.on('conversation:leave', (conversationId) => {
      if (conversationId) socket.leave(`conv:${conversationId}`);
    });
  });

  if (config.redisUrl) {
    sub = new Redis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    pub = new Redis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    sub.subscribe(CHANNEL).catch((err) => logger.error({ err: err.message }, 'socket redis subscribe failed'));
    sub.on('message', (_channel, raw) => {
      try {
        const { room, event, data } = JSON.parse(raw);
        if (io && room) io.to(room).emit(event, data);
      } catch (err) {
        logger.warn({ err: err.message }, 'bad crm:events payload');
      }
    });
    sub.on('error', (err) => logger.warn({ err: err.message }, 'socket redis sub error'));
    pub.on('error', (err) => logger.warn({ err: err.message }, 'socket redis pub error'));
  }

  return io;
}

/** Worker process: only the publisher is needed. */
export function initPublisher() {
  if (pub || !config.redisUrl) return;
  pub = new Redis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: true });
  pub.on('error', (err) => logger.warn({ err: err.message }, 'socket redis pub error'));
}

/**
 * Fan out an event: via Redis when available (cross-process), otherwise
 * directly to connected sockets (memory driver, single process).
 */
export function publishEvent(room, event, data) {
  if (pub) {
    pub
      .publish(CHANNEL, JSON.stringify({ room, event, data }))
      .catch((err) => logger.warn({ err: err.message }, 'publishEvent failed'));
    // In the API process also emit locally so the publisher's own sockets get
    // it even if the subscriber connection is still connecting.
    if (io && !sub) io.to(room).emit(event, data);
    return;
  }
  if (io) io.to(room).emit(event, data);
}

export function emitToUser(userId, event, data) {
  if (userId) publishEvent(`user:${userId}`, event, data);
}

export function emitToTeam(teamId, event, data) {
  if (teamId) publishEvent(`team:${teamId}`, event, data);
}

export function emitToSuperAdmins(event, data) {
  publishEvent('superadmins', event, data);
}

/** Broadcast a conversation-scoped event to everyone allowed to watch it. */
export function emitConversationEvent(conv, event, data) {
  publishEvent(`conv:${conv.id}`, event, data);
  if (conv.assigned_to) emitToUser(conv.assigned_to, event, data);
  emitToTeam(conv.team_id, event, data);
  emitToSuperAdmins(event, data);
}

export function getIO() {
  return io;
}

export async function closeSockets() {
  try {
    if (sub) await sub.quit();
    if (pub) await pub.quit();
    if (io) await io.close();
  } catch {
    /* ignore */
  }
  io = pub = sub = null;
}
