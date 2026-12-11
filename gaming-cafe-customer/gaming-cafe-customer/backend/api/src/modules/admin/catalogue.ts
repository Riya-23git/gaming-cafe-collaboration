import { Router } from 'express';
import { quoteSession, zonedTimeToUtc, addDaysIso, type PricingRuleInput } from '@gcs/shared';
import { loadPriceList } from '../booking/price-list.js';
import {
  branchSchema,
  gameSchema,
  holidaySchema,
  maintenanceStartSchema,
  menuCategorySchema,
  menuItemSchema,
  pricePreviewSchema,
  pricingRuleSchema,
  stationGamesSchema,
  stationSchema,
  type GameInput,
  type MenuItemInput,
  type PricingRuleFormInput,
  type StationInput,
} from '@gcs/validation';
import { AppError } from '../../lib/errors.js';
import { sendOk } from '../../http/response.js';
import { requireContext, requireTenant, requireTenantId } from '../../tenancy/context.js';
import { assertOwned } from '../../tenancy/ownership.js';
import { assertWithinLimit } from '../../tenancy/plan.js';
import { tenantDb } from '../../tenancy/tenant-db.js';
import { audit } from '../audit/audit.js';
import { requirePermission } from '../auth/middleware.js';
import { crudRouter, idParam, plain } from './crud.js';

export const catalogueRouter: Router = Router();

const dateOnly = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const staffId = () => {
  const p = requireContext().principal;
  return p.kind === 'staff' ? p.staffId : null;
};

// ---------------- Branches ----------------
catalogueRouter.use(
  crudRouter({
    path: '/branches',
    delegate: 'branch',
    entity: 'branch',
    view: 'dashboard:view',
    manage: 'settings:manage',
    schema: branchSchema,
    searchFields: ['name', 'city'],
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    decimals: { latitude: 6, longitude: 6 },
    archive: true,
    beforeCreate: async () => assertWithinLimit('maxBranches', await tenantDb().branch.count({ where: { isActive: true } })),
  }),
);

// ---------------- Stations ----------------
catalogueRouter.use(
  crudRouter<StationInput>({
    path: '/stations',
    delegate: 'station',
    entity: 'station',
    view: 'floor:view',
    manage: 'station:manage',
    schema: stationSchema,
    searchFields: ['name', 'code'],
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    decimals: { screenSizeInches: 1 },
    include: { branch: { select: { id: true, name: true } }, stationGames: { select: { gameId: true } } },
    extraWhere: (req) => (typeof req.query.branchId === 'string' && req.query.branchId ? { branchId: req.query.branchId } : {}),
    archive: true,
    beforeCreate: async () => assertWithinLimit('maxStations', await tenantDb().station.count({ where: { isActive: true } })),
    beforeWrite: async (input) => assertOwned(tenantDb(), 'branch', [input.branchId]),
    toData: (i) => ({ ...i, screenSizeInches: i.screenSizeInches ?? null, videoUrl: i.videoUrl ?? null, description: i.description ?? null }),
  }),
);

catalogueRouter.post('/stations/:id/maintenance', requirePermission('station:manage'), async (req, res) => {
  const id = idParam(req);
  const body = maintenanceStartSchema.parse(req.body);
  const db = tenantDb();
  const station = await db.station.findFirst({ where: { id } });
  if (!station) throw new AppError('NOT_FOUND', 'Station not found');
  if (station.status === 'MAINTENANCE') throw new AppError('CONFLICT', 'Station is already under maintenance');
  const entry = await db.$transaction(async (tx) => {
    await tx.station.update({ where: { id }, data: { status: 'MAINTENANCE' } });
    return tx.stationMaintenance.create({
      data: { tenantId: requireTenantId(), stationId: id, reason: body.reason, notes: body.notes ?? null, startsAt: new Date(), endsAt: body.endsAt ? new Date(body.endsAt) : null, createdById: staffId() },
    });
  });
  await audit({ action: 'station.maintenance_started', entityType: 'station', entityId: id, after: { reason: body.reason } });
  sendOk(res, plain(entry), undefined, 201);
});

