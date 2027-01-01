# #198 tenth instance-create event catalog parity (draft)

Base: API #211 `1dfc7dcf3f7901021d536a8926e01c95437f9455`. This is a narrow existing `POST /instance/create` input-validation correction: use the actual 49 admitted backend event IDs, including `GROUPS_UPDATE` rather than the stale typo `GROUP_UPDATE`. No new event, event transport, destination, setting default, instance lifecycle operation or generic Baileys capability is added.

## Exact existing inputs

The four legacy flat creation fields `webhookEvents`, `rabbitmqEvents`, `natsEvents` and `sqsEvents` previously duplicated a stale 26-entry list. The dedicated create-only validator now uses the same canonical ordered `EventController.events` list as the existing post-create event-setting validators. That list has 49 distinct IDs, matching the existing uppercase names of `Events` and the existing event contracts. No independent new allowlist, provider inference or unsupported native event is added. Every explicitly supplied event array must contain strings from that exact catalog; unknown, misspelled or wrong-case identifiers (including `GROUP_UPDATE`, lower-case wire event names or native-only `status-mute.update`) are rejected, not silently mapped, dropped or normalized. Array ordering, duplicate acceptance, optional omission and the existing empty-array bound are not altered.

The actual current `InstanceController.createInstance` passes the merged instance input to `EventManager.setInstance`. That code consumes the existing nested configuration objects `webhook`, `websocket`, `rabbitmq`, `nats`, `sqs`, `pusher` and `kafka`. Their optional `.events` arrays are now checked against the same source too, through one separate optional nested-property schema composition (`allOf`), with no additional required fields, unrelated-property restrictions, defaults or new field coercion. The top-level guided-form property list remains unchanged apart from the four flat enums: adding the nested names there would cause the existing form coercer to assign missing body fields as own `undefined` values and overwrite existing query objects. The separate composition preserves the historical merge and still validates nested JSON event arrays. Event-only validation also checks the effective merged query/body data before the create controller can perform side effects, preserving the existing body-over-query precedence. This prevents a caller from supplying an unadmitted event ID only via a nested object or query input that the controller consumes but the old body validator did not cover.

Synthetic request fragment (a validation example, not authorization or instruction to create an instance or connect an actual destination):

```json
{
  "instanceName": "synthetic-fixture",
  "webhook": {
    "events": ["MESSAGES_UPSERT", "GROUPS_UPDATE", "MESSAGES_REACTION"]
  }
}
```

This shows the exact nested existing path for event ID selection only; a real destination requires the other existing configuration and authorization. The four legacy flat fields remain accepted for compatibility as validated inputs; no new translation from flat inputs to nested provider configurations, nor mapping from `webhooks[]`, is introduced by this correction.

## Existing enablement and omission semantics are unchanged

This is validation, **not automatic event subscription or delivery**. Existing instance creation invokes the configured event-controller paths only when their corresponding nested configuration is present/truthy. The existing `EventManager.setInstance` passes `enabled: true` on those paths, even if a nested caller supplied a false flag; this draft does not change or reinterpret that behavior. A provided empty event list in an enabled path can mean the entire existing catalog, not “subscribe to no events.” The existing webhook setter also defaults a missing list to the catalog when enabled; other existing controllers that read `.events.length` may reject or fail an omitted list under their historical behavior. There is no new wildcard, implicit `events` array, toggle, destination, subscription, migration or reconfiguration of any existing instance. The caller should not include a nested destination object merely to signal preferences without intending the existing creation side effects.

The existing API-key and instance guards remain; the event validation failure takes the existing bad-request path before the instance create controller. No newly returned event payload, credentials, webhook headers, status-mute observation, provider delivery evidence or identity is exposed. Sensitive existing event payloads and existing global integration/delivery settings retain their own authorization and behavior; acceptance of an event ID is not a guarantee of emission or delivery.

## Isolated contract and verification

The original shared `instanceSchema` is used by 50 other generated runtime operations (including unrelated integration find/delete routes); it remains unchanged. Only the new `instanceCreateSchema` is selected by the existing POST create route. The generated runtime OpenAPI overlay keeps all 208 operations with one changed record, the existing `POST /instance/create` operation's dedicated validator name, four revised flat event enums and one nested-property `allOf` composition in both its JSON and guided-form schemas. Other top-level properties and existing form coercion are unchanged. The authoritative native OpenAPI, all 135 generic Baileys methods/request fingerprints, AsyncAPI event names/wire shapes, post-create destination schemas, existing enablement/empty/omission behavior and previously admitted legacy fields remain unchanged.

Focused contract and synthetic route checks are intended to compare this input validation with the actual backend catalog, preserve optionality and unrelated fields, reject the typo and other non-admitted names in both flat and nested effective create input, and keep invalid input out of the side-effecting controller. They are not a real instance creation, account pairing, webhook delivery, provider or integration acceptance, production change, deployment or release claim.
