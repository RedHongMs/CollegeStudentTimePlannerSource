ALTER TABLE routine_sync_minutes DROP FOREIGN KEY fk_routine_sync_consent;

ALTER TABLE routine_sync_consents
    ADD COLUMN sync_scope TINYINT UNSIGNED NOT NULL DEFAULT 0,
    DROP PRIMARY KEY,
    ADD PRIMARY KEY (user_id, sync_scope);

ALTER TABLE routine_sync_minutes
    ADD COLUMN sync_scope TINYINT UNSIGNED NOT NULL DEFAULT 0,
    DROP PRIMARY KEY,
    ADD PRIMARY KEY (user_id, sync_scope, day_date, category),
    ADD CONSTRAINT fk_routine_sync_consent FOREIGN KEY (user_id, sync_scope)
        REFERENCES routine_sync_consents (user_id, sync_scope) ON DELETE CASCADE;
