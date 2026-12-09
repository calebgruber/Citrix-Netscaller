-- Default portal settings (existing values are preserved).

INSERT IGNORE INTO settings (setting_key, setting_value) VALUES
  ('portal_title', 'Apps Portal'),
  ('accent_color', '#0a7bc2'),
  ('theme', 'light'),
  ('require_login', '0'),
  ('unlock_minutes', '15');
