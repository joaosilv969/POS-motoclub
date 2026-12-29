-- NULL usa o texto original da aplicação.
CREATE TABLE IF NOT EXISTS whatsapp_settings (
  id TINYINT NOT NULL PRIMARY KEY,
  ride_message TEXT NULL,
  ride_signup_text TEXT NULL,
  ride_cancelled_message TEXT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE facebook_settings ADD COLUMN IF NOT EXISTS api_version VARCHAR(10) NULL;