catalogueRouter.post('/stations/:id/maintenance/resolve', requirePermission('station:manage'), async (req, res) => {
  const id = idParam(req);
  const db = tenantDb();
  const open = await db.stationMaintenance.findFirst({ where: { stationId: id, resolvedAt: null }, orderBy: { startsAt: 'desc' } });
  if (!open) throw new AppError('CONFLICT', 'No open maintenance for this station');
  await db.$transaction(async (tx) => {
    await tx.stationMaintenance.update({ where: { id: open.id }, data: { resolvedAt: new Date(), endsAt: open.endsAt ?? new Date() } });
    await tx.station.update({ where: { id }, data: { status: 'ACTIVE' } });
  });
  await audit({ action: 'station.maintenance_resolved', entityType: 'station', entityId: id });
  sendOk(res, { resolved: true });
});

catalogueRouter.get('/stations/:id/maintenance', requirePermission('floor:view'), async (req, res) => {
  const id = idParam(req);
  if (!(await tenantDb().station.findFirst({ where: { id }, select: { id: true } }))) throw new AppError('NOT_FOUND', 'Station not found');
  const rows = await tenantDb().stationMaintenance.findMany({ where: { stationId: id }, orderBy: { startsAt: 'desc' }, take: 100 });
  sendOk(res, plain(rows));
});

catalogueRouter.put('/stations/:id/games', requirePermission('game:manage'), async (req, res) => {
  const id = idParam(req);
  const { gameIds } = stationGamesSchema.parse(req.body);
  const db = tenantDb();
  await assertOwned(db, 'station', [id]);
  await assertOwned(db, 'game', gameIds);
  const tenantId = requireTenantId();
  await db.$transaction(async (tx) => {
    await tx.stationGame.deleteMany({ where: { stationId: id } });
    if (gameIds.length) await tx.stationGame.createMany({ data: [...new Set(gameIds)].map((gameId) => ({ tenantId, stationId: id, gameId })) });
  });
  await audit({ action: 'station.games_updated', entityType: 'station', entityId: id, after: { gameIds } });
  sendOk(res, { stationId: id, gameIds });
});

// ---------------- Games ----------------
catalogueRouter.use(
  crudRouter<GameInput>({
    path: '/games',
    delegate: 'game',
    entity: 'game',
    view: 'dashboard:view',
    manage: 'game:manage',
    schema: gameSchema,
    searchFields: ['title'],
    orderBy: [{ isFeatured: 'desc' }, { sortOrder: 'asc' }, { title: 'asc' }],
    include: { stationGames: { select: { stationId: true } } },
    archive: true,
    beforeWrite: async (i) => assertOwned(tenantDb(), 'station', i.stationIds ?? []),
    toData: ({ stationIds: _s, ...rest }) => ({ ...rest, coverImageUrl: rest.coverImageUrl ?? null, videoUrl: rest.videoUrl ?? null }),
    afterWrite: async (row, input) => {
      if (!input.stationIds) return;
      const tenantId = requireTenantId();
      await tenantDb().$transaction(async (tx) => {
        await tx.stationGame.deleteMany({ where: { gameId: row.id } });
        if (input.stationIds!.length) await tx.stationGame.createMany({ data: [...new Set(input.stationIds)].map((stationId) => ({ tenantId, stationId, gameId: row.id })) });
      });
    },
  }),
);

// ---------------- Pricing rules & holidays ----------------
catalogueRouter.use(
  crudRouter<PricingRuleFormInput>({
    path: '/pricing-rules',
    delegate: 'pricingRule',
    entity: 'pricing_rule',
    view: 'dashboard:view',
    manage: 'pricing:manage',
    schema: pricingRuleSchema,
    searchFields: ['name'],
    orderBy: [{ priority: 'desc' }, { name: 'asc' }],
    include: { branch: { select: { name: true } }, station: { select: { name: true } } },
    beforeWrite: async (i) => {
      await assertOwned(tenantDb(), 'branch', [i.branchId]);
      await assertOwned(tenantDb(), 'station', [i.stationId]);
    },
    toData: (i) => ({
      ...i,
      branchId: i.branchId ?? null,
      stationId: i.stationId ?? null,
      consoleType: i.consoleType ?? null,
      minPlayers: i.minPlayers ?? null,
      maxPlayers: i.maxPlayers ?? null,
      extraPlayerPerHour: i.extraPlayerPerHour ?? null,
      validFrom: i.validFrom ? new Date(i.validFrom) : null,
      validTo: i.validTo ? new Date(i.validTo) : null,
    }),
  }),
);

