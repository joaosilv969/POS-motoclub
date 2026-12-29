-- Publicar o aniversário de um sócio exige o seu consentimento (desligado por defeito).
ALTER TABLE members ADD COLUMN IF NOT EXISTS facebook_consent TINYINT(1) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS facebook_settings (
  id TINYINT NOT NULL PRIMARY KEY,
  page_id VARCHAR(40) NULL,
  page_access_token TEXT NULL,
  birthday_enabled TINYINT(1) NOT NULL DEFAULT 0,
  birthday_hour TINYINT NOT NULL DEFAULT 9,
  birthday_include_photo TINYINT(1) NOT NULL DEFAULT 1,
  birthday_message TEXT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Uma linha por sócio e ano: a chave única impede publicações repetidas.
CREATE TABLE IF NOT EXISTS facebook_birthday_posts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  member_id INT NOT NULL,
  post_year SMALLINT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'publishing',
  attempts INT NOT NULL DEFAULT 1,
  facebook_post_id VARCHAR(100) NULL,
  error_message VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_facebook_birthday_member_year (member_id, post_year),
  CONSTRAINT fk_facebook_birthday_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
