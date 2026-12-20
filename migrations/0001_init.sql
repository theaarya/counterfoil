-- Household finance schema.
-- Money: integer minor units (paise, cents) plus a currency code; derived INR values end in _inr_paise.
-- Quantities and unit prices are REAL (MF units carry 3-6 decimals).
-- Dates are YYYY-MM-DD (IST calendar day); timestamps are ISO-8601 UTC.
-- Personal data: masked account numbers only (CHECK rejects 5+ consecutive digits); no PAN, no legal names.

CREATE TABLE people (
  id TEXT PRIMARY KEY,                 -- 'me', 'parent1', 'parent2'
  display_name TEXT NOT NULL,          -- a label such as 'Parent 1'; never a legal name
  birth_year INTEGER,                  -- review profile (age, horizon)
  first_name TEXT,                     -- shown on the dashboard only; the MCP returns display_name, so names never reach a model
  birth_month INTEGER CHECK (birth_month BETWEEN 1 AND 12),
  is_parent INTEGER NOT NULL DEFAULT 0 CHECK (is_parent IN (0, 1)),  -- a minor's income is clubbed with the parent who has more
  tax_regime TEXT CHECK (tax_regime IN ('new', 'old')),
  income_basis TEXT CHECK (income_basis IN ('presumptive_professional', 'salary', 'none')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,                 -- 'joint-bank', 'broker'
  kind TEXT NOT NULL CHECK (kind IN ('bank', 'demat', 'mf_folio', 'broker_us', 'crypto', 'wallet')),
  platform TEXT NOT NULL,              -- net-worth grouping: 'SBI', 'Zerodha', 'INDmoney', ...
  label TEXT NOT NULL,
  masked_number TEXT CHECK (masked_number IS NULL OR masked_number NOT GLOB '*[0-9][0-9][0-9][0-9][0-9]*'),
  currency TEXT NOT NULL DEFAULT 'INR',
  source TEXT NOT NULL CHECK (source IN ('linked', 'indmoney', 'statement', 'tradebook', 'manual')),  -- 'linked': a bank connector of your own (README)
  external_id TEXT,                    -- the source's own id for the account
  opened_on TEXT,
  closed_on TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX accounts_source_external ON accounts (source, external_id) WHERE external_id IS NOT NULL;

-- Joint accounts have two owners; share splits net worth by person.
CREATE TABLE account_owners (
  account_id TEXT NOT NULL REFERENCES accounts (id),
  person_id TEXT NOT NULL REFERENCES people (id),
  share REAL NOT NULL DEFAULT 1 CHECK (share > 0 AND share <= 1),
  PRIMARY KEY (account_id, person_id)
);

-- What arrived and what it produced.
CREATE TABLE imports (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('zerodha_tradebook', 'sbi_xlsx', 'dcb_pdf', 'linked', 'indmoney', 'manual')),
  account_id TEXT REFERENCES accounts (id),
  file_sha256 TEXT,
  period_from TEXT,
  period_to TEXT,
  rows_parsed INTEGER NOT NULL DEFAULT 0,
  rows_inserted INTEGER NOT NULL DEFAULT 0,
  rows_duplicate INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('parsed', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE bank_txns (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  txn_date TEXT NOT NULL,
  posted_at TEXT,                      -- UTC time when the source has one
  amount_minor INTEGER NOT NULL,       -- signed: + credit, - debit
  balance_minor INTEGER,               -- running balance after the row, when the source gives it
  narration TEXT,
  ref_no TEXT,
  category TEXT,
  merchant TEXT,                       -- cleaned payee name, when the source has one; never sent to the MCP
  note TEXT,
  excluded_from_cash_flow INTEGER NOT NULL DEFAULT 0,  -- own-account moves, or a refund already netted into its spend
  flow_minor INTEGER,                  -- signed amount that counts as money in or out; NULL means amount_minor
  flow_month TEXT,                     -- YYYY-MM the row counts in, when it isn't its own month
  transfer_group TEXT,                 -- both legs of an own-account transfer share it; kept out of spend and income
  source TEXT NOT NULL,                -- 'sbi_xlsx', 'dcb_pdf', 'linked'
  source_ref TEXT,                     -- source's own id when it has one
  dedupe_key TEXT NOT NULL,
  import_id INTEGER REFERENCES imports (id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (account_id, dedupe_key)
);
CREATE INDEX bank_txns_date ON bank_txns (txn_date);
-- Daily own-transfer linking and the spend and income views read only unlinked rows in a date range.
CREATE INDEX bank_txns_unlinked_date ON bank_txns (txn_date) WHERE transfer_group IS NULL;
-- Latest balance and last row per account: an index seek instead of a scan of the account.
CREATE INDEX bank_txns_account_date ON bank_txns (account_id, txn_date, id);
CREATE INDEX bank_txns_transfer ON bank_txns (transfer_group) WHERE transfer_group IS NOT NULL;

CREATE TABLE instruments (
  id INTEGER PRIMARY KEY,
  isin TEXT UNIQUE,
  symbol TEXT NOT NULL,                -- exchange symbol, scheme name or coin symbol
  name TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('stock', 'etf', 'mf', 'crypto', 'commodity')),
  asset_class TEXT NOT NULL CHECK (asset_class IN ('equity', 'debt', 'hybrid', 'gold', 'crypto', 'other')),
  currency TEXT NOT NULL DEFAULT 'INR',
  amfi_code TEXT,                      -- mfapi.in price key
  ticker TEXT,                         -- Yahoo chart price key, e.g. GOLDBEES.NS
  coingecko_id TEXT,                   -- CoinGecko price key, e.g. bitcoin
  sebi_category TEXT,
  tax_class TEXT CHECK (tax_class IN ('equity', 'debt', 'other')),
  events_from TEXT,                    -- how far back its dividends and splits have been read
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX instruments_symbol_without_isin ON instruments (kind, symbol) WHERE isin IS NULL;

CREATE TABLE inv_txns (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  instrument_id INTEGER REFERENCES instruments (id),
  trade_date TEXT NOT NULL,
  executed_at TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('buy', 'sell', 'bonus', 'split', 'dividend', 'deposit', 'withdrawal')),
  quantity REAL NOT NULL DEFAULT 0,
  price REAL,
  amount_minor INTEGER NOT NULL,       -- gross value (quantity x price) or cash amount; always positive
  fees_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  transfer_group TEXT,                 -- broker deposit matched to its bank leg
  source TEXT NOT NULL,
  source_ref TEXT,
  dedupe_key TEXT NOT NULL,
  import_id INTEGER REFERENCES imports (id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (account_id, dedupe_key),
  CHECK (instrument_id IS NOT NULL OR kind IN ('deposit', 'withdrawal'))
);
CREATE INDEX inv_txns_instrument ON inv_txns (account_id, instrument_id, trade_date);
-- A trade typed or pasted in, rather than sent by a source (its rows can be removed again).
CREATE INDEX inv_txns_typed ON inv_txns (source) WHERE source = 'typed';

-- FIFO lots and realised gains: derived from inv_txns, rebuilt on each valuation run.
CREATE TABLE lots (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  instrument_id INTEGER NOT NULL REFERENCES instruments (id),
  buy_txn_id INTEGER REFERENCES inv_txns (id),
  acquired_on TEXT NOT NULL,
  quantity_open REAL NOT NULL,
  cost_per_unit REAL NOT NULL,
  currency TEXT NOT NULL
);
CREATE INDEX lots_position ON lots (account_id, instrument_id);

CREATE TABLE realised_gains (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  instrument_id INTEGER NOT NULL REFERENCES instruments (id),
  buy_txn_id INTEGER REFERENCES inv_txns (id),
  sell_txn_id INTEGER NOT NULL REFERENCES inv_txns (id),
  quantity REAL NOT NULL,
  acquired_on TEXT NOT NULL,
  sold_on TEXT NOT NULL,
  cost_minor INTEGER NOT NULL,
  proceeds_minor INTEGER NOT NULL,
  currency TEXT NOT NULL
);

-- Cash, gold items, claims and fixed holdings (e.g. crypto with no trade history).
CREATE TABLE manual_assets (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL CHECK (kind IN ('cash', 'gold_item', 'claim', 'fixed_holding')),
  label TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  amount_minor INTEGER,                -- cash on hand, or a claim's expected value
  account_id TEXT REFERENCES accounts (id),       -- fixed_holding: the platform it sits on
  instrument_id INTEGER REFERENCES instruments (id),
  quantity REAL,
  cost_minor INTEGER,
  weight_g REAL,                       -- gold_item
  purity REAL CHECK (purity IS NULL OR (purity > 0 AND purity <= 1)),  -- fineness: 24K = 0.999, 22K = 0.916
  gold_value_minor INTEGER,            -- gold_item bill: metal value
  making_minor INTEGER,                -- gold_item bill: making charges
  gst_minor INTEGER,                   -- gold_item bill: GST
  acquired_on TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (kind <> 'fixed_holding' OR (account_id IS NOT NULL AND instrument_id IS NOT NULL AND quantity IS NOT NULL)),
  CHECK (kind <> 'gold_item' OR (weight_g IS NOT NULL AND purity IS NOT NULL)),
  CHECK (kind NOT IN ('cash', 'claim') OR amount_minor IS NOT NULL)
);
-- One active fixed holding per account and instrument, so concurrent quick-adds can't duplicate it.
CREATE UNIQUE INDEX manual_assets_fixed_holding ON manual_assets (account_id, instrument_id) WHERE kind = 'fixed_holding' AND status = 'active';

CREATE TABLE deposits (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL CHECK (kind IN ('FD', 'RD')),
  institution TEXT NOT NULL,
  masked_number TEXT CHECK (masked_number IS NULL OR masked_number NOT GLOB '*[0-9][0-9][0-9][0-9][0-9]*'),
  principal_minor INTEGER,             -- FD
  installment_minor INTEGER,           -- RD, per month
  rate_pct REAL NOT NULL,
  compounding TEXT NOT NULL CHECK (compounding IN ('monthly', 'quarterly', 'half_yearly', 'yearly', 'simple')),
  start_date TEXT NOT NULL,
  maturity_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'matured', 'closed')),
  notes TEXT,
  pays_out INTEGER NOT NULL DEFAULT 0 CHECK (pays_out IN (0, 1)),  -- interest goes to the bank, so it stays at its principal
  auto_renews INTEGER NOT NULL DEFAULT 0 CHECK (auto_renews IN (0, 1)),  -- keeps counting past maturity until the new term arrives
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'linked')),
  external_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK ((kind = 'FD' AND principal_minor IS NOT NULL) OR (kind = 'RD' AND installment_minor IS NOT NULL))
);
CREATE UNIQUE INDEX deposits_external ON deposits (source, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE policies (
  id INTEGER PRIMARY KEY,
  insurer TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('life', 'health', 'term', 'vehicle', 'home', 'other')),
  plan_name TEXT,
  masked_number TEXT CHECK (masked_number IS NULL OR masked_number NOT GLOB '*[0-9][0-9][0-9][0-9][0-9]*'),
  cover_minor INTEGER,
  premium_minor INTEGER,
  premium_frequency TEXT CHECK (premium_frequency IN ('monthly', 'quarterly', 'half_yearly', 'yearly', 'single')),
  renewal_date TEXT,
  maturity_date TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'linked')),
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX policies_external ON policies (source, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE policy_insured (
  policy_id INTEGER NOT NULL REFERENCES policies (id),
  person_id TEXT NOT NULL REFERENCES people (id),
  PRIMARY KEY (policy_id, person_id)
);

-- Everything a linked source reports as one current figure. Debts are negative. A row the source stops
-- reporting is closed, never deleted.
CREATE TABLE reported_values (
  source TEXT NOT NULL CHECK (source IN ('linked')),
  external_id TEXT NOT NULL,           -- 'epf', 'ppf', 'cash', 'nps:<masked PRAN>', 'custom:<id>', 'card:<id>', 'loan:<id>'
  person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL CHECK (kind IN ('epf', 'ppf', 'nps', 'cash', 'custom', 'credit_card', 'loan')),
  label TEXT NOT NULL,
  asset_class TEXT NOT NULL,
  platform TEXT NOT NULL,
  value_minor INTEGER NOT NULL,        -- INR paise
  value_date TEXT NOT NULL,
  first_seen TEXT,                     -- adding a loan or a flat is not a loss or a gain made that day
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (source, external_id)
);

-- What no source reports and only its owner knows: EPF, PPF, NPS, a home, a vehicle, unlisted shares, a loan.
CREATE TABLE own_balances (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  kind TEXT NOT NULL CHECK (kind IN ('epf', 'ppf', 'nps', 'property', 'vehicle', 'unlisted', 'crypto', 'savings', 'loan')),
  label TEXT NOT NULL,
  closed_on TEXT,                      -- taken off from this day; the days before it keep their figures
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Its balance as typed on a day. The monthly amount and the yearly rate carry it forward until the next one.
CREATE TABLE own_readings (
  balance_id INTEGER NOT NULL REFERENCES own_balances (id),
  as_of TEXT NOT NULL,
  balance_minor INTEGER NOT NULL CHECK (balance_minor >= 0),  -- INR paise; a loan's is what is still owed
  monthly_minor INTEGER NOT NULL DEFAULT 0,  -- added each month; for a loan, the EMI paid
  rate_pct REAL NOT NULL DEFAULT 0,    -- a year; below zero for something losing value (a car)
  typed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (balance_id, as_of)
);

-- Loans and IOUs with people outside the system.
CREATE TABLE ious (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  counterparty TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('lent', 'borrowed')),
  principal_minor INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  rate_pct REAL,
  start_date TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'written_off')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE iou_payments (
  id INTEGER PRIMARY KEY,
  iou_id INTEGER NOT NULL REFERENCES ious (id),
  bank_txn_id INTEGER REFERENCES bank_txns (id),
  paid_on TEXT NOT NULL,
  amount_minor INTEGER NOT NULL        -- reduces the outstanding principal
);

-- Invoices posted to /ingest/invoice; meant to be matched to the bank credit for INR, date and rate.
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY,
  invoice_no TEXT NOT NULL UNIQUE,
  invoice_date TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people (id),
  lines_json TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  bank_txn_id INTEGER REFERENCES bank_txns (id),
  received_inr_paise INTEGER,
  fx_rate REAL,
  received_on TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Daily values: append only (INSERT OR IGNORE on the primary key).
CREATE TABLE prices_daily (
  instrument_id INTEGER NOT NULL REFERENCES instruments (id),
  price_date TEXT NOT NULL,
  price REAL NOT NULL,
  currency TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (instrument_id, price_date)
);

CREATE TABLE fx_daily (
  base TEXT NOT NULL,
  quote TEXT NOT NULL,
  rate_date TEXT NOT NULL,
  rate REAL NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (base, quote, rate_date)
);

CREATE TABLE holdings_daily (
  as_of TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  instrument_id INTEGER NOT NULL REFERENCES instruments (id),
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  price_date TEXT NOT NULL,            -- older than as_of means a stale price
  currency TEXT NOT NULL,
  fx_to_inr REAL NOT NULL,
  value_inr_paise INTEGER NOT NULL,
  cost_inr_paise INTEGER NOT NULL,
  PRIMARY KEY (as_of, account_id, instrument_id)
);

CREATE TABLE balances_daily (
  as_of TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  balance_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  fx_to_inr REAL NOT NULL,
  value_inr_paise INTEGER NOT NULL,
  balance_date TEXT NOT NULL,          -- date of the last known balance (statements lag)
  source TEXT NOT NULL,
  PRIMARY KEY (as_of, account_id)
);
-- Latest stored balance per account on or before a date.
CREATE INDEX balances_daily_account ON balances_daily (account_id, as_of);

-- Net worth and returns, also per person within each asset class, platform and instrument ('<person id>:<key>').
CREATE TABLE net_worth_daily (
  as_of TEXT NOT NULL,
  dimension TEXT NOT NULL CHECK (dimension IN ('total', 'person', 'asset_class', 'platform', 'person_asset_class', 'person_platform')),
  dim_key TEXT NOT NULL,
  value_inr_paise INTEGER NOT NULL,
  PRIMARY KEY (as_of, dimension, dim_key)
);
-- One series over time reads one dimension's days. Covering: the value comes from the index.
CREATE INDEX net_worth_daily_series ON net_worth_daily (dimension, dim_key, as_of, value_inr_paise);

CREATE TABLE returns (
  as_of TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('instrument', 'account', 'asset_class', 'platform', 'person', 'family', 'person_asset_class', 'person_platform', 'person_instrument')),
  scope_key TEXT NOT NULL,
  invested_inr_paise INTEGER NOT NULL, -- cost of what is held now
  value_inr_paise INTEGER NOT NULL,
  realised_inr_paise INTEGER NOT NULL DEFAULT 0, -- gain booked on sales: proceeds minus the cost of the units sold
  xirr REAL,                           -- annualised over every buy, sale and today's value; NULL when it does not converge
  first_flow_date TEXT,                -- XIRR over under a year is shown as a plain gain
  PRIMARY KEY (as_of, scope, scope_key)
);

