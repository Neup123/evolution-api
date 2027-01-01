# Evolution API Baileys 7 guide

This fork exposes the installed Baileys 7 socket API as stable HTTP routes while preserving Evolution API's existing routes. Use the live Swagger UI at `/docs` for a form-based request editor; its source file is [`openapi.yaml`](./openapi.yaml).

Webhook responses have their own interactive **AsyncAPI** reference at `/webhooks/docs`. It documents all 49 event POST bodies, field types, enum options, examples, and n8n expressions. Its source is [`asyncapi.yaml`](./asyncapi.yaml), with an easier introductory guide in [`webhooks.md`](./webhooks.md).

Credential and logging behavior is covered in the [security and log-redaction guide](./security.md). Evolution API 4.1.1 redacts credentials and serialized request bodies before any structured value reaches the logger; this protection is not retroactive, so rotate any credential that appeared in older logs.

Regenerate the webhook contract after event changes with `npm run generate:webhook-docs`, validate it with `npm run audit:webhook-docs`, and render the self-contained site with the official AsyncAPI HTML template:

```bash
npx @asyncapi/cli generate fromTemplate docs/asyncapi.yaml @asyncapi/html-template@3.5.4 --output docs/webhooks --param singleFile=true --force-write --no-interactive
```

## Upgrade and verification records

Current review (draft only, no release authorization):

