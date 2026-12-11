import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { PrismaRepository } from '../src/api/repository/repository.service';
import { groupHistoryImportLedger } from '../src/api/services/group-history-import-ledger';
import { ConfigService } from '../src/config/env.config';

async function main() {
  const repository = new PrismaRepository(new ConfigService());
  const nonce = randomUUID();
  await repository.$connect();
  const a = await repository.instance.create({ data: { name: 'provider-a-' + nonce } });
  const b = await repository.instance.create({ data: { name: 'provider-b-' + nonce } });
  try {
    const keyId = "Test-'quote";
    const base = { messageType: 'conversation', message: { conversation: 'synthetic' }, source: 'web' as const, messageTimestamp: 1700000000 };
    const inbound = await repository.message.create({ data: { ...base, instanceId: a.id, key: { id: keyId, fromMe: false, remoteJid: 'room@g.us', remoteJidAlt: 'alternate@lid', participant: '1@lid' } } });
    const foreign = await repository.message.create({ data: { ...base, instanceId: b.id, key: { id: keyId, fromMe: false } } });
    await repository.message.create({ data: { ...base, instanceId: a.id, key: { id: keyId.toLowerCase(), fromMe: 'false' } } });
    await repository.message.create({ data: { ...base, instanceId: a.id, key: { id: 'outbound', fromMe: true } } });
    const find = async (instanceId: string, field: 'id' | 'fromMe', value: string | boolean) =>
      repository.message.findMany({ where: await repository.messageKeyWhere(instanceId, field, value), select: { id: true } });
    assert.deepEqual(await find(a.id, 'id', keyId), [{ id: inbound.id }]);
    assert.deepEqual(await find(b.id, 'id', keyId), [{ id: foreign.id }]);
    assert.deepEqual(await find(a.id, 'fromMe', false), [{ id: inbound.id }]);
    assert.deepEqual(await find(a.id, 'id', "' OR 1=1 --"), []);
    assert.deepEqual(await find(a.id, 'id', 'missing'), []);
    await assert.rejects(repository.messageKeyWhere('', 'id', keyId));
    const only = { first: true, chatwootOnly: true };
    assert.equal(await repository.message.count({ where: await repository.messageKeyWhere(a.id, 'id', keyId, only) }), 0);
    await repository.message.update({ where: { id: inbound.id }, data: { chatwootMessageId: 1 } });
    assert.equal(await repository.message.count({ where: await repository.messageKeyWhere(a.id, 'id', keyId, only) }), 1);
    const page = await repository.messagePageIds(a.id, { key: { remoteJid: 'alternate@lid', fromMe: false, participant: '1@lid' }, source: 'web', timestamp: { gte: 1699999999, lte: 1700000001 } }, 0, 1);
    assert.deepEqual(page, { count: 1, ids: [inbound.id] });
    assert.deepEqual(await repository.messagePageIds(a.id, { key: { remoteJid: 'alternate@lid' } }, 1, 1), { count: 1, ids: [] });
    assert.deepEqual(await repository.messagePageIds(b.id, { key: { remoteJid: 'alternate@lid' } }, 0, 1), { count: 0, ids: [] });
    await assert.rejects(repository.messagePageIds(a.id, {}, -1, 1));
    const label = { labelId: nonce, color: '1', name: 'synthetic' };
    await repository.label.create({ data: { ...label, instanceId: a.id } });
    await repository.label.create({ data: { ...label, instanceId: b.id } });
    await assert.rejects(repository.label.create({ data: { ...label, instanceId: a.id } }));
    const remoteJid = 'synthetic@g.us';
    await repository.chat.create({ data: { remoteJid, instanceId: a.id } });
    await repository.chat.create({ data: { remoteJid, instanceId: b.id } });
    await assert.rejects(repository.chat.create({ data: { remoteJid, instanceId: a.id } }));
    const ledger = groupHistoryImportLedger(repository);
    const importKey = { instanceId: a.id, groupJid: '12@g.us', bundleId: 'bundle' };
    const claims = await Promise.all([ledger.claim(importKey), ledger.claim(importKey)]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.deepEqual(await ledger.read(importKey), { state: 'CLAIMED', count: null });
    await ledger.finish(importKey, 'DISPATCHED', 2);
    assert.deepEqual(await ledger.read(importKey), { state: 'DISPATCHED', count: 2 });
    assert.equal(await ledger.claim(importKey), false);
    await assert.rejects(ledger.finish(importKey, 'UNCERTAIN', null));
    const otherImport = { ...importKey, instanceId: b.id };
    assert.equal(await ledger.claim(otherImport), true);
    assert.equal(await ledger.claim({ ...importKey, bundleId: 'BUNDLE' }), true);
    console.log('provider-parity: original JSON key type/case, tenant isolation, labels, chat uniqueness and durable history claim passed');
  } finally {
    await repository.instance.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    await repository.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
