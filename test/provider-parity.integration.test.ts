import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { proto } from 'baileys';

import { PrismaRepository } from '../src/api/repository/repository.service';
import { groupHistoryImportLedger } from '../src/api/services/group-history-import-ledger';
import { ConfigService } from '../src/config/env.config';
import { directReceiptEvidence } from '../src/api/services/message-archive.service';
import { selectArchivedMessage, hydrateArchivedMessageSecret } from '../src/api/services/message-key.service';
import { fixtureClass } from './helpers/production-method-fixture';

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

    // Exercise actual selected receipt persistence and canonical lookup methods
    // against this provider, not a mock of the Prisma mutation.
    const ReceiptService = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
      'BaileysStartupService', ['getMessage','persistDirectReceipt'], {
        directReceiptEvidence, selectArchivedMessage, hydrateArchivedMessageSecret,
      });
    const receiptService = Object.assign(new ReceiptService(), {
      instanceId: a.id, prismaRepository: repository,
      configService: { get: () => ({ PROVIDER: process.env.DATABASE_PROVIDER, SAVE_DATA: { MESSAGE_UPDATE: true } }) },
      logger: { warn: () => assert.fail('Unexpected receipt contention warning') },
    });
    const directKey = {id:'receipt-fixture', remoteJid:'123@s.whatsapp.net', remoteJidAlt:'456@lid', fromMe:true};
    const direct = await repository.message.create({data:{...base,instanceId:a.id,key:directKey,waMessageId:directKey.id,remoteJid:directKey.remoteJid,remoteJidAlt:directKey.remoteJidAlt,archiveState:'SERVER_ACCEPTED',status:'SERVER_ACK'}});
    const sameIdOther = await repository.message.create({data:{...base,instanceId:b.id,key:directKey,waMessageId:directKey.id,archiveState:'SERVER_ACCEPTED',status:'SERVER_ACK'}});
    const reverse = await repository.message.create({data:{...base,instanceId:a.id,key:{...directKey,fromMe:false},archiveState:'AUTHORITATIVE'}});
    const receipt = (key: any, receipt: any) => receiptService.persistDirectReceipt({key,receipt});
    const sent = base.messageTimestamp;
    await receipt(directKey,{receiptTimestamp:sent-1});
    await receipt(directKey,{});
    await receipt({...directKey,remoteJid:'unknown@lid'},{playedTimestamp:sent+90});
    let saved = await repository.message.findUniqueOrThrow({where:{id:direct.id}});
    assert.equal(saved.archiveState,'SERVER_ACCEPTED');
    assert.equal(saved.deliveredAt,null);
    // Explicit stored alias, out-of-order and concurrent observations.
    const lidKey = {...directKey,remoteJid:'456@lid'};
    await Promise.all([
      receipt(lidKey,{playedTimestamp:sent+30}),
      receipt(directKey,{readTimestamp:sent+20}),
      receipt(lidKey,{receiptTimestamp:sent+10}),
    ]);
    await receipt(directKey,{receiptTimestamp:sent+15});
    await receipt(directKey,{receiptTimestamp:sent+10});
    saved = await repository.message.findUniqueOrThrow({where:{id:direct.id}});
    assert.equal(saved.archiveState,'PLAYED');
    assert.equal(saved.status,'PLAYED');
    assert.equal(saved.messageTimestamp,sent);
    assert.equal(saved.deliveredAt?.getTime(),(sent+10)*1000);
    assert.equal(saved.readAt?.getTime(),(sent+20)*1000);
    assert.equal(saved.playedAt?.getTime(),(sent+30)*1000);
    await receipt({...directKey,fromMe:false},{readTimestamp:sent+40});
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:reverse.id}})).readAt?.getTime(),(sent+40)*1000);
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:sameIdOther.id}})).readAt,null);
    await receipt({id:keyId,remoteJid:'room@g.us',participant:'1@lid',fromMe:false},{readTimestamp:sent+70});
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:inbound.id}})).readAt,null);
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:direct.id}})).readAt?.getTime(),(sent+20)*1000);
    // Older rows can predate the native secret store; its addon resolver
    // must use the exact same scoped archive lookup as the production socket.
    const require = createRequire(import.meta.url);
    const root = dirname(require.resolve('baileys/package.json'));
    const nativeModule = (name: string) => import(pathToFileURL(join(root, 'lib/Utils', name + '.js')).href);
    const { decryptMessageAddon, makeAddonParentLookup } = await nativeModule('message-addon');
    const { nodeMessageSecretCrypto } = await nativeModule('message-secret-crypto');
    const creator = '15550000001@s.whatsapp.net', creatorLid = '111@lid';
    const voter = '15550000002@s.whatsapp.net', voterLid = '222@lid';
    const group = '12345@g.us';
    const parentKey = { id: 'legacy-addon-parent', remoteJid: group, fromMe: false, participant: creator, participantAlt: creatorLid };
    const secret = Buffer.alloc(32, 19);
    await repository.message.create({ data: {
      ...base, instanceId:a.id, key:parentKey, waMessageId:parentKey.id,
      remoteJid:group, participant:creator,
      message:{ conversation:'synthetic parent', messageContextInfo:{ messageSecret:secret.toString('base64') } },
    } });
    // The same key exists in another tenant with an intentionally different key.
    await repository.message.create({ data: {
      ...base, instanceId:b.id, key:parentKey, waMessageId:parentKey.id,
      remoteJid:group, participant:creator,
      message:{ conversation:'other tenant', messageContextInfo:{ messageSecret:Buffer.alloc(32,20).toString('base64') } },
    } });
    const target = { ...parentKey, participant:creatorLid };
    const deps = {
      me:{ id:'15550000009@s.whatsapp.net', lid:'999@lid' },
      getStoredParent:async()=>undefined,
      getParent:makeAddonParentLookup((key: any)=>receiptService.getMessage(key,false,true)),
      lidMapping:{
        getPNForLID:async(jid:string)=>({[creatorLid]:creator,[voterLid]:voter})[jid]??null,
        getLIDForPN:async(jid:string)=>({[creator]:creatorLid,[voter]:voterLid})[jid]??null,
      },
    };
    const addon = (id: string, participant = voterLid) => ({id,remoteJid:group,fromMe:false,participant});
    const envelope = (plaintext: Uint8Array, useCase: string, sender = voterLid) => {
      const encIv = Buffer.alloc(12, 3);
      return {encIv,encPayload:nodeMessageSecretCrypto.encryptAddon(plaintext,secret,encIv,parentKey.id,{originalSender:creatorLid,addonSender:sender},useCase)};
    };
    const selected = createHash('sha256').update('synthetic option').digest();
    const poll = { pollUpdateMessage:{pollCreationMessageKey:target,vote:envelope(proto.Message.PollVoteMessage.encode({selectedOptions:[selected]}).finish(),'Poll Vote')} };
    const vote = await decryptMessageAddon({key:addon('vote'),message:poll},deps);
    assert.equal(vote.ok,true);
    assert.equal(vote.kind,'pollVote');
    assert.deepEqual(Buffer.from(vote.message.selectedOptions[0]),selected);
    const reaction = await decryptMessageAddon({key:addon('reaction'),message:{encReactionMessage:{targetMessageKey:target,...envelope(proto.Message.ReactionMessage.encode({text:'ok',senderTimestampMs:1700000000100}).finish(),'Enc Reaction')}}},deps);
    assert.equal(reaction.ok,true);
    assert.equal(reaction.kind,'encReaction');
    assert.equal(reaction.message.text,'ok');
    const event = await decryptMessageAddon({key:addon('event'),message:{encEventResponseMessage:{eventCreationMessageKey:target,...envelope(proto.Message.EventResponseMessage.encode({response:1}).finish(),'Event Response')}}},deps);
    assert.equal(event.ok,true);
    assert.equal(event.kind,'eventResponse');
    assert.equal(event.message.response,1);
    // Wrong direction, wrong chat and wrong tenant must not reveal the parent.
    assert.equal(await receiptService.getMessage({...target,fromMe:true},false,true),undefined);
    assert.equal(await receiptService.getMessage({...target,remoteJid:'other@g.us'},false,true),undefined);
    const foreignService = Object.assign(new ReceiptService(), {
      instanceId:b.id, prismaRepository:repository,
      configService:receiptService.configService, logger:receiptService.logger,
    });
    const foreignVote = await decryptMessageAddon({key:addon('foreign'),message:poll},{...deps,getParent:makeAddonParentLookup((key:any)=>foreignService.getMessage(key,false,true))});
    assert.equal(foreignVote.ok,false);
    assert.equal(foreignVote.reason,'decrypt-failed');
    console.log('ARCHIVE_NATIVE_ADDON_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,poll:true,reaction:true,event:true,legacyBase64:true,participantAlias:true,instanceIsolation:true,directionIsolation:true}));

    console.log('RECEIPT_PROVIDER_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,canonicalAlias:true,concurrent:true,groupRecipientOnly:true,duplicate:true,instanceIsolation:true,directionIsolation:true,originalTimestamp:true}));
    console.log('provider-parity: original JSON key type/case, tenant isolation, labels, chat uniqueness and durable history claim passed');
  } finally {
    await repository.instance.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    await repository.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
