PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (email = lower(trim(email)) COLLATE BINARY),
  role TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  is_pm INTEGER NOT NULL DEFAULT 0 CHECK (is_pm IN (0, 1)),
  display_timezone TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS org_units (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  unit_id INTEGER NOT NULL REFERENCES org_units(id),
  name TEXT NOT NULL,
  UNIQUE(unit_id, name)
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  escalation_email TEXT
);
CREATE TABLE IF NOT EXISTS team_memberships (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  team_id INTEGER NOT NULL REFERENCES teams(id),
  project_id INTEGER NOT NULL REFERENCES projects(id),
  effective_from TEXT NOT NULL,
  effective_to TEXT CHECK (effective_to IS NULL OR effective_to > effective_from),
  changed_by INTEGER NOT NULL REFERENCES users(id),
  changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, effective_from)
);
CREATE TABLE IF NOT EXISTS team_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  effective_from TEXT NOT NULL,
  effective_to TEXT CHECK (effective_to IS NULL OR effective_to > effective_from),
  changed_by INTEGER NOT NULL REFERENCES users(id),
  changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(team_id, effective_from)
);
CREATE TRIGGER IF NOT EXISTS memberships_no_overlap_insert BEFORE INSERT ON team_memberships
WHEN EXISTS (SELECT 1 FROM team_memberships m WHERE m.user_id = NEW.user_id
  AND (m.effective_to IS NULL OR NEW.effective_from < m.effective_to)
  AND (NEW.effective_to IS NULL OR m.effective_from < NEW.effective_to))
BEGIN SELECT RAISE(ABORT, 'membership_overlap'); END;
CREATE TRIGGER IF NOT EXISTS memberships_no_overlap_update BEFORE UPDATE OF user_id, effective_from, effective_to ON team_memberships
WHEN EXISTS (SELECT 1 FROM team_memberships m WHERE m.id <> OLD.id AND m.user_id = NEW.user_id
  AND (m.effective_to IS NULL OR NEW.effective_from < m.effective_to)
  AND (NEW.effective_to IS NULL OR m.effective_from < NEW.effective_to))
BEGIN SELECT RAISE(ABORT, 'membership_overlap'); END;
CREATE TRIGGER IF NOT EXISTS leads_no_overlap_insert BEFORE INSERT ON team_leads
WHEN EXISTS (SELECT 1 FROM team_leads l WHERE l.team_id = NEW.team_id
  AND (l.effective_to IS NULL OR NEW.effective_from < l.effective_to)
  AND (NEW.effective_to IS NULL OR l.effective_from < NEW.effective_to))
BEGIN SELECT RAISE(ABORT, 'lead_overlap'); END;
CREATE TRIGGER IF NOT EXISTS leads_no_overlap_update BEFORE UPDATE OF team_id, effective_from, effective_to ON team_leads
WHEN EXISTS (SELECT 1 FROM team_leads l WHERE l.id <> OLD.id AND l.team_id = NEW.team_id
  AND (l.effective_to IS NULL OR NEW.effective_from < l.effective_to)
  AND (NEW.effective_to IS NULL OR l.effective_from < NEW.effective_to))
BEGIN SELECT RAISE(ABORT, 'lead_overlap'); END;
CREATE INDEX IF NOT EXISTS memberships_team_period ON team_memberships(team_id, effective_from, effective_to);
CREATE INDEX IF NOT EXISTS memberships_by_period ON team_memberships(effective_from, effective_to);
CREATE INDEX IF NOT EXISTS team_leads_by_user ON team_leads(user_id, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS calendar_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL,
  source TEXT NOT NULL,
  checksum TEXT NOT NULL,
  imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(year, checksum)
);
CREATE TABLE IF NOT EXISTS calendar_days (
  date TEXT PRIMARY KEY,
  is_workday INTEGER NOT NULL CHECK (is_workday IN (0, 1)),
  note TEXT NOT NULL DEFAULT '',
  import_id INTEGER NOT NULL REFERENCES calendar_imports(id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  report_date TEXT NOT NULL,
  raw_content TEXT,
  summary_content TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('email', 'web', 'api', 'manual')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  submitted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, report_date)
);
CREATE INDEX IF NOT EXISTS reports_by_date ON reports(report_date);
CREATE TABLE IF NOT EXISTS report_revisions (
  report_id INTEGER NOT NULL REFERENCES reports(id),
  version INTEGER NOT NULL CHECK (version > 0),
  summary_content TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('email', 'web', 'api', 'manual')),
  updated_by INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(report_id, version)
);
CREATE TRIGGER IF NOT EXISTS reports_archive_revision AFTER UPDATE OF version ON reports
WHEN NEW.version > OLD.version
BEGIN
  INSERT INTO report_revisions(report_id, version, summary_content, source, updated_by, updated_at)
  VALUES (OLD.id, OLD.version, OLD.summary_content, OLD.source, OLD.updated_by, OLD.updated_at);
