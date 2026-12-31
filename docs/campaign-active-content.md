# Active campaign content revisions

The existing complete-definition `PATCH /campaigns/:id` remains draft-only, with all prior safety and history restrictions. The dedicated authorized `PATCH /campaigns/:id/content` permits running or paused campaigns to edit **future message copy** without changing their safety, sender, routing, or recipient eligibility.

## Wire contract

`GET /campaigns/:id` adds `editability.contentEditable` and an opaque `contentRevision` (null for the original/legacy revision). Send the exact returned revision, all existing primary language body strings, and optional alternate inbound body strings with exactly their existing locale keys:

```json
{
  "expectedRevision": null,
  "templates": { "en": "Updated list message", "he": "Updated Hebrew body" },
  "inboundTemplates": { "en": "Updated existing alternative message" },
  "optOutLines": { "en": "For removal reply STOP." }
}
```

Omit inboundTemplates to keep existing alternate bodies unchanged. The optional optOutLines object is a partial map of **existing primary locales**: each supplied value must be a nonblank single line, contain an existing literal response keyword and only allowed variables. It cannot remove/disable the mandatory footer or change keywords; editing a fallback must not silently change another unedited active locale. No new language, variable default, preview setting, button, inbound mode, target, number setting, hard limit, timing, name, or safety setting is accepted. A stale revision or nonactive lifecycle returns 409; invalid shape/copy returns 400. A successful response and fresh detail GET expose the persisted raw body/footer copy and new revision; a no-op keeps its revision.

## Cutover and history

The definition JSON row is updated under a PostgreSQL row lock with a client revision compare-and-set. Existing ownership, outcomes, webhook receipts and all non-copy fields are preserved. The dispatcher supplies its observed revision (including null) to the existing durable reservation; the reservation transaction obtains a competing share lock on that same row and refuses a superseded prepared message before inserting a reservation. The worker exits a stale tick and reads the new definition on its next tick. No migration or worker/dispatch setting change is required.

The new copy applies to recipients not yet durably admitted at the successful edit's cutover. Already admitted, dispatching, queued, uncertain, or historically sent records are not rewritten/released/re-enqueued by a content edit. New reservations record the admitted revision; replaced raw bodies and immutable selected raw footer snapshots (including inherited/default copy) are stored privately for audit and queue proof inside existing JSON. Detail GET exposes only the current revision token, not private revision history or snapshots. The actual recorded message remains the authoritative sent history.

## Footer normalization

The renderer appends one mandatory effective opt-out line. It strips full known configured/default sentence copies at line or clear sentence boundaries, allowing Unicode normalization, case, punctuation, and wrapped whitespace. It does not remove arbitrary keywords or guess paraphrases; a manually authored distinct footer is deliberately moved from body to its dedicated field in an explicit authorized content edit. The known standard copy is also removed when a different custom footer is selected.

Existing queued text is not persistently edited. Immediately before delivery, metadata-bearing campaign payloads normalize only full duplicates of their own already-admitted protected suffix. A missing or mismatched suffix is held rather than guessed. When older metadata is absent, recover only a static validated footer from the admitted revision's preserved raw snapshot or explicit old configured line; a revision-zero packaged default without that proof must already be present as the exact suffix, otherwise hold. A later content edit is never substituted for an admitted queued message. Queue admission, caps, all normal safety checks and receipt correlation remain unchanged.

## Synthetic acceptance

- `active campaign content HTTP edit preserves sealed fields and revisions`: authorized create/detail, accepted exact text+footer, all safety/identity fields unchanged, invalid/stale/mixed fields rejected, history not exposed, old queued/sent records unchanged; paused eligible, cancelled sealed.
- `active campaign content reservation fence rejects a stale prepared tick`: already admitted queue snapshot retained, worker's prepared old copy is rejected after edit wins, fresh later recipients receive new copy and unchanged limits.
- `PostgreSQL active campaign content edit and admission serialize across connections`: actual transaction-lock race on disposable data and independent sessions, persisted revisions/history, stale reservation denied, concurrent reservation either admitted before edit or rejected.
- `campaign opt-out canonical footer removes only complete known copies`: actual en/he/el rendering with whole/inline/wrapped and normalized copied lines, known custom/default copy, adjacent duplicates without losing body paragraphs, no semantic or bare keyword deletion, queued protected suffix and historical static proof.

These tests use synthetic fixtures; this document does not assert execution or any production approval. No live WhatsApp send, dispatch change, merge, or deploy follows from an edit to this draft.