-- Fund scorecard.
CREATE TABLE fund_stats (
  instrument_id INTEGER NOT NULL REFERENCES instruments (id),
  as_of TEXT NOT NULL,
  return_1y REAL,
  return_3y REAL,
  return_5y REAL,
  rolling_3y_median REAL,
  volatility_3y REAL,
  category_rank INTEGER,
  category_count INTEGER,
  expense_ratio REAL,
  plan TEXT CHECK (plan IN ('direct', 'regular')),
  benchmark TEXT,
  benchmark_1y REAL,
  benchmark_3y REAL,
  benchmark_5y REAL,
  rolling_3y_beat_share REAL,
  rolling_windows INTEGER,
  sharpe_3y REAL,
  sortino_3y REAL,
  beta_3y REAL,
  up_capture_3y REAL,
  down_capture_3y REAL,
  max_drawdown_3y REAL,
  risk_free_3y REAL,
  history_from TEXT,
  -- the index's own risk figures over the same 3 years
  benchmark_sharpe_3y REAL,
  benchmark_volatility_3y REAL,
  benchmark_max_drawdown_3y REAL,
  PRIMARY KEY (instrument_id, as_of)
);

CREATE TABLE reviews (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body_md TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Disagreements and anomalies go here for a person to resolve; never merged silently.
CREATE TABLE review_queue (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,                  -- 'sell_exceeds_lots', 'balance_chain_break', 'price_missing', ...
  subject TEXT NOT NULL,               -- stable key so a repeat run doesn't add a duplicate
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  resolved_at TEXT,
  UNIQUE (kind, subject)
);

CREATE TABLE source_runs (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,                -- 'mfapi', 'yahoo', 'frankfurter', 'coingecko', 'indmoney', 'valuation'
  run_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'failing', 'skipped')),
  rows INTEGER NOT NULL DEFAULT 0,
  detail TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL
);
-- Latest run per source for the data-health view.
CREATE INDEX source_runs_source_id ON source_runs (source, id);

