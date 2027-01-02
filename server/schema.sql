CREATE TABLE app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  avatar_version INTEGER NOT NULL DEFAULT 0,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','member')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('O','P','D')), -- O:공개, P:비공개, D:1:1 DM
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  dm_user_a TEXT REFERENCES users(id),
  dm_user_b TEXT REFERENCES users(id),
  creator_id TEXT NOT NULL REFERENCES users(id),
  last_seq INTEGER NOT NULL DEFAULT 0, -- 채널 내 모든 상태 변경(글/수정/삭제/반응/고정) 단일 단조 순번
  last_post_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (type = 'D' AND dm_user_a IS NOT NULL AND dm_user_b IS NOT NULL AND dm_user_a < dm_user_b)
    OR (type IN ('O','P') AND dm_user_a IS NULL AND dm_user_b IS NULL)
  ),
  UNIQUE(dm_user_a, dm_user_b)
);

CREATE TABLE channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  joined_seq INTEGER NOT NULL DEFAULT 0,         -- 가입/재초대 시 channels.last_seq + 1
  last_read_root_seq INTEGER NOT NULL DEFAULT 0, -- 보이는 실제 순번만 허용, 최댓값 병합
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0,1)),
  is_muted INTEGER NOT NULL DEFAULT 0 CHECK (is_muted IN (0,1)),
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX idx_channel_members_user ON channel_members(user_id, channel_id);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  created_seq INTEGER NOT NULL, -- 최초 생성 시 할당된 channels.last_seq
  user_id TEXT NOT NULL REFERENCES users(id),
  client_request_id TEXT NOT NULL,
  post_type TEXT NOT NULL DEFAULT '' CHECK (post_type IN ('','system')),
  request_hash TEXT NOT NULL,   -- (channel_id, root_id, 초기 message, 정렬된 file_ids) 불변 요약
  root_id TEXT NULL,            -- NULL=루트, NOT NULL=동일 채널 루트 글 답글
  message TEXT NOT NULL,
  search_text_nfc TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0,1)),
  pinned_by TEXT REFERENCES users(id),
  pinned_at INTEGER,
  edit_at INTEGER NOT NULL DEFAULT 0,
  delete_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(channel_id, id),
  UNIQUE(user_id, client_request_id),
  UNIQUE(channel_id, created_seq),
  FOREIGN KEY (channel_id, root_id) REFERENCES posts(channel_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_posts_chan_root_seq ON posts(channel_id, created_seq) WHERE root_id IS NULL;
CREATE INDEX idx_posts_root ON posts(channel_id, root_id, created_seq) WHERE root_id IS NOT NULL;

CREATE TABLE post_mentions (
  channel_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  mentioned_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0,1)),
  read_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, mentioned_user_id),
  FOREIGN KEY (channel_id, post_id) REFERENCES posts(channel_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_mentions_unread ON post_mentions(mentioned_user_id, channel_id, is_read);

CREATE TABLE reactions (
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id, emoji_name)
);

CREATE TABLE file_infos (
  id TEXT PRIMARY KEY,
  uploader_id TEXT NOT NULL REFERENCES users(id),
  channel_id TEXT NULL REFERENCES channels(id) ON DELETE SET NULL,
  post_id TEXT NULL,
  is_preserved INTEGER NOT NULL DEFAULT 0 CHECK (is_preserved IN (0,1)),
  archived_origin_name TEXT NOT NULL DEFAULT '',
  archived_origin_type TEXT NOT NULL DEFAULT '',
  original_name_nfc TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0 AND size_bytes <= 10737418240),
  storage_path TEXT NOT NULL,
  preview_path TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  delete_at INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (channel_id, post_id) REFERENCES posts(channel_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_file_infos_post ON file_infos(post_id) WHERE post_id IS NOT NULL;

CREATE TABLE channel_events (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  channel_event_seq INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  post_id TEXT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, channel_event_seq)
);

