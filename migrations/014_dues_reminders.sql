ALTER TABLE email_settings ADD COLUMN IF NOT EXISTS dues_subject VARCHAR(255) NULL;
ALTER TABLE email_settings ADD COLUMN IF NOT EXISTS dues_body TEXT NULL;

-- Último aviso de cotas em falta enviado a cada sócio, por ano da cota.
CREATE TABLE IF NOT EXISTS dues_reminders (
  member_id INT NOT NULL,
  year INT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'sending',
  error_message VARCHAR(500) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (member_id, year),
  CONSTRAINT fk_dues_reminders_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
