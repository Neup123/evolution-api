import { isArchivedMessageDeleted } from '../src/api/services/message-archive.service';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EventEmitter } from 'node:events';
import { proto, getAggregateVotesInPollMessage, jidNormalizedUser, decryptPollVote, getInteractiveResponse } from 'baileys';
import Long from 'long';
import { contactDelta } from '../src/utils/app-state-cache-delta';
import { status } from '../src/utils/renderStatus';
import { projectObservedMessageKey, legacyInteractiveResponse, projectInteractiveResponse } from '../src/utils/native-message-evidence';
import { CurrentStoredReceiptEvidence, executeStoredMessageReceipt, sameStoredReceiptScope, storedReceiptPublicError } from '../src/api/services/stored-message-receipt.service';
import { inboundEventReplayKey, inboundReplayKey, RecentInboundReplayGuard } from '../src/utils/inbound-replay-guard';
import { CallOfferDeduplicator } from '../src/utils/call-event-context';

import { PrismaRepository } from '../src/api/repository/repository.service';
import { groupHistoryImportLedger } from '../src/api/services/group-history-import-ledger';
import { linkedMediaLedger } from '../src/api/services/linked-media-ledger';
import { claimLinkedMediaPart, linkedMediaPart } from '../src/utils/linked-media-ledger';
import { ConfigService } from '../src/config/env.config';
import { directReceiptEvidence, acknowledgementTimestamps, alternateJid, messageArchiveStateFromStatus, mergeMessageArchiveState, messageUpdateIdentity } from '../src/api/services/message-archive.service';
import { selectArchivedMessage, hydrateArchivedMessageSecret, reconcileArchivedKey, revokeArchiveLookup } from '../src/api/services/message-key.service';
import { statusKind } from '../src/utils/baileys-status';
import { fixtureClass } from './helpers/production-method-fixture';
import { mergeNewsletterAckKey } from '../src/utils/newsletter-send';
import { scopedMediaWhere } from '../src/api/integrations/storage/s3/services/media-scope';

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
    const mediaA = await repository.media.create({ data: { instanceId: a.id, messageId: inbound.id, fileName: 'a.png', type: 'image', mimetype: 'image/png' } });
    const mediaB = await repository.media.create({ data: { instanceId: b.id, messageId: foreign.id, fileName: 'b.png', type: 'image', mimetype: 'image/png' } });
    const inconsistentMessage = await repository.message.create({ data: { ...base, instanceId: b.id, key: { id: 'media-inconsistent', fromMe: false } } });
    await repository.media.create({ data: { instanceId: a.id, messageId: inconsistentMessage.id, fileName: 'inconsistent.png', type: 'image', mimetype: 'image/png' } });
    const signed: string[] = [];
    const ScopedMedia = fixtureClass('src/api/integrations/storage/s3/services/s3.service.ts', 'S3Service', ['getMedia', 'getMediaUrl'], {
      scopedMediaWhere, BadRequestException: Error,
      getObjectUrl: async (name: string) => { signed.push(name); return 'https://fixture.invalid/signed'; },
    });
    const scopedMedia = Object.assign(new ScopedMedia(), { prismaRepository: repository });
    const instanceA = { instanceName: a.name, instanceId: b.id };
    const injected = { instanceId: b.id, OR: [{}], type: 'image' };
    assert.deepEqual((await scopedMedia.getMedia(instanceA, injected)).map((row: any) => row.id), [mediaA.id]);
    assert.deepEqual((await scopedMedia.getMedia({ instanceName: b.name }, {})).map((row: any) => row.id), [mediaB.id]);
    await assert.rejects(scopedMedia.getMediaUrl(instanceA, { id: mediaB.id }), /Media not found/);
    assert.deepEqual(signed, []);
    await scopedMedia.getMediaUrl(instanceA, { id: mediaA.id });
    assert.deepEqual(signed, ['a.png']);
    console.log('S3_MEDIA_SCOPE_PROVIDER_OK ' + JSON.stringify({ provider: process.env.DATABASE_PROVIDER, scope: true, relatedMessageScope: true, signedUrlScope: true }));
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

    // Same durable claims through the real provider (independent adapter
    // instances share only the database). Unique slots cap album capacity.
    const albumParent = { message: { albumMessage: { expectedImageCount: 2, expectedVideoCount: 1 } } };
    const association = { type: 'MEDIA_ALBUM', parent: { id: 'fixture-parent' } };
    const makePart = (id: string, instanceId = a.id, kind = 'image') =>
      linkedMediaPart(instanceId, '12345@g.us', { [kind]: Buffer.from(id), association }, albumParent)!;
    const reserve = (id: string, instanceId = a.id, kind = 'image') =>
      claimLinkedMediaPart(linkedMediaLedger(repository), makePart(id, instanceId, kind));
    const first = await reserve('first');
    const concurrent = await Promise.allSettled([reserve('first'), reserve('second'), reserve('third')]);
    assert.equal(concurrent.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(await repository.linkedMediaDispatch.count({ where: { instanceId: a.id } }), 2);
    await linkedMediaLedger(repository).finish(first, 'DISPATCHED', 'fixture-child');
    await assert.rejects(reserve('first'), /already dispatched.*fixture-child/);
    await assert.rejects(linkedMediaLedger(repository).finish(first, 'UNCERTAIN', null));
    const videoClaim = await reserve('video', a.id, 'video');
    await linkedMediaLedger(repository).finish(videoClaim, 'UNCERTAIN', null);
    await assert.rejects(reserve('video', a.id, 'video'), /outcome unknown/);
    await assert.rejects(reserve('extra-video', a.id, 'video'), /No unused/);
    await reserve('first', b.id);
    assert.equal(await repository.linkedMediaDispatch.count({ where: { instanceId: b.id } }), 1);
    console.log('LINKED_MEDIA_LEDGER_PROVIDER_OK ' + JSON.stringify({
      provider: process.env.DATABASE_PROVIDER, concurrentCapacity: true, replay: true,
      terminalFence: true, uncertain: true, tenantIsolation: true,
    }));

    // Exercise actual selected receipt persistence and canonical lookup methods
    // against this provider, not a mock of the Prisma mutation.
    const ReceiptService = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
      'BaileysStartupService', ['getMessage','persistDirectReceipt'], {
        directReceiptEvidence, isArchivedMessageDeleted, selectArchivedMessage, hydrateArchivedMessageSecret,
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
    await receipt({id:keyId,remoteJid:'room@g.us',participant:'1@lid',fromMe:false},{playedTimestamp:sent+70});
    const groupReceiptRow=await repository.message.findUniqueOrThrow({where:{id:inbound.id}});
    assert.equal(groupReceiptRow.readAt,null);
    assert.equal(groupReceiptRow.playedAt,null);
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
    // A freshly constructed protocol adapter reads the durable archive without
    // trusting a prior socket/session cache. Exact stored participant aliases
    // work; missing actor, same digits in a different namespace, caller-supplied
    // alternates, wrong direction and wrong chat do not reveal the parent.
    const restartedReceiptService=Object.assign(new ReceiptService(),{
      instanceId:a.id,prismaRepository:repository,
      configService:receiptService.configService,logger:receiptService.logger,
    });
    const exactParent=await restartedReceiptService.getMessage(target,false,true);
    assert.deepEqual(Buffer.from(exactParent.messageContextInfo.messageSecret),secret);
    assert.equal(await restartedReceiptService.getMessage({...target,participant:undefined},false,true),undefined);
    assert.equal(await restartedReceiptService.getMessage({
      ...target,participant:creator.split('@')[0]+'@lid',participantAlt:creator,
    },false,true),undefined);
    assert.equal(await restartedReceiptService.getMessage({...target,participant:voterLid},false,true),undefined);
    assert.equal(await restartedReceiptService.getMessage({...target,fromMe:true},false,true),undefined);
    assert.equal(await restartedReceiptService.getMessage({...target,remoteJid:'other@g.us'},false,true),undefined);
    // Legacy non-strict lookup is unchanged; own group direction is still
    // authoritative even if the native caller omits its own participant.
    assert.ok(await restartedReceiptService.getMessage({...target,participant:undefined},false,false));
    const ownKey={id:'legacy-addon-own-parent',remoteJid:group,fromMe:true,participant:'999@lid'};
    await repository.message.create({data:{...base,instanceId:a.id,key:ownKey,waMessageId:ownKey.id,
      remoteJid:group,participant:ownKey.participant,message:{conversation:'own group parent'}}});
    assert.equal((await restartedReceiptService.getMessage({
      id:ownKey.id,remoteJid:group,fromMe:true,
    },false,true)).conversation,'own group parent');
    assert.equal(await restartedReceiptService.getMessage({...ownKey,fromMe:false},false,true),undefined);
    const foreignService = Object.assign(new ReceiptService(), {
      instanceId:b.id, prismaRepository:repository,
      configService:receiptService.configService, logger:receiptService.logger,
    });
    const foreignVote = await decryptMessageAddon({key:addon('foreign'),message:poll},{...deps,getParent:makeAddonParentLookup((key:any)=>foreignService.getMessage(key,false,true))});
    assert.equal(foreignVote.ok,false);
    assert.equal(foreignVote.reason,'decrypt-failed');
    console.log('ARCHIVE_NATIVE_ADDON_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,poll:true,reaction:true,event:true,legacyBase64:true,participantAlias:true,instanceIsolation:true,directionIsolation:true}));


    // Actual production archive write and event adapter, backed by the real
    // provider. Synthetic transport only; all fixture events are in memory.
    const Events = {
      MESSAGES_UPDATE:'messages.update', MESSAGES_EDITED:'messages.edited',
      MESSAGES_DELETE:'messages.delete', MESSAGES_REACTION:'messages.reaction',
      CHATS_UPSERT:'chats.upsert', CONTACTS_UPDATE:'contacts.update', CONTACTS_UPSERT:'contacts.upsert', MESSAGES_UPSERT:'messages.upsert', CALL:'call',
      CHATS_SET:'chats.set', MESSAGES_SET:'messages.set', MESSAGING_HISTORY_SET:'messaging-history.set',
      LABELS_ASSOCIATION:'labels.association', LABELS_EDIT:'labels.edit',
    };
    const ArchiveService = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
      'BaileysStartupService', ['getMessage','persistArchivedMessage','pollCreationForProjection','isPollVoter','pollAuthorCandidates','pollChatMatches','projectIncomingPollVote','projectPollAggregate','messageHandle','eventHandler','storedReceiptEvidence','storedReceiptScope','storedReceiptAction','baileysMarkPlayedStored','baileysReadStoredMessages'], {
        directReceiptEvidence, isArchivedMessageDeleted, selectArchivedMessage, hydrateArchivedMessageSecret, reconcileArchivedKey, revokeArchiveLookup,
        acknowledgementTimestamps, alternateJid, messageArchiveStateFromStatus, mergeMessageArchiveState,
        messageUpdateIdentity, inboundEventReplayKey, inboundReplayKey, getAggregateVotesInPollMessage, mergeNewsletterAckKey, createHash, jidNormalizedUser, decryptPollVote,
        status, proto, Events, Long, BAILEYS_VERSION:'7.4.0', saveOnWhatsappCache:async()=>{},
        statusKind, statusReadEnabled:()=>false, sendTelemetry:()=>{},
        getInteractiveResponse, projectObservedMessageKey, legacyInteractiveResponse, projectInteractiveResponse,
        CurrentStoredReceiptEvidence, executeStoredMessageReceipt, sameStoredReceiptScope, storedReceiptPublicError,
        chatbotController:{emit:async()=>{}},
        chatwootImport:{getRepositoryMessagesCache:()=>null,setRepositoryMessagesCache:()=>{},isIgnorePhoneNumber:()=>false},
      });
    const makeArchive = (instanceId:string) => {
      const events:any[] = [], warnings:string[] = [], receiptCalls:any[] = [], cache = new Map<string,any>();
      let receiver:any;
      const service = Object.assign(new ArchiveService(),{
        instanceId, instance:{id:instanceId,name:'fixture',authState:{},wuid:'222@s.whatsapp.net'}, prismaRepository:repository,
        configService:{get:(name:string)=>name==='DATABASE'?{PROVIDER:process.env.DATABASE_PROVIDER,SAVE_DATA:{NEW_MESSAGE:true,MESSAGE_UPDATE:true}}:name==='S3'?{ENABLE:true,SAVE_VIDEO:false}:{ENABLED:false}},
        inboundReplay:new RecentInboundReplayGuard(),
        baileysCache:{get:async(key:string)=>cache.get(key),set:async(key:string,value:any)=>{cache.set(key,value);}},
        prepareMessage:(msg:any)=>({message:msg.message,messageType:Object.keys(msg.message)[0],key:{...msg.key},messageTimestamp:Number(msg.messageTimestamp),source:'web',status:'SERVER_ACK',instanceId}),
        outboundSafety:{recordActivity:async()=>{}},localSettings:{},localWebhook:{enabled:false},
        hasValidMediaContent:()=>true,getBase64FromMediaMessage:async()=>undefined,MESSAGE_CACHE_TTL_SECONDS:60,
        sendDataWebhook:async(event:string,payload:any)=>{events.push({event,payload});},
        logger:{warn:(msg:string)=>warnings.push(msg),verbose(){},info(){},log(){},error:(error:any)=>{throw error;}},
        updateChatUnreadMessages:async()=>{},updateMessagesReadedByTimestamp:async()=>{},
        eventProcessingQueue:Promise.resolve(),endSession:false,nativeStopping:false,findSettings:async()=>({}),
        sendReadinessGeneration:1,isSendReady:()=>true,
        client:{
          ev:{process:(fn:any)=>{receiver=fn;}}, user:{id:'222:1@s.whatsapp.net'},getStatus:()=> 'open',
          signalRepository:{lidMapping:{getPNForLID:async()=>null}},
          markPlayed:async(key:any)=>{receiptCalls.push({method:'markPlayed',key});},
          readMessages:async(keys:any[],options:any)=>{receiptCalls.push({method:'readMessages',keys,options});},
        },
        callOffers:new CallOfferDeduplicator(),
      });
      service.eventHandler();
      return {service,events,warnings,receiptCalls,receive:async(payload:any)=>{await receiver(payload);await service.eventProcessingQueue;}};
    };
    const ar=makeArchive(a.id), otherArchive=makeArchive(b.id);
    // A resumed 7.4 history chunk may contain chat/contact metadata only.
    // The global Chatwoot history age guard must not drop this valid partial
    // chunk, but the prior cutoff for nonempty old message batches remains.
    const partialHistory=makeArchive(a.id), partialContacts:any[]=[];
    partialHistory.service.configService={get:(name:string)=>name==='DATABASE'?{
      PROVIDER:process.env.DATABASE_PROVIDER,SAVE_DATA:{HISTORIC:true,NEW_MESSAGE:true,MESSAGE_UPDATE:true},
    }:name==='CHATWOOT'?{ENABLED:true}:{ENABLED:false}};
    partialHistory.service.contactHandle={'contacts.upsert':async(items:any[])=>{partialContacts.push(...items);}};
    const partialJid='15550000031@s.whatsapp.net', oldJid='15550000032@s.whatsapp.net';
    await partialHistory.receive({'messaging-history.set':{
      chats:[{id:partialJid,name:'Synthetic resumed chat'}],
      contacts:[{id:partialJid,name:'Synthetic resumed contact'}],messages:[],isLatest:false,progress:40,
    }});
    assert.equal(await repository.chat.count({where:{instanceId:a.id,remoteJid:partialJid}}),1);
    assert.deepEqual(partialContacts,[{id:partialJid,name:'Synthetic resumed contact'}]);
    assert.equal(partialHistory.events.filter(e=>e.event==='chats.set').length,1);
    await partialHistory.receive({'messaging-history.set':{
      chats:[{id:oldJid,name:'Synthetic old chat'}],contacts:[{id:oldJid,name:'Synthetic old contact'}],
      messages:[{key:{id:'old-history-fixture',remoteJid:oldJid,fromMe:false},message:{conversation:'Old fixture'},messageTimestamp:1}],
      isLatest:false,
    }});
    assert.equal(await repository.chat.count({where:{instanceId:a.id,remoteJid:oldJid}}),0);
    assert.equal(partialContacts.length,1);
    assert.equal(partialHistory.events.filter(e=>e.event==='chats.set').length,1);
    const raw=(key:any,message:any,timestamp=sent)=>({...base,instanceId:a.id,key,message,messageTimestamp:timestamp,status:'SERVER_ACK'});
    const canonical={id:'canonical-replay',remoteJid:'15550000001@s.whatsapp.net',fromMe:false};
    const original=await ar.service.persistArchivedMessage(raw(canonical,{conversation:'initial'}),'WHATSAPP_EVENT');
    const alias={...canonical,remoteJid:'111@lid',remoteJidAlt:canonical.remoteJid};
    await ar.service.persistArchivedMessage(raw(alias,{conversation:'recovered'},sent+20),'WHATSAPP_EVENT');
    const row=await repository.message.findUniqueOrThrow({where:{id:original.id}});
    assert.equal(row.messageTimestamp,sent);
    assert.equal((row.key as any).remoteJid,canonical.remoteJid);
    assert.equal((row.key as any).remoteJidAlt,alias.remoteJid);
    assert.equal((row.message as any).conversation,'recovered');
    await assert.rejects(ar.service.persistArchivedMessage(raw({...canonical,remoteJid:'unrelated@lid'},{conversation:'wrong'}),'WHATSAPP_EVENT'),/Conflicting archived message identity/);
    await assert.rejects(ar.service.persistArchivedMessage(raw({...canonical,fromMe:true},{conversation:'wrong'}),'WHATSAPP_EVENT'),/Conflicting archived message identity/);
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:original.id}})).messageTimestamp,sent);
    const competing={...canonical,id:'race-id'};
    const race=await Promise.allSettled([
      ar.service.persistArchivedMessage(raw(competing,{conversation:'first'}),'WHATSAPP_EVENT'),
      ar.service.persistArchivedMessage(raw({...competing,remoteJid:'unrelated@lid'},{conversation:'second'}),'WHATSAPP_EVENT'),
    ]);
    assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(race.filter(x=>x.status==='rejected').length,1);
    assert.equal(await repository.message.count({where:{instanceId:a.id,waMessageId:'race-id'}}),1);
    const editKey={...canonical,id:'edit-parent',fromMe:true,device:0};
    const editParent=await ar.service.persistArchivedMessage(raw(editKey,{conversation:'before',messageContextInfo:{messageSecret:secret.toString('base64')}}),'WHATSAPP_EVENT');
    const foreignParent=await otherArchive.service.persistArchivedMessage({...raw(editKey,{conversation:'foreign'}),instanceId:b.id},'WHATSAPP_EVENT');
    const edit=(text:string, timestamp:number, editTimestampMs?:number)=>({
      key:editKey,update:{message:{editedMessage:{message:{conversation:text}}},messageTimestamp:timestamp,
        ...(editTimestampMs===undefined ? {} : {editTimestampMs})},
    });
    const firstMs=(sent+60)*1000+100, secondMs=firstMs+100, thirdMs=secondMs+100;
    const firstEdit=edit('one',sent+60,firstMs);
    const sameBodyDifferentEdit=edit('one',sent+60,secondMs);
    const thirdEdit=edit('two',sent+60,thirdMs);
    const rawProtocol={key:{...editKey,id:'edit-stanza'},messageTimestamp:sent+60,message:{protocolMessage:{
      key:editKey,type:proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,editedMessage:{conversation:'one'},timestampMs:firstMs,
    }}};
    // The raw and native observations of a single 7.4 edit deduplicate.
    // Two physical edits with identical content in the same second do not.
    await ar.receive({'messages.upsert':{messages:[rawProtocol],type:'notify'},
      'messages.update':[firstEdit,firstEdit,sameBodyDifferentEdit,sameBodyDifferentEdit,thirdEdit,thirdEdit]});
    const editedRow=await repository.message.findUniqueOrThrow({where:{id:editParent.id}});
    assert.equal((editedRow.message as any).conversation,'two');
    assert.equal((editedRow.message as any).messageContextInfo.messageSecret,secret.toString('base64'));
    assert.equal(editedRow.messageTimestamp,sent);
    assert.deepEqual(ar.events.filter(e=>e.event==='messages.edited').map(e=>Number(e.payload.timestampMs)),
      [firstMs,secondMs,thirdMs]);
    assert.equal(ar.events.filter(e=>e.event==='messages.update').length,3);
    assert.deepEqual(ar.events.filter(e=>e.event==='messages.update').map(e=>e.payload.editTimestampMs),[firstMs,secondMs,thirdMs]);
    assert.deepEqual(ar.events.filter(e=>e.event==='messages.update')[0].payload.messageKeyEvidence,editKey);
    assert.equal(await repository.messageUpdate.count({where:{messageId:editParent.id,status:'EDITED'}}),3);
    // A legacy seconds-only observation still shares the old replay identity
    // with an equivalent raw protocol edit that has no exact timestamp.
    const legacyEdit=edit('legacy',sent+61);
    await ar.receive({'messages.update':[legacyEdit,legacyEdit]});
    const legacyRaw={key:{...editKey,id:'legacy-edit-stanza'},messageTimestamp:sent+61,message:{protocolMessage:{
      key:editKey,type:proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,editedMessage:{conversation:'legacy'},
    }}};
    await ar.receive({'messages.upsert':{messages:[legacyRaw],type:'notify'}});
    assert.deepEqual(ar.events.filter(e=>e.event==='messages.edited').map(e=>Number(e.payload.timestampMs)),
      [firstMs,secondMs,thirdMs,(sent+61)*1000]);
    assert.equal(ar.events.filter(e=>e.event==='messages.update').length,4);
    assert.equal(Object.hasOwn(ar.events.filter(e=>e.event==='messages.update').at(-1).payload,'editTimestampMs'),false);
    assert.equal(await repository.messageUpdate.count({where:{messageId:editParent.id,status:'EDITED'}}),4);
    const legacyRow=await repository.message.findUniqueOrThrow({where:{id:editParent.id}});
    assert.equal((legacyRow.message as any).conversation,'legacy');
    assert.equal(legacyRow.messageTimestamp,sent);
    assert.equal((legacyRow.message as any).messageContextInfo.messageSecret,secret.toString('base64'));
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:foreignParent.id}})).message && ((await repository.message.findUniqueOrThrow({where:{id:foreignParent.id}})).message as any).conversation,'foreign');
    const response=(id:string)=>({key:editKey,update:{eventResponses:[{eventResponseMessageKey:{...editKey,id},response:{response:1},senderTimestampMs:sent*1000}]}});
    await ar.receive({'messages.update':[response('response-a'),response('response-b'),response('response-b')]});
    assert.equal(ar.events.filter(e=>e.event==='messages.update'&&e.payload.eventResponses).length,2);
    const reactionEvent={key:editKey,reaction:{key:{...editKey,id:'reaction-a'},text:'ok',senderTimestampMs:sent*1000}};
    await ar.receive({'messages.reaction':[reactionEvent,reactionEvent]});
    await ar.receive({'messages.reaction':[reactionEvent]});
    assert.equal(ar.events.filter(e=>e.event==='messages.reaction').length,1);
    const groupKey={id:'group-parent',remoteJid:'room@g.us',participant:'111@lid',fromMe:false};
    const groupParent=await ar.service.persistArchivedMessage(raw(groupKey,{conversation:'group'}),'WHATSAPP_EVENT');
    const revoke={key:groupKey,update:{message:null,key:{...groupKey,id:'revoke-stanza',participant:'222@lid'}}};
    await ar.receive({'messages.update':[revoke,revoke]});
    assert.equal(ar.events.filter(e=>e.event==='messages.delete').length,1);
    assert.equal(await repository.messageUpdate.count({where:{messageId:groupParent.id,status:'DELETED'}}),1);
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:groupParent.id}})).status,'DELETED');
    assert.equal(await ar.service.getMessage(groupKey,false,true),undefined);
    await ar.service.persistArchivedMessage(raw(groupKey,{conversation:'late replay'}),'WHATSAPP_EVENT');
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:groupParent.id}})).status,'DELETED');
    const adminTarget={...groupKey,id:'admin-target',participant:'333@lid'};
    const adminParent=await ar.service.persistArchivedMessage(raw(adminTarget,{conversation:'target'}),'WHATSAPP_EVENT');
    await ar.receive({'messages.upsert':{messages:[{key:{...groupKey,id:'admin-revoke',participant:'444@lid'},message:{protocolMessage:{key:adminTarget,type:proto.Message.ProtocolMessage.Type.REVOKE}}}],type:'notify'}});
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:adminParent.id}})).status,'DELETED');
    // A non-edit protocol envelope must not erase the existing message.
    await ar.receive({'messages.upsert':{messages:[{key:{...groupKey,id:'nonedit'},message:{protocolMessage:{key:groupKey,type:proto.Message.ProtocolMessage.Type.REVOKE}}}],type:'notify'}});
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:groupParent.id}})).message && ((await repository.message.findUniqueOrThrow({where:{id:groupParent.id}})).message as any).conversation,'group');

    // Delayed channel acknowledgement is attached to the original post, not
    // a second local row, and cannot overwrite a different confirmed ID.
    const channelKey={id:'channel-ack-fixture',remoteJid:'123@newsletter',fromMe:true};
    const channelParent=await ar.service.persistArchivedMessage(raw(channelKey,{conversation:'channel fixture'}),'LOCAL_OUTBOUND');
    const foreignChannel=await otherArchive.service.persistArchivedMessage({...raw(channelKey,{conversation:'foreign channel fixture'}),instanceId:b.id},'LOCAL_OUTBOUND');
    const channelAck=(server_id:string)=>({key:channelKey,update:{key:{...channelKey,server_id},status:proto.WebMessageInfo.Status.SERVER_ACK}});
    await ar.receive({'messages.update':[channelAck('42'),channelAck('42'),channelAck('43')]});
    const channelRow=await repository.message.findUniqueOrThrow({where:{id:channelParent.id}});
    assert.equal((channelRow.key as any).server_id,'42');
    assert.ok(channelRow.serverAcceptedAt);
    const foreignChannelRow=await repository.message.findUniqueOrThrow({where:{id:foreignChannel.id}});
    assert.deepEqual(foreignChannelRow.serverAcceptedAt,foreignChannel.serverAcceptedAt);
    assert.equal((foreignChannelRow.key as any).server_id,undefined);
    console.log('NEWSLETTER_ACK_PROVIDER_OK');
    const backlog=(id:string,message:any)=>({key:{id,remoteJid:'15550000008@s.whatsapp.net',fromMe:false},message,messageTimestamp:sent+90,pushName:'Fixture'});
    const video=backlog('backlog-video',{videoMessage:{caption:'not uploaded'}});
    const image=backlog('backlog-image',{imageMessage:{caption:'unavailable media'}});
    const normal=backlog('backlog-text',{conversation:'after skipped media'});
    const broken={...backlog('backlog-broken',{}),messageStubParameters:['Bad MAC']};
    await ar.receive({'messages.upsert':{messages:[broken,video,image,normal,normal],type:'append'}});
    const ids=['backlog-video','backlog-image','backlog-text'];
    const archived=await repository.message.findMany({where:{instanceId:a.id,waMessageId:{in:ids}}});
    assert.equal(archived.length,3);
    assert.deepEqual(ar.events.filter(e=>e.event==='messages.upsert').map(e=>e.payload.key.id),ids);
    assert.equal(await repository.message.count({where:{instanceId:a.id,waMessageId:'backlog-broken'}}),0);
    await ar.receive({'messages.upsert':{messages:[video,image,normal,backlog('backlog-live',{conversation:'live'})],type:'notify'}});
    assert.deepEqual(ar.events.filter(e=>e.event==='messages.upsert').map(e=>e.payload.key.id),[...ids,'backlog-live']);
    assert.equal(await repository.message.count({where:{instanceId:b.id,waMessageId:{in:ids}}}),0);
    console.log('ARCHIVE_BACKLOG_PROVIDER_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,skippedVideo:true,missingMedia:true,decryptionFailure:true,subsequentMessage:true,replayDedup:true,liveAfterBacklog:true,tenantIsolation:true}));

    // #198 actual persisted notify observation; only synthetic native receipt
    // spies are installed. LID and device-zero survive in typed evidence,
    // the historical webhook still projects its prior PN alternate, and new
    // native form answers never enlarge that normalized legacy field surface.
    const form=backlog('native-form-receipt-fixture',{
      interactiveResponseMessage:{body:{text:'private fixture form'},nativeFlowResponseMessage:{
        name:'form_message',version:3,paramsJson:JSON.stringify({field:'private fixture answer'}),
      }},
    });
    const formKey={...form.key,remoteJid:'111@lid',remoteJidAlt:form.key.remoteJid,addressingMode:'lid',device:0};
    await ar.receive({'messages.upsert':{messages:[{...form,key:formKey}],type:'notify'}});
    const formHook=ar.events.filter(e=>e.event==='messages.upsert').at(-1).payload;
    assert.deepEqual(formHook.messageKeyEvidence,formKey);
    assert.equal(formHook.key.remoteJid,formKey.remoteJidAlt);
    assert.equal(formHook.key.device,0);
    assert.deepEqual(formHook.interactiveResponseEvidence,{type:'native_flow',name:'form_message',hasParsedResponse:true,version:3});
    assert.equal(Object.hasOwn(formHook.interactiveResponse,'answers'),false);
    assert.equal(Object.hasOwn(formHook.interactiveResponse,'flowResponse'),false);
    const formRow=await repository.message.findFirstOrThrow({where:{instanceId:a.id,waMessageId:formKey.id}});
    const nativeReceiptKey={id:formKey.id,remoteJid:formKey.remoteJid,fromMe:false};
    assert.deepEqual(await ar.service.baileysMarkPlayedStored({messageId:formRow.id}),{method:'markPlayed',result:null});
    assert.deepEqual(await ar.service.baileysReadStoredMessages({messageIds:[formRow.id],perChat:true}),{method:'readMessages',result:null});
    assert.deepEqual(ar.receiptCalls,[{method:'markPlayed',key:nativeReceiptKey},{method:'readMessages',keys:[nativeReceiptKey],options:{perChat:true}}]);
    // The test-spies' success is not a local playback/read receipt.
    const afterReceipt=await repository.message.findUniqueOrThrow({where:{id:formRow.id}});
    assert.deepEqual(afterReceipt.playedAt,formRow.playedAt);
    assert.deepEqual(afterReceipt.readAt,formRow.readAt);
    const oldAppend=archived.find(row=>row.waMessageId==='backlog-text');
    assert.ok(oldAppend);
    await assert.rejects(ar.service.baileysMarkPlayedStored({messageId:oldAppend.id}),(error:any)=>error.status===409);
    await assert.rejects(otherArchive.service.baileysMarkPlayedStored({messageId:formRow.id}),(error:any)=>error.status===404);
    ar.service.sendReadinessGeneration++;
    await assert.rejects(ar.service.baileysMarkPlayedStored({messageId:formRow.id}),(error:any)=>error.status===409);
    assert.equal(ar.receiptCalls.length,2);
    assert.equal(otherArchive.receiptCalls.length,0);
    // An awaited handler can mutate a shared native key before persistence.
    // The row may still exist in the legacy archive, but this must not mint
    // current-owner receipt authority for the changed identity.
    const mutable=backlog('native-mutated-key-fixture',{conversation:'fixture'});
    const originalRecordActivity=ar.service.outboundSafety.recordActivity;
    ar.service.outboundSafety.recordActivity=async()=>{mutable.key.remoteJid='15550000009@s.whatsapp.net';};
    await ar.receive({'messages.upsert':{messages:[mutable],type:'notify'}});
    ar.service.outboundSafety.recordActivity=originalRecordActivity;
    const mutatedRow=await repository.message.findFirstOrThrow({where:{instanceId:a.id,waMessageId:mutable.key.id}});
    assert.equal((mutatedRow.key as any).remoteJid,'15550000009@s.whatsapp.net');
    await assert.rejects(ar.service.baileysMarkPlayedStored({messageId:mutatedRow.id}),(error:any)=>error.status===409);
    assert.equal(ar.receiptCalls.length,2);
    // Exercise the new poll projections through the actual provider-backed
    // service methods; hidden parents must not generate derived voter lists.
    const pollChat='15550000008@s.whatsapp.net';
    const selection=createHash('sha256').update('A').digest();
    for(const hidden of [false,true]){
      const parentKey={id:'provider-poll-v6-'+hidden,remoteJid:pollChat,fromMe:true};
      const creation={pollCreationMessageV6:{options:[{optionName:'A'},{optionName:'B'}],hideParticipantName:hidden}};
      await ar.service.persistArchivedMessage(raw(parentKey,creation),'WHATSAPP_EVENT');
      const voteKey={id:'provider-poll-vote-'+hidden,remoteJid:pollChat,fromMe:false};
      const vote={selectedOptions:[selection]};
      const expected=hidden?undefined:[{name:'A',voters:[pollChat]},{name:'B',voters:[]}];
      const rawVote:any={messageType:'pollUpdateMessage',message:{pollUpdateMessage:{pollCreationMessageKey:parentKey,vote:{selectedOptions:[Buffer.from(selection)]}}}};
      const originalVote = await ar.service.projectIncomingPollVote({key:voteKey},rawVote);
      assert.deepEqual(rawVote.pollUpdates,expected);
      if(!hidden)assert.deepEqual(originalVote.pollUpdateMessage.vote.selectedOptions,[selection]);
      if(hidden)assert.deepEqual(rawVote.message.pollUpdateMessage.vote.selectedOptions,[selection]);
      const updates=[{pollUpdateMessageKey:voteKey,vote}];
      assert.deepEqual(await ar.service.projectPollAggregate(parentKey,updates),expected);
      assert.equal(await otherArchive.service.projectPollAggregate(parentKey,updates),undefined);
      await ar.receive({'messages.update':[{key:parentKey,update:{pollUpdates:updates}}]});
      const projected=ar.events.filter(e=>e.event==='messages.update'&&e.payload.keyId===parentKey.id).at(-1);
      assert.ok(projected);
      assert.deepEqual(projected.payload.pollUpdates,expected);
    }
    // Baileys 7.4's option-only event is not a delivery/acceptance observation.
    // A separately supplied real provider status still reaches the old path.
    const pendingPollKey={id:'provider-poll-add-option',remoteJid:pollChat,fromMe:true};
    const pendingPoll=await ar.service.persistArchivedMessage({
      ...raw(pendingPollKey,{pollCreationMessageV6:{options:[{optionName:'A'},{optionName:'B'}]}}),
      messageType:'pollCreationMessageV6',status:'PENDING',
    },'LOCAL_OUTBOUND');
    const optionOnly={key:pendingPollKey,update:{pollAddOption:{
      pollCreationMessageKey:pendingPollKey,addOption:{optionName:'C',optionDatetime:sent*1000},
    }}};
    const beforeOptionEvents=ar.events.length;
    await ar.receive({'messages.update':[optionOnly,optionOnly,
      {...optionOnly,update:{...optionOnly.update,status:null}},
      {...optionOnly,update:{...optionOnly.update,status:999}},
    ]});
    const afterOption=await repository.message.findUniqueOrThrow({where:{id:pendingPoll.id}});
    assert.equal(afterOption.status,'PENDING');
    assert.equal(afterOption.archiveState,'PROVISIONAL');
    assert.equal(afterOption.serverAcceptedAt,null);
    assert.equal(await repository.messageUpdate.count({where:{messageId:pendingPoll.id}}),0);
    assert.equal(ar.events.length,beforeOptionEvents);
    await ar.receive({'messages.update':[{...optionOnly,update:{...optionOnly.update,status:proto.WebMessageInfo.Status.SERVER_ACK}}]});
    const acknowledgedPoll=await repository.message.findUniqueOrThrow({where:{id:pendingPoll.id}});
    assert.equal(acknowledgedPoll.status,'SERVER_ACK');
    assert.equal(acknowledgedPoll.archiveState,'SERVER_ACCEPTED');
    assert.ok(acknowledgedPoll.serverAcceptedAt);
    assert.equal(await repository.messageUpdate.count({where:{messageId:pendingPoll.id,status:'SERVER_ACK'}}),1);
    assert.equal(ar.events.filter(e=>e.event==='messages.update'&&e.payload.keyId===pendingPollKey.id).length,1);
    const statusKey={id:'status-classification-fixture',remoteJid:'120363000000000001@g.us',fromMe:false,participant:'333@lid'};
    const statusRow=await ar.service.persistArchivedMessage({...raw(statusKey,{reactionMessage:{text:'ok'}}),statusKind:'group'},'WHATSAPP_EVENT');
    await ar.service.persistArchivedMessage(raw(statusKey,{reactionMessage:{text:'ok'}}),'WHATSAPP_EVENT');
    assert.equal((await repository.message.findUniqueOrThrow({where:{id:statusRow.id}})).statusKind,'group');
    const beforeChatEvents=ar.events.filter(e=>e.event==='chats.upsert').length;
    await ar.receive({'messages.update':[{key:statusKey,update:{status:proto.WebMessageInfo.Status.READ}}]});
    const statusEvent=ar.events.filter(e=>e.event==='messages.update'&&e.payload.keyId===statusKey.id).at(-1);
    assert.equal(statusEvent?.payload.statusKind,'group');
    assert.equal(ar.events.filter(e=>e.event==='chats.upsert').length,beforeChatEvents);
    console.log('POLL_V6_PROVIDER_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,visible:true,hiddenDerivedVotersSuppressed:true,instanceIsolation:true}));
    const cacheInvalidations:any[] = [];
    const contactEvents:any[] = [];
    const ContactService = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
      'BaileysStartupService', ['contactHandle'], {
        contactDelta, Events, localReadService:{invalidate:async(instance:string,methods:string[])=>{cacheInvalidations.push({instance,methods});}},
      });
    const contactService = Object.assign(new ContactService(),{
      instanceId:a.id, prismaRepository:repository,
      configService:{get:()=>({SAVE_DATA:{CONTACTS:true}})},
      sendDataWebhook:async(event:string,payload:any)=>{contactEvents.push({event,payload});},
    });
    const names=['absent','changed','removed','null','new'].map(x=>x+'@lid');
    for(const instanceId of [a.id,b.id])await repository.contact.createMany({data:names.map(remoteJid=>({instanceId,remoteJid,pushName:'Original',profilePicUrl:'https://fixture.invalid/original'}))});
    await contactService.contactHandle['contacts.update']([
      {id:names[0],name:'Updated'},
      {id:names[1],imgUrl:'changed'},
      {id:names[2],imgUrl:'removed'},
      {id:names[3],imgUrl:null},
      {id:names[4],imgUrl:'https://fixture.invalid/new'},
      {name:'Malformed'},
    ]);
    const contacts=await repository.contact.findMany({where:{instanceId:a.id,remoteJid:{in:names}}});
    const byId=(id:string)=>contacts.find(x=>x.remoteJid===id);
    assert.equal(byId(names[0])?.pushName,'Updated');
    assert.equal(byId(names[0])?.profilePicUrl,'https://fixture.invalid/original');
    assert.equal(byId(names[1])?.profilePicUrl,'https://fixture.invalid/original');
    assert.equal(byId(names[2])?.profilePicUrl,null);
    assert.equal(byId(names[3])?.profilePicUrl,null);
    assert.equal(byId(names[4])?.profilePicUrl,'https://fixture.invalid/new');
    assert.equal(await repository.contact.count({where:{instanceId:b.id,remoteJid:{in:names},profilePicUrl:'https://fixture.invalid/original'}}),5);
    assert.equal(contactEvents.length,1);
    assert.equal(contactEvents[0].payload.length,5);
    assert.equal(contactEvents[0].payload.find((c:any)=>c.remoteJid===names[1]).profilePictureChanged,true);
    assert.deepEqual(cacheInvalidations.map(x=>x.instance),[a.id]);
    assert.ok(cacheInvalidations[0].methods.includes('chat.fetchProfilePictureUrl'));
    console.log('APP_STATE_CONTACT_PROVIDER_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,mixedDeltas:true,removed:true,changed:true,absent:true,invalidIgnored:true,tenantIsolation:true,scopedInvalidation:true}));

    // Native encrypted contactAction mutations emit contacts.upsert even for
    // existing rows. Decode the actual installed protocol and persist through
    // the selected production contact handler, with a bad record between valid ones.
    const { encodeSyncdPatch, decodeSyncdMutations, newLTHashState, processSyncAction } = await nativeModule('chat-utils');
    const syncLogger = { level:'silent',trace(){},debug(){},info(){},warn(){},error(){},fatal(){},child(){return this;} };
    const syncKeyId = Buffer.alloc(16, 5).toString('base64');
    const syncKey = { keyData:Buffer.alloc(32,7),fingerprint:{rawId:1,currentIndex:0,deviceIndexes:[0]},timestamp:1700000000000 };
    const getSyncKey = async (id:string) => id===syncKeyId ? syncKey : null;
    const existingPn = '15550000031@s.whatsapp.net', newLid = '320@lid';
    const explicitLid = '310@lid';
    for (const id of [a.id,b.id]) await repository.contact.create({ data:{instanceId:id,remoteJid:existingPn,pushName:'Original synced',profilePicUrl:'https://fixture.invalid/retained'} });
    const encodeContact = (jid:string, value:any, state:any) => encodeSyncdPatch({
      type:'critical_unblock_low',index:['contact',jid],syncAction:{contactAction:value},apiVersion:2,
      operation:proto.SyncdMutation.SyncdOperation.SET,
    },syncKeyId,state,getSyncKey);
    const initialSync = newLTHashState();
    const firstContact = await encodeContact(existingPn,{fullName:'Renamed by sync',lidJid:explicitLid},initialSync);
    const secondContact = await encodeContact(newLid,{fullName:'New synced contact'},firstContact.state);
    const firstRecord = firstContact.patch.mutations[0].record;
    const secondRecord = secondContact.patch.mutations[0].record;
    const damaged = Buffer.from(firstRecord.value.blob); damaged[damaged.length-1]^=255;
    const brokenRecord = {keyId:firstRecord.keyId,value:{blob:damaged},index:{blob:Buffer.alloc(32,11)}};
    const ev = new EventEmitter(), pendingContacts:any[][] = [], mappings:any[] = [];
    ev.on('contacts.upsert', rows=>pendingContacts.push(rows));
    ev.on('lid-mapping.update', row=>mappings.push(row));
    await decodeSyncdMutations([firstRecord,brokenRecord,secondRecord],initialSync,getSyncKey,
      (mutation:any)=>processSyncAction(mutation,ev,{id:'fixture@s.whatsapp.net'},undefined,syncLogger),true);
    assert.deepEqual(pendingContacts.map(rows=>rows[0].id),[existingPn,newLid]);
    assert.deepEqual(mappings,[{lid:explicitLid,pn:existingPn}]);
    const syncEffects:any[] = [], syncCache:any[] = [];
    const SyncedContacts = fixtureClass('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts',
      'BaileysStartupService', ['contactHandle'], {
        contactDelta,Events,
        saveOnWhatsappCache:async(rows:any[],instanceId:string)=>syncCache.push({rows,instanceId}),
        localReadService:{invalidate:async(instanceId:string)=>assert.equal(instanceId,a.id)},
      });
    const syncService = Object.assign(new SyncedContacts(),{
      instanceId:a.id,prismaRepository:repository,
      configService:{get:(name:string)=>name==='DATABASE'?{SAVE_DATA:{CONTACTS:true}}:{ENABLED:false}},
      sendDataWebhook:async(event:string,payload:any)=>syncEffects.push({event,payload}),
      logger:{error:(error:any)=>{throw Error(String(error));}},
    });
    for(const rows of pendingContacts) await syncService.contactHandle['contacts.upsert'](rows);
    await syncService.contactHandle['contacts.upsert']([{id:existingPn}]);
    await syncService.contactHandle['contacts.upsert'](pendingContacts[0]);
    const savedSync = await repository.contact.findUniqueOrThrow({where:{remoteJid_instanceId:{remoteJid:existingPn,instanceId:a.id}}});
    const foreignSync = await repository.contact.findUniqueOrThrow({where:{remoteJid_instanceId:{remoteJid:existingPn,instanceId:b.id}}});
    assert.equal(savedSync.pushName,'Renamed by sync');
    assert.equal(savedSync.profilePicUrl,'https://fixture.invalid/retained');
    assert.equal(foreignSync.pushName,'Original synced');
    assert.equal((await repository.contact.findUniqueOrThrow({where:{remoteJid_instanceId:{remoteJid:newLid,instanceId:a.id}}})).pushName,'New synced contact');
    assert.equal(await repository.contact.count({where:{remoteJid:newLid,instanceId:b.id}}),0);
    assert.ok(syncCache.every(x=>x.instanceId===a.id));
    assert.equal(syncEffects[0].payload[0].profilePicUrl,'https://fixture.invalid/retained');
    console.log('APP_STATE_ENCRYPTED_CONTACT_PROVIDER_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,validAfterCorrupt:true,updatedExisting:true,retainedAvatar:true,missingName:true,duplicate:true,aliasMapping:true,tenantIsolation:true}));

    console.log('ARCHIVE_EVENT_PROVIDER_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,canonicalReplay:true,collisionRace:true,distinctEdits:true,protocolDedup:true,originalTimestamp:true,parentSecret:true,eventResponses:true,reactionDedup:true,revokeDedup:true,tenantIsolation:true}));

    console.log('RECEIPT_PROVIDER_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,canonicalAlias:true,concurrent:true,groupRecipientOnly:true,duplicate:true,instanceIsolation:true,directionIsolation:true,originalTimestamp:true}));
    console.log('provider-parity: original JSON key type/case, tenant isolation, labels, chat uniqueness and durable history claim passed');
  } finally {
    await repository.instance.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    await repository.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
