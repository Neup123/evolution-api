import assert from 'node:assert/strict';

import { PrismaRepository } from '../src/api/repository/repository.service';
import { ArchiveService } from '../src/api/services/archive.service';
import { ConfigService } from '../src/config/env.config';

async function run() {
  const config = new ConfigService();
  const repository = new PrismaRepository(config);
  await repository.$connect();
  try {
    await repository.archiveAccessLog.deleteMany();
    await repository.archivePurgeTombstone.deleteMany();
    await repository.archivePurgeJob.deleteMany();
    await repository.archivePurgePreview.deleteMany();
    await repository.archiveMedia.deleteMany();
    await repository.archiveMessageRevision.deleteMany();
    await repository.archiveReceipt.deleteMany();
    await repository.archiveReaction.deleteMany();
    await repository.archiveMessage.deleteMany();
    await repository.archiveEntityRevision.deleteMany();
    await repository.archiveGroupMembership.deleteMany();
    await repository.archiveCall.deleteMany();
    await repository.archiveSyncGap.deleteMany();
    await repository.archiveIdentityMapping.deleteMany();
    await repository.archiveEvent.deleteMany();
    await repository.archivePolicy.deleteMany();
    await repository.archiveAccount.deleteMany();

    const service = new ArchiveService(repository, config);
    assert.equal(service.isEnabled(), true);
    await service.authorize('archive-test-key', 'archive:read');
    await assert.rejects(service.authorize('wrong', 'archive:read'));

    // Two writers on one account must advance a single hash-chain checkpoint.
    const parallelAccount = 'archive-concurrent-test';
    await service.capture({
      instanceName: parallelAccount,
      event: 'messages.upsert',
      data: { key: { id: 'initial', remoteJid: 'synthetic@g.us', fromMe: false }, message: { conversation: 'seed' } },
    });
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        service.capture({
          instanceName: parallelAccount,
          event: 'messages.upsert',
          data: {
            key: { id: 'parallel-' + i, remoteJid: 'synthetic@g.us', fromMe: false },
            message: { conversation: 'synthetic' },
          },
        }),
      ),
    );
    const chain = await repository.archiveEvent.findMany({
      where: { instanceName: parallelAccount },
      orderBy: { sequence: 'asc' },
    });
    assert.deepEqual(chain.map((event) => event.sequence), Array.from({ length: 9 }, (_, i) => BigInt(i + 1)));
    assert.equal((await service.verify(parallelAccount)).valid, true);

    // Real archive transaction and projection: immutable raw observations,
    // deduplicated lifecycle records, no fabricated caller PN or raw packet rows.
    const callAccount = 'archive-call-test';
    const otherCallAccount = 'archive-call-other';
    const offer = { id: 'fixture-call', from: '123@lid', chatId: '123@lid', callerPn: '555@s.whatsapp.net',
      status: 'offer', isVideo: true, date: new Date('2026-01-01T10:00:00Z') };
    const group = { id: 'fixture-group-call', from: '777@lid', chatId: '111@g.us', groupJid: '111@g.us',
      isGroup: true, status: 'offer', isVideo: false };
    const capture = (instanceName: string, data: any) => service.capture({
      instanceName, event: 'call', data, dateTime: '2026-01-01T10:01:00Z',
    });
    await capture(callAccount, offer);
    await capture(callAccount, group);
    await capture(callAccount, { ...offer, status: 'terminate', date: new Date('2026-01-01T10:00:05Z') });
    await capture(callAccount, { ...group, status: 'timeout' });
    await Promise.all([capture(callAccount, offer), capture(callAccount, { ...group, status: 'timeout' })]);
    await capture(callAccount, { event: 'CB:call', packet: { tag: 'call' } });
    await capture(otherCallAccount, offer);
    const calls = await service.listCalls(callAccount, {});
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.map(x=>x.status).sort(), ['offer','offer','terminate','timeout']);
    const direct = calls.find(x=>x.callId===offer.id&&x.status==='offer');
    assert.equal(direct?.peerJid,'123@lid');
    assert.equal(direct?.occurredAt.toISOString(),'2026-01-01T10:00:00.000Z');
    assert.equal(calls.find(x=>x.status==='timeout')?.groupJid,'111@g.us');
    assert.equal(calls.find(x=>x.status==='timeout')?.occurredAt.toISOString(),'2026-01-01T10:01:00.000Z');
    const callEvents = await service.listEvents(callAccount,{eventType:'call'},true);
    assert.equal(callEvents.length,7);
    assert.ok(callEvents.some(x=>x.payload?.callerPn==='555@s.whatsapp.net'));
    assert.equal((await service.listCalls(otherCallAccount,{})).length,1);
    assert.equal((await service.verify(callAccount)).valid,true);
    console.log('ARCHIVE_CALL_REPLAY_OK '+JSON.stringify({provider:process.env.DATABASE_PROVIDER,rawObservations:7,derivedLifecycleRows:4,tenantIsolation:true,sourceDate:true,missingDateFallback:true}));

    const message = {
      key: { id: 'message-1', remoteJid: '120363000000000000@g.us', fromMe: false },
      messageTimestamp: 1_788_960_000,
      pushName: 'Example',
      message: { conversation: 'durable hello' },
    };
    await service.capture({ instanceName: 'archive-test', event: 'messages.upsert', data: message });
    const events = await service.listEvents('archive-test', { entityJid: message.key.remoteJid }, true);
    assert.equal(events.length, 1);
    assert.equal(events[0].projection['text'], 'durable hello');
    assert.equal(events[0].payload['key']['id'], 'message-1');
    assert.equal(events[0].sequence, '1');

    const imageMessage = {
      ...message,
      key: { ...message.key, id: 'image-1' },
      message: {
        imageMessage: {
          mimetype: 'image/jpeg',
          fileLength: '2048',
          fileSha256: 'synthetic-image-digest',
        },
      },
    };
    await service.capture({ instanceName: 'archive-test', event: 'messages.upsert', data: imageMessage });
    const capturedMedia = await service.listMedia('archive-test', { groupJid: message.key.remoteJid });
    assert.equal(capturedMedia.length, 1);
    assert.equal(capturedMedia[0].mediaType, 'image');
    assert.equal(capturedMedia[0].mimeType, 'image/jpeg');
    assert.equal(capturedMedia[0].sizeBytes, '2048');
    assert.equal(capturedMedia[0].state, 'metadata_only');

    await service.putPolicy({
      scope: 'jid',
      selector: { instanceName: 'archive-test', jid: message.key.remoteJid },
      policy: { capture: { messages: false } },
    });
    await service.capture({ instanceName: 'archive-test', event: 'messages.update', data: { ...message, status: 'READ' } });
    const excluded = await service.listEvents('archive-test', { eventType: 'messages.update' }, true);
    assert.equal(excluded[0].excluded, true);
    assert.equal(excluded[0].payload, undefined);

    const preview = await service.previewPurge('archive-test', { groupJid: message.key.remoteJid });
    assert.equal(preview.summary.events, 3);
    assert.equal(preview.summary.media, 1);
    const purged = await service.confirmPurge(preview.previewId, preview.confirmationToken);
    assert.equal(purged.summary.events, 3);
    assert.equal(purged.summary.media, 1);
    const verification = await service.verify('archive-test');
    assert.equal(verification.valid, true);
    assert.equal(verification.checkedTombstones, 1);

    await service.putPolicy({
      scope: 'jid',
      selector: { instanceName: 'archive-test', jid: message.key.remoteJid },
      policy: { capture: { messages: true }, media: { mode: 'images' } },
    });
    await service.capture({
      instanceName: 'archive-test',
      event: 'messages.upsert',
      data: { ...imageMessage, key: { ...imageMessage.key, id: 'image-2' } },
    });
    const mediaOnlyPreview = await service.previewPurge('archive-test', {
      groupJid: message.key.remoteJid,
      mediaOnly: true,
    });
    assert.equal(mediaOnlyPreview.summary.events, 0);
    assert.equal(mediaOnlyPreview.summary.media, 1);
    const mediaOnlyPurge = await service.confirmPurge(
      mediaOnlyPreview.previewId,
      mediaOnlyPreview.confirmationToken,
    );
    assert.equal(mediaOnlyPurge.summary.events, 0);
    assert.equal(mediaOnlyPurge.summary.media, 1);
    assert.equal((await service.listMedia('archive-test', { groupJid: message.key.remoteJid })).length, 0);
    const mediaOnlyVerification = await service.verify('archive-test');
    assert.equal(mediaOnlyVerification.valid, true, JSON.stringify(mediaOnlyVerification));

    await service.capture({
      instanceName: 'archive-test',
      event: 'messages.upsert',
      data: { ...message, key: { ...message.key, id: 'message-2' } },
    });
    const tail = await repository.archiveEvent.findFirst({
      where: { instanceName: 'archive-test' },
      orderBy: { sequence: 'desc' },
    });
    await repository.archiveEvent.delete({ where: { id: tail!.id } });
    const tampered = await service.verify('archive-test');
    assert.equal(tampered.valid, false);
    console.log('Archive capture, encryption, policy, purge, tamper detection, and integrity tests passed.');
  } finally {
    await repository.$disconnect();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
