import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createId as cuid } from '@paralleldrive/cuid2';
import { jidNormalizedUser } from 'baileys';
import { extractCommunityMetadata } from 'baileys/lib/Socket/communities.js';
import { extractGroupMetadata } from 'baileys/lib/Socket/groups.js';

import {
  hasCurrentCommunityAdmin,
  hasScopedCachedCommunityAdmin,
} from '../src/api/services/scoped-group-metadata-batch.service';
import { sameStoredReceiptScope } from '../src/api/services/stored-message-receipt.service';
import { scopedGroupCacheKey } from '../src/utils/app-state-cache-delta';
import { projectBaileysCommunitySubgroupCounts } from '../src/utils/baileys-community-subgroup-counts';
import { boundedRead } from '../src/utils/bounded-read';
import {
  baileysCommunityAdminReadErrorDetail,
  parseBaileysCommunitySubgroupCounts,
} from '../src/validate/baileys.schema';
import { fixtureClass } from './helpers/production-method-fixture';

const path = 'src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts';
const owner = '15550000001@s.whatsapp.net';
const nextOwner = '15550000002@s.whatsapp.net';
const parent = '120363000000000001@g.us';
const child = '120363000000000002@g.us';
const secondChild = '120363000000000003@g.us';
const instanceId = 'synthetic-instance';
const lid = '900001@lid';

// Use the exact installed native pure metadata decoders, not fabricated
// parser fields. The <group> + <parent> shape preserves the explicit
// identification marker and pending/error evidence. The direct <community>
// decoder omits these observations and cannot certify this admin boundary.
function xml(kind: 'group' | 'community', admin = true) {
  return {
    tag: 'iq',
    attrs: { type: 'result' },
    content: [
      {
        tag: kind,
        attrs: { id: parent, subject: 'Synthetic community' },
        content: [
          { tag: 'parent', attrs: {} },
          { tag: 'participant', attrs: { jid: owner, ...(admin ? { type: 'admin' } : {}) } },
        ],
      },
    ],
  } as any;
}

