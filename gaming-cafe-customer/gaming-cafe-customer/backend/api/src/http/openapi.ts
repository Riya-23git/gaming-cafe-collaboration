/**
 * OpenAPI 3.1 document for the core public endpoints (health, site bootstrap, stations, games), served at
 * GET /api/docs/openapi.json. The complete endpoint list is docs/api-routes.md (generated from the router) and the
 * behaviour of every endpoint is described in docs/api.md.
 */
const envelope = (data: object) => ({
  type: 'object',
  required: ['ok', 'data'],
  properties: { ok: { const: true }, data, meta: { $ref: '#/components/schemas/Meta' } },
});

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Gaming Cafe SaaS API',
    version: '0.1.0',
    description:
      'Multi-tenant API. The tenant is resolved exclusively from the Host header ({slug}.PLATFORM_DOMAIN or a verified custom domain). ' +
      'tenant_id is never accepted from clients.',
  },
  servers: [{ url: '/api' }],
  components: {
    schemas: {
      Meta: { type: 'object', properties: { requestId: { type: 'string' }, page: { type: 'integer' }, total: { type: 'integer' } } },
      Error: {
        type: 'object',
        required: ['ok', 'error'],
        properties: {
          ok: { const: false },
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' }, details: {} },
          },
        },
      },
      Station: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          branchId: { type: 'string' },
          name: { type: 'string' },
          consoleType: { enum: ['PS4', 'PS5', 'PS5_PRO', 'PC', 'VR', 'RACING_SIM'] },
          basePricePerHour: { type: 'string', example: '150.00' },
          maxPlayers: { type: 'integer' },
          status: { enum: ['ACTIVE', 'MAINTENANCE', 'OFFLINE'] },
        },
      },
    },
    responses: {
      TenantNotFound: { description: 'Unknown host or tenant not active', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      Suspended: { description: 'Tenant suspended', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
    },
  },
  paths: {
    '/health/live': { get: { tags: ['health'], summary: 'Liveness probe', responses: { '200': { description: 'Process is up' } } } },
    '/health/ready': {
      get: { tags: ['health'], summary: 'Readiness probe (DB + Redis)', responses: { '200': { description: 'Ready' }, '503': { description: 'Degraded' } } },
    },
    '/v1/public/bootstrap': {
      get: {
        tags: ['public'],
        summary: 'Tenant site bootstrap: tenant info, branding, branches and published content',
        parameters: [{ name: 'locale', in: 'query', schema: { enum: ['en', 'ta'] } }],
        responses: {
          '200': { description: 'OK', content: { 'application/json': { schema: envelope({ type: 'object' }) } } },
          '403': { $ref: '#/components/responses/Suspended' },
          '404': { $ref: '#/components/responses/TenantNotFound' },
        },
      },
    },
    '/v1/public/stations': {
      get: {
        tags: ['public'],
        summary: 'Active stations for the tenant',
        parameters: [
          { name: 'branchId', in: 'query', schema: { type: 'string' } },
          { name: 'consoleType', in: 'query', schema: { $ref: '#/components/schemas/Station/properties/consoleType' } },
        ],
        responses: {
          '200': { description: 'OK', content: { 'application/json': { schema: envelope({ type: 'array', items: { $ref: '#/components/schemas/Station' } }) } } },
          '404': { $ref: '#/components/responses/TenantNotFound' },
        },
      },
    },
    '/v1/public/games': {
      get: {
        tags: ['public'],
        summary: 'Game library with search and filters',
        parameters: [
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'genre', in: 'query', schema: { type: 'string' } },
          { name: 'featured', in: 'query', schema: { enum: ['true', 'false'] } },
        ],
        responses: { '200': { description: 'OK' }, '404': { $ref: '#/components/responses/TenantNotFound' } },
      },
    },
  },
} as const;
