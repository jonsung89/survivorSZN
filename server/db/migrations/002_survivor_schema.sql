-- initDb also applies this baseline on installations created before migrations were tracked.
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS invite_code TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS leagues_invite_code_unique ON leagues(invite_code);
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS double_pick_weeks INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS entry_fee NUMERIC DEFAULT 0;
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS prize_pot_override NUMERIC;
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS password_plain TEXT;
ALTER TABLE league_members ADD COLUMN IF NOT EXISTS has_paid BOOLEAN DEFAULT FALSE;
ALTER TABLE league_members ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

ALTER TABLE picks ADD COLUMN IF NOT EXISTS pick_number INTEGER NOT NULL DEFAULT 1;
-- Some earlier installations added the slot column without constraining old rows.
UPDATE picks SET pick_number=1 WHERE pick_number IS NULL;
ALTER TABLE picks ALTER COLUMN pick_number SET DEFAULT 1, ALTER COLUMN pick_number SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS picks_member_week_slot ON picks(league_id, user_id, week, pick_number);
ALTER TABLE picks DROP CONSTRAINT IF EXISTS picks_league_id_user_id_week_key;
CREATE INDEX IF NOT EXISTS picks_pending_period ON picks(league_id, week) WHERE result = 'pending';

-- Existing standings may include manual penalties. Begin automatic missed-slot scoring
-- at installation, without applying it retrospectively to already finished weeks.
ALTER TABLE leagues ADD COLUMN IF NOT EXISTS misses_tracked_from TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE TABLE IF NOT EXISTS survivor_closed_weeks (
  league_id UUID REFERENCES leagues(id) ON DELETE CASCADE,
  week INTEGER NOT NULL,
  PRIMARY KEY (league_id, week)
);
CREATE TABLE IF NOT EXISTS survivor_missed_picks (
  member_id UUID REFERENCES league_members(id) ON DELETE CASCADE,
  week INTEGER NOT NULL,
  pick_number INTEGER NOT NULL,
  PRIMARY KEY (member_id, week, pick_number)
);

CREATE TABLE IF NOT EXISTS commissioner_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id UUID NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  performed_by UUID REFERENCES users(id),
  action TEXT NOT NULL,
  target_user_id UUID REFERENCES users(id),
  target_user_name TEXT,
  week INTEGER,
  team_id TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id UUID NOT NULL REFERENCES leagues(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id),
  message TEXT, gif JSONB, reply_to JSONB, reactions JSONB DEFAULT '{}',
  deleted_at TIMESTAMPTZ, deleted_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_messages_league_time ON chat_messages(league_id, created_at DESC);
CREATE TABLE IF NOT EXISTS chat_read_status (
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  league_id UUID REFERENCES leagues(id) ON DELETE CASCADE,
  last_read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, league_id)
);
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL, league_id UUID REFERENCES leagues(id) ON DELETE CASCADE,
  message_id UUID REFERENCES chat_messages(id) ON DELETE CASCADE,
  from_user_id UUID REFERENCES users(id), from_user_name TEXT, preview TEXT, league_name TEXT,
  "read" BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS score_job_runs (
  name TEXT PRIMARY KEY,
  last_success TIMESTAMPTZ NOT NULL
);