END;
CREATE TABLE IF NOT EXISTS leave_days (
  user_id INTEGER NOT NULL REFERENCES users(id),
  business_date TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 0 AND 480),
  intervals_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(intervals_json)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, business_date)
);
CREATE INDEX IF NOT EXISTS leave_days_by_date ON leave_days(business_date, minutes);
CREATE TABLE IF NOT EXISTS weekly_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  week_start TEXT NOT NULL UNIQUE,
  meeting_start TEXT NOT NULL,
  meeting_end TEXT NOT NULL,
  actual_end TEXT,
  due_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS weekly_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id),
  cycle_id INTEGER NOT NULL REFERENCES weekly_cycles(id),
  content TEXT NOT NULL DEFAULT '',
  submitted_at TEXT,
  updated_at TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE(team_id, cycle_id)
);
CREATE INDEX IF NOT EXISTS weekly_by_cycle ON weekly_reports(cycle_id, submitted_at);
CREATE TABLE IF NOT EXISTS weekly_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id),
  cycle_id INTEGER NOT NULL REFERENCES weekly_cycles(id),
  items_json TEXT NOT NULL CHECK (json_valid(items_json)),
  markdown TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS weekly_suggestions_latest ON weekly_suggestions(team_id, cycle_id, id DESC);
CREATE TABLE IF NOT EXISTS weekly_jobs (
  team_id INTEGER NOT NULL REFERENCES teams(id),
  cycle_id INTEGER NOT NULL REFERENCES weekly_cycles(id),
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('processing', 'retry', 'done', 'failed')),
  next_attempt_at TEXT NOT NULL,
  PRIMARY KEY(team_id, cycle_id)
);
CREATE INDEX IF NOT EXISTS weekly_jobs_ready ON weekly_jobs(status, next_attempt_at);

CREATE TABLE IF NOT EXISTS inbound_mail (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  mail_key TEXT NOT NULL,
  reply_date TEXT,
  received_date TEXT NOT NULL,
  raw_content TEXT NOT NULL,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'confirm', 'done', 'retry', 'failed')),
  confirmation_hash TEXT UNIQUE,
  confirmation_expires_at TEXT,
  confirmation_recipient TEXT COLLATE NOCASE,
  next_attempt_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  reference_version INTEGER,
  last_error TEXT,
  UNIQUE(user_id, mail_key)
);
CREATE INDEX IF NOT EXISTS inbound_ready ON inbound_mail(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS operation_receipts (
  source TEXT NOT NULL,
  actor_id INTEGER NOT NULL REFERENCES users(id),
  request_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY(source, actor_id, request_id)
);
CREATE TABLE IF NOT EXISTS report_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled_from TEXT,
  first_time TEXT NOT NULL DEFAULT '17:30',
  second_time TEXT NOT NULL DEFAULT '09:30',
  lead_time TEXT NOT NULL DEFAULT '15:00',
  escalation_time TEXT NOT NULL DEFAULT '10:00',
  escalation_email TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO report_settings(id) VALUES (1);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notice_key TEXT NOT NULL UNIQUE,
  user_id INTEGER REFERENCES users(id),
  report_date TEXT,
  stage TEXT NOT NULL CHECK (stage IN ('first', 'second', 'lead', 'escalation', 'receipt', 'confirm')),
  recipient TEXT,
  due_at TEXT NOT NULL,
  next_attempt_at TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'sent', 'retry', 'failed', 'unknown', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  UNIQUE(user_id, report_date, stage)
);
CREATE INDEX IF NOT EXISTS notifications_ready ON notifications(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS notifications_by_date ON notifications(report_date, stage);
CREATE TABLE IF NOT EXISTS notification_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id INTEGER NOT NULL REFERENCES notifications(id),
  attempt INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  result TEXT,
  provider_message_id TEXT,
  UNIQUE(notification_id, attempt)
);
CREATE INDEX IF NOT EXISTS notification_attempts_open ON notification_attempts(started_at) WHERE finished_at IS NULL;
CREATE TABLE IF NOT EXISTS otp_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at INTEGER,
  session_hash TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS otp_by_user ON otp_challenges(user_id, id DESC);
CREATE INDEX IF NOT EXISTS otp_challenges_by_expires ON otp_challenges(expires_at);
CREATE TABLE IF NOT EXISTS otp_rate_limits (
  request_key TEXT PRIMARY KEY,
  requests INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS otp_rate_limits_by_expires ON otp_rate_limits(expires_at);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  email TEXT NOT NULL COLLATE NOCASE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_by_expires ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS tokens_by_user ON api_tokens(user_id);
CREATE TABLE IF NOT EXISTS jira_credentials (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  site TEXT NOT NULL,
  account_email TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS jira_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  base_url TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO jira_settings(id) VALUES (1);
CREATE TABLE IF NOT EXISTS jira_user_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  base_url TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS company_branding (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  logo_mime TEXT,
  logo_data TEXT,
  logo_version TEXT
);

CREATE TABLE IF NOT EXISTS passkey_challenges (
  token_hash TEXT PRIMARY KEY,
  ceremony TEXT NOT NULL CHECK (ceremony IN ('registration', 'authentication')),
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL,
  origin TEXT NOT NULL,
  rp_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK ((ceremony = 'registration' AND user_id IS NOT NULL) OR (ceremony = 'authentication' AND user_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_passkey_challenges_expires_at ON passkey_challenges(expires_at);
CREATE TABLE IF NOT EXISTS passkeys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rp_id TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_passkeys_user_id ON passkeys(user_id);