- [Baileys 7.4 security-core draft (#196)](./baileys-740-security-core.md)
- [Exact 7.4 security dependency closure](./baileys/7.4.0-security-dependency-closure.md)
- [Benchmark methods, measured dependency-only comparison and limitations](./baileys-benchmark.md)
- [Proof-only cleanup audit (#197)](./baileys-740-cleanup-audit.md)

Historical version-specific records (not the present dependency pin, workflow target or acceptance evidence):

- [Baileys 7.2.4 / Evolution 5.6.2 upgrade](./baileys-7.2.4-upgrade.md)
- [Baileys 7.2.2 / Evolution 5.6.1 upgrade](./baileys-7.2.2-upgrade.md)
- [Baileys 7.2.1 acceptance](./baileys-7.2.1-acceptance.md) and [remaining acceptance ledger](./baileys-7.2.1-release-blockers.md)
- [Historical 7.2.0 clean rollback candidate](./clean-v5.5.2-acceptance-matrix.md)
- [Historical staging/rollback evidence and retained safeguards](./baileys-staging-rollback.md)

See the [campaign dispatch guide](./campaign-dispatch.md) for scheduling, location requirements, verification and current limits.

## Start here

1. Create and connect an Evolution API instance.
2. In Swagger, choose **Authorize** and enter the global API key. Swagger sends it in the `apikey` header.
3. Use a typed, grouped Baileys route. Swagger shows each method argument as a separate named input. Known enum values are dropdowns, primitive arrays accept repeated values, and structured inputs accept JSON. Positional `args` JSON is not needed.

`GET /baileys/methods/{instanceName}` returns the authoritative method registry for the installed version. The [generated method-contract tree](./baileys/README.md) illustrates the named request fields and response schema for all 135 methods.

## Baileys routes

| Group | Purpose |
| --- | --- |
| `communities` | Community membership, groups, invites, and settings. |
| `business` | Business profile, catalogs, products, and collections. [Catalog repair and image replacement](baileys-catalog-repair.md). |
| `messages` | Messages, media, receipts, calls, and history. |
| `newsletters` | Channels/newsletters, subscribers, reactions, and metadata. |
| `groups` | Group creation, participants, invitations, and settings. |
| `account` | Profile, privacy, presence, contacts, labels, and quick replies. |
| `advanced` | Protocol-level, cryptographic, query, and binary operations. |

Community operations require the parent community JID. A normal group should use the corresponding Group operation. When a subgroup is supplied to `communityMetadata`, the API returns a clear error containing its parent community JID instead of an internal Baileys parser error.

Every typed route has this shape:

```text
POST /baileys/{group}/{method}/{instanceName}
```

For example, remove a participant from a community:

```json
POST /baileys/communities/communityParticipantsUpdate/my-instance
apikey: YOUR_GLOBAL_API_KEY

{
  "jid": "120363000000000000@g.us",
  "participants": ["5511999999999@s.whatsapp.net"],
  "action": "remove"
}
```

Evolution API 3 exposes only the typed grouped routes. The older `POST /baileys/{method}/{instanceName}` route with `{ "args": [] }` was removed as a breaking change. For bytes, use `{ "$base64": "AAECAw==" }` in requests and expect the same envelope in responses.

## Local-first reads

Eligible reads use a persistent, instance-scoped database snapshot before contacting WhatsApp. A missing, expired, or method-relevant empty snapshot is refreshed from WhatsApp and saved. Add `live=true` as a query parameter or `"live": true` to a JSON body to force a refresh. The response body is unchanged; grouped Baileys routes expose `X-Evolution-Data-Source: local|live` and, for cached responses, `X-Evolution-Data-Age`.

See the [local-first read-through reference](./local-first-reads.md) and [complete instance-settings reference](./settings.md) for the method matrix, every setting, identity rules, invalidation behavior, migration sequence, examples, and rollback guidance.

Automated outbound sends use the independent per-instance [automation safety and pacing policy](./outbound-automation-safety.md). It provides content-preserving typing indicators, rolling minute/daily limits, quiet hours, suppression and optional recipient allowlisting, configurable exact/near-duplicate blocking, failure circuits, persistent audit records, and a durable cooldown queue for text messages. It never rewrites message text or attempts to conceal automation.

Username-only contacts and server-issued LIDs are documented in [WhatsApp username and LID identities](./username-lid-identities.md), including send/moderation examples, validation codes, compatibility, and test commands.

The local `Message` table now distinguishes a provisional API send from WhatsApp server acceptance and recipient delivery, deduplicates future events by WhatsApp message ID, and reconciles PN/LID aliases without rewriting either identity. See [Operational message integrity](./message-archive-integrity.md) for every field, state transition, search response, migration rule, and workflow requirement.

Message revocation automatically detects connected-account messages versus group-participant messages, uses admin deletion when permitted, and waits for WhatsApp acknowledgement before reporting success. See [Delete a message for everyone](./delete-message.md) for ownership rules, permissions, request examples, response fields, and n8n mappings.

Instance restart/connect behavior and immediate multi-webhook runtime application are documented in [Runtime actions and webhook reloads](./runtime-actions-and-webhooks.md). For teaching and defense, [Defensive detection of automation disguise](./defensive-automation-detection.md) describes typo/cadence evasion signals and countermeasures without providing a production evasion engine.

Configure global defaults with `DATABASE_READ_THROUGH_ENABLED`, `DATABASE_READ_THROUGH_TTL_SECONDS`, and `DATABASE_READ_THROUGH_TTL_OVERRIDES`. Configure each instance's TTL and method overrides under **Manager → Instance → Settings → Local data cache**. A live refresh failure is returned to the caller; stale data is never substituted silently.

The v3 migration recreates `IsOnWhatsapp` as an instance-scoped table and therefore clears the old unscoped number cache. It also creates `LocalReadSnapshot`. Apply the PostgreSQL or MySQL migrations before starting v3.

## WhatsApp archive

Evolution API v4 adds an optional PostgreSQL-only, encrypted, append-only WhatsApp archive. It is separate from the mutable operational tables, survives operational instance deletion, supports inherited capture/media policies, and exposes preview-confirm purge operations that leave signed tombstones. Capture types, media mode, retention intent, and purge controls are available under **Manager → Instance → Settings → WhatsApp archive**. The archive administration key remains only in page memory. See the [complete archive API, schema, policy, purge, backup, and recovery reference](./archive.md).

Methods that require process-local streams, callbacks, or socket lifecycle control are intentionally excluded. In particular, use media values accepted by `sendMessage`, product, newsletter, and profile-picture operations instead of calling Baileys's internal `waUploadToServer` function directly.

The manager's **Webhooks** page provides an **Add webhook** button, named and collapsible webhook cards, independent event selectors for every webhook, and the complete event list below. Its sidebar links open this server's Swagger, webhook event reference, and this fork's documentation.

## Multiple webhooks per instance

`POST /webhook/set/{instanceName}` and `GET /webhook/find/{instanceName}` remain unchanged for existing integrations. Use these routes for multiple destinations:

```text
POST /webhook/set-many/{instanceName}
GET  /webhook/find-all/{instanceName}
```

`set-many` atomically replaces the destination list:

```json
{
  "webhooks": [
    {
      "enabled": true,
      "url": "https://automation.example/webhooks/whatsapp",
      "events": ["MESSAGES_UPSERT", "GROUP_PARTICIPANTS_UPDATE"],
      "headers": { "Authorization": "Bearer example" },
      "byEvents": false,
      "base64": false
    },
    {
      "enabled": true,
      "url": "https://audit.example/events",
      "events": [],
      "byEvents": true
    }
  ]
}
```

An empty `events` list means all supported events. With `byEvents: true`, a `MESSAGES_UPSERT` delivery uses a suffix such as `/messages-upsert`.

The migration copies every legacy `Webhook` row into `WebhookEndpoint` with the same ID. Updating the legacy one-webhook route keeps its corresponding destination synchronized, so existing instances need no reconfiguration.

## Baileys event coverage

All events exposed by the installed Baileys event map are available for local and global webhooks, except `contacts.set`, which Baileys 7 no longer emits. In addition to the established message, contact, chat, group, call, label, presence, and connection events, the API relays history status, LID mapping, media updates, reactions, receipts, group join requests/member tags, blocklist updates, newsletter events, message capping, chat locks, and settings updates. `CREDS_UPDATE` contains only instance metadata and never credentials.

For blocklist snapshots, mutations, LID/phone-number mapping requirements, and
the exact `BLOCKLIST_SET` and `BLOCKLIST_UPDATE` cache semantics, see
[WhatsApp blocklist behavior](webhooks.md#whatsapp-blocklist-behavior).

## Baileys references

This is a REST adapter, not a replacement for Baileys behavior. See [Baileys documentation](https://baileys.wiki/) for JIDs, events, and protocol concepts, and the [Baileys repository](https://github.com/WhiskeySockets/Baileys) for source-level details and migration notes. Baileys is unofficial; use WhatsApp automation responsibly and in line with WhatsApp's terms.

- [Settings templates and precedence](./settings-templates.md)
