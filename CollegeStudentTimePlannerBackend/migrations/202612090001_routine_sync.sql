CREATE TABLE routine_sync_consents (
    user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    notice_version VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    grant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    last_synced_at BIGINT NULL,
    PRIMARY KEY (user_id),
    CONSTRAINT fk_routine_sync_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE routine_sync_minutes (
    user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    day_date DATE NOT NULL,
    category VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    hundredths INT UNSIGNED NOT NULL,
    PRIMARY KEY (user_id, day_date, category),
    KEY ix_routine_sync_date (day_date),
    CONSTRAINT fk_routine_sync_consent FOREIGN KEY (user_id)
        REFERENCES routine_sync_consents (user_id) ON DELETE CASCADE
) ENGINE=InnoDB;