function fixture() {
  const calls: string[] = [];
  let service: any;
  let cache: any;
  let metadataReads = 0;
  let late: ((value: unknown) => void) | undefined;
  const flags = {
    cacheOwnerChange: false,
    cacheGenerationChange: false,
    noAdminBefore: false,
    noAdminAfter: false,
    directCommunityShape: false,
    ownerChangeDuringCounts: false,
    generationChangeDuringCounts: false,
    timeout: false,
    observed: [
      { id: child, participantCount: 0, owner: 'synthetic private provider information' },
      { id: secondChild, participantCount: 17 },
    ] as unknown,
  };
  const expectedKey = scopedGroupCacheKey(instanceId, parent);
  const groupMetadataCache = {
    get: async (key: string) => {
      calls.push('cache-read');
      assert.equal(key, expectedKey);
      return cache;
    },
    set: async (key: string, value: unknown) => {
      calls.push('cache-write');
      assert.equal(key, expectedKey);
      cache = value;
    },
  };
  const socket = {
    user: { id: owner.replace('@', ':1@'), lid },
    getStatus: () => 'open',
    async groupMetadata(jid: string) {
      assert.equal(this, socket);
      assert.equal(jid, parent);
      calls.push('cache-native-metadata');
      const observed = extractGroupMetadata(xml('group'));
      // A late owner/generation change must not write an apparently current
      // owner-scoped cache record from the earlier native observation.
      if (flags.cacheOwnerChange) {
        socket.user.id = nextOwner.replace('@', ':1@');
        service.instance.wuid = nextOwner;
      }
      if (flags.cacheGenerationChange) service.sendReadinessGeneration++;
      return observed;
    },
    async communityMetadata(jid: string) {
      assert.equal(this, socket);
      assert.equal(jid, parent);
      calls.push('fresh-parent-admin');
      metadataReads++;
      const admin = metadataReads === 1 ? !flags.noAdminBefore : !flags.noAdminAfter;
      return extractCommunityMetadata(xml(flags.directCommunityShape ? 'community' : 'group', admin));
    },
    async communitySubgroupCounts(jid: string) {
      assert.equal(this, socket);
      assert.equal(arguments.length, 1); // no hint or arbitrary subgroup input
      assert.equal(jid, parent);
      calls.push('native-counts');
      if (flags.ownerChangeDuringCounts) {
        socket.user.id = nextOwner.replace('@', ':1@');
        service.instance.wuid = nextOwner;
      }
      if (flags.generationChangeDuringCounts) service.sendReadinessGeneration++;
      if (flags.timeout)
        return new Promise<unknown>((resolve) => {
          late = resolve;
        });
      return flags.observed;
    },
  };

  const Fixture = fixtureClass(
    path,
    'BaileysStartupService',
    [
      'groupCacheAuthorityNonce',
      'storedReceiptScope',
      'updateGroupMetadataCache',
      'failBaileysCommunityAdminRead',
      'baileysCommunitySubgroupCounts',
    ],
    {
      BAILEYS_VERSION: '7.4.0',
      TARGET_NATIVE_BAILEYS_VERSION: '7.4.0',
      cuid,
      jidNormalizedUser,
      sameStoredReceiptScope,
      groupMetadataCache,
      scopedGroupCacheKey,
      hasCurrentCommunityAdmin,
      hasScopedCachedCommunityAdmin,
      projectBaileysCommunitySubgroupCounts,
      baileysCommunityAdminReadErrorDetail,
      parseBaileysCommunitySubgroupCounts,
      boundedRead: (operation: (signal: AbortSignal) => Promise<unknown>, ms: number, message: string) => {
        assert.equal(ms, 60_000);
        return boundedRead(operation, flags.timeout ? 5 : ms, message);
      },
    },
  );
  service = Object.assign(new Fixture(), {
    client: socket,
    instance: { wuid: owner, name: 'synthetic' },
    instanceId,
    sendReadinessGeneration: 7,
    endSession: false,
    nativeStopping: false,
    configService: { get: () => ({ REDIS: { ENABLED: true, URI: 'synthetic-cache' }, LOCAL: { ENABLED: false } }) },
    logger: {
      verbose() {},
      error() {},
    },
    isSendReady: () => {
      throw new Error('Send readiness is not community read authority');
    },
  });

  return {
    service,
    calls,
    flags,
    cache: () => cache,
    fillCache: async () => {
      const observed = await service.updateGroupMetadataCache(parent);
      assert.equal(observed?.id, parent);
      assert.equal(observed?.isCommunity, true);
      assert.equal(observed?.missingParticipantIdentification, false);
      assert.equal(cache?.nativeOwnerScope?.nonce, service.groupCacheAuthorityNonce);
      assert.equal(cache?.nativeOwnerScope?.generation, service.sendReadinessGeneration);
      assert.equal(cache?.nativeOwnerScope?.instanceId, instanceId);
      assert.equal(cache?.nativeOwnerScope?.ownerJid, owner);
      assert.equal(cache?.nativeOwnerScope?.selfLid, lid);
      calls.length = 0;
    },
    finishLate: (value: unknown) => late?.(value),
  };
}

const input = { parentJid: parent };
const refusal =
  (code: string, status = 400) =>
  (error: any) =>
    error?.status === status &&
    error?.message?.[0]?.code === code &&
    error?.message?.[0]?.retryable === false &&
    !JSON.stringify(error).includes('synthetic private provider');

