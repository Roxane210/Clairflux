CREATE TABLE IF NOT EXISTS app_settings (
  key varchar(64) PRIMARY KEY,
  value_json jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_app_settings_key_non_empty CHECK (char_length(trim(key)) > 0),
  CONSTRAINT chk_app_settings_value_object CHECK (jsonb_typeof(value_json) = 'object')
);
