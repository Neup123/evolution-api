# Optional native VoIP (#80)

Experimental incoming direct audio calling via the existing Baileys 7.2.0 socket. Disabled by default; do not activate on production until disposable connected-device acceptance passes. Exact optional dependencies: baileys-voip 0.1.1 and node-datachannel 0.33.6. No second socket, auto-answer, recording, remote media URL, group/video answer or outbound dialing.

## Installation and enablement

1. Build the pinned package lock on the target platform. Verify native package imports, WASM initialization and native owner teardown using `test/native-voice-runtime.test.ts`. Optional installation can omit platform-incompatible packages; explicit activation then fails closed rather than falling back.
2. For a disposable Baileys instance only, configure `EVOLUTION_NATIVE_SOCKET_LIFECYCLE=true`, `EVOLUTION_NATIVE_VOIP=true`, and `EVOLUTION_NATIVE_VOIP_INSTANCES` as a comma-separated list of exact instance names. No wildcard matching. Restart/recreate the candidate process to apply environment changes.
3. Disable legacy rejectCall, msgCall and wavoipToken on the selected instance. Conflicting settings are rejected rather than silently changed. Nonselected instances keep their existing call behavior. The native manager owns the call stanza hook before the socket connects; generic raw rejectCall cannot compete with it.
4. To disable: remove the instance from the list or turn off the flag and restart the candidate process, then restore legacy settings if required. No database migration or recording store is added.

## Operator API

Authenticate with the existing instance or global API key. The path instance is authoritative; a query parameter cannot switch the target. All actions are scoped to that instance.

POST `/call/native/{instanceName}` with JSON:

| Action | Body | Result |
|---|---|---|
| List ringing offers | `{"action":"offers"}` | Sanitized offer IDs, caller JID when provided, group/video flags and supported flag |
| Answer incoming direct audio | `{"action":"answer","id":"CALL_ID","confirm":true}` | Native active call ID and peer |
| Reject | `{"action":"reject","id":"CALL_ID","confirm":true}` | Accepted operation; remote state not independently verified |
| Hang up | `{"action":"hangup","id":"CALL_ID","confirm":true}` | Accepted operation; remote state not independently verified |
| Play PCM | `{"action":"playPcm","id":"CALL_ID","confirm":true,"consent":true,"pcmBase64":"BASE64_PCM"}` | Accepted playback, not proof of completed playback |

For live audio receive, POST `/call/nativeReceive/{instanceName}` with `{"id":"CALL_ID","consent":true}`. The response is a live `application/octet-stream` body containing raw PCM s16le, mono, 16 kHz. Both directions are limited to 10 minutes and 19,200,000 bytes. One receiving subscriber per call. The stream closes on call end, disconnect, client closure or limit. No server-side audio recording, persisted file or remote download. Do not call media operations without the participants' permission.

Only a direct incoming audio offer can be answered. Group and video offers are visible but unsupported for answer; explicit reject remains possible. Outbound native call attempts are rejected rather than returning a simulated ID. The existing legacy offer endpoint behavior on nonselected instances is unchanged.

## Ownership and transitions

| Current state | Event | Next state | Owner and side effects |
|---|---|---|---|
| unattached | explicitly permitted socket attached | idle | one manager and native socket hook |
| idle | explicit valid offer answer | accepting | reserve operation; 30-second deadline covers native accept and active wait |
| accepting | native active and generation still owned | active | register native ended listener |
| accepting | deadline/failure/transport close | cleanup pending | reject caller promptly; fence new operations until unresolved native accept settles; hang up any late call |
| cleanup pending | native operation and cleanup settle | idle | release operation fence; native active map still prevents a second call if cleanup failed |
| active | remote end or transport close | idle | release matching call and both media streams |
| active | explicit hangup | hanging up | stop streams and block new operations |
| hanging up | native end or hangup returns | idle | release matching call |
| hanging up | hangup fails without native end | active | allow recovery; no claim of remote end |
| any | terminal socket destroy | disposed | abort pending answer, destroy manager, never reuse socket |
| disposed | disposal rejected | blocked | owner refuses replacement until process recovery |

`OptionalVoiceCalls.release` owns media cleanup; `OptionalVoiceSocketOwner` owns manager attachment and terminal disposal. One manager per instance, same socket on native reconnect, no competing stanza consumer. Native status is authoritative, in-process ownership only. If an upstream accept promise never settles, the call adapter stays fenced; a process restart can recover a stuck native runtime without claiming that remote state is known.

## Evidence and limitations

- [Synthetic adapter and owner evidence](../test/evidence/clean-v5.5.2-voip-owner.json): prior 11/11 tests; newer service/route fixtures require their own exact-commit results.
- [Alpine native engine evidence](../test/evidence/clean-v5.5.2-voip-native-runtime.json): pinned packages installed; actual WASM manager initialized, native PeerConnection export loaded, transport close and destruction removed listeners and stanza hook; zero network operations. This is not a call, relay connection or device rendering test.
- Require full candidate build/contract, API authorization and disposable consenting-device tests before enabling. Verify ringing, answer, reject, hangup, audio send/receive, timeout/disconnect/reconnect and cleanup. Group/video/outbound are explicitly unsupported. No release or live account certification.

Sources: [v7.2.0 call documentation](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/docs/calls/overview.mdx), [package manifest](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/packages/voip/package.json), [CallManager](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/packages/voip/src/manager.ts), [receiver](https://github.com/WhiskeySockets/Baileys/blob/v7.2.0/packages/voip/src/receiver.ts).
