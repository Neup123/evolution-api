ALTER TABLE campaigns.unattributed_optout_observations ADD COLUMN resolution_kind text;
UPDATE campaigns.unattributed_optout_observations SET resolution_kind='opt_out' WHERE resolved_at IS NOT NULL;