-- Migration v5
CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('personal','channel')),
  owner_id TEXT NOT NULL REFERENCES users(id),
  channel_id TEXT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL CHECK (end_at >= start_at),
  all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0,1)),
  repeat_rule TEXT NOT NULL DEFAULT '' CHECK (repeat_rule IN ('','daily','weekly','monthly')),
  repeat_until INTEGER NOT NULL DEFAULT 0,
  remind_minutes INTEGER NOT NULL DEFAULT 0 CHECK (remind_minutes IN (0,10,30,60)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (scope = 'personal' AND channel_id IS NULL)
    OR (scope = 'channel' AND channel_id IS NOT NULL)
  )
);
CREATE INDEX idx_schedules_owner ON schedules(owner_id, start_at) WHERE scope = 'personal';
CREATE INDEX idx_schedules_channel ON schedules(channel_id, start_at) WHERE scope = 'channel';
ALTER TABLE file_infos ADD COLUMN schedule_id TEXT NULL REFERENCES schedules(id) ON DELETE SET NULL;
CREATE INDEX idx_file_infos_schedule ON file_infos(schedule_id) WHERE schedule_id IS NOT NULL;
PRAGMA user_version=5;

-- Migration v6
CREATE TABLE wiki_pages (
  id TEXT PRIMARY KEY,
  parent_id TEXT NULL REFERENCES wiki_pages(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  is_locked INTEGER NOT NULL DEFAULT 0 CHECK (is_locked IN (0,1)),
  locked_by TEXT NULL REFERENCES users(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER NOT NULL DEFAULT 0,
  deleted_by TEXT NULL REFERENCES users(id)
);
CREATE INDEX idx_wiki_pages_parent ON wiki_pages(parent_id, sort_order, updated_at) WHERE deleted_at = 0;
CREATE INDEX idx_wiki_pages_deleted ON wiki_pages(deleted_at) WHERE deleted_at > 0;

CREATE TABLE wiki_revisions (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  editor_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  UNIQUE(page_id, version)
);
CREATE INDEX idx_wiki_revisions_page ON wiki_revisions(page_id, version DESC);

CREATE TABLE wiki_stars (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, page_id)
);

ALTER TABLE file_infos ADD COLUMN wiki_id TEXT NULL REFERENCES wiki_pages(id) ON DELETE SET NULL;
CREATE INDEX idx_file_infos_wiki ON file_infos(wiki_id) WHERE wiki_id IS NOT NULL;
PRAGMA user_version=6;

-- Migration v7
CREATE TABLE wiki_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  title_template TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_wiki_templates_updated ON wiki_templates(updated_at DESC, id);
PRAGMA user_version=7;

-- Migration v8
ALTER TABLE channel_members ADD COLUMN notify_level TEXT NOT NULL DEFAULT 'all' CHECK (notify_level IN ('all','direct','off'));
UPDATE channel_members SET notify_level = 'off' WHERE is_muted = 1;
PRAGMA user_version=8;

-- Migration v9
ALTER TABLE wiki_pages ADD COLUMN icon TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki_pages ADD COLUMN content_format INTEGER NOT NULL DEFAULT 0 CHECK (content_format IN (0,1));
ALTER TABLE wiki_pages ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
ALTER TABLE wiki_revisions ADD COLUMN content_format INTEGER NOT NULL DEFAULT 0 CHECK (content_format IN (0,1));
ALTER TABLE wiki_templates ADD COLUMN content_format INTEGER NOT NULL DEFAULT 0 CHECK (content_format IN (0,1));
-- Distinguish wiki staging from other channel-less uploads for original-image access.
ALTER TABLE file_infos ADD COLUMN pending_scope TEXT NOT NULL DEFAULT '';
CREATE TABLE wiki_page_links (
  page_id TEXT NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  target_title TEXT NOT NULL,
  PRIMARY KEY (page_id, target_title)
);
CREATE INDEX idx_wiki_page_links_target ON wiki_page_links(target_title, page_id);
PRAGMA user_version=9;

-- Migration v10
CREATE TABLE custom_holidays (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('holiday','observance')),
  annual INTEGER NOT NULL DEFAULT 0 CHECK (annual IN (0,1)),
  created_by TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_custom_holidays_date ON custom_holidays(date, id);
PRAGMA user_version=10;

-- Migration v11
ALTER TABLE channel_members ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0,1));
ALTER TABLE channel_members ADD COLUMN favorite_order INTEGER NOT NULL DEFAULT 0;
ALTER TABLE schedules ADD COLUMN is_locked INTEGER NOT NULL DEFAULT 0 CHECK (is_locked IN (0,1));
PRAGMA user_version=11;