test('7.4 community subgroup counts requires prior verified cache and fresh exact current admin around one native count read', async () => {
  const f = fixture();
  await f.fillCache();
  assert.deepEqual(await f.service.baileysCommunitySubgroupCounts(input), {
    method: 'communitySubgroupCounts',
    result: {
      parentJid: parent,
      counts: [
        { id: child, participantCount: 0 },
        { id: secondChild, participantCount: 17 },
      ],
    },
  });
  assert.deepEqual(f.calls, ['cache-read', 'fresh-parent-admin', 'native-counts', 'fresh-parent-admin']);

  const empty = fixture();
  await empty.fillCache();
  empty.flags.observed = [];
  assert.deepEqual(await empty.service.baileysCommunitySubgroupCounts(input), {
    method: 'communitySubgroupCounts',
    result: { parentJid: parent, counts: [] },
  });
  assert.equal(empty.calls.filter((call) => call === 'native-counts').length, 1);
  assert.equal(empty.calls.filter((call) => call === 'fresh-parent-admin').length, 2);

  for (const kind of ['cacheOwnerChange', 'cacheGenerationChange'] as const) {
    const changed = fixture();
    changed.flags[kind] = true;
    assert.equal(await changed.service.updateGroupMetadataCache(parent), null);
    assert.deepEqual(changed.calls, ['cache-native-metadata']);
    assert.equal(changed.cache(), undefined);
  }

  // An old process/version/generation cannot bootstrap arbitrary native
  // parent probing, even if stale data claims that the owner was an admin.
  for (const kind of ['missing-marker', 'different-nonce', 'different-generation', 'expired', 'not-admin'] as const) {
    const old = fixture();
    await old.fillCache();
    if (kind === 'missing-marker') delete old.cache().nativeOwnerScope;
    if (kind === 'different-nonce') old.cache().nativeOwnerScope.nonce = 'different-lifetime';
    if (kind === 'different-generation') old.cache().nativeOwnerScope.generation = 6;
    if (kind === 'expired') old.cache().timestamp = Date.now() - 3_600_001;
    if (kind === 'not-admin') old.cache().data.participants[0].admin = null;
    await assert.rejects(
      old.service.baileysCommunitySubgroupCounts(input),
      refusal('community_admin_authority_unproven', 409),
    );
    assert.deepEqual(old.calls, ['cache-read'], kind);
  }

  const unknown = fixture();
  await assert.rejects(
    unknown.service.baileysCommunitySubgroupCounts(input),
    refusal('community_admin_authority_unproven', 409),
  );
  assert.deepEqual(unknown.calls, ['cache-read']);

  for (const kind of ['noAdminBefore', 'directCommunityShape'] as const) {
    const denied = fixture();
    await denied.fillCache();
    denied.flags[kind] = true;
    await assert.rejects(
      denied.service.baileysCommunitySubgroupCounts(input),
      refusal('community_admin_authority_unproven', 409),
    );
    assert.deepEqual(denied.calls, ['cache-read', 'fresh-parent-admin'], kind);
  }

  const revokedAfter = fixture();
  await revokedAfter.fillCache();
  revokedAfter.flags.noAdminAfter = true;
  await assert.rejects(
    revokedAfter.service.baileysCommunitySubgroupCounts(input),
    refusal('community_admin_authority_unproven', 409),
  );
  assert.deepEqual(revokedAfter.calls, ['cache-read', 'fresh-parent-admin', 'native-counts', 'fresh-parent-admin']);

  for (const kind of ['ownerChangeDuringCounts', 'generationChangeDuringCounts'] as const) {
    const changed = fixture();
    await changed.fillCache();
    changed.flags[kind] = true;
    await assert.rejects(
      changed.service.baileysCommunitySubgroupCounts(input),
      refusal('community_admin_authority_unproven', 409),
    );
    assert.deepEqual(changed.calls, ['cache-read', 'fresh-parent-admin', 'native-counts'], kind);
  }

  const malformed = fixture();
  await malformed.fillCache();
  malformed.flags.observed = [{ id: parent, participantCount: 1 }]; // parent is not its own subgroup
  await assert.rejects(
    malformed.service.baileysCommunitySubgroupCounts(input),
    refusal('community_admin_read_unverified'),
  );
  assert.deepEqual(malformed.calls, ['cache-read', 'fresh-parent-admin', 'native-counts']);

  const timeout = fixture();
  await timeout.fillCache();
  timeout.flags.timeout = true;
  await assert.rejects(
    timeout.service.baileysCommunitySubgroupCounts(input),
    refusal('community_admin_read_unavailable'),
  );
  timeout.finishLate([{ id: child, participantCount: 3 }]);
  await Promise.resolve();
  assert.deepEqual(timeout.calls, ['cache-read', 'fresh-parent-admin', 'native-counts']);

  const invalid = fixture();
  await invalid.fillCache();
  await assert.rejects(invalid.service.baileysCommunitySubgroupCounts({ ...input, hint: child }));
  assert.deepEqual(invalid.calls, []);
});
