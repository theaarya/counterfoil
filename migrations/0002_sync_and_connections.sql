-- Whether a headline is good or bad news for the holding: how likely good is, less how likely bad is (-1 to 1).
-- Read by the same decision model that says if it matters; null until then, and then it counts nowhere.
ALTER TABLE news_items ADD COLUMN tone REAL;

-- What the family and each person were worth as each night was read, and when. net_worth_daily for a past night is worked
-- out again when late rows arrive, so two nights can only be compared as they were read here.
CREATE TABLE seen_nights (
  as_of TEXT NOT NULL,
  scope_key TEXT NOT NULL,             -- 'family' or a person's id
  value_inr_paise INTEGER NOT NULL,
  read_at TEXT NOT NULL,               -- bank rows saved up to here were in it
  PRIMARY KEY (as_of, scope_key)
);
-- The nights so far, from the balances and holdings each one stored.
INSERT INTO seen_nights (as_of, scope_key, value_inr_paise, read_at)
  SELECT v.as_of, COALESCE(o.person_id, 'family'), CAST(ROUND(SUM(v.paise * COALESCE(o.share, 1))) AS INTEGER), v.as_of || 'T03:30:00.000Z'
  FROM (SELECT as_of, account_id, value_inr_paise AS paise FROM balances_daily UNION ALL SELECT as_of, account_id, value_inr_paise FROM holdings_daily) v
  JOIN (SELECT account_id, person_id, share FROM account_owners UNION ALL SELECT id, NULL, 1 FROM accounts) o ON o.account_id = v.account_id
  WHERE v.as_of IN (SELECT as_of FROM holdings_daily)
  GROUP BY v.as_of, o.person_id;

-- Two more old regime deductions, the ones most salaried people claim: HRA and home loan interest.
CREATE TABLE tax_entries_new (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  tax_year TEXT NOT NULL,                -- '2026-27'
  kind TEXT NOT NULL CHECK (kind IN (
    'salary', 'professional', 'business', 'rent', 'other',
    'ded_80c', 'ded_nps', 'ded_health', 'ded_health_parents', 'ded_interest', 'ded_hra', 'ded_home_loan',
    'tds', 'advance')),
  label TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  digital_share REAL CHECK (digital_share BETWEEN 0 AND 1),  -- business receipts taken digitally (6% instead of 8%)
  paid_on TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO tax_entries_new SELECT id, person_id, tax_year, kind, label, amount_minor, digital_share, paid_on, status, created_at FROM tax_entries;
DROP TABLE tax_entries;
ALTER TABLE tax_entries_new RENAME TO tax_entries;
CREATE INDEX tax_entries_year ON tax_entries (tax_year, person_id) WHERE status = 'active';

-- Brokers beside INDmoney. The list of sources is the code's (src/sources/connection.ts), so a new one needs no migration.
CREATE TABLE source_connections_new (
  source TEXT PRIMARY KEY,
  redirect_url TEXT NOT NULL,          -- this Worker's callback URL, fixed when connecting
  client_json TEXT,                    -- dynamic client registration, with the client secret when the source issues one
  tokens_json TEXT,                    -- access and refresh token
  code_verifier TEXT,                  -- PKCE, only while connecting
  state TEXT,                          -- callback check, only while connecting
  connected_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO source_connections_new SELECT source, redirect_url, client_json, tokens_json, code_verifier, state, connected_at, updated_at FROM source_connections;
DROP TABLE source_connections;
ALTER TABLE source_connections_new RENAME TO source_connections;

-- What kind of file an import was, for the kinds imports.kind has no word for (they are 'manual' there).
ALTER TABLE imports ADD COLUMN format TEXT;

-- Statements that came by email, until they are added or dropped. The file itself goes then; the row stays, so a second
-- copy of the same mail is known.
CREATE TABLE inbox_files (
  id INTEGER PRIMARY KEY,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  file_name TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  content BLOB,                        -- null once added or dropped
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'added', 'dropped'))
);
CREATE INDEX inbox_files_waiting ON inbox_files (id) WHERE status = 'waiting';
