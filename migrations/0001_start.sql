-- No personal detail is stored outside a sealed_ column, and every sealed_ column is encrypted with the key
-- of the person it belongs to. Times are ISO text in UTC, so they sort and compare as written.

CREATE TABLE people (
  id TEXT PRIMARY KEY,
  sealed_key TEXT NOT NULL,          -- this person's key, encrypted with MASTER_KEY
  sealed_details TEXT NOT NULL,
  state TEXT NOT NULL,               -- decides which law applies
  permission TEXT NOT NULL,          -- the wording they agreed to
  permitted_at TEXT NOT NULL
);

CREATE TABLE sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  stopped TEXT,                      -- why it is switched off until a person starts it again, or null
  form_paused TEXT,                  -- why the pipeline is repairing it, or null when working
  search_paused TEXT,
  heal_tries INTEGER NOT NULL DEFAULT 0,
  heal_at TEXT,
  probed_at TEXT,
  blocks INTEGER NOT NULL DEFAULT 0, -- bot checks in a row
  hold_until TEXT
);

CREATE TABLE scripts (
  site TEXT NOT NULL REFERENCES sites(id),
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('live', 'trial', 'old', 'rejected', 'proposed')),
  origin TEXT NOT NULL,              -- written by hand, matched by label, found by the model...
  changes TEXT NOT NULL DEFAULT '[]',
  part TEXT NOT NULL DEFAULT 'form' CHECK (part IN ('form', 'search')), -- what a trial has to prove
  wins INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (site, version)
);
CREATE UNIQUE INDEX scripts_one_live ON scripts (site) WHERE status = 'live';
CREATE UNIQUE INDEX scripts_one_trial ON scripts (site) WHERE status = 'trial';

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  person TEXT REFERENCES people(id) ON DELETE SET NULL,
  site TEXT NOT NULL REFERENCES sites(id),
  status TEXT NOT NULL CHECK (status IN
    ('finding', 'not_listed', 'ready', 'submitting', 'waiting_email', 'watching', 'needs_person', 'stopped')),
  cycle INTEGER NOT NULL DEFAULT 1,  -- goes up when a listing comes back and is sent again
  tries INTEGER NOT NULL DEFAULT 0,  -- refused sends in this cycle
  proof TEXT NOT NULL DEFAULT 'not_submitted', -- what we can honestly say, or why the pipeline had to stop
  sealed_listing TEXT,
  sealed_candidates TEXT,
  sealed_confirm TEXT,               -- emailed link or code waiting to be used
  submitting_at TEXT,
  route TEXT NOT NULL DEFAULT 'form' CHECK (route IN ('form', 'email')), -- how this round was sent
  helper_until TEXT,                 -- someone is ready to do a human check until then
  sealed_live TEXT,                  -- link to the running browser while they do it
  submitted_at TEXT,
  next_at TEXT,                      -- next check, or next search when nothing was listed
  law TEXT,
  law_due TEXT,                      -- first day the broker is late, grace days included
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (person, site)
);
CREATE INDEX requests_status ON requests (status, next_at);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('find', 'submit', 'open_link', 'check', 'probe', 'heal', 'study')),
  subject TEXT NOT NULL,             -- a request id, a site id for probe and heal, or a bump id for study
  site TEXT NOT NULL REFERENCES sites(id),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'done')),
  run_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE UNIQUE INDEX jobs_one_open ON jobs (kind, subject) WHERE state IN ('queued', 'running');
CREATE UNIQUE INDEX jobs_one_per_site ON jobs (site) WHERE state = 'running' AND kind <> 'study'; -- study never opens the site
CREATE INDEX jobs_queue ON jobs (run_at) WHERE state = 'queued';

-- Every use of a script, real or rehearsal. "submit" rows say how the site answered the button.
CREATE TABLE runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site TEXT NOT NULL REFERENCES sites(id),
  version INTEGER NOT NULL,
  part TEXT NOT NULL CHECK (part IN ('form', 'search', 'submit')),
  rehearsal INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ready', 'needs_customer', 'broken', 'blocked', 'accepted', 'rejected', 'unclear', 'refused_state')),
  reason TEXT,
  ms INTEGER,
  at TEXT NOT NULL
);
CREATE INDEX runs_site ON runs (site, part, id);

CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  site TEXT NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  done_at TEXT,
  answer TEXT
);
-- One question at a time, though a request can carry on while a question about an email is open
CREATE UNIQUE INDEX tasks_one_open ON tasks (request) WHERE done_at IS NULL;

-- What sites put in the way. Has no link to a person, only the request's code.
CREATE TABLE obstacles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site TEXT NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL,
  about TEXT NOT NULL,               -- request id and cycle, or the day
  reason TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (site, kind, about)
);

-- The same things, one row per site and kind, for a person to investigate (src/bumps.js). Holds no customer details.
CREATE TABLE bumps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site TEXT NOT NULL REFERENCES sites(id),
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new', 'accepted', 'refused', 'done')),
  times INTEGER NOT NULL DEFAULT 1,
  stops INTEGER NOT NULL DEFAULT 1,  -- 0 for terms that are only mentioned on the page
  wording TEXT NOT NULL DEFAULT '[]', -- terms: what the form says
  wording_mark TEXT,
  page TEXT,                         -- what the page said, saved in file storage
  documents TEXT NOT NULL DEFAULT '[]',
  capture INTEGER,
  mark TEXT,                         -- fingerprint of what the model has to read, or null until it is collected
  advice TEXT,
  advised_mark TEXT,
  collected_at TEXT,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (site, kind)
);
CREATE TABLE bump_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bump INTEGER NOT NULL REFERENCES bumps(id),
  who TEXT NOT NULL CHECK (who IN ('you', 'ai')),
  text TEXT NOT NULL,
  at TEXT NOT NULL
);

-- What happened, in order. Never holds a personal detail.
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'alert')),
  kind TEXT NOT NULL,
  site TEXT,
  request TEXT,
  text TEXT NOT NULL,
  data TEXT,
  notified_at TEXT
);
CREATE INDEX events_request ON events (request, id);
CREATE INDEX events_unsent ON events (id) WHERE level = 'alert' AND notified_at IS NULL;

-- Pictures are in file storage under people/<id>/ (encrypted) or rehearsals/ (made-up details)
CREATE TABLE captures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT REFERENCES people(id) ON DELETE CASCADE,
  request TEXT,
  site TEXT NOT NULL,
  label TEXT NOT NULL,
  at TEXT NOT NULL,
  file TEXT NOT NULL
);

CREATE TABLE mails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  request TEXT NOT NULL,
  at TEXT NOT NULL,
  sealed_text TEXT NOT NULL
);

CREATE TABLE model_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  site TEXT NOT NULL,
  purpose TEXT NOT NULL,
  model TEXT,
  ok INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL
);

CREATE TABLE marks (name TEXT PRIMARY KEY, value TEXT NOT NULL); -- last tick, last tidy, and "sending" once a person has started it

CREATE TABLE dashboard_clients (id TEXT PRIMARY KEY, last_mutation INTEGER NOT NULL);

-- Each row carries the fingerprint of the row before it, so a later change shows
CREATE TABLE evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request TEXT NOT NULL,             -- request id and cycle, such as r1f0a:1
  site TEXT NOT NULL,
  at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('started', 'submitted', 'maybe_submitted', 'sent_by_person', 'emailed', 'refused_state', 'check')),
  listing TEXT CHECK (listing IN ('found', 'not_found', 'error')),
  control TEXT CHECK (control IN ('found', 'not_found')),
  file TEXT,
  prev TEXT NOT NULL UNIQUE,
  hash TEXT NOT NULL UNIQUE
);
CREATE INDEX evidence_request ON evidence (request, id);
CREATE TRIGGER evidence_no_update BEFORE UPDATE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence cannot be changed'); END;
CREATE TRIGGER evidence_no_delete BEFORE DELETE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence cannot be deleted'); END;
