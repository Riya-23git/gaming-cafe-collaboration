import { Router } from 'express';
import { PERMISSIONS } from '@gcs/shared';
import { sendOk } from '../../http/response.js';
import { requireTenantHost } from '../../http/middleware/tenant.js';
import { requireStaff } from '../auth/middleware.js';
import { catalogueRouter } from './catalogue.js';
import { contentRouter } from './content.js';
import { customersRouter } from './customers.js';
import { dashboardRouter } from './dashboard.js';
import { inventoryRouter } from './inventory.js';
import { adminSettingsRouter } from './settings.js';
import { siteContentRouter } from './site-content.js';
import { staffRouter } from './staff.js';
import { uploadsRouter } from './uploads.js';
import { adminBookingsRouter } from './bookings.js';
import { attendanceRouter } from './attendance.js';
import { collectionsRouter } from './collections.js';
import { officeRouter } from './office.js';
import { opsRouter } from '../ops/index.js';
import { growthAdminRouter } from '../growth/admin-routes.js';
import { marketingRouter } from '../growth/marketing-routes.js';
import { billingRouter } from '../platform/billing.js';
import { domainsRouter } from '../platform/domains.js';

/** All Cafe Admin resource APIs (/api/v1/admin/*). Tenant host + authenticated staff required. */
export const adminResourcesRouter: Router = Router();
adminResourcesRouter.use(requireTenantHost, requireStaff);
adminResourcesRouter.get('/permissions', (_req, res) => sendOk(res, PERMISSIONS));
adminResourcesRouter.use(adminSettingsRouter, dashboardRouter, catalogueRouter, inventoryRouter, staffRouter, customersRouter, contentRouter, siteContentRouter, uploadsRouter, officeRouter, attendanceRouter, collectionsRouter, adminBookingsRouter, opsRouter, growthAdminRouter, marketingRouter, billingRouter, domainsRouter);
