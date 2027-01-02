// Delete only resources created successfully by this fixture invocation.
export async function cleanupCrashArtifacts(pool, created) {
 if (created.trigger) await pool.query('DROP TRIGGER IF EXISTS shadow_delay ON baileys_sql_accounts').catch(() => {});
 if (created.fn) await pool.query('DROP FUNCTION IF EXISTS shadow_delay_save()').catch(() => {});
}
