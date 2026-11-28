import { Router } from 'express';
import { readDevOutbox } from '../messaging/providers.js';

/** DEVELOPMENT ONLY — mounted by app.ts only when NODE_ENV === 'development'. */
export const devRouter: Router = Router();
devRouter.get('/outbox', async (_req, res) => {
  res.json({ ok: true, data: await readDevOutbox() });
});
