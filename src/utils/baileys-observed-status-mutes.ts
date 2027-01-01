import type { BaileysObservedStatusMutesResponse } from '@api/dto/baileys.dto';
import type { StoredReceiptScope } from '@api/services/stored-message-receipt.service';

export type ObservedStatusMuteScope = StoredReceiptScope & { selfLid: string | null };
export type ObservedStatusMutesResult = BaileysObservedStatusMutesResponse['result'];

export const maxObservedStatusMutes = 100;
const phoneJid = /^[1-9][0-9]{1,14}@s\.whatsapp\.net$/;
const lidJid = /^[1-9][0-9]{0,79}@lid$/;
const privateSelfLid = /^[1-9][0-9]{0,79}(?::(0|[1-9][0-9]{0,2}))?@lid$/;
const groupJid = /^\d+(?:-\d+)?@g\.us$/;

function isBoundedJid(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100 && !/\s/.test(value);
}

function isOwnerJid(value: unknown): value is string {
  return isBoundedJid(value) && (phoneJid.test(value) || lidJid.test(value));
}

function isPosterJid(value: unknown): value is string {
  return isBoundedJid(value) && (isOwnerJid(value) || groupJid.test(value));
}

function isObservedSelfLid(value: unknown): value is string {
  if (!isBoundedJid(value)) return false;
  const match = privateSelfLid.exec(value);
  // Exact native AD_JID device is a canonical decimal byte. Keep the raw
  // observed private identity for scope comparison; never normalize it.
  return !!match && (match[1] === undefined || Number(match[1]) <= 255);
}

function validScope(scope: ObservedStatusMuteScope): boolean {
  return (
    !!scope.socket &&
    typeof scope.socket === 'object' &&
    Number.isSafeInteger(scope.generation) &&
    scope.generation >= 0 &&
    typeof scope.instanceId === 'string' &&
    scope.instanceId.length > 0 &&
    isOwnerJid(scope.ownerJid) &&
    (scope.selfLid === null || isObservedSelfLid(scope.selfLid))
  );
}

function sameScope(left: ObservedStatusMuteScope | undefined, right: ObservedStatusMuteScope): boolean {
  return (
    !!left &&
    left.socket === right.socket &&
    left.generation === right.generation &&
    left.instanceId === right.instanceId &&
    left.ownerJid === right.ownerJid &&
    left.selfLid === right.selfLid
  );
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && 'value' in descriptor ? descriptor.value : undefined;
}

/**
 * Local observations from actual Baileys 7.4 status-mute.update events only.
 * The native event supplies a normalized primary poster and an explicit
 * boolean (including false). Native app-state retractions may emit nothing,
 * so these are the most recent distinct valid local observations, in arrival
 * order, not an authoritative current status preference list.
 *
 * The service must supply the actual current owner, physical socket and
 * generation at synchronous event entry; never call this with a stale socket
 * or caller-provided scope. No historical archive, provider getter, database,
 * aliases or inferred defaults. A scope change/loss erases older observations.
 */
export class CurrentObservedStatusMutes {
  private scope?: ObservedStatusMuteScope;
  private readonly rows = new Map<string, boolean>();

  clear(): void {
    this.scope = undefined;
    this.rows.clear();
  }

  synchronize(scope?: ObservedStatusMuteScope): boolean {
    try {
      // Copy private primitive context fields so later mutation of the caller's
      // scope object cannot silently transfer previously observed preferences.
      const current = scope && {
        socket: scope.socket,
        generation: scope.generation,
        ownerJid: scope.ownerJid,
        instanceId: scope.instanceId,
        selfLid: scope.selfLid,
      };
      if (!current || !validScope(current)) {
        this.clear();
        return false;
      }
      if (!sameScope(this.scope, current)) {
        this.clear();
        this.scope = current;
      }
      return true;
    } catch {
      this.clear();
      return false;
    }
  }

  observe(scope: ObservedStatusMuteScope | undefined, value: unknown): boolean {
    if (!this.synchronize(scope)) return false;
    try {
      if (!plainRecord(value)) return false;
      const id = ownData(value, 'id');
      const muted = ownData(value, 'muted');
      // Keep exactly the actual native primary identity. Never access idAlt,
      // infer a PN from LID digits, strip device suffixes or merge namespaces.
      if (!isPosterJid(id) || typeof muted !== 'boolean') return false;
      this.rows.delete(id);
      this.rows.set(id, muted);
      if (this.rows.size > maxObservedStatusMutes) {
        const oldest = this.rows.keys().next().value;
        if (typeof oldest === 'string') this.rows.delete(oldest);
      }
      return true;
    } catch {
      return false;
    }
  }

  project(scope?: ObservedStatusMuteScope): ObservedStatusMutesResult | undefined {
    if (!this.synchronize(scope)) return undefined;
    // Detached fresh records; [] means no recorded observations for this
    // current scope, never that every poster is unmuted.
    return { observations: Array.from(this.rows, ([id, muted]) => ({ id, muted })) };
  }
}