-- Dividends and splits as the exchange announced them, per unit held on the ex-date (before any later split).
CREATE TABLE instrument_events (
  instrument_id INTEGER NOT NULL REFERENCES instruments (id),
  ex_date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('dividend', 'split')),
  value REAL NOT NULL CHECK (value > 0),  -- dividend: money per unit; split: new units per old unit
  currency TEXT NOT NULL,
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (instrument_id, ex_date, kind)
);

-- Each view's return over the usual periods, and the same money in an index fund, worked out nightly.
CREATE TABLE period_returns (
  as_of TEXT NOT NULL,
  scope_key TEXT NOT NULL,             -- 'family' or a person id
  period TEXT NOT NULL CHECK (period IN ('ytd', '1y', '3y', 'all')),
  result TEXT NOT NULL,                -- JSON: PeriodResult (src/analysis/period.ts)
  PRIMARY KEY (as_of, scope_key, period)
);

-- Daily closes for analysis: NSE indices (with NSE's P/E, P/B, dividend yield), US indices, and each holding's
-- own series. Kept apart from prices_daily, which values holdings; this one only feeds indicators.
CREATE TABLE series_daily (
  series TEXT NOT NULL,                -- 'nse:Nifty 50', 'yahoo:^GSPC', 'ins:<instrument id>'
  as_of TEXT NOT NULL,
  close REAL NOT NULL,
  pe REAL,
  pb REAL,
  div_yield REAL,
  source TEXT NOT NULL,                -- 'nse', 'yahoo', 'mfapi'
  PRIMARY KEY (series, as_of)
);

-- Indicators for each series on each day (src/analysis/indicators.ts), so yesterday's zones can be compared.
CREATE TABLE signals_daily (
  as_of TEXT NOT NULL,
  series TEXT NOT NULL,
  close REAL NOT NULL,
  sma50 REAL,
  sma200 REAL,
  ema200 REAL,
  dist_ema200 REAL,
  rsi14 REAL,
  high_52w REAL NOT NULL,
  low_52w REAL NOT NULL,
  from_high REAL NOT NULL,
  ret_1m REAL,
  ret_3m REAL,
  ret_6m REAL,
  ret_1y REAL,
  trend TEXT CHECK (trend IN ('above', 'near', 'below')),
  rsi_zone TEXT CHECK (rsi_zone IN ('oversold', 'neutral', 'overbought')),
  drawdown_zone TEXT CHECK (drawdown_zone IN ('near_high', 'dip', 'correction', 'bear')),
  cross TEXT CHECK (cross IN ('golden', 'death')),
  PRIMARY KEY (as_of, series)
);
CREATE INDEX signals_daily_series ON signals_daily (series, as_of);

-- A zone that changed from one day to the next: the alerts list.
CREATE TABLE signal_events (
  id INTEGER PRIMARY KEY,
  as_of TEXT NOT NULL,
  series TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('trend', 'rsi', 'drawdown', 'cross')),
  from_zone TEXT,
  to_zone TEXT NOT NULL,
  close REAL NOT NULL,
  UNIQUE (series, kind, as_of)
);
CREATE INDEX signal_events_date ON signal_events (as_of);

