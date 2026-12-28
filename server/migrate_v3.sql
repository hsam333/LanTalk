CREATE TABLE file_infos (
  id TEXT PRIMARY KEY,
  uploader_id TEXT NOT NULL REFERENCES users(id),
  channel_id TEXT NULL REFERENCES channels(id) ON DELETE SET NULL,
  post_id TEXT NULL,
  is_preserved INTEGER NOT NULL DEFAULT 0 CHECK (is_preserved IN (0,1)),
  archived_origin_name TEXT NOT NULL DEFAULT '',
  archived_origin_type TEXT NOT NULL DEFAULT '',
  original_name_nfc TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 10737418240),
  storage_path TEXT NOT NULL,
  preview_path TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (channel_id, post_id) REFERENCES posts(channel_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_file_infos_post ON file_infos(post_id) WHERE post_id IS NOT NULL;
