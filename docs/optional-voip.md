# Optional VoIP (#80)

Internal adapter only, not loaded by production or exposed via routes. Uses Baileys v7.2.0 upstream createCallManager, IncomingCall.accept/reject, entersState, call.hangup, manager.destroy and raw PCM player/receiver API. Upstream tag declares baileys-voip 0.1.1 and node-datachannel >=0.33.6; both exact published packages and their native imports were verified in disposable Node 24 Alpine.

## Adapter contract

One explicitly accepted incoming direct audio call; no auto-answer, recording, group/video/outbound calling or URLs. A caller must authorize the operation and confirm media consent. PCM is s16le, mono, 16 kHz. Outgoing playback is capped at 10 minutes and 19,200,000 bytes; a second incoming audio subscriber is rejected. Media errors stop playback without automatically hanging up the call. Remote end, local hangup and socket disposal release both media streams and unsubscribe the player.

| Current state | Event | Next state | Owner and side effects |
|---|---|---|---|
| unattached | explicit attach when enabled | idle | adapter creates one manager |
| idle | explicit valid offer answer | accepting | adapter reserves operation |
| accepting | native active and still owned | active | adapter registers native ended listener |
| accepting | timeout/failure/disposal | idle or disposed | native hangup attempted, no late active call |
| active | native ended | idle | release matching call and media |
| active | explicit hangup | hanging up | block new media, stop streams |
| hanging up | native ended / hangup succeeds | idle | release matching call |
| hanging up | hangup fails without native end | active | allow explicit recovery, do not claim remote end |
| any | destroy | disposed (terminal) | idempotent manager destruction, no reuse |

The native CallStatus values are authoritative; adapter ownership is `active`, operation serialization is `busy`, and `disposed` is terminal. `release` is the single ownership cleanup path. Reuses the native ended event and player/receiver APIs from the v7.2.0 tag, not a second socket or a recording service.

## Evidence and exclusions

Five synthetic Node 22.16.0 tests passed with exact source blob `70215869c4ca35dfba835ec8acb7500f026a33fc` and test blob `b2bcd3b1288ff28e38b5b72cb741e736c84bf705`. Covered explicit answer/reject, group/video refusal, consent, remote end, cleanup, disposal race and byte limit/source errors. This is not a native package build or live call.

Before wiring a per-instance socket owner, verify exact published baileys-voip and node-datachannel versions, native Docker/FFmpeg support, cleanup on disconnect and interaction with existing rejectCall. Test audio on disposable consenting devices. Manager owns stanzas; do not attach alongside conflicting reject handlers. Native resource and authorization gates block route exposure. No dependency added before registry verification.

Sources: [v7.2.0 call documentation](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/docs/calls/overview.mdx), [package manifest](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/packages/voip/package.json), [Call](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/packages/voip/src/call.ts), [receiver](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/packages/voip/src/receiver.ts).

Coolify [probe evidence](../test/evidence/clean-v5.5.2-provider-parity-fifth.json): `npm view` returned 0.1.1 and 0.33.6, install of the two pinned packages with Baileys 7.2.0 completed, native imports loaded, FFmpeg reported its version, and `VOIP_PROBE_EXIT=0`. No manager, WASM call engine, account or media call was exercised; the root lock and production image still need deliberate integration.

## Transport lifetime and per-socket owner

The upstream manager owns call stanzas and already handles connection-close events. Its native socket-end hook can own final disposal. The Evolution adapter must additionally abort any pending answer state wait on a connection end, release locally owned media immediately, and not treat late answers as current. A reconnect keeps the manager only while it belongs to the same socket; terminal destruction is irreversible.

| Owner state | Event | Next state | Side effects |
|---|---|---|---|
| empty | attach explicitly permitted socket | attached | create one adapter; register connection and socket end hooks once |
| attached | repeated attach for same socket | attached | reuse; no duplicate hooks or stanza owner |
| attached | transport close | attached | abort pending answer, release media, invalidate old connection generation |
| attached | terminal socket end | disposing | reject new operations, await adapter destruction |
| disposing | destruction succeeds | empty | a new socket may attach |
| disposing | destruction fails | blocked | do not install competing stanza owner |
| any | disabled or conflicting legacy call ownership | unchanged | reject attachment; no silent takeover |

Native runtime must be explicitly installed and the exact versions verified in a disposable build before service/route wiring is accepted. No runtime exposure is added by the owner helper alone.

The owner helper is implemented in `src/utils/optional-voip-owner.ts`; 11 local synthetic tests passed with exact blob hashes and standalone strict TypeScript ([evidence](../test/evidence/clean-v5.5.2-voip-owner.json)). The state wait is abortable on connection close, but the upstream accept promise itself is still awaited. No service integration, route exposure, recording or live call is verified. Full native lock/image and service lifecycle checks remain mandatory.
