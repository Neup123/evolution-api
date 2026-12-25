# Campaign dispatch

The PostgreSQL campaign worker is disabled unless `CAMPAIGN_DISPATCH_ENABLED=true`. Start it only after the pending shared-cap work and deployment acceptance checks are complete. A PostgreSQL advisory lock limits campaign worker ticks to one process at a time; it does not provide a shared cap with other outbound traffic.

For scheduling, import each recipient with an IANA `timezone` and a `location` object containing numeric `latitude` and `longitude`. Both must describe the recipient's actual location; calling codes do not establish location. Missing, invalid, or unsupported locations fail closed. Latitudes at or beyond 60 degrees fail closed. Contact-derived recipients need the same data merged into their campaign recipient record before dispatch.

The local Shabbat guard blocks from 18 minutes before Friday sunset through the later of 72 minutes after Saturday sunset or solar nightfall at 8.5 degrees below the horizon. Missing solar events block sending. The guard is deliberately conservative, is not a general Jewish holiday calendar, and cannot determine the person's location or local custom. Queue delivery rechecks the dispatch switch, campaign state, local sending window, Shabbat and opt-out; paused, cancelled or unresolved queued items remain pending.

Set the poll interval, local sending hours, pacing and circuit-breaker values using the `CAMPAIGN_*` variables in `.env.example`. The per-number campaign participation policy and the existing outbound safety policy must also be configured. The campaign planner currently counts all core sends and queued messages conservatively; the specified cold-opening cap and its shared enforcement are not yet complete.

For a synthetic check, run the campaign unit suite and `npm run test:outbound-queue:postgres` against a disposable migrated PostgreSQL database. The PostgreSQL test holds queue admission open on one connection, checks visibility from another, then reconciles the result before the dispatcher receives the admission receipt. It never contacts WhatsApp. It does not certify real WhatsApp delivery, multi-process cap enforcement or production location data.
