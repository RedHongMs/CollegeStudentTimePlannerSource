CREATE TABLE cloud_storage_state (
    user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    enabled TINYINT UNSIGNED NOT NULL DEFAULT 0,
    notice_version VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
    grant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
    record_id CHAR(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
    last_synced_at BIGINT NULL,
    event_count INT UNSIGNED NOT NULL DEFAULT 0,
    snapshot_bytes INT UNSIGNED NOT NULL DEFAULT 0,
    last_write_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    last_digest BINARY(32) NULL,
    PRIMARY KEY(user_id),
    CONSTRAINT fk_cloud_storage_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_cloud_storage_record FOREIGN KEY(record_id) REFERENCES encrypted_records(id)
) ENGINE=InnoDB;

CREATE TABLE cloud_storage_blobs (
    user_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    record_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    key_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY(user_id,record_id),
    CONSTRAINT fk_cloud_blob_user FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
