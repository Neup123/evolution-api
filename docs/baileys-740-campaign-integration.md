# Baileys 7.4 and campaign-media integration candidate

This draft joins campaign-media PR #195 and the Baileys 7.4 stack through PR #214. It does not authorize release, change a running installation, or establish provider delivery. The paired Manager integration is Neup123/evolution-manager-v2#21.

The native send gate keeps the 7.4 socket/readiness generation check and the campaign-media synchronous connection/lease fence after the existing asynchronous policy and recipient checks. Typed location requests and campaign media have mutually exclusive admission contexts. Media retains one original admission, exact provenance, the immutable asset reference, opt-out footer, current sender protection and final delivery fence; unresolved acceptance remains uncertain. Location requests retain their explicit owner, warm-engagement and stored-parent checks. Audit cleanup must preserve unresolved location requests and media provenance concurrently; the added PostgreSQL test checks location retention on a database with the media migration.

Local validation of the merged sources: TypeScript `--noEmit` passed; a synthetic focused group passed four tests covering the media native forward, media revalidation, stored-location safety and stored-location native request. This does not cover all provider branches, external transport, every migration path, or recipient display. The source drafts' CI results do not prove this combined tree. Run the normal integrated exact-head CI and inspect failures before describing it as ready.

Still open: campaign reply buttons/list/poll (#193) and location/event/contact/catalog types (#194), typed API and Manager gaps (#198), complete language/accessibility and operator screenshots, migration/rollback and provider/recipient acceptance. Catalog campaign sending is not enabled by this integration; no seller identity or token binding is assumed. The n8n companion (#199) and shadow auth-store evaluation (#200) are independent open work. Human review and explicit release decisions remain required.

### Vendor connection guard

This fork does not emit the inherited Evolution usage telemetry. The legacy
`TELEMETRY_ENABLED` and `TELEMETRY_URL` variables have no effect, including on
existing installations. The default Chatwoot contact avatar no longer points at
an upstream-hosted image; an explicitly supplied logo is still honored. These
changes do not alter campaign dispatch, sender limits, WhatsApp authentication,
or opt-out behavior. The guard does not claim to audit every optional integration
or prevent a customer from explicitly configuring an external endpoint.