-- Market-wide readings, one value per metric per day: India VIX, breadth, index valuation percentiles,
-- foreign investors' daily net flow (NSDL), participants' index-futures positions (NSE), Market Mood Index.
CREATE TABLE market_daily (
  as_of TEXT NOT NULL,
  metric TEXT NOT NULL,
  value REAL NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (as_of, metric)
);
-- The latest value per reading seeks this index once per metric.
CREATE INDEX market_daily_metric ON market_daily (metric, as_of);

-- Headlines and exchange filings for a holding ('ins:<id>') or the market ('market'). Titles and links only.
CREATE TABLE news_items (
  id INTEGER PRIMARY KEY,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('news', 'filing')),
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  publisher TEXT,
  published_at TEXT NOT NULL,          -- UTC ISO
  fetched_at TEXT NOT NULL,
  matters REAL,                        -- how likely it is to matter to the holding (0 to 1)
  sorted_by TEXT,                      -- what judged that
  UNIQUE (subject, url)
);
CREATE INDEX news_items_subject ON news_items (subject, published_at);
CREATE INDEX news_items_published ON news_items (published_at);

-- A fund as INDmoney reports it. INDmoney lists direct plans only, so only direct-plan holdings get a row.
-- Returns are % a year; the benchmark is the official total-return index (e.g. "Nifty 500 TR INR").
CREATE TABLE fund_facts (
  instrument_id INTEGER PRIMARY KEY REFERENCES instruments (id),
  ind_key TEXT NOT NULL,
  expense_ratio REAL,
  category TEXT,
  category_rank_3y INTEGER,           -- by 3-year return within the category; null when unranked (index funds)
  category_count_3y INTEGER,
  category_return_3y REAL,            -- category average
  benchmark_name TEXT,
  benchmark_tri_1y REAL,
  benchmark_tri_3y REAL,
  benchmark_tri_5y REAL,
  as_of TEXT NOT NULL
);

