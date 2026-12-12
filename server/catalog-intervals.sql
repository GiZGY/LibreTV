ALTER TABLE catalog_revisions ADD COLUMN IF NOT EXISTS available boolean NOT NULL DEFAULT true;
ALTER TABLE catalog_entries ADD COLUMN IF NOT EXISTS ended bigint;
CREATE INDEX IF NOT EXISTS catalog_active_title ON catalog_entries(media,tmdb_id,revision) WHERE ended IS NULL;
