ALTER TABLE members ADD COLUMN IF NOT EXISTS email VARCHAR(190) NULL AFTER name;
ALTER TABLE members ADD COLUMN IF NOT EXISTS welcome_email_sent_at TIMESTAMP NULL DEFAULT NULL AFTER active;

CREATE TABLE IF NOT EXISTS member_images (
  id INT AUTO_INCREMENT PRIMARY KEY,
  member_id INT NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(80) NOT NULL,
  file_size INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_member_images_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_member_images_member ON member_images(member_id);

CREATE TABLE IF NOT EXISTS email_settings (
  id TINYINT NOT NULL PRIMARY KEY,
  smtp_host VARCHAR(190) NULL,
  smtp_port INT NULL,
  smtp_secure TINYINT(1) NOT NULL DEFAULT 0,
  smtp_user VARCHAR(190) NULL,
  smtp_password VARCHAR(255) NULL,
  from_name VARCHAR(120) NULL,
  from_email VARCHAR(190) NULL,
  reply_to VARCHAR(190) NULL,
  welcome_enabled TINYINT(1) NOT NULL DEFAULT 1,
  welcome_subject VARCHAR(255) NOT NULL DEFAULT 'Bem-vindo, {{nome}}!',
  welcome_body TEXT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO email_settings (id, welcome_subject, welcome_body) VALUES (
  1,
  'Bem-vindo ao {{clube}}, {{nome}}!',
  'Olá {{nome}},\n\nÉ com muito gosto que te damos as boas-vindas ao {{clube}}!\n\nO teu número de sócio é: {{numero}}\n\nVemo-nos na estrada.\n\nSaudações,\nA Direção'
);

CREATE TABLE IF NOT EXISTS email_attachments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  file_name VARCHAR(255) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(120) NOT NULL,
  file_size INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