-- Analyst consensus per held stock (Indian and US). Shares are 0 to 1; upside is the mean target against the
-- current price, as a fraction.
CREATE TABLE analyst_views (
  instrument_id INTEGER PRIMARY KEY REFERENCES instruments (id),
  consensus TEXT,
  analysts INTEGER,
  buy_share REAL,
  hold_share REAL,
  sell_share REAL,
  target_upside REAL,
  as_of TEXT NOT NULL
);

-- What each held fund and ETF holds, from Capital Friends' open data (CC BY 4.0, credit shown on the page), read from
-- the fund houses' monthly portfolio disclosures.
-- Replaced once a month by the collector's research part, when the dataset has a newer month.

CREATE TABLE fund_portfolios (
  instrument_id INTEGER PRIMARY KEY REFERENCES instruments (id),
  scheme_id TEXT NOT NULL,             -- the dataset's id, e.g. 'example-amc/example-flexi-cap-fund'
  month TEXT NOT NULL,                 -- 'YYYY-MM' the disclosure is for
  equity_india REAL,                   -- % of net assets
  equity_abroad REAL,
  fetched_at TEXT NOT NULL
);

-- One row per security a fund holds; weight is % of the fund's net assets. Rows without an ISIN (cash, TREPS,
-- margin) are left out; a security listed twice is summed.
CREATE TABLE fund_holdings (
  instrument_id INTEGER NOT NULL REFERENCES instruments (id),
  isin TEXT NOT NULL,
  name TEXT NOT NULL,
  industry TEXT,
  asset TEXT NOT NULL,                 -- 'Equity', 'Foreign Equity', 'REIT/InvIT', 'Money Market', …
  cap TEXT,                            -- 'Large', 'Mid', 'Small'
  weight REAL NOT NULL,
  PRIMARY KEY (instrument_id, isin)
);