catalogueRouter.use(
  crudRouter({
    path: '/holidays',
    delegate: 'holiday',
    entity: 'holiday',
    view: 'dashboard:view',
    manage: 'pricing:manage',
    schema: holidaySchema,
    searchFields: ['name'],
    orderBy: [{ date: 'asc' }],
    include: { branch: { select: { name: true } } },
    beforeWrite: async (i) => assertOwned(tenantDb(), 'branch', [i.branchId]),
    toData: (i) => ({ name: i.name, date: dateOnly(i.date), branchId: i.branchId ?? null }),
  }),
);

/** Live quote from the pricing engine — what a customer would pay. */
catalogueRouter.post('/pricing/preview', requirePermission('dashboard:view'), async (req, res) => {
  const body = pricePreviewSchema.parse(req.body);
  const tz = requireTenant().timezone;
  const db = tenantDb();
  const station = await db.station.findFirst({ where: { id: body.stationId } });
  if (!station) throw new AppError('NOT_FOUND', 'Station not found');
  const [rules, holidays, priceList] = await Promise.all([
    db.pricingRule.findMany({ where: { isActive: true } }),
    db.holiday.findMany({ where: { date: { gte: dateOnly(addDaysIso(body.date, -1)), lte: dateOnly(addDaysIso(body.date, 2)) } } }),
    loadPriceList(db),
  ]);
  const quote = quoteSession({
    priceList,
    station: { id: station.id, branchId: station.branchId, consoleType: station.consoleType, basePricePerHour: station.basePricePerHour.toFixed(2) },
    rules: rules.map(
      (r): PricingRuleInput => ({
        ...r,
        pricePerHour: r.pricePerHour.toFixed(2),
        extraPlayerPerHour: r.extraPlayerPerHour?.toFixed(2) ?? null,
      }),
    ),
    holidays: holidays.map((h) => ({ date: h.date.toISOString().slice(0, 10), branchId: h.branchId })),
    startAt: zonedTimeToUtc(body.date, body.startMinute, tz),
    durationMinutes: body.durationMinutes,
    players: body.players,
    timeZone: tz,
  });
  sendOk(res, { ...quote, segments: quote.segments.map((s) => ({ ...s, from: s.from.toISOString(), to: s.to.toISOString() })) });
});

// ---------------- Menu ----------------
catalogueRouter.use(
  crudRouter({
    path: '/menu/categories',
    delegate: 'menuCategory',
    entity: 'menu_category',
    view: 'dashboard:view',
    manage: 'menu:manage',
    schema: menuCategorySchema,
    searchFields: ['name'],
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    archive: true,
  }),
);

catalogueRouter.use(
  crudRouter<MenuItemInput>({
    path: '/menu/items',
    delegate: 'menuItem',
    entity: 'menu_item',
    view: 'dashboard:view',
    manage: 'menu:manage',
    schema: menuItemSchema,
    searchFields: ['name'],
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { category: { select: { id: true, name: true } } },
    extraWhere: (req) => (typeof req.query.categoryId === 'string' && req.query.categoryId ? { categoryId: req.query.categoryId } : {}),
    archive: true,
    beforeWrite: async (i) => assertOwned(tenantDb(), 'menuCategory', [i.categoryId]),
    // Stock is never set here: it only changes through the inventory ledger.
    toData: (i) => ({ ...i, imageUrl: i.imageUrl ?? null, costPrice: i.costPrice ?? null, taxRatePercent: i.taxRatePercent.toFixed(2) }),
  }),
);
