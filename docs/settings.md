# Instance settings reference

The manager displays these values under **Instance → Settings**. `GET /settings/find/{instanceName}` reads them and `POST /settings/set/{instanceName}` replaces the supplied values.

| Setting | Type | Meaning |
|---|---|---|
| `rejectCall` | boolean | Reject incoming WhatsApp calls. |
| `msgCall` | string, optional | Message sent when a call is rejected. |
| `groupsIgnore` | boolean | Ignore incoming group messages. This also prevents those ignored events from reaching normal processing. |
| `alwaysOnline` | boolean | Keep account presence online while connected. |
| `readMessages` | boolean | Mark incoming messages read automatically. |
| `readStatus` | boolean | Mark viewed status posts read automatically. |
| `syncFullHistory` | boolean | Request the history WhatsApp makes available during a new pairing. It cannot guarantee recovery of all older WhatsApp history. |
| `wavoipToken` | string, optional | WA VoIP integration token. Changing it reconnects the socket. |
| `localReadTtlSeconds` | integer or null | Default lifetime, in seconds, of this instance's reusable PostgreSQL read snapshots. Range 0–2,592,000; null uses the environment default. |
| `localReadTtlOverrides` | object or null | Exact method-name to TTL map, such as `{"groupMetadata":3600,"fetchStatus":60}`. It takes priority over the instance default. |
| `automationSafety` | object or null | Optional outbound safety, pacing, quiet-hours, suppression, duplicate, failure-pause, and audit-retention policy. Independent safeguards apply safe defaults; typing and same-recipient wait values default to zero. |

The local-read precedence order is method override for this instance, instance default, environment method override, and environment default. `live=true` always bypasses a snapshot. Missing, expired, and method-relevant empty results fetch WhatsApp live and save the observation.

Archive capture and purge settings are separate because they require `ARCHIVE_API_KEY`. They appear lower on the same manager page and are fully documented in [the archive reference](./archive.md).

Configure `automationSafety` through **Settings Templates** and assign templates under **Instance → Settings**, or set unbound instance values through the API. The policy includes the unique new/dormant-recipient quota and its inactivity window. The wait values determine pacing; the retired master switch is not accepted in new payloads. See the [full policy reference](./outbound-automation-safety.md), including defaults, relationship semantics, bounds, response behavior, and examples.

## Mistakes generator

`mistakesGenerator` is an optional outbound-text transformation. It is disabled by default.

```json
{
  "mistakesGenerator": {
    "enabled": true,
    "minLetters": 1,
    "maxLetters": 2,
    "probability": 35
  }
}
```

For each eligible send, `probability` is the integer percentage (0-100) that the transformation runs. It changes a random count between `minLetters` and `maxLetters`, capped by the safe eligible letters in the message. Replacements come from adjacent keys in the detected Latin, Hebrew, Cyrillic, or Arabic keyboard row and preserve uppercase letters.

URLs, bare domains such as `wikipedia.com`, email addresses, mentions, and phone-like identifiers are protected as whole tokens. Quoted keys, mentions, link-preview options, and other message metadata are not changed. Messages with no safe eligible letters are sent unchanged.

Settings Templates may provide the same object. Explicit request template, contact/group binding, and instance binding follow the normal template hierarchy; without a template value, the instance setting is used.
