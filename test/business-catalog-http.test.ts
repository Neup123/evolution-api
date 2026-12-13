import 'express-async-errors';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express, { Router } from 'express';
import { validate } from 'jsonschema';

import { getCatalogDto, getCollectionsDto } from '../src/api/dto/business.dto';
import { HttpStatus } from '../src/api/routes/http-status';
import { BadRequestException, ForbiddenException, InternalServerErrorException, NotFoundException, UnauthorizedException } from '../src/exceptions';
import { coerceFormValue } from '../src/utils/coerceFormBody';
import { instanceCollectionOperation } from '../src/utils/instance-route-context';
import { catalogSchema, collectionsSchema } from '../src/validate/business.schema';
import { fixture } from './helpers/business-catalog-fixture';
import { fixtureModule } from './helpers/production-method-fixture';

test('actual business HTTP route, validator, controller and instance guards preserve scoped catalog reads', { timeout: 10000 }, async (t) => {
  const a = fixture([{ products: [{ id: 'a-product' }], nextPageCursor: 'opaque' }, { products: [] }], { collections: [] });
  const b = fixture([{ products: [{ id: 'b-product' }] }]);
  const waMonitor = { waInstances: { a: a.service, b: b.service } };
  const rows = { a: { name: 'a', token: 'fixture-a' }, b: { name: 'b', token: 'fixture-b' } };
  const prismaRepository = { instance: {
    findUnique: async ({ where }: any) => rows[where.name as 'a' | 'b'],
    findMany: async ({ where }: any) => rows[where.name as 'a' | 'b'] ? [rows[where.name as 'a' | 'b']] : [],
  }};
  const configService = { get: (name: string) => ({
    AUTHENTICATION: { API_KEY: { KEY: 'fixture-global' } },
    DATABASE: { SAVE_DATA: { INSTANCE: true } },
    CACHE: { REDIS: { ENABLED: false, SAVE_INSTANCES: false } },
  })[name] };
  class Logger { error() {} }
  const { RouterBroker } = fixtureModule('src/api/abstract/abstract.router.ts', {
    Logger, BadRequestException, coerceFormValue, instanceCollectionOperation, validate,
  });
  const { BusinessController } = fixtureModule('src/api/controllers/business.controller.ts', {});
  const businessController = new BusinessController(waMonitor);
  const { createMetaErrorResponse } = fixtureModule('src/utils/errorResponse.ts', { HttpStatus });
  const { authGuard } = fixtureModule('src/api/guards/auth.guard.ts', {
    prismaRepository, configService, Logger, UnauthorizedException, instanceCollectionOperation,
  });
  const { instanceExistsGuard, instanceLoggedGuard } = fixtureModule('src/api/guards/instance.guard.ts', {
    cache: {}, prismaRepository, waMonitor, configService, BadRequestException, ForbiddenException,
    InternalServerErrorException, NotFoundException, instanceCollectionOperation,
  });
  const { BusinessRouter } = fixtureModule('src/api/routes/business.router.ts', {
    RouterBroker, getCatalogDto, getCollectionsDto, businessController, createMetaErrorResponse,
    catalogSchema, collectionsSchema, Router, HttpStatus,
  });
  const app = express();
  app.use(express.json(), express.urlencoded({ extended: false }));
  app.use('/business', new BusinessRouter(instanceExistsGuard, instanceLoggedGuard, authGuard.apikey).router);
  app.use((error: any, _req: any, res: any, _next: any) => res.status(error.status || 500).json(error));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port + '/business/';
  async function post(path: string, body: unknown, key?: string, form = false) {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json', ...(key ? { apikey: key } : {}) },
      body: form ? String(body) : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await post('getCatalog/a', {})).status, 401);
  assert.equal((await post('getCatalog/b', {}, 'fixture-a')).status, 401);
  assert.equal((await post('getCatalog/missing', {}, 'fixture-a')).status, 404);
  assert.deepEqual(a.calls, []);
  assert.deepEqual(b.calls, []);
  for (const body of [{ limit: 0 }, { limit: 1.5 }, { cursor: {} }]) {
    assert.equal((await post('getCatalog/a', body, 'fixture-a')).status, 400);
  }
  assert.deepEqual(a.calls, []);
  const scoped = await post('getCatalog/a?instanceName=b', { instanceName: 'b', limit: 4 }, 'fixture-a');
  assert.equal(scoped.status, 200);
  assert.deepEqual(scoped.body.catalog, [{ id: 'a-product' }]);
  assert.equal(scoped.body.catalogComplete, true);
  assert.deepEqual(a.calls.filter(c => c[0] === 'catalog').map(c => c[1].cursor), [undefined, 'opaque']);
  assert.deepEqual(b.calls, []);
  const other = await post('getCatalog/b', 'limit=4', 'fixture-b', true);
  assert.equal(other.status, 200);
  assert.deepEqual(other.body.catalog, [{ id: 'b-product' }]);
  assert.equal(b.calls.find(c => c[0] === 'catalog')[1].limit, 4);
  const empty = await post('getCollections/a', {}, 'fixture-a');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.collections, []);
  a.service.client.getCollections = async () => { throw new Error('synthetic collection query timeout'); };
  const failed = await post('getCollections/a', {}, 'fixture-a');
  assert.equal(failed.status, 400);
  assert.match(JSON.stringify(failed.body), /collection query timeout/);
  assert.equal(Object.hasOwn(failed.body, 'collections'), false);
  assert.equal((await post('getCollections/b', {}, 'fixture-a')).status, 401);
});
