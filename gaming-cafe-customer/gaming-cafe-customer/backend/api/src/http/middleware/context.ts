import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { runWithContext } from '../../tenancy/context.js';

const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

/** Opens the AsyncLocalStorage request context. Must be the first middleware. */
export const contextMiddleware: RequestHandler = (req, res, next) => {
  const incoming = req.headers['x-request-id'];
  const requestId = typeof incoming === 'string' && REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
  res.setHeader('x-request-id', requestId);
  runWithContext(
    { requestId, principal: { kind: 'anonymous' }, ip: req.ip, userAgent: req.headers['user-agent']?.slice(0, 255) },
    () => next(),
  );
};
