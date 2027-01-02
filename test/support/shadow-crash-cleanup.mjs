// Delete only resources created successfully by this fixture invocation.
export async function cleanupCrashArtifacts(pool, created) {
 const failures = [];
 if (created.trigger) await pool.query('DROP TRIGGER IF EXISTS shadow_delay ON baileys_sql_accounts').catch(error => failures.push(error));
 if (created.fn) await pool.query('DROP FUNCTION IF EXISTS shadow_delay_save()').catch(error => failures.push(error));
 if (failures.length) throw new AggregateError(failures, 'Synthetic crash fixture cleanup failed');
}
