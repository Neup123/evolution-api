# #198 seventh bounded community subgroup counts (draft)

Base: API #208 `023d097655b0658484f62f74a2a1d80eeda2c096` (Baileys 7.4.0 exact). This adds one dedicated, current known-community administrator read of provider-observed subgroup counts. It is not a directory, member roster, invite lookup, group creation or membership action, owner/role change, quota/send permission, campaign dispatch or generic native-method expansion. No live provider/recipient test, upstream merge, license/heartbeat, deployment or new generic allowlist.

## Exact scoped request

`POST /baileys/communities/communitySubgroupCounts/{instanceName}` uses the existing per-instance and API key authorization guards. The required JSON body is closed and contains exactly one full `parentJid`, the selected community's canonical group JID (digits with optional `-digits`, ending `@g.us`, at most 100 characters, no whitespace). There are no query parameters, forms, caller-selected subgroup hint, child IDs, live/cache switch, raw native arguments or automatic discovery.

Synthetic example:

```json
{
  "parentJid": "120363000000000001@g.us"
}
```

This route deliberately uses a stronger admission boundary than arbitrary provider-visible community discovery. Before any fresh diagnostic lookup, an existing current-owner-scoped cache observation of the exact selected parent (at most one hour old) must already prove a real community parent (not an announcement subsection, linked child, pending-join preview or other ordinary group) and nonpending admin/superadmin membership of the current connected owner using the actual observed PN or LID identity. The bounded parent participant proof admits only an exact current self administrator and rejects duplicate/conflicting self rows or pending/error identity; these internal checks never expose a roster. The cache is an admission prerequisite only, never the result or fallback. This new counts-only proof requires the reviewed owner-scope marker recorded by an actual existing group metadata cache update after matching current open socket/owner/generation/instance and the observed self-LID value (including its absence) before and after the provider read. The marker is bound to the current service lifetime with a fresh private nonce and exact generation/owner/instance/observed LID; an old legacy cache entry, earlier socket generation or previous service lifetime cannot authorize this diagnostic even if its timestamp is recent. Missing, stale, unmarked or unverified cache evidence (including disabled/unavailable caching) fails closed rather than changing cache settings or probing an arbitrary parent. No same-digits PN/LID inference, guessed parent, or broader discovery to repair missing authority. The implementation then re-reads exact current parent metadata via native `communityMetadata(parent)` and verifies the same current account/socket/generation/instance, community marker, explicit `missingParticipantIdentification === false` and admitted self administrator before the one chosen native counts call, and freshly verifies the same parent/admin authority after the counts call before returning any result. The exact native `<group><parent/>` parser shape carries the completeness marker used for this local authority proof; if the specialized `<community>` parser omits it or the provider reports incomplete identification, the route fails closed rather than infer complete administrator membership. All three native GETs (two parent proofs and one count read) share one bounded 60-second API wait and that same current owner/connection; no current outbound sendReady requirement or permission. The deadline does not prove a late underlying provider query was canceled. Loss of current scope or authority is not permission to display a different account's data. No implicit grant to child membership, subgroup administration or other operations.

## Minimized observed result

Successful HTTP 200 has `X-Evolution-Data-Source: live` only after the actual matching current read and proof. Its closed response is:

```json
{
  "method": "communitySubgroupCounts",
  "result": {
    "parentJid": "120363000000000001@g.us",
    "counts": [
      { "id": "120363000000000002@g.us", "participantCount": 0 },
      { "id": "120363000000000003@g.us", "participantCount": 18 }
    ]
  }
}
```

`result.parentJid` is the exact current requested/verified provider query context; it is not an independently returned parent ID or proof that the connected account belongs to any child. `counts` contains at most 100 actual unique canonical full subgroup JIDs distinct from the parent, in observed order, each with a nonnegative safe integer `participantCount` actually returned by the native provider read. A reported 0 is preserved; omitted or unverified group counts are not converted to zero. An actual empty native count edge list is a valid observation of an empty returned list only, not a confirmed empty community, exhaustive directory, zero population or membership claim. No reconstructed missing subgroup counts, sum/global total, hidden subgroup inference, names, member identifiers/rosters, owner/creator, membership request, invite or arbitrary provider information. No pagination or completeness guarantee is made by this bounded projection.

The exact Baileys 7.4.0 `lib/Socket/communities.js` implementation of `communitySubgroupCounts(parent, hint?)` sends the provider-scoped `COMMUNITY_SUBGROUP_COUNTS` read. This API never sends a caller hint. Native `edgeNodes` requires an actual edges array and valid observed group JIDs; each raw `total_participants_count` must be a nonnegative safe integer. The separate local projection/authority checks bound rows and preserve their actual values rather than using `communityFetchLinkedGroups` or `communitySubgroups` as a fallback. The selected parent metadata reads may naturally learn/update existing local native username and identity caches; the new route does not write an application group cache or expose raw metadata, participant identities or names, and performs no provider identity, member or role mutation. The existing guarded cache updater, not the new read route, records its prior-observation marker.

## Error and privacy boundary

Expected failures use the existing global exception envelope (`response.message` detail with `retryable:false`) and fixed safe codes, with no raw provider results, participant IDs, credentials or retry-delay field:

| HTTP | Fixed safe code | Message |
| --- | --- | --- |
| 400 | `community_admin_read_invalid_request` | Supply only one valid full community parentJid. |
| 400 | `community_admin_read_unavailable` | Current community subgroup counts unavailable. |
| 400 | `community_admin_read_unverified` | Current community subgroup counts could not be verified. |
| 409 | `community_admin_authority_unproven` | Current community admin authority could not be verified. |

Existing authentication/instance guard failures remain. Unknown, stale, malformed or excessive results are not returned as partial successes, fabricated zeroes or unrestricted access. No automatic alternative account, retry, broader query, cache result, new subgroup join, role change or send operation.

## Deliberately deferred or already present

The existing generic 135 methods and their request fingerprint keep `groupRequestParticipantsList`, `communityRequestParticipantsList`, invite-code/info, group/community settings, `communityMetadata`, `communityFetchLinkedGroups`, `communityFetchAllParticipating`, etc. No duplicate route is needed for those established operations. Existing dedicated groupMetadataBatch is distinct. The newer native `communitySubgroups` directory is deferred: it reconstructs `parentGroupId` from the requested parent and turns absent several provider properties into false/defaults, which must not be presented as independently observed directory facts. Native richer private invite/admin report/suggestion/applicant reads and membership/owner mutations are not incidentally exposed. No new webhook event, generic route, runtime overlay route, or standalone HTML render is claimed; authoritative generated OpenAPI and community group guide add only the exact counts route.

Manager #19 `edbe4cd1b9523ff644c58138c3fd7fb447d24c5e` is a separate checked individual composer draft, with the exact pin planned as a separate gitlink-only commit; the counts operation adds no Manager directory or community-membership/action UI. Its one independently passed synthetic Node composer group does not certify this new provider read or connected UI acceptance.

Synthetic contract, guarded route and owner-scoped provider-method fixtures are intended to verify the closed bounded wire, current exact proof and minimized actual counts with fake native dependencies. They are not live provider acceptance, real current member/admin proof for a production group, full CI/build, UI registration, n8n package publication or deployment.
