import { Router } from 'express';
import { z } from 'zod';
import { CONSOLE_TYPES } from '@gcs/types';
import { cuidId, locale } from '@gcs/validation';
import { env } from '../../config/env.js';
import { rateLimit } from '../../http/middleware/rate-limit.js';
import { sendOk } from '../../http/response.js';
import { requireTenantHost } from '../../http/middleware/tenant.js';
import { publicContentRouter } from './content-routes.js';
import { seoRouter } from './seo-routes.js';
import { AppError } from '../../lib/errors.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { renderInvoicePdf } from '../ops/invoices.js';
import { getSiteBootstrap, listPublicGames, listPublicStations } from './service.js';

export const publicRouter: Router = Router();

publicRouter.use(requireTenantHost);
publicRouter.use(rateLimit({ name: 'public', limit: () => env().PUBLIC_RATE_LIMIT_PER_MINUTE, windowSeconds: 60, onRedisError: 'open' }));

const bootstrapQuery = z.object({ locale: locale.optional() });

publicRouter.get('/bootstrap', async (req, res) => {
  const q = bootstrapQuery.parse(req.query);
  res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
  sendOk(res, await getSiteBootstrap(q.locale ?? 'en'));
});

const stationsQuery = z.object({ branchId: cuidId.optional(), consoleType: z.enum(CONSOLE_TYPES).optional() });

publicRouter.get('/stations', async (req, res) => {
  const q = stationsQuery.parse(req.query);
  const stations = await listPublicStations({
    ...(q.branchId ? { branchId: q.branchId } : {}),
    ...(q.consoleType ? { consoleType: q.consoleType } : {}),
  });
  sendOk(
    res,
    stations.map((s) => ({ ...s, screenSizeInches: s.screenSizeInches?.toFixed(1) ?? null, basePricePerHour: s.basePricePerHour.toFixed(2) })),
  );
});

const gamesQuery = z.object({
  console: z.enum(CONSOLE_TYPES).optional(),
  q: z.string().trim().max(80).optional(),
  genre: z.enum(['ACTION', 'ADVENTURE', 'RACING', 'SPORTS', 'FIGHTING', 'MULTIPLAYER', 'SIMULATION', 'SHOOTING', 'OTHER']).optional(),
  featured: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

publicRouter.get('/games', async (req, res) => {
  const q = gamesQuery.parse(req.query);
  sendOk(
    res,
    await listPublicGames({
      ...(q.q ? { q: q.q } : {}),
      ...(q.genre ? { genre: q.genre } : {}),
      ...(q.featured !== undefined ? { featured: q.featured } : {}),
      ...(q.console ? { console: q.console } : {}),
    }),
  );
});

/**
 * Customer invoice link (sent on WhatsApp). The random access token is the only key; the tenant still comes from
 * the Host, so a token from one cafe never opens on another cafe's site.
 */
publicRouter.get('/invoices/:token.pdf', async (req, res) => {
  const token = z.string().regex(/^[A-Za-z0-9_-]{20,64}$/).safeParse(req.params.token);
  const inv = token.success ? await tenantDb().taxInvoice.findFirst({ where: { accessToken: token.data }, select: { id: true, invoiceNumber: true } }) : null;
  if (!inv) throw new AppError('NOT_FOUND', 'Invoice not found');
  const pdf = await renderInvoicePdf(inv.id, req.query.format === 'receipt' ? 'receipt' : 'a4');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${inv.invoiceNumber}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.send(pdf);
});

publicRouter.use(publicContentRouter);
publicRouter.use('/seo', seoRouter);