-- Suggestions: what was done with each To do card, and settings such as the
-- target mix. A card's id names one occurrence (a person and tax year, a month), so a new occurrence shows again.
CREATE TABLE card_states (
  card_id TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('done', 'snoozed', 'dismissed')),
  until TEXT,                          -- snoozed until this IST date
  updated_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,                -- 'target_mix'
  value TEXT NOT NULL,                 -- JSON
  updated_at TEXT NOT NULL
);

-- Per-person tax inputs no source reports: income typed in, old-regime deductions and tax already paid.
-- Removed rows are kept with status 'removed'.
CREATE TABLE tax_entries (
  id INTEGER PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people (id),
  tax_year TEXT NOT NULL,                -- '2026-27'
  kind TEXT NOT NULL CHECK (kind IN (
    'salary', 'professional', 'business', 'rent', 'other',
    'ded_80c', 'ded_nps', 'ded_health', 'ded_health_parents', 'ded_interest',
    'tds', 'advance')),
  label TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  digital_share REAL CHECK (digital_share BETWEEN 0 AND 1),  -- business receipts taken digitally (6% instead of 8%)
  paid_on TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX tax_entries_year ON tax_entries (tax_year, person_id) WHERE status = 'active';

-- What was decided, why, and what would change it; looked at again after 3, 6 and 12 months.
CREATE TABLE decisions (
  id INTEGER PRIMARY KEY,
  made_on TEXT NOT NULL,
  person_id TEXT REFERENCES people (id),
  subject TEXT NOT NULL,               -- 'mf:<AMFI code>' or 'yahoo:<symbol>', the key its price is read by
  name TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('buy', 'add', 'hold', 'trim', 'sell', 'skip')),
  amount_minor INTEGER,
  reason TEXT NOT NULL,
  change_mind TEXT,
  price REAL,                          -- rupees per unit on the day
  index_name TEXT NOT NULL,            -- the index it is judged against (INDEX_FUNDS in src/markets/collect.ts)
  index_level REAL,                    -- that index fund's price on the day
  latest_price REAL,                   -- both again, as of latest_on (nightly)
  latest_index REAL,
  latest_on TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'removed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE decision_checks (
  decision_id INTEGER NOT NULL REFERENCES decisions (id),
  months INTEGER NOT NULL CHECK (months IN (3, 6, 12)),
  due_on TEXT NOT NULL,
  price REAL,
  index_level REAL,
  verdict TEXT CHECK (verdict IN ('right', 'wrong', 'unclear')),
  note TEXT,
  answered_on TEXT,
  PRIMARY KEY (decision_id, months)
);

