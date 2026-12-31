# Settings templates

Settings templates are live shared settings for local-data-cache behavior and Automation Safety & Pacing. General instance behavior (`rejectCall` through `readStatus`) and WhatsApp Archive configuration remain instance settings.

## Precedence

The highest applicable level supplies settings, subject to the instance-number safety floors:

1. per-request `settingsTemplateId`
2. group or contact assignment matching the request recipient
3. instance default assignment
4. existing instance settings and server defaults

Editing a template changes subsequent requests for every binding that references it. Assignments never copy template data. Instances with no template binding retain their explicit instance values and use safe defaults for missing values. Request or contact/group settings cannot relax number-level rate limits, suppression, quiet hours, or minimum wait bounds. Campaigns inherit the number policy and may tighten its limits. There is no automation-safety master switch; a legacy stored switch is ignored, while explicit settings are preserved.

## API

Global template operations use the API key:

- `POST /settings-template/create`
- `POST /settings-template/edit`
- `POST /settings-template/duplicate`
- `DELETE /settings-template/delete`
- `GET /settings-template/list`

Instance-scoped assignment operations additionally use the instance guards:

- `POST /settings-template/assign/{instanceName}` with `{ "templateId", "scope": "instance|group|contact", "target"? }`
- `DELETE /settings-template/unassign/{instanceName}` with `{ "scope", "target"? }`
- `GET /settings-template/bindings/{instanceName}`

`target` is omitted for an instance default. Group targets must be full `@g.us` JIDs. Contact targets must be full non-group WhatsApp identifiers. Send-message requests can supply `settingsTemplateId`; local-read requests can supply it as a query parameter.

Example:

```json
{
  "name": "careful outreach",
  "settings": {
    "localReadTtlSeconds": 120,
    "automationSafety": {
      "rateLimit": { "recipientPerMinute": 2 },
      "typing": { "minMs": 400, "maxMs": 1200 }
    }
  }
}
```

### Campaign opt-out pause

The instance-bound template's optional `campaigns.optOutPausePercent` is a finite numeric percentage (greater than 0 and at most 100). Omit the field for the safe 5% number default; neither omitted settings nor missing template bindings are rewritten. An explicitly invalid persisted value is held for correction, not silently defaulted. A campaign may only tighten this number policy. See [campaign dispatch protection](./campaign-dispatch.md).

### Mistakes generator

Templates may include `mistakesGenerator` with `enabled`, `minLetters`, `maxLetters`, and `probability` (0-100). When present, it overrides the instance Mistakes Generator for sends resolved through that template. Protected URL/domain, email, mention, and phone-like tokens are never changed. See [instance settings](./settings.md#mistakes-generator).
