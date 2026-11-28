import type { Request, RequestHandler } from 'express';
import { AppError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { redis } from '../../lib/redis.js';
import { currentContext } from '../../tenancy/context.js';
import { platformKey, tenantKey } from '../../tenancy/keys.js';

interface RateLimitOptions {
  name: string;
  limit: number | (() => number);
  windowSeconds: number;
  /** Discriminator inside the tenant (defaults to client IP). */
  key?: (req: Request) => string;
  /** If Redis is down: 'open' lets traffic through (public reads), 'closed' rejects (OTP, login). */
  onRedisError?: 'open' | 'closed';
}

/** Fixed-window Redis limiter. Keys are tenant-scoped when a tenant is in context. */
export function rateLimit(opts: RateLimitOptions): RequestHandler {
  return async (req, res, next) => {
    const discriminator = (opts.key?.(req) ?? req.ip ?? 'unknown').replace(/[^A-Za-z0-9_.:+-]/g, '_').slice(0, 128);
    const windowId = Math.floor(Date.now() / 1000 / opts.windowSeconds).toString();
    const key = currentContext()?.tenant ? tenantKey('rl', opts.name, discriminator, windowId) : platformKey('rl', opts.name, discriminator, windowId);
    const limit = typeof opts.limit === 'function' ? opts.limit() : opts.limit;
    try {
      const [[, count]] = (await redis().multi().incr(key).expire(key, opts.windowSeconds + 1).exec()) as [[null, number]];
      res.setHeader('RateLimit-Limit', limit.toString());
      res.setHeader('RateLimit-Remaining', Math.max(0, limit - count).toString());
      if (count > limit) {
        res.setHeader('Retry-After', opts.windowSeconds.toString());
        return next(new AppError('RATE_LIMITED', 'Too many requests, please slow down'));
      }
      next();
    } catch (err) {
      logger.warn({ err, limiter: opts.name }, 'rate limiter unavailable');
      if (opts.onRedisError === 'closed') return next(new AppError('SERVICE_UNAVAILABLE', 'Please try again shortly'));
      next();
    }
  };
}
