# Native lifecycle opt-in on rollback baseline (#68)

`EVOLUTION_NATIVE_SOCKET_LIFECYCLE=true` is disabled by default. Stable 7.2.0 upstream owns reconnect scheduling (one bounded policy; no legacy reconnect or logout event from transport close). State: idle/closed -> connecting -> open; transient remote close -> closed/reconnecting; terminal/local close -> closed; explicit logout -> destroyed, then explicit credential cleanup. Registered 408 may retry; unregistered 408 does not. 515 restart has a bounded 30s grace for registered 401; forbidden, logged-out outside grace, conflict, mismatch and bad session are terminal. Eight attempts with bounded jitter. Construction is coalesced, stale socket events fenced, native connect is nonblocking for QR. Legacy VoIP ownership is incompatible with this opt-in. DB close recorded without raw error object. Default legacy behavior unchanged. Native watchdog, restart after explicit logout, full service recovery and real pairing must be verified before opt-in. Do not copy previous post-v5.5.2 reconnect PRs wholesale.

## Explicit restart and profile/privacy reload

With the opt-in flag, the controller sends an explicit restart to the native owner. The construction gate coalesces overlapping requests. Restart disconnects the same socket, checks ownership after the await, then starts it without waiting for QR/open. Profile/privacy refresh reuses the existing connection rather than constructing another socket; async refresh failures are handled. Native credential events save through the auth state captured by their socket, after checking ownership. These changes do not activate the flag, remove credentials or alter production. Full application state/DB race tests and live pairing remain required.

## Stop ownership and credential retention (implementation plan)

| State | Request | Outcome | Credential action |
|---|---|---|---|
| Connecting | QR limit reached | destroy local socket, clear QR, record closed; new explicit connect allowed | retain persisted auth; no remote logout |
| Open/connecting/closed | explicit logout | coalesce identical requests, fence socket events, attempt remote logout, destroy socket, record closed | remove credentials only after native logout returns; remote acknowledgement is not independently proven |
| Logout | remote logout throws | release stop fence; retain credentials | none |
| Logout | cleanup or DB close write fails | keep stop fence, surface failure, retry explicit cleanup | do not start a new socket over incomplete cleanup |
| Any native state | explicit removal | fence events, drain construction, destroy socket, then remove persisted data | removal only after local socket retirement |
| Any stop in progress | different stop operation | reject instead of racing | none |

The native stop gate coalesces identical operations and excludes different stop operations. The native construction gate remains the single construction/restart owner. QR refusal must not call the legacy monitor logout handler. The legacy mode is unchanged. No live account is used by these tests.
