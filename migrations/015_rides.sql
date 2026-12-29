-- starts_at guarda a hora local do passeio, tal como foi escrita no formulário.
CREATE TABLE IF NOT EXISTS rides (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(120) NOT NULL,
  starts_at DATETIME NOT NULL,
  meeting_point VARCHAR(190) NOT NULL,
  destination VARCHAR(190) NULL,
  distance_km INT NULL,
  capacity INT NULL,
  price DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  description TEXT NULL,
  status ENUM('scheduled', 'cancelled') NOT NULL DEFAULT 'scheduled',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rides_starts_at (starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Cada inscrição é de um sócio ou de um convidado. "seats" conta o condutor e o pendura.
CREATE TABLE IF NOT EXISTS ride_participants (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ride_id INT NOT NULL,
  member_id INT NULL,
  guest_name VARCHAR(120) NULL,
  seats TINYINT NOT NULL DEFAULT 1,
  paid TINYINT(1) NOT NULL DEFAULT 0,
  attended TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ride_member (ride_id, member_id),
  CONSTRAINT fk_ride_participants_ride FOREIGN KEY (ride_id) REFERENCES rides(id) ON DELETE CASCADE,
  CONSTRAINT fk_ride_participants_member FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
