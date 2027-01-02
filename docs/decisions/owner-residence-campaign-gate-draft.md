# Draft decision: owner-residence campaign gate (#244)

Status: preparation only. This decision is not implemented or approved for dispatch.

## Decision

Store an explicit owner residence (IANA time zone, latitude, longitude and the holiday-observance configuration needed by the chosen calendar) in Evolution-managed settings. An unset, invalid, unavailable or indeterminate value fails closed for automated campaign sending. The interface must explain how to configure it; never infer a residence from a server location. An explicitly identified manual reply remains outside this automated-campaign restriction.

Check Shabbat and holidays for both the owner and recipient against the same instant. Either blocked or unknown result blocks the automated send. Reuse the existing recipient solar calculation for its supported boundaries; the current weekly calculator alone does not calculate holidays and must not be presented as complete coverage.

## Rationale

Recipient-local time cannot protect an owner whose Shabbat or holiday begins earlier. A safe default must protect existing campaigns until residence is configured. Calendar reads and stored settings should be local; the calendar check requires no provider call.

## Integration obligations

Cover campaign admission, the queue-window recheck and the PostgreSQL pre-transport check (`dispatch.ts`, `queue-window.ts`, and `postgres-storage.ts`). The worker must read current settings so a queued item cannot bypass a change after admission. Verify manual reply paths independently; do not broaden the automated exception. Provide Manager editing and an actionable missing-configuration prompt. Test the incident, its mirror, a permitted ordinary date, manual reply and holidays on each side using real calendar calculations and synthetic settings. Explicitly verify timezone, observance-region and DST boundaries.

## Alternatives and way back

A fixed location is rejected: installations have different residences. Checking the owner only at admission is rejected: queued items can cross a boundary. A silent assumed location is rejected: it can allow prohibited sends. A future alternative calendar provider must be deterministic and fail closed on missing coverage; preserve the stored configuration and use an explicit migration or rollback rather than silently dropping the check.
