-- Krikbuzz Live schema (MySQL 8, InnoDB, utf8mb4). Safe to re-run.
-- Avoid reserved words: columns are innings_no / over_no, not innings / over.

CREATE TABLE IF NOT EXISTS users (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email         VARCHAR(255)    NOT NULL,
  password_hash VARCHAR(100)    NOT NULL,
  name          VARCHAR(100)    NOT NULL,
  role          ENUM('fan','admin') NOT NULL DEFAULT 'fan',
  created_at    TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS matches (
  id                VARCHAR(50)  NOT NULL,
  name              VARCHAR(150) NOT NULL,
  team_a            VARCHAR(100) NOT NULL,
  team_b            VARCHAR(100) NOT NULL,
  status            ENUM('upcoming','live','completed') NOT NULL DEFAULT 'live',
  overs_per_innings SMALLINT UNSIGNED NOT NULL DEFAULT 10,
  created_at        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every delivery, sequenced per match. The scorecard is always derived from this table.
-- over_no is 1-based (over 1 = first over). ball_in_over = legal balls completed in the
-- over after this delivery (0..6); an illegal delivery repeats the previous value.
CREATE TABLE IF NOT EXISTS balls (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  match_id      VARCHAR(50)     NOT NULL,
  seq           INT UNSIGNED    NOT NULL,
  innings_no    SMALLINT UNSIGNED NOT NULL,
  over_no       SMALLINT UNSIGNED NOT NULL,
  ball_in_over  TINYINT UNSIGNED NOT NULL,
  batter        VARCHAR(60)     NOT NULL,
  non_striker   VARCHAR(60)     NOT NULL,
  bowler        VARCHAR(60)     NOT NULL,
  runs_bat      TINYINT UNSIGNED NOT NULL DEFAULT 0,
  extras        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  extra_type    ENUM('wide','noball','bye','legbye') NULL,
  is_legal      TINYINT(1)      NOT NULL,
  is_wicket     TINYINT(1)      NOT NULL DEFAULT 0,
  wicket_kind   VARCHAR(20)     NULL,
  player_out    VARCHAR(60)     NULL,
  commentary    VARCHAR(500)    NULL,
  created_at    TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_balls_match_seq (match_id, seq),
  KEY idx_balls_over (match_id, innings_no, over_no),
  CONSTRAINT fk_balls_match FOREIGN KEY (match_id) REFERENCES matches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One prediction per fan per over, enforced by the unique key (not just app code).
CREATE TABLE IF NOT EXISTS predictions (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  match_id    VARCHAR(50)     NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  innings_no  SMALLINT UNSIGNED NOT NULL,
  over_no     SMALLINT UNSIGNED NOT NULL,
  bucket      ENUM('0-5','6-10','11+') NOT NULL,
  points      SMALLINT UNSIGNED NULL,
  scored_at   TIMESTAMP(3)    NULL,
  created_at  TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_prediction (match_id, user_id, innings_no, over_no),
  KEY idx_pred_over (match_id, innings_no, over_no),
  KEY idx_pred_user (match_id, user_id),
  CONSTRAINT fk_pred_match FOREIGN KEY (match_id) REFERENCES matches (id),
  CONSTRAINT fk_pred_user  FOREIGN KEY (user_id)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS chat_messages (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  match_id    VARCHAR(50)     NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  text        VARCHAR(500)    NOT NULL,
  created_at  TIMESTAMP(3)    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_chat_match (match_id, id),
  CONSTRAINT fk_chat_match FOREIGN KEY (match_id) REFERENCES matches (id),
  CONSTRAINT fk_chat_user  FOREIGN KEY (user_id)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id       VARCHAR(50) NOT NULL,
  innings_no     SMALLINT UNSIGNED NOT NULL,
  team_name      VARCHAR(100) NOT NULL,
  runs           INT UNSIGNED NOT NULL,
  wickets        TINYINT UNSIGNED NOT NULL,
  overs          VARCHAR(10) NOT NULL,
  highlights     JSON NOT NULL,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (match_id, innings_no),
  CONSTRAINT fk_summary_match FOREIGN KEY (match_id) REFERENCES matches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The always-live demo match.
INSERT IGNORE INTO matches (id, name, team_a, team_b, status, overs_per_innings)
VALUES ('demo', 'Mumbai Mavericks vs Delhi Dynamos (Live Demo)', 'Mumbai Mavericks', 'Delhi Dynamos', 'live', 10);
