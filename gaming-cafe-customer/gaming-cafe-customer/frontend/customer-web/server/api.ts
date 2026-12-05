import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ApiResponse } from '@gcs/types';

/**
 * Server-side API client used during SSR. It forwards the visitor's Host header so the API resolves
 * the same tenant the visitor is browsing. (fetch() cannot set Host, hence node:http.)
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const API_BASE = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000';

/**
 * The visitor's IP as nginx saw it (nginx overwrites X-Real-IP; this server is only reachable through nginx), so the
 * API's per-visitor limits apply to each visitor rather than to this server. Without it every page view of every
 * visitor would share one rate-limit bucket.
 */
export function visitorIp(headers: Record<string, string | string[] | undefined> | null | undefined): string | undefined {
  const real = headers?.['x-real-ip'];
  const fwd = headers?.['x-forwarded-for'];
  const v = (Array.isArray(real) ? real[0] : real) ?? (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0];
  const ip = v?.trim();
  return ip && /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : undefined;
}

/** `--mode demo` (pnpm demo / pnpm build:demo): answer from the bundled demo data, no backend needed. */
// Vite/Vike replace `import.meta.env.MODE` at build/dev time; under plain Node (the production server) it is undefined.
export const DEMO = (() => {
  try {
    return import.meta.env.MODE === 'demo';
  } catch {
    return false;
  }
})();

export function apiGet<T>(path: string, host: string, timeoutMs = 4_000, clientIp?: string): Promise<T> {
  if (DEMO) {
    return import('../src/demo/fixtures.js').then(({ demoResponse }) => {
      const r = demoResponse(path);
      if (r.body.ok) return r.body.data as T;
      throw new ApiError(r.status, r.body.error.code, r.body.error.message);
    });
  }
  const url = new URL(path, API_BASE);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise<T>((resolve, reject) => {
    const req = send(url, { method: 'GET', headers: { host, accept: 'application/json', ...(clientIp ? { 'x-forwarded-for': clientIp } : {}) }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ApiResponse<T>;
          if (body.ok) resolve(body.data);
          else reject(new ApiError(res.statusCode ?? 500, body.error.code, body.error.message));
        } catch {
          reject(new ApiError(res.statusCode ?? 502, 'BAD_GATEWAY', 'Invalid response from API'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new ApiError(504, 'GATEWAY_TIMEOUT', 'API timed out')));
    req.on('error', (err) => reject(err instanceof ApiError ? err : new ApiError(502, 'BAD_GATEWAY', 'API unreachable')));
    req.end();
  });
}
