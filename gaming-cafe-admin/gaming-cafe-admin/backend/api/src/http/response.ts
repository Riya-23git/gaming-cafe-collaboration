import type { Response } from 'express';
import type { ApiMeta, ApiSuccess } from '@gcs/types';
import { currentContext } from '../tenancy/context.js';

export function sendOk<T>(res: Response, data: T, meta?: ApiMeta, status = 200): void {
  const body: ApiSuccess<T> = { ok: true, data, meta: { requestId: currentContext()?.requestId, ...meta } };
  res.status(status).json(body);
}
