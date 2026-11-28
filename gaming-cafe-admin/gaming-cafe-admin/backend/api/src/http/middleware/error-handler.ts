import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import type { ApiFailure } from '@gcs/types';
import { Prisma } from '../../generated/prisma/client.js';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { captureError } from '../../lib/sentry.js';
import { currentContext } from '../../tenancy/context.js';

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) {
    return new AppError('VALIDATION_FAILED', 'Request validation failed', err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    switch (err.code) {
      case 'P2002':
        return new AppError('CONFLICT', 'A record with these details already exists');
      case 'P2003':
        // Composite (tenant_id, x_id) FK failed: the referenced row does not exist in this tenant.
        return new AppError('CROSS_TENANT_REFERENCE', 'A referenced record does not exist');
      case 'P2025':
        return new AppError('NOT_FOUND', 'Record not found');
    }
  }
  // body-parser errors (they carry a `type`): client mistakes, never 500s.
  const type = typeof err === 'object' && err !== null && 'type' in err ? (err as { type?: string }).type : undefined;
  if (type === 'entity.parse.failed') return new AppError('BAD_REQUEST', 'Malformed JSON body');
  if (type === 'entity.too.large') return new AppError('PAYLOAD_TOO_LARGE', 'The request is too large');
  if (type === 'encoding.unsupported' || type === 'charset.unsupported') return new AppError('UNSUPPORTED_MEDIA_TYPE', 'Unsupported request encoding');
  if (type === 'request.aborted') return new AppError('BAD_REQUEST', 'The request was aborted');
  return new AppError('INTERNAL_ERROR', 'Something went wrong');
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND', 'Route not found'));
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const appErr = toAppError(err);
  const requestId = currentContext()?.requestId ?? (req.headers['x-request-id'] as string | undefined);
  if (appErr.status >= 500) {
    logger.error({ err, requestId, path: req.path }, 'request failed');
    captureError(err, { requestId, route: req.route?.path ? `${req.baseUrl}${req.route.path}` : req.baseUrl, tenantId: currentContext()?.tenant?.id });
    if (process.env.DEBUG_TEST_ERRORS) console.error(err);
  } else {
    logger.debug({ code: appErr.code, requestId, path: req.path }, 'request rejected');
  }
  const body: ApiFailure = {
    ok: false,
    error: {
      code: appErr.code,
      message: appErr.status >= 500 ? 'Something went wrong' : appErr.message,
      ...(requestId ? { requestId } : {}),
      ...(appErr.details !== undefined && appErr.status < 500 ? { details: appErr.details } : {}),
    },
  };
  if (res.headersSent) return;
  res.status(appErr.status).json(body);
};
