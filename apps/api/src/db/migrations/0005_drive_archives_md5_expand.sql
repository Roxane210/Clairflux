-- ClairFlux v1.1.0-build.5 — Drive Archives & MD5 Dedup Expand Migration (100% additive, idempotent, non-destructive)
-- Adds archive_status, archive_error_message, and archived_at to drive_files plus supporting indexes.

ALTER TABLE drive_files
  ADD COLUMN IF NOT EXISTS archive_status varchar(24) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS archive_error_message text,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_drive_files_archive_status_enum'
  ) THEN
    ALTER TABLE drive_files
      ADD CONSTRAINT chk_drive_files_archive_status_enum
      CHECK (archive_status IN ('pending', 'archived', 'archive_failed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_drive_files_bank_md5
  ON drive_files (bank, md5_checksum);

CREATE INDEX IF NOT EXISTS idx_drive_files_archive_status
  ON drive_files (archive_status)
  WHERE archive_status <> 'archived';