-- Phone notifications (Web Push): one row per browser that turned them on, and what the nightly run
-- remembers between nights (each holding's last word, and every notification already sent).
CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,           -- the push service URL for that browser; a capability, never logged
  p256dh TEXT NOT NULL,                -- the browser's public key, base64url
  auth TEXT NOT NULL,                  -- the browser's authentication secret, base64url
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'off', 'gone')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_sent_at TEXT
);

CREATE TABLE alert_state (
  key TEXT PRIMARY KEY,                -- 'word:<instrument_id>' or 'sent:<alert key>'
  value TEXT NOT NULL,                 -- the word, or the IST date it was sent
  updated_at TEXT NOT NULL
);

-- AI layer: every note an open model wrote from a fact sheet, with the facts it saw, its raw reply,
-- the lines code checks kept and dropped, and the prompt's version and hash. Comparisons between two prompts keep
-- the family's pick and the judge model's.
CREATE TABLE ai_notes (
  id INTEGER PRIMARY KEY,
  subject TEXT NOT NULL,               -- 'holding:<instrument_id>', 'portfolio', 'market' or 'ask'
  as_of TEXT NOT NULL,                 -- the data date the facts are from
  prompt TEXT NOT NULL,                -- '<job>@v<version>'
  prompt_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  question TEXT,                       -- asks only
  facts TEXT NOT NULL,                 -- JSON fact sheet: instruments, percentages, headlines; no person or rupee amount
  reply TEXT NOT NULL,                 -- the model's reply as written
  lines TEXT NOT NULL,                 -- JSON lines that passed the checks
  dropped TEXT NOT NULL,               -- JSON lines that failed, with the reason
  pair TEXT,                           -- set on both notes of a prompt comparison
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ai_notes_subject ON ai_notes (subject, prompt, id);
CREATE INDEX ai_notes_pair ON ai_notes (pair) WHERE pair IS NOT NULL;

CREATE TABLE ai_votes (
  pair TEXT PRIMARY KEY,
  judge TEXT CHECK (judge IN ('current', 'candidate', 'tie')),
  choice TEXT CHECK (choice IN ('current', 'candidate', 'tie')),
  decided_at TEXT
);

-- OAuth client state for the MCP servers the Worker signs in to (src/sources/connection.ts).
-- Read scopes only. Tokens are stored as issued: this database already holds what they read, and only the
-- owner's Cloudflare account can reach it.
CREATE TABLE source_connections (
  source TEXT PRIMARY KEY CHECK (source IN ('indmoney')),
  redirect_url TEXT NOT NULL,          -- this Worker's callback URL, fixed when connecting
  client_json TEXT,                    -- dynamic client registration, with the client secret when the source issues one
  tokens_json TEXT,                    -- access and refresh token
  code_verifier TEXT,                  -- PKCE, only while connecting
  state TEXT,                          -- callback check, only while connecting
  connected_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