-- Migration v12
PRAGMA user_version=12;

-- Migration v13
ALTER TABLE users ADD COLUMN email TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN birthday TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN avatar_preset TEXT NOT NULL DEFAULT '';
PRAGMA user_version=13;

-- Migration v14
ALTER TABLE users ADD COLUMN user_group TEXT NOT NULL DEFAULT '';

CREATE TABLE message_reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  remind_at INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  fired_at INTEGER NOT NULL DEFAULT 0,
  dismissed_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_message_reminders_user_due ON message_reminders(user_id, dismissed_at, remind_at, id);
CREATE INDEX idx_message_reminders_pending ON message_reminders(fired_at, remind_at) WHERE fired_at = 0 AND dismissed_at = 0;

CREATE TABLE scheduled_posts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  root_id TEXT NULL REFERENCES posts(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  send_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','canceled','failed')),
  fail_reason TEXT NOT NULL DEFAULT '',
  sent_post_id TEXT NULL REFERENCES posts(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_scheduled_posts_due ON scheduled_posts(status, send_at, id) WHERE status = 'pending';
CREATE INDEX idx_scheduled_posts_user ON scheduled_posts(user_id, channel_id, status, send_at);

PRAGMA user_version=14;

-- Migration v15
CREATE TABLE polls (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  post_id TEXT NULL REFERENCES posts(id) ON DELETE SET NULL,
  created_seq INTEGER NOT NULL DEFAULT 0,
  creator_id TEXT NOT NULL REFERENCES users(id),
  question TEXT NOT NULL,
  is_anonymous INTEGER NOT NULL DEFAULT 0 CHECK (is_anonymous IN (0,1)),
  allow_multiple INTEGER NOT NULL DEFAULT 0 CHECK (allow_multiple IN (0,1)),
  closes_at INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_polls_channel ON polls(channel_id, created_at DESC, id);

CREATE TABLE poll_options (
  id TEXT PRIMARY KEY,
  poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  label TEXT NOT NULL
);
CREATE INDEX idx_poll_options_poll ON poll_options(poll_id, sort_order, id);

CREATE TABLE poll_votes (
  poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
  option_id TEXT NOT NULL REFERENCES poll_options(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (poll_id, option_id, user_id)
);
CREATE INDEX idx_poll_votes_poll ON poll_votes(poll_id, user_id);

CREATE TABLE notices (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global','channel')),
  channel_id TEXT NULL REFERENCES channels(id) ON DELETE CASCADE,
  post_id TEXT NULL REFERENCES posts(id) ON DELETE SET NULL,
  creator_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_notices_scope ON notices(scope, channel_id, is_pinned DESC, created_at DESC, id);

CREATE TABLE notice_acks (
  notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  acked_at INTEGER NOT NULL,
  PRIMARY KEY (notice_id, user_id)
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('personal','channel')),
  channel_id TEXT NULL REFERENCES channels(id) ON DELETE CASCADE,
  source_post_id TEXT NULL REFERENCES posts(id) ON DELETE SET NULL,
  creator_id TEXT NOT NULL REFERENCES users(id),
  assignee_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high')),
  due_date TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_tasks_scope ON tasks(scope, channel_id, status, sort_order, updated_at DESC);
CREATE INDEX idx_tasks_assignee ON tasks(assignee_id, status, due_date);
CREATE INDEX idx_tasks_due ON tasks(due_date) WHERE due_date != '';

PRAGMA user_version=15;

-- Migration v16
CREATE TABLE personal_memos (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('note','checklist','vault')),
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL DEFAULT '[]',
  is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_personal_memos_user ON personal_memos(user_id, is_pinned DESC, updated_at DESC, id);

ALTER TABLE file_infos ADD COLUMN memo_id TEXT NULL REFERENCES personal_memos(id) ON DELETE SET NULL;
CREATE INDEX idx_file_infos_memo ON file_infos(memo_id) WHERE memo_id IS NOT NULL;

CREATE TABLE personal_bookmarks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('post','file','wiki')),
  target_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, target_type, target_id)
);
CREATE INDEX idx_personal_bookmarks_user ON personal_bookmarks(user_id, created_at DESC, id);

CREATE TABLE inbound_webhooks (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  last_used_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_inbound_webhooks_channel ON inbound_webhooks(channel_id, created_at DESC, id);

ALTER TABLE posts ADD COLUMN webhook_name TEXT NOT NULL DEFAULT '';

PRAGMA user_version=16;

-- Migration v17
CREATE TABLE whiteboards (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('personal','channel')),
  channel_id TEXT NULL REFERENCES channels(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_whiteboards_scope ON whiteboards(scope, channel_id, updated_at DESC, id);

PRAGMA user_version=17;

-- Migration v18
CREATE TABLE meetings (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('personal','channel')),
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  meeting_date TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','in_progress','completed')),
  attendees_json TEXT NOT NULL,
  agenda_json TEXT NOT NULL,
  decisions_json TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((scope='personal') = (channel_id IS NULL))
);
CREATE INDEX idx_meetings_scope_date ON meetings(scope, channel_id, meeting_date, updated_at);
CREATE TABLE meeting_actions (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  assignee_id TEXT REFERENCES users(id),
  due_date TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low','normal','high')),
  task_id TEXT UNIQUE REFERENCES tasks(id) ON DELETE SET NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_meeting_actions_meeting ON meeting_actions(meeting_id, sort_order, created_at);

PRAGMA user_version=18;

-- Migration v19
CREATE TABLE runbook_templates (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('personal','channel')),
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((scope='personal') = (channel_id IS NULL))
);
CREATE INDEX idx_runbook_templates_scope ON runbook_templates(scope,channel_id,updated_at);

CREATE TABLE runbook_runs (
  id TEXT PRIMARY KEY,
  template_id TEXT REFERENCES runbook_templates(id) ON DELETE SET NULL,
  scope TEXT NOT NULL CHECK(scope IN ('personal','channel')),
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  creator_id TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK(status IN ('in_progress','completed','aborted')),
  summary_note TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  completed_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  CHECK ((scope='personal') = (channel_id IS NULL))
);
CREATE INDEX idx_runbook_runs_scope ON runbook_runs(scope,channel_id,status,updated_at);

CREATE TABLE runbook_run_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runbook_runs(id) ON DELETE CASCADE,
  step_order INTEGER NOT NULL CHECK(step_order BETWEEN 0 AND 49),
  title TEXT NOT NULL,
  guide TEXT NOT NULL DEFAULT '',
  require_evidence INTEGER NOT NULL DEFAULT 0 CHECK(require_evidence IN (0,1)),
  require_signoff INTEGER NOT NULL DEFAULT 0 CHECK(require_signoff IN (0,1)),
  assignee_id TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','done','skipped')),
  result_note TEXT NOT NULL DEFAULT '',
  done_by TEXT REFERENCES users(id),
  done_at INTEGER NOT NULL DEFAULT 0,
  signoff_by TEXT REFERENCES users(id),
  signoff_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_runbook_run_steps_run ON runbook_run_steps(run_id,step_order);
ALTER TABLE file_infos ADD COLUMN runbook_step_id TEXT REFERENCES runbook_run_steps(id) ON DELETE SET NULL;
CREATE INDEX idx_file_infos_runbook_step ON file_infos(runbook_step_id) WHERE runbook_step_id IS NOT NULL;

PRAGMA user_version=19;

-- Migration v20
CREATE TABLE diagrams (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('personal','channel')),
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'flowchart' CHECK(kind IN ('flowchart','mindmap','erd')),
  creator_id TEXT NOT NULL REFERENCES users(id),
  updated_by TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  data_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((scope='personal') = (channel_id IS NULL))
);
CREATE INDEX idx_diagrams_scope ON diagrams(scope,channel_id,updated_at);

PRAGMA user_version=20;
