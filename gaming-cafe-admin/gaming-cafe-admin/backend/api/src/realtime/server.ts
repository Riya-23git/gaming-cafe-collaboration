import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { Permission } from '@gcs/shared';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { runAsTenant } from '../tenancy/context.js';
import { resolveHost } from '../tenancy/resolver.js';
import { tenantDb } from '../tenancy/tenant-db.js';
import { principalFromToken } from '../modules/auth/middleware.js';
import { rooms, route, subscribe, type RtEnvelope } from './bus.js';

/**
 * Socket.IO endpoint for live operations (floor map, kitchen, bookings, payments, dashboard) and for
 * customers' own booking/session updates.
 *
 * Handshake: the tenant comes from the Host header (same resolver as HTTP); the access token from
 * `auth.token` with `auth.kind` = staff | customer; no token = public availability only. The server
 * joins the rooms — clients cannot join or leave rooms (no such handler exists).
 */
export const REALTIME_PATH = '/api/v1/realtime';
const STAFF_PERMISSIONS: Permission[] = ['floor:view', 'order:manage', 'booking:view', 'dashboard:view', 'pos:operate'];
const REVALIDATE_MS = 120_000;

interface SocketData {
  tenantId: string;
  kind: 'staff' | 'customer' | 'public';
  sessionId?: string;
}

export function attachRealtime(server: HttpServer): { io: Server; close: () => Promise<void> } {
  const io = new Server<Record<string, never>, Record<string, (payload: unknown) => void>, Record<string, never>, SocketData>(server, {
    path: REALTIME_PATH,
    serveClient: false,
    transports: ['websocket', 'polling'],
    pingInterval: 20_000,
    pingTimeout: 20_000,
    maxHttpBufferSize: 10_000, // clients send nothing meaningful
  });

  io.use(async (socket, next) => {
    try {
      const resolution = await resolveHost(socket.handshake.headers.host);
      if (resolution.kind !== 'tenant') throw new AppError('TENANT_NOT_FOUND', 'Unknown host');
      const tenant = resolution.tenant;
      const auth = (socket.handshake.auth ?? {}) as { token?: unknown; kind?: unknown };
      const kind = auth.kind === 'customer' ? 'customer' : auth.kind === 'staff' ? 'staff' : 'public';
      if (kind === 'public' || typeof auth.token !== 'string') {
        socket.data = { tenantId: tenant.id, kind: 'public' };
        await socket.join(rooms.public(tenant.id));
        return next();
      }
      const token = auth.token;
      const joined = await runAsTenant(tenant, async () => {
        const p = await principalFromToken(token, kind);
        if (p.kind === 'customer') return { sessionId: p.sessionId, list: [rooms.user(tenant.id, p.userId), rooms.public(tenant.id)] };
        if (p.kind !== 'staff' || !STAFF_PERMISSIONS.some((x) => (p.permissions as readonly string[]).includes(x))) throw new AppError('FORBIDDEN', 'No live access');
        const staff = await tenantDb().staff.findFirstOrThrow({ where: { id: p.staffId }, select: { allBranches: true, staffBranches: { select: { branchId: true } } } });
        const branchIds = staff.allBranches ? (await tenantDb().branch.findMany({ select: { id: true } })).map((b) => b.id) : staff.staffBranches.map((b) => b.branchId);
        return { sessionId: p.sessionId, list: [rooms.staff(tenant.id), ...branchIds.map((b) => rooms.branch(tenant.id, b))] };
      }, `rt-${socket.id}`);
      socket.data = { tenantId: tenant.id, kind, sessionId: joined.sessionId };
      await socket.join(joined.list);
      keepValidated(socket, tenant.id);
      next();
    } catch (err) {
      const code = err instanceof AppError ? err.code : 'UNAUTHENTICATED';
      const e = new Error(code) as Error & { data?: unknown };
      e.data = { code };
      next(e);
    }
  });

  io.on('connection', (socket) => {
    socket.emit('hello', { serverTime: new Date().toISOString(), kind: socket.data.kind });
  });

  const unsubscribe = subscribe((env: RtEnvelope) => {
    for (const r of route(env)) io.to(r.room).emit(r.event, r.payload);
  });

  return {
    io,
    close: async () => {
      await unsubscribe();
      await new Promise<void>((resolve) => void io.close(() => resolve()));
    },
  };
}

/** Disconnects the socket as soon as its session is revoked or expires (checked every 2 minutes). */
function keepValidated(socket: Socket, tenantId: string) {
  const timer = setInterval(() => {
    void (async () => {
      try {
        const resolution = await resolveHost(socket.handshake.headers.host);
        if (resolution.kind !== 'tenant' || resolution.tenant.id !== tenantId) throw new Error('tenant changed');
        const live = await runAsTenant(resolution.tenant, () =>
          tenantDb().userSession.findFirst({ where: { id: socket.data.sessionId, revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } }),
        );
        if (!live) throw new Error('session ended');
      } catch (err) {
        logger.info({ socket: socket.id, reason: (err as Error).message }, 'closing real-time connection');
        socket.emit('session-ended', {});
        socket.disconnect(true);
      }
    })();
  }, REVALIDATE_MS);
  timer.unref();
  socket.on('disconnect', () => clearInterval(timer));
}
