# Baileys 7.3.0 and campaigns integration

This candidate combines the Baileys 7.3.0 upgrade with campaigns for one future deployment. It does not authorize a merge, publish, or production rollout. The application version is 5.6.5; the package lock now pins Baileys 7.3.1 and its registry integrity. The fork's post-install checks retain the native pairing, prekey deadline, media proxy, newsletter, revoke and catalog protections.

Before a future rollout, verify the final integrated commit and terminal CI, apply its PostgreSQL migrations, and publish a new GHCR image from that exact commit with the existing fork image workflow. Verify the immutable image digest and version/revision labels before deployment; preserve the previous image and database backup for rollback. Deploy the image once, keeping `CAMPAIGN_DISPATCH_ENABLED=false` on every process.

The campaign dispatcher must remain disabled while processes are upgraded and outreach enforcement has run continuously for the full documented 24-hour tracking window. Follow `docs/campaign-dispatch.md` for start-priority migration, receipt inbox, location and Shabbat requirements before considering dispatch. Provider parity, real-device behavior and live WhatsApp delivery are not established by synthetic tests.

The campaign candidate now pins Baileys 7.3.1. The existing post-install guards were checked against its published source anchors; provider parity and live compatibility remain unverified.
