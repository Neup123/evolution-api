# Archived message identity and retry fallback

The socket's legacy `getMessage` callback uses the existing Message table, scoped by instance and canonical WhatsApp message ID with a provider-compatible legacy JSON lookup. It requires the requested primary chat and explicit fromMe direction to match the archived key. When a participant is supplied, it must match an archived participant or its stored alternate. Only aliases already recorded on the archived row/key are accepted. Request-supplied alternate identifiers cannot redirect the lookup. Ambiguous or missing matches return undefined; no synthetic empty conversation is returned. Existing API calls that previously accepted ID-only keys retain unique instance-scoped lookup, but supplied primary fields must agree.

The existing message update handler uses the same lookup before persisting a status/update to an archived row. Legacy base64 message secrets are hydrated to 32-byte buffers without discarding other message/context fields. No key material is added to logs or response schemas. Group-admin delete policy remains in the existing message-key service.

## Verify

`node --experimental-strip-types --test test/archive-message-key-resolution.test.ts` exercises the actual selection and hydration functions against synthetic rows. Run full build and archive/delete suites in the integration batch, then verify both Prisma providers, recovered edits/revokes/reactions and actual self-device retries using stable Baileys. Missing aliases fail closed until authoritative mapping is recorded; no claim that all live LID forms have been exercised. No schema migration; revert to the prior image for rollback.
