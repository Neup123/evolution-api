import assert from 'node:assert/strict';
import Module from 'node:module';
import { test } from 'node:test';

// #168 adopts the existing findMessages service for older conversation history.
// This checks its paging contract with an isolated repository adapter; it does
// not claim a mounted campaign-history endpoint, real database ordering, or UI
// campaign divider. Those full reply-board history pieces remain pending.
test('168 findMessages pages across a campaign reference without changing sender or chat scope', async () => {
  const originalLoad = (Module as any)._load;
  class StubService {}
  (Module as any)._load = function(request: string, parent: any, isMain: boolean) {
    const parentName = String(parent?.filename ?? '').replace(/\\/g, '/');
    if (parentName.endsWith('/src/api/services/channel.service.ts')) {
      if (request.includes('server.module')) return { eventManager: {}, waMonitor: { waInstances: {} } };
      if (request.includes('logger.config')) return { Logger: class {} };
      if (request.includes('env.config')) return {};
      if (request === '@api/types/wa.types') return { Events: {}, wa: {} };
      if (request.startsWith('@api/integrations/')) {
        return new Proxy({ __esModule: true }, { get: (target, key) => key in target ? (target as any)[key] : StubService });
      }
      if (request.includes('repository.service')) return { PrismaRepository: StubService };
      if (request === '@prisma/client') return { Prisma: {} };
      if (request === '@exceptions') return { NotFoundException: class extends Error {} };
      if (request.includes('cache.service')) return { CacheService: StubService };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  let ChannelStartupService: any;
  try { ({ ChannelStartupService } = require('../src/api/services/channel.service')); }
  finally { (Module as any)._load = originalLoad; }

  const jid = '12025550123@s.whatsapp.net';
  const records = [
    { id: 'after', instanceId: 'original-A', messageTimestamp: 1767614402, key: { remoteJid: jid, fromMe: false } },
    { id: 'campaign', instanceId: 'original-A', messageTimestamp: 1767614401, key: { remoteJid: jid, fromMe: true } },
    { id: 'before-tie', instanceId: 'original-A', messageTimestamp: 1767614401, key: { remoteJid: jid, fromMe: false } },
    { id: 'before-old', instanceId: 'original-A', messageTimestamp: 1767614400, key: { remoteJid: jid, fromMe: true } },
  ];
  const byPage = [records.slice(0, 2), records.slice(2, 4), []];
  const pageCalls: { instance: string; key: unknown; skip: number; take: number }[] = [];
  const findCalls: any[] = [];
  const repository = {
    messagePageIds: async (instance: string, filter: any, skip: number, take: number) => {
      pageCalls.push({ instance, key: filter.key, skip, take });
      assert.equal(instance, 'original-A'); assert.deepEqual(filter.key, { remoteJid: jid });
      assert.equal(take, 2); assert.ok([0, 2, 4].includes(skip));
      return { count: 4, ids: byPage[skip / 2].map(row => row.id) };
    },
    message: { findMany: async (query: any) => {
      findCalls.push(query);
      assert.equal(query.where.instanceId, 'original-A');
      assert.deepEqual(query.orderBy, [{ messageTimestamp: 'desc' }, { id: 'desc' }]);
      const ids = query.where.id.in as string[];
      const fixture = byPage.find(page => JSON.stringify(page.map(row => row.id)) === JSON.stringify(ids));
      assert.ok(fixture); return fixture;
    } },
  };
  // Construct no live channel: invoke the production service prototype against
  // a synthetic instance and repository, as in the other acceptance fixtures.
  const service = Object.create(ChannelStartupService.prototype);
  service.instance = { id: 'original-A' }; service.prismaRepository = repository;
  const fetchPage = (page: number) => service.fetchMessages({ where: { key: { remoteJid: jid } }, page, offset: 2 });
  const first = (await fetchPage(1)).messages;
  const second = (await fetchPage(2)).messages;
  const exhausted = (await fetchPage(3)).messages;
  assert.deepEqual(first.records.map((row: any) => row.id), ['after', 'campaign']);
  assert.deepEqual(second.records.map((row: any) => row.id), ['before-tie', 'before-old']);
  assert.deepEqual(exhausted.records, []);
  for (const [index, page] of [first, second, exhausted].entries()) {
    assert.equal(page.total, 4); assert.equal(page.pages, 2); assert.equal(page.currentPage, index + 1);
    assert.ok(page.records.every((row: any) => row.instanceId === 'original-A' && row.key.remoteJid === jid));
  }
  assert.equal(first.records[1].messageTimestamp, second.records[0].messageTimestamp);
  const all = [...first.records, ...second.records];
  assert.equal(new Set(all.map((row: any) => row.id)).size, 4);
  assert.deepEqual(all.map((row: any) => row.id).reverse(), ['before-old', 'before-tie', 'campaign', 'after']);
  assert.deepEqual(pageCalls, [0, 2, 4].map(skip => ({ instance: 'original-A', key: { remoteJid: jid }, skip, take: 2 })));
  assert.equal(findCalls.length, 3);
});
