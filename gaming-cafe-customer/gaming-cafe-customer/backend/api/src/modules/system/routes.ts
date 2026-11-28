import { Router } from 'express';
import { z } from 'zod';
import { sendOk } from '../../http/response.js';
import { platformAudit } from '../audit/audit.js';
import { requirePlatformAdmin } from '../platform/auth.js';
import { QUEUES, retryFailedJobs, systemStatus } from './monitoring.js';

/** Super Admin → System status: services, worker heartbeat, queues and failures, integrity audit, process. */
export const platformSystemRouter: Router = Router();

platformSystemRouter.get('/system', requirePlatformAdmin('tenants:read'), async (_req, res) => {
  sendOk(res, await systemStatus());
});

platformSystemRouter.post('/system/queues/:name/retry', requirePlatformAdmin('tenants:write'), async (req, res) => {
  const name = z.enum(QUEUES).parse((req.params as { name?: string }).name);
  const retried = await retryFailedJobs(name);
  await platformAudit({ action: 'system.jobs_retried', targetType: 'queue', targetId: name, metadata: { retried } });
  sendOk(res, { retried });
});
