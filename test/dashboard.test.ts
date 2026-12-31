import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it, } from "vitest";
import { seedSampleData } from "../scripts/sample-data";
import { app } from "../src/app";
import { duesFor, upcomingDues } from "../src/dashboard/attention";
import { compactInr, dayLabel, monthName, payeeFromNarration, tidyName, whose } from "../src/dashboard/format";
import { different, moneyView, paceOf } from "../src/analysis/money";
import { addMonths, istDate } from "../src/lib/dates";
import { ensureAccount, ensurePeople } from "../src/db/ingest";
import { addTaxEntry } from "../src/db/tax";
import { GOLD_GRAM_INSTRUMENT } from "../src/valuation/run";
import { arrivedStatement, flowsByMonth, listTransactions } from "../src/db/queries";
import { ACCESS_VARS } from "./helpers/access";
import { createTestDb } from "./helpers/d1";
import { ALL_MATCH, BALANCE_GAP } from "../src/valuation/balances";

const env = (db: D1Database, extra: Partial<Env> = {}) => ({ DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub", ...extra });
const get = (db: D1Database, path: string, extra: Partial<Env> = {}, host = "localhost") =>
  app.request(`http://${host}${path}`, { headers: { host } }, env(db, extra));

describe("who pays for work", () => {
  const TODAY = istDate(new Date());
  /** The sample family, a professional and a parent whose work income isn't counted, each paid today. */
  const family = async () => {
    const db = createTestDb();
    await seedSampleData(db, TODAY);
    await db.batch([
      db.prepare("UPDATE people SET income_basis = CASE id WHEN 'me' THEN 'presumptive_professional' ELSE 'none' END, display_name = CASE id WHEN 'parent1' THEN 'Mother' ELSE display_name END"),
      ...["me", "parent1"].flatMap((id) => [
        db.prepare("INSERT INTO accounts (id, kind, platform, label, currency, source) VALUES (?, 'bank', 'B', ?, 'INR', 'linked')").bind(`pay-${id}`, `Pay ${id}`),
        db.prepare("INSERT INTO account_owners (account_id, person_id, share) VALUES (?, ?, 1)").bind(`pay-${id}`, id),
      ]),
      earned(db, "me", "ACMECORPORATION H"),
      earned(db, "me", "Friend Paying Back"),
      earned(db, "parent1", "Pupil"),
    ]);
    return db;
  };
  const earned = (db: D1Database, person: string, payer: string) =>
    db
      .prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, merchant, category, source, source_ref, dedupe_key) VALUES (?, ?, 50000, ?, 'Earnings', 'linked', ?, ?)")
      .bind(`pay-${person}`, TODAY, payer, payer, payer);
  const asks = async (db: D1Database, who: string) => (await (await get(db, `/?person=${who}`)).text()).match(/Say who pays [^<]+ for work/g) ?? [];
  const card = async (db: D1Database) => (await (await get(db, "/tax?person=me")).text()).split('id="payers"')[1]!.split("</section>")[0]!;

  it("asks once, then lists only who pays, and a friend's payment later doesn't ask again", async () => {
    const db = await family();
    expect(await asks(db, "me")).toContain("Say who pays you for work");
    const before = await card(db);
    expect(before).toContain("Who pays you for work?");
    const keys = [...before.matchAll(/name="payer" value="([^"]+)"/g)].map((m) => m[1]!);
    const body = new URLSearchParams([["personId", "me"], ...keys.map((k) => ["payer", k]), ["work", "acmecorp"]]);
    const saved = await app.request("http://localhost/tax/payers", { method: "POST", body, headers: { host: "localhost", origin: "http://localhost" } }, env(db));
    expect(saved.headers.get("location")).toBe("/tax?added=payers#payers");
    await earned(db, "me", "Another Friend").run();
    expect(await asks(db, "me")).toEqual([]);
    const [listed, change] = (await card(db)).split("<details");
    expect(listed).toContain("Acmecorporation H");
    expect(listed).not.toContain("Friend");
    expect(change).toContain("Another Friend");
  });

  it("never asks about someone whose work income isn't counted", async () => {
    const found = await asks(await family(), "all");
    expect(found.length).toBeGreaterThan(0);
    expect(found.join()).not.toContain("Mother");
  });
});

describe("dashboard with sample data", () => {
  const db = createTestDb();
  const today = istDate(new Date());
  beforeAll(async () => {
    const seeded = await seedSampleData(db, today);
    expect(seeded.bankRows).toBeGreaterThan(40);
  });

  it.each([
    ["/?person=all", ["Net worth, family", "Needs you", "Bills and dates", "Upkeep", "other checks are fine", 'id="changed"', "Since last night", "This week", "Spent this month", "Investments against the index", "Strong on every check", "Financial health", "Emergency money", "Where it is", "By person", 'href="/?person=parent1"', "By kind", "By platform", 'class="line"', 'href="/?range=1y" data-swap="worth" aria-current="true"', "All accounts", "Joint savings (sample)", "XXXX1111"]],
    ["/?range=1m&person=all", ['href="/?range=1m" data-swap="worth" aria-current="true"', "since "]],
    ["/wealth?person=all", ["Holdings", "NIFTYBEES", "of investments", "What you hold, by size", "Against the index", 'data-load="/wealth/', 'href="/wealth/assets"', 'href="/wealth/insurance"', 'href="/wealth/check"', 'href="/wealth/sips"', 'href="/wealth/funds"', 'href="/wealth/inside"', 'href="/wealth/trades"', 'href="/wealth/decisions"', 'href="/wealth/mix"']],
    ["/wealth/assets?person=all", ["Other assets", "Necklace (sample)", "Sample Bank", "Friend A", "Travel refund (sample)", 'action="/quick-add/gold_item"', 'action="/quick-add/own"']],
    ["/wealth/insurance?person=all", ["Sample Health Insurer", 'action="/quick-add/policy"']],
    ["/wealth/returns?person=all", ["You against the index", "Any dates, any holding", "On what you hold", "By asset class", "By platform", "By person"]],
    ["/wealth/sips?person=all", ["SIPs"]],
    ["/wealth/trades?person=all", ["Buys and sales", "NIFTYBEES", 'action="/wealth/trades"', 'action="/wealth/trades/paste"']],
    ["/wealth/mix", ["Target mix", 'action="/settings/target-mix"']],
    ["/cash?person=all", ["Where it went", "Payments", "Groceries", "Sample Grocer", 'class="txday"', "Bank text", 'class="pill"', 'href="/cash/months"', "/cash/out?month=", "/cash/in?month=", 'href="/cash/bank"', 'href="/cash/coming"', 'href="/cash/payments.csv"']],
    ["/cash/months?person=all", ["Spent, invested and left over", "Each category by month"]],
    ["/cash/bank?person=all", ["Money in the bank"]],
    ["/cash/coming?person=all", ["Sample Co-op Bank"]],
    ["/cash/out?person=all", ["Spent per month", "Who it went to", "Paid from", "Biggest payments", "Sample Grocer"]],
    ["/cash/in?person=all", ['href="/cash"', "Came in per month", "Salary", "Who it came from"]],
    ["/markets", ["How markets are doing", "Interest rates", "News on what you hold", "What if you sold on every dip?", 'href="/markets/mood"', 'href="/markets/signals"']],
    ["/tax?person=me", ["An estimate until the year ends", "Gains from selling", "Not counted", 'href="/tax/sheet/me"']],
    ["/tax?person=all", ["By person", 'href="/tax/names"', 'href="/tax/typed"', 'href="/tax/sell"', 'href="/tax/rules"']],
    ["/tax/sheets", ['href="/tax/sheet/me?year=']],
    ["/tax/names", ["Whose name next"]],
    ["/tax/typed?person=all", ["Profiles", 'action="/quick-add/tax_entry"']],
    ["/tax/sell?person=all", ["NIFTYBEES", "more units turn long-term"]],
    ["/tax/rules", ["12 lakh", "Crypto"]],
    ["/ask", ['action="/ask"', "Where does my money go?", "What changed since last night?"]],
    ["/settings", ["Theme", "Open with", "Connections", 'href="/settings/connect"', "Tell me when", "Your limits", 'action="/settings/kinds"', 'action="/settings/limits"', 'href="/settings/data"']],
    ["/settings/connect", ["Add a file", "What to add", "Sign in instead", "Zerodha", "Groww", "Upstox", "INDmoney", "By email", 'action="/connections/zerodha/connect"', 'enctype="multipart/form-data"']],
    ["/settings/data", ["Statement accounts", 'href="/settings/connect"', "Review queue", 'href="/settings#connections"', "Compare answers"]],
  ])("renders %s", async (path, expected) => {
    const res = await get(db, path);
    expect(res.status).toBe(200);
    const html = await res.text();
    for (const text of expected) expect(html).toContain(text);
    expect(html).toMatch(/^<!DOCTYPE html><html lang="en-IN"/);
    expect(html).not.toMatch(/\d{5,}4444|SAMPLE-0000-7777/);
  });

  it("returns to where money is added after a sign-in at a source, with its message, from the old address too", async () => {
    const res = await get(db, "/connections/indmoney/callback?error=access_denied&state=x");
    expect(res.status).toBe(303);
    const location = res.headers.get("location") ?? "";
    expect(location).toMatch(/^\/settings\/connect\?error=.+$/);
    const page = await (await get(db, location)).text();
    expect(page).toContain('class="flash error"');
    expect((await get(db, "/data?connected=indmoney")).headers.get("location")).toBe("/settings?connected=indmoney");
    expect(await (await get(db, "/settings?connected=indmoney")).text()).toContain("INDmoney connected");
  });

  it("puts net worth and spending first on Home, then what needs a look, then how it all does", async () => {
    const html = await (await get(db, "/?person=all")).text();
    const at = (text: string) => html.indexOf(text, html.indexOf("<main"));
    const order = ['id="worth"', 'class="total"', "Spent this month", 'id="needs"', "Investments against the index", "Financial health", 'id="split"', 'id="accounts"'].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(Math.min(...order)).toBeGreaterThan(0);
  });

  it("opens on Me, and Me or Family can be switched on every page", async () => {
    const home = await (await get(db, "/")).text();
    expect(home).toContain('<h2>Net worth</h2>');
    for (const path of ["/", "/cash", "/wealth", "/wealth/assets", "/markets", "/tax", "/cash/coming", "/settings"]) {
      const html = await (await get(db, path)).text();
      for (const id of ["me", "all"]) expect(html, path).toContain(`person=${id}`);
      expect(html, path).toMatch(/<a href="[^"]*person=me"[^>]*aria-current="true"[^>]*>Me<\/a>/);
    }
    const family = await app.request("http://localhost/cash", { headers: { host: "localhost", cookie: "open=all" } }, env(db));
    expect(await family.text()).toMatch(/<a href="[^"]*person=all"[^>]*aria-current="true"[^>]*>Family<\/a>/);
  });

  it("answers a range tap with the chart alone, and a full page for everything else", async () => {
    const part = await (await get(db, "/?range=1m&part=worth")).text();
    expect(part).toMatch(/^<section class="sec c7" id="worth"/);
    expect(part).toContain('href="/?range=1m" data-swap="worth" aria-current="true"');
    expect(part).not.toContain("<html");
  });

  it("gives each adult a tax sheet that names its sources and leaves name and PAN blank", async () => {
    const html = await (await get(db, "/tax/sheet/parent2")).text();
    for (const text of ["Tax sheet, ", "Full name", "PAN", "The year in short", "Tax, new regime", "Tax, old regime", "Advance tax", "Sample client", "For the CA to settle", "Print or save as PDF", "Losses brought forward"]) expect(html).toContain(text);
    expect((await get(db, "/tax/sheet/nobody")).status).toBe(404);
  });

  it("has five places and nothing at the old addresses", async () => {
    const html = await (await get(db, "/")).text();
    const tabs = html.slice(html.indexOf('class="tabs"'));
    for (const href of ["/", "/wealth", "/cash", "/markets", "/tax"]) expect(tabs).toContain(`href="${href}"`);
    expect([...tabs.slice(0, tabs.indexOf("</nav>")).matchAll(/<a /g)]).toHaveLength(5);
    for (const path of ["/investments", "/spending", "/income", "/family", "/assets", "/dues", "/health", "/funds", "/fixed-income", "/more", "/connections"]) expect({ path, status: (await get(db, path)).status }).toEqual({ path, status: 404 });
  });

  it("serves its own fonts, with every face on disk, and loads nothing from other hosts", async () => {
    const html = await (await get(db, "/")).text();
    const css = await (await get(db, /href="(\/s\/[^"]+\.css)"/.exec(html)![1]!)).text();
    const fonts = [...css.matchAll(/url\((\/fonts\/[^)]+)\)/g)].map((m) => m[1]!);
    expect(fonts).toHaveLength(6);
    for (const font of fonts) expect(existsSync(`public${font}`), font).toBe(true);
    expect(html).not.toMatch(/(src|href)="https?:/);
    expect(css).not.toMatch(/url\(["']?https?:/);
  });

  it("names a bank account that doesn't add up on Home, and says all match only when the night checked them all", async () => {
    const run = (status: string, detail: string) =>
      db.prepare("INSERT INTO source_runs (source, run_date, status, rows, detail, started_at, finished_at) VALUES ('balances', ?1, ?2, 5, ?3, ?1, ?1)").bind(today, status, detail).run();
    const home = async () => (await get(db, "/?person=all")).text();
    await run("ok", ALL_MATCH);
    expect(await home()).toContain("Every bank balance matches its payments");
    await run("ok", "4 of 5 match their payments; couldn't check Sample");
    expect(await home()).not.toContain("Every bank balance matches its payments");
    await run("failing", ALL_MATCH);
    expect(await home()).not.toContain("Every bank balance matches its payments");
    await run("ok", ALL_MATCH);
    await db.prepare("INSERT INTO review_queue (kind, subject, detail) VALUES (?, 'x:-40040', 'Sample: the balance is ₹400.40 less than its payments since 8 Dec 2026 come to')").bind(BALANCE_GAP).run();
    const html = (await home()).replace(/<[^>]+>/g, "");
    expect(html).toContain("₹400.40 less than its payments since 8 Dec 2026 come to");
    expect(html).not.toContain("Every bank balance matches its payments");
  });

  it("lists today's rates highest first on Markets, and on Tax what each person keeps of the best one", async () => {
    await db.batch([
      db.prepare("UPDATE people SET birth_year = 1960 WHERE id = 'parent1'"),
      ...[
        ["2026-12-10", "rbi_repo", 6],
        ["2026-12-10", "bank_savings", 2.5],
        ["2026-12-10", "bank_fd_low", 6],
        ["2026-12-10", "bank_fd_high", 6.8],
        ["2026-12-10", "gsec_10y", 7.25],
        ["2026-12-10", "gsec_10y_maturity", 2036],
        ["2026-10-01", "ss_ppf", 7.1],
        ["2026-10-01", "ss_nsc", 7.7],
        ["2026-10-01", "ss_scss", 8.2],
      ].map(([d, m, v]) => db.prepare("INSERT INTO market_daily (as_of, metric, value, source) VALUES (?, ?, ?, 'test')").bind(d, m, v)),
    ]);
    const html = await (await get(db, "/markets")).text();
    for (const text of ['id="rates"', "6.00%", "RBI Floating Rate Bond", "8.05%", "6.00–6.80%", "2.50%", "matures 2036", 'href="#rates"']) expect(html).toContain(text);
    // Rates read as their source states them, nowhere as what they come to in a year.
    expect(html.slice(html.indexOf('id="rates"'), html.indexOf("All ", html.indexOf('id="rates"')))).toMatch(/Bank FD, over 1 year[\s\S]*?<b>6\.80%/);
    await db.prepare("INSERT INTO deposits (person_id, kind, institution, principal_minor, rate_pct, compounding, start_date, maturity_date) VALUES ('me', 'FD', 'Bank Z', 10000000, 7.1, 'quarterly', '2026-01-01', '2028-01-01')").run();
    const wealth = await (await get(db, "/wealth/assets?person=me")).text();
    expect(wealth).toMatch(/Yours: Bank Z<\/span>[\s\S]*?<b>7\.10%/);
    expect(wealth).toContain("<b>2.50%");
    expect(html + wealth).not.toContain("stated");
    const tax = await (await get(db, "/tax/names")).text();
    for (const text of ["Whose name next", ">Keeps<", "of 8.05%", "Parent 1"]) expect(tax).toContain(text);
    // Highest rate first: SCSS 8.2 before the bond 8.05 before NSC 7.7.
    const rates = html.slice(html.indexOf("All ", html.indexOf('id="rates"')));
    expect(rates.indexOf("Senior Citizens")).toBeLessThan(rates.indexOf("RBI Floating Rate Bond"));
    expect(rates.indexOf("RBI Floating Rate Bond")).toBeLessThan(rates.indexOf(">NSC<"));
  });

  it("reads the market on Markets and your holdings where they are listed, with each figure explained on tap", async () => {
    const { results: funds } = await db.prepare("SELECT id FROM instruments WHERE kind IN ('mf', 'etf') AND currency = 'INR' AND id IN (SELECT instrument_id FROM lots WHERE quantity_open > 0) ORDER BY id LIMIT 2").all<{ id: number }>();
    expect(funds).toHaveLength(2);
    const [a, b] = funds.map((f) => f.id) as [number, number];
    const signal = (series: string, close: number, sma50: number, sma200: number, dist: number, trend: string, ret3m: number, rsi: number) =>
      db
        .prepare(
          `INSERT INTO signals_daily (as_of, series, close, sma50, sma200, ema200, dist_ema200, rsi14, high_52w, low_52w, from_high, ret_3m, ret_1y, trend, rsi_zone, drawdown_zone, cross)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.1, ?, 'neutral', 'near_high', ?)`,
        )
        .bind(today, series, close, sma50, sma200, close / (1 + dist), dist, rsi, close * 1.01, close * 0.7, -0.01, ret3m, trend, sma50 >= sma200 ? "golden" : "death");
    await db.batch([
      signal("nse:Nifty 50", 26000, 25500, 24500, 0.04, "above", 0.05, 62),
      signal(`ins:${a}`, 100, 104, 108, -0.06, "below", -0.08, 38),
      db.prepare("INSERT INTO fund_portfolios (instrument_id, scheme_id, month, equity_india, equity_abroad, fetched_at) VALUES (?, 'x/a', '2026-11', 90, 0, ?), (?, 'x/b', '2026-11', 90, 0, ?)").bind(a, today, b, today),
      db.prepare("INSERT INTO fund_holdings (instrument_id, isin, name, asset, weight) VALUES (?, 'INE1', 'Bank One', 'Equity', 9), (?, 'INE2', 'Soft Two', 'Equity', 6), (?, 'INE1', 'Bank One', 'Equity', 4), (?, 'INE3', 'Steel Three', 'Equity', 7)").bind(a, a, b, b),
      db.prepare("INSERT INTO fund_stats (instrument_id, as_of, rolling_3y_beat_share, rolling_windows, down_capture_3y) VALUES (?, ?, 0.8, 24, 0.8)").bind(a, today),
    ]);

    const markets = await (await get(db, "/markets")).text();
    for (const text of ["What this means for what you hold", "Nothing to change.", "So no reading here says to stop or sell.", 'href="/wealth#decide"', "In short", "Nifty 50 strong uptrend", 'href="#indices"', "Strong uptrend"]) expect(markets).toContain(text);
    for (const text of ["Your holdings", "Spread", "Overlap"]) expect(markets).not.toContain(text);
    const direction = await (await get(db, "/markets/direction")).text();
    for (const text of ["Strong uptrend", 'popovertarget="tip-', 'popover="auto"']) expect(direction).toContain(text);
    const wealth = await (await get(db, "/wealth?person=all")).text();
    // What to do, in words: the five questions, and each holding's own word in place of marks.
    for (const text of ["What asks for a decision", "Where does new money go?", "No target set", "Is anything too big?", ">To do<", "A falling price never does."]) expect(wealth).toContain(text);
    expect(wealth).not.toContain('class="dots"');
    // The row opens under itself: its price, five checks and what selling would cost in tax.
    const row = await (await get(db, `/wealth/${a}?part=row&person=all`)).text();
    expect(row).toMatch(/^<div class="drop" data-part/);
    for (const text of ["Direction", "Falling", "Against its own past", "Against its index", "Yearly cost", "News", "If you sold it all today", `href="/wealth/${a}"`]) expect(row).toContain(text);
    const inside = await (await get(db, "/wealth/inside")).text();
    for (const text of ["Overlap", "4%", "1 shared", "different", "Biggest stocks", "Bank One", "Capital Friends (capitalfriends.in), CC BY 4.0", "holdings for Nov 2026", 'popovertarget="tip-overlap-']) expect(inside).toContain(text);
    const fund = await (await get(db, `/wealth/${a}?person=all`)).text();
    for (const text of ["Direction", "Below 200-day average", "Five checks", 'id="scorecard"', "Usually beats its index and falls less than the market", `href="/wealth#h-${a}"`]) expect(fund).toContain(text);
    // Every tip button opens a tip that is on the page.
    for (const html of [direction, inside, fund]) {
      const targets = [...html.matchAll(/popovertarget="([^"]+)"/g)].map((m) => m[1]);
      expect(targets.length).toBeGreaterThan(1);
      for (const id of targets) expect(html).toContain(`id="${id}"`);
    }
  });

  it("shows one person's net worth with links into their investments, and each holding's trades", async () => {
    const cookie = (res: Response) => res.headers.get("set-cookie")?.split(";")[0] ?? "";
    const mine = await get(db, "/?person=me");
    const html = await mine.text();
    expect(html).not.toContain("By person");
    expect(html).toMatch(/href="\/wealth\?person=me&amp;class=equity"/);
    expect(html).toContain("--c:var(--c1)");
    const withCookie = (path: string) => app.request(`http://localhost${path}`, { headers: { host: "localhost", cookie: cookie(mine) } }, env(db));

    const equity = await (await withCookie("/wealth?class=equity")).text();
    for (const text of ["Equity", "On what you hold", "Booked on sales", "Total gain"]) expect(equity).toContain(text);
    for (const text of ["Bitcoin", "GOLDBEES"]) expect(equity).not.toContain(`<b>${text}</b>`);
    const holding = equity.match(/data-load="\/wealth\/(\d+)\?part=row"/)?.[1];
    expect(holding).toBeDefined();
    const detail = await (await withCookie(`/wealth/${holding}`)).text();
    for (const text of ["Buys and sales", "Bought ", "Units still held"]) expect(detail).toContain(text);
    expect(detail).toContain("My units");
    expect((await withCookie("/wealth/999999")).status).toBe(404);
  });

  it("lists one person's accounts on their Home, a joint account at their share", async () => {
    const html = await (await get(db, "/?person=parent1")).text();
    const accounts = html.slice(html.indexOf('id="accounts"'));
    for (const text of ["Joint savings (sample)", '50% of <span class="fig">₹']) expect(accounts).toContain(text);
  });

  it("lists an account's rows by month with each month's closing balance, and makes up no deposit", async () => {
    const family = await (await get(db, "/?person=all")).text();
    expect(family).toContain('href="/accounts/sample-joint"');
    expect(family).not.toContain("Auto-sweep");
    const html = await (await get(db, "/accounts/sample-joint")).text();
    for (const text of ["Joint savings (sample)", "By month", "Balance at each month", 'id="rows"']) expect(html).toContain(text);
    expect(html).not.toMatch(/sweep deposit|to deposit/i);
    const month = addMonths(today, -2).slice(0, 7);
    const older = await (await get(db, `/accounts/sample-joint?month=${month}`)).text();
    expect(older).toContain(`href="/accounts/sample-joint?month=${month}#rows" aria-current="true"`);
    // A demat account holds investments: Home shows their value and opens them on Wealth, as does its own page.
    const zerodha = family.slice(family.indexOf("Zerodha (sample)") - 200);
    expect(zerodha).toMatch(/href="\/wealth\?platform=Zerodha"[\s\S]*?<span class="v">₹[\d,]+<\/span><span class="w muted">holdings/);
    expect(await (await get(db, "/accounts/sample-zerodha")).text()).toContain('href="/wealth?platform=Zerodha"');
    expect((await get(db, "/accounts/nope")).status).toBe(404);
    expect((await get(db, "/accounts/sample-joint?month=<script>")).status).toBe(200);
  });

  it("filters payments to one category, old links included", async () => {
    const payments = (html: string) => html.slice(html.indexOf('id="payments"'));
    const one = payments(await (await get(db, "/cash?category=groceries&person=all")).text());
    expect(one).toContain("Sample Grocer");
    expect(one).not.toMatch(/Sample (Cab|Online Store|Landlord)/);
    const part = await (await get(db, "/cash?category=groceries&person=all&part=spending")).text();
    expect(part).toMatch(/^<div id="spending"/);
    expect((await get(db, "/cash/out?category=groceries")).headers.get("location")).toBe("/cash?category=groceries#payments");
  });

  it("lists what came in, and everything with own transfers, beside what was spent", async () => {
    const month = await db.prepare("SELECT substr(MAX(txn_date), 1, 7) AS m FROM bank_txns WHERE amount_minor > 0 AND transfer_group IS NULL").first<string>("m");
    const list = async (query: string) => {
      const html = await (await get(db, `/cash?person=all&month=${month}&show=all${query}`)).text();
      const amounts = [...html.slice(html.indexOf('id="payments"')).matchAll(/<span class="a( gain)?">/g)];
      return { came: amounts.filter((a) => a[1]).length, went: amounts.filter((a) => !a[1]).length };
    };
    const [spent, came, every] = [await list(""), await list("&list=in"), await list("&list=all")];
    expect([spent.came, came.went]).toEqual([0, 0]);
    expect(came.came).toBeGreaterThan(0);
    expect(every.came).toBe(came.came);
    expect(every.went).toBeGreaterThanOrEqual(spent.went);
    const rows = await db.prepare("SELECT COUNT(*) AS n FROM bank_txns WHERE substr(txn_date, 1, 7) = ? AND flow_month IS NULL").bind(month).first<number>("n");
    expect(every.came + every.went).toBe(rows);
  });

  it("splits joint accounts by share and keeps claims out of the total", async () => {
    const asOf = await db.prepare("SELECT MAX(as_of) AS d FROM net_worth_daily").first<string>("d");
    expect(asOf).toBe(today);
    const rows = await db.prepare("SELECT dimension, dim_key AS k, value_inr_paise AS v FROM net_worth_daily WHERE as_of = ?").bind(asOf).all<{ dimension: string; k: string; v: number }>();
    const total = rows.results.find((r) => r.dimension === "total")!.v;
    const people = rows.results.filter((r) => r.dimension === "person").reduce((s, r) => s + r.v, 0);
    expect(Math.abs(total - people)).toBeLessThanOrEqual(3);
    expect(await db.prepare("SELECT COUNT(DISTINCT as_of) AS n FROM net_worth_daily").first<number>("n")).toBe(30);
  });

  it("answers an unknown address with a 404 that keeps the tabs, and has no page for an instrument nobody holds", async () => {
    const res = await get(db, "/no-such-page");
    expect(res.status).toBe(404);
    const html = await res.text();
    for (const text of ['class="tabs"', "No page here", 'href="/"']) expect(html).toContain(text);
    // The derived gold price series is an instrument, but no one holds it.
    const gold = await db.prepare("SELECT id FROM instruments WHERE symbol = ?").bind(GOLD_GRAM_INSTRUMENT.symbol).first<number>("id");
    expect((await get(db, `/wealth/${gold}?person=all`)).status).toBe(404);
  });

  it("says what Wealth's total counts against net worth, and shows a zero without a sign or empty tabs", async () => {
    // Parent 1 holds no investments in the sample, only other assets.
    const parent1 = await (await get(db, "/wealth?person=parent1")).text();
    expect(parent1).toContain('href="/wealth/assets"');
    expect(parent1).not.toContain("+₹0");
    // Home's Gold figure includes physical gold, which Wealth's Gold filter leaves to Other assets.
    const gold = await (await get(db, "/wealth?class=gold&person=all")).text();
    expect(gold).toMatch(/Net worth counts <span class="fig">₹[\d,]+<\/span> here/);
  });

  it("gives an import's start year when its period crosses into a new year", async () => {
    await db.prepare("INSERT INTO imports (kind, period_from, period_to, rows_parsed, status) VALUES ('sbi_xlsx', '2025-12-20', '2026-01-10', 3, 'parsed')").run();
    expect(await (await get(db, "/settings/data")).text()).toContain("20 Dec 2025 → 10 Jan 2026");
  });

  it("shows tax paid past the year's tax as overpaid, not as nothing due", async () => {
    // Parent 1's other income is under the rebate, so TDS on it all comes back.
    await addTaxEntry(db, { personId: "parent1", kind: "tds", amount: 2_000 });
    expect(await (await get(db, "/tax?person=all")).text()).toContain('<span class="money">₹2,000</span><small>overpaid</small>');
  });
});

describe("cash flow", () => {
  const today = "2026-12-08";
  const seed = async () => {
    const db = createTestDb();
    await ensurePeople(db, [{ id: "me", displayName: "Me" }, { id: "parent1", displayName: "Parent 1" }]);
    await ensureAccount(db, { id: "bank-a", kind: "bank", platform: "Bank A", label: "Bank A", source: "linked", owners: [{ personId: "me", share: 1 }] });
    await ensureAccount(db, { id: "bank-d", kind: "bank", platform: "Bank D", label: "Bank D", source: "linked", owners: [{ personId: "parent1", share: 1 }] });
    const rows: [string, string, number, string | null, number, number | null, string | null, string | null][] = [
      // account, date, amount, category, excluded, flow, flow month, transfer group
      ["bank-a", "2026-11-30", 90_000_00, "Salary", 0, null, null, null],
      ["bank-a", "2026-11-12", 5_000_00, "Self Transfer", 1, null, null, null],
      ["bank-a", "2026-11-13", -5_000_00, null, 0, null, null, "bank-1-2"],
      ["bank-a", "2026-11-14", 1_000_00, "Refund", 0, null, null, null],
      ["bank-a", "2026-11-15", -20_000_00, "Investment", 0, null, null, null],
      ["bank-a", "2026-11-16", -3_000_00, "Groceries", 0, -2_000_00, null, null],
      // Paying back a loan (an outgoing Return) is not spending.
      ["bank-a", "2026-11-18", -15_000_00, "Return", 0, null, null, null],
      ["bank-a", "2026-10-31", -5_000_00, "Bill", 0, null, "2026-11", null],
      ["bank-d", "2026-11-28", 25_000_00, "Salary", 0, null, null, null],
      ["bank-d", "2026-11-20", -1_000_00, "Groceries", 0, null, null, null],
    ];
    for (const [i, [account, date, amount, category, excluded, flow, month, group]] of rows.entries()) {
      await db
        .prepare(
          `INSERT INTO bank_txns (account_id, txn_date, amount_minor, category, excluded_from_cash_flow, flow_minor, flow_month, transfer_group, source, dedupe_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'linked', ?)`,
        )
        .bind(account, date, amount, category, excluded, flow, month, group, `t${i}`)
        .run();
    }
    return db;
  };
  const totals = (flows: { month: string; flow: string; totalMinor: number }[]) => {
    const out: Record<string, number> = {};
    for (const f of flows) out[`${f.month} ${f.flow}`] = (out[`${f.month} ${f.flow}`] ?? 0) + f.totalMinor;
    return out;
  };

  it("counts earned, spent and invested and money coming back apart, without transfers", async () => {
    const db = await seed();
    expect(totals(await flowsByMonth(db, today, 3))).toEqual({
      "2026-11 earned": 115_000_00,
      // Groceries at its netted figure, the bill moved into the month it counts in, Parent 1's groceries.
      "2026-11 spent": 8_000_00,
      "2026-11 invested": 20_000_00,
      // The refund and the loan paid back: told apart, never earned or spent.
      "2026-11 returned": 16_000_00,
    });
    expect(totals(await flowsByMonth(db, today, 3, "me"))).toEqual({ "2026-11 earned": 90_000_00, "2026-11 spent": 7_000_00, "2026-11 invested": 20_000_00, "2026-11 returned": 16_000_00 });
    const spent = await listTransactions(db, { flow: "spent", personId: "me" });
    expect(spent.map((t) => t.category)).toEqual(["Groceries", "Bill"]);
    const all = await listTransactions(db, { includeTransfers: true });
    expect(all.filter((t) => t.flow === "transfer")).toHaveLength(2);
    expect(all.find((t) => t.category === "Refund")?.flow).toBe("returned");
  });

  it("shows money between family members in one person's view, joint accounts by share, payouts as money coming back", async () => {
    const db = createTestDb();
    await ensurePeople(db, [{ id: "me", displayName: "Me" }, { id: "parent1", displayName: "Parent 1" }, { id: "parent2", displayName: "Parent 2" }]);
    await ensureAccount(db, { id: "bank-a", kind: "bank", platform: "Bank A", label: "Bank A", source: "linked", owners: [{ personId: "me", share: 1 }] });
    await ensureAccount(db, { id: "bank-d", kind: "bank", platform: "Bank D", label: "Bank D", source: "linked", owners: [{ personId: "parent1", share: 1 }] });
    await ensureAccount(db, {
      id: "joint", kind: "bank", platform: "Bank A", label: "Joint", source: "statement",
      owners: [{ personId: "parent1", share: 0.5 }, { personId: "parent2", share: 0.5 }],
    });
    const rows: [string, string, number, string | null, string | null][] = [
      ["bank-a", "2026-11-10", -10_000_00, null, "pair-1"], // Me → Parent 1
      ["bank-d", "2026-11-10", 10_000_00, "Self Transfer", "pair-1"],
      ["bank-a", "2026-11-20", 50_000_00, "Investment", null], // a broker payout
      ["joint", "2026-11-21", -4_000_00, "Groceries", null],
      ["bank-a", "2026-11-23", -300_00, " Self Transfer ", null],
    ];
    await db.batch(
      rows.map(([account, date, amount, category, group], i) =>
        db
          .prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, category, transfer_group, source, dedupe_key) VALUES (?, ?, ?, ?, ?, 'linked', ?)")
          .bind(account, date, amount, category, group, `f${i}`),
      ),
    );
    expect(totals(await flowsByMonth(db, today, 2))).toEqual({ "2026-11 spent": 4_000_00, "2026-11 returned": 50_000_00 });
    expect(totals(await flowsByMonth(db, today, 2, "me"))).toEqual({ "2026-11 spent": 10_000_00, "2026-11 returned": 50_000_00 });
    expect(await flowsByMonth(db, today, 2, "me", ["spent"])).toMatchObject([{ category: "To family" }]);
    expect(totals(await flowsByMonth(db, today, 2, "parent1"))).toEqual({ "2026-11 earned": 10_000_00, "2026-11 spent": 2_000_00 });
    expect(totals(await flowsByMonth(db, today, 2, "parent2"))).toEqual({ "2026-11 spent": 2_000_00 });
    expect((await listTransactions(db, { flow: "spent", personId: "me" })).map((t) => t.amountMinor)).toEqual([-10_000_00]);
    // A category link opens the rows its total counted, under the name the total has.
    expect((await listTransactions(db, { flow: "spent", personId: "me", category: "To family", month: "2026-11" })).map((t) => [t.countedAs, t.countedMinor])).toEqual([["To family", 10_000_00]]);
    expect(await listTransactions(db, { flow: "spent", personId: "me", month: "2026-10" })).toEqual([]);
  });

  it("counts a payment in the night it arrived, however late the bank sent it", async () => {
    const db = createTestDb();
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    await ensureAccount(db, { id: "sbi", kind: "bank", platform: "SBI", label: "SBI", source: "linked", owners: [{ personId: "me", share: 1 }] });
    const row = (d: string, paise: number, category: string, at: string, key: string) =>
      db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, category, source, dedupe_key, created_at) VALUES ('sbi', ?, ?, ?, 'linked', ?, ?)").bind(d, paise, category, key, at);
    const morning = (d: string) => `${d}T02:30:00.000Z`;
    await db.batch([
      ...["2026-12-11", "2026-12-12"].flatMap((d) => ["family", "me"].map((k) => db.prepare("INSERT INTO seen_nights (as_of, scope_key, value_inr_paise, read_at) VALUES (?, ?, 100, ?)").bind(d, k, `${d}T02:31:00.000Z`))),
      // Paid on the 10th and 12th; both reached Counterfoil on the 12th's run. A third came the night before.
      row("2026-12-10", -100_00, "Groceries", morning("2026-12-12"), "late"),
      row("2026-12-12", -200_00, "Groceries", morning("2026-12-12"), "same"),
      row("2026-12-11", -400_00, "Groceries", morning("2026-12-11"), "before"),
      // A fund bought, a loan paid back, and the bank's sweep deposit giving money back. A statement read that evening is the next night's.
      row("2026-12-11", -50_00, "Investment", morning("2026-12-12"), "sip"),
      row("2026-12-11", 20_00, "Redemption", morning("2026-12-12"), "sold"),
      row("2026-12-11", -900_00, "Return", morning("2026-12-12"), "loan"),
      row("2026-12-11", 700_00, "Self Transfer", morning("2026-12-12"), "sweep"),
      row("2026-12-12", -999_00, "Groceries", "2026-12-12T13:00:00.000Z", "evening"),
      // Months old when it came: history, not the night's news.
      row("2026-09-01", -999_00, "Groceries", morning("2026-12-12"), "old"),
    ]);
    const night = { earned: 0, spent: 300_00, dividends: 0, invested: -30_00, loans: -900_00, own: 700_00 };
    expect(await arrivedStatement(db, "2026-12-11", "2026-12-12", null).first()).toEqual(night);
    expect(await arrivedStatement(db, "2026-12-11", "2026-12-12", "me").first()).toEqual(night);
    expect(await arrivedStatement(db, "2026-12-12", "2026-12-12", null).first()).toMatchObject({ spent: null });
  });

  it("sets this month beside the middle one of the full months before it, an empty month counted", () => {
    const flow = (month: string, flow: "earned" | "spent" | "invested" | "returned", category: string, totalMinor: number, byTodayMinor = totalMinor) => ({ month, flow, category, totalMinor, byTodayMinor, netMinor: flow === "earned" || flow === "returned" ? totalMinor : -totalMinor, count: 1 });
    const view = moneyView(
      // November had a trip: it doesn't make travel, or a month that size, usual. Nothing at all happened in October.
      [flow("2026-08", "spent", "Old", 9_999), flow("2026-09", "earned", "Salary", 900), flow("2026-09", "spent", "Groceries", 300), flow("2026-11", "earned", "Salary", 1_000), flow("2026-11", "spent", "Travel", 5_000), flow("2026-11", "spent", "Groceries", 200), flow("2026-11", "invested", "Investment", 150), flow("2026-12", "spent", "Travel", 80), flow("2026-12", "spent", "Groceries", 20), flow("2026-12", "earned", "Salary", 60)],
      "2026-12-19",
      3,
    );
    expect(view.usual).toEqual({ earned: 900, spent: 300, invested: 0, left: 600 });
    expect(view.now).toEqual({ earned: 60, spent: 100, invested: 0, left: -40 });
    expect(view.categories).toEqual([{ category: "Travel", now: 80, usual: 0, usualByToday: 0 }, { category: "Groceries", now: 20, usual: 200, usualByToday: 200 }]);
    expect(moneyView([], "2026-12-19", 3)).toMatchObject({ usual: null, usualByToday: null, usualMonths: 0 });

    // Selling one fund to buy another is no new investing; a loan is neither earned nor spent; a month under way is
    // held against the same days of a usual one.
    const moved = moneyView(
      [flow("2026-11", "spent", "Rent", 900, 300), flow("2026-12", "earned", "Salary", 1_000), flow("2026-12", "invested", "Investment", 500), flow("2026-12", "returned", "Redemption", 300), flow("2026-12", "returned", "Borrowed", 50), flow("2026-12", "spent", "Rent", 400)],
      "2026-12-19",
      3,
    );
    expect(moved.now).toEqual({ earned: 1_000, spent: 400, invested: 200, left: 400 });
    expect(moved.other).toBe(50);
    expect(different(moved, 5)).toMatchObject([{ category: "Rent", gap: 100 }]);
  });

  it("holds no yearly bill against a usual month", async () => {
    const spent = (month: string, category: string, totalMinor: number) => ({ month, flow: "spent" as const, category, totalMinor, byTodayMinor: totalMinor, netMinor: -totalMinor, count: 1 });
    const view = moneyView([spent("2026-09", "Insurance", 2_000_000), spent("2026-10", "Insurance", 900_000), spent("2026-11", "Medical", 100_000), spent("2026-10", "Medical", 100_000), spent("2026-12", "Insurance", 3_000_000), spent("2026-12", "Medical", 600_000)], "2026-12-21", 3);
    expect(view.categories.map((c) => [c.category, c.now, c.usual])).toEqual([["Insurance", 3_000_000, 0], ["Medical", 600_000, 100_000]]);

    const db = createTestDb();
    await seedSampleData(db, today);
    const account = (await db.prepare("SELECT o.account_id AS id FROM account_owners o JOIN accounts a ON a.id = o.account_id WHERE o.person_id = 'me' AND a.kind = 'bank' LIMIT 1").first<{ id: string }>())!.id;
    await db.batch(["Insurance", "Medical"].map((tag) => db.prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, merchant, category, source, dedupe_key) VALUES (?, ?, -90000000, 'X', ?, 'sbi_xlsx', ?)").bind(account, today, tag, tag)));
    const said = (await (await get(db, "/?person=me")).text()).match(/(Insurance|Medical) (is [^<]+ over usual|isn&#39;t in a usual month)/g) ?? [];
    expect(said.length).toBeGreaterThan(0);
    expect(said.join()).not.toContain("Insurance");
  });

  it("shows a month with no rows as zero, and says this month's categories are so far", async () => {
    const db = createTestDb();
    await ensurePeople(db, [{ id: "me", displayName: "Me" }]);
    await ensureAccount(db, { id: "bank-a", kind: "bank", platform: "Bank A", label: "Bank A", source: "linked", owners: [{ personId: "me", share: 1 }] });
    const now = istDate(new Date());
    // Spending three months back and this month, none in the two between.
    await db
      .prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, category, source, dedupe_key) VALUES ('bank-a', ?, -500_00, 'Groceries', 'linked', 'a'), ('bank-a', ?, -300_00, 'Groceries', 'linked', 'b')")
      .bind(`${addMonths(now, -3).slice(0, 7)}-10`, `${now.slice(0, 7)}-01`)
      .run();
    // The table behind the chart: four months, the two between at zero.
    const html = await (await get(db, "/cash/out")).text();
    const chart = html.slice(html.indexOf("Spent per month"));
    expect([...chart.slice(0, chart.indexOf("</table>")).matchAll(/<th scope="row"/g)]).toHaveLength(4);
    expect(await (await get(db, "/cash")).text()).toContain(`${monthName(now, true)} so far`);
  });

  it("shows one person's money and remembers the choice for the sitting", async () => {
    const db = await seed();
    const mine = await get(db, "/cash/in?person=parent1");
    expect(mine.headers.get("set-cookie")).toMatch(/person=parent1;.*HttpOnly.*Secure/);
    const on = (id: string) => new RegExp(`<a href="[^"]*person=${id}"[^>]*aria-current="true"`);
    const cash = async (path: string, cookie: string) => app.request(`http://localhost${path}`, { headers: { host: "localhost", cookie } }, env(db));
    expect(await (await cash("/cash", "person=all")).text()).toMatch(on("all"));
    expect(await (await cash("/cash?person=me", "person=all")).text()).toMatch(on("me"));
    const unknown = await cash("/cash?person=nobody", "person=all");
    expect(unknown.headers.get("set-cookie") ?? "").not.toContain("person=");
    expect(await unknown.text()).toMatch(on("all"));
  });
});

describe("dashboard basics", () => {
  it("asks for a collector run when there is no valuation", async () => {
    const html = await (await get(createTestDb(), "/")).text();
    for (const text of ["No figures yet", 'href="/settings/connect"']) expect(html).toContain(text);
  });

  it("fails closed off localhost, without Access vars, and without an Access token", async () => {
    expect((await get(createTestDb(), "/", {}, "finance.example.com")).status).toBe(503);
    expect((await get(createTestDb(), "/", { AUTH_MODE: "access" }, "finance.example.com")).status).toBe(503);
    expect((await get(createTestDb(), "/wealth", ACCESS_VARS, "finance.example.com")).status).toBe(403);
    // The 404 page carries the tabs, so it too needs a signed-in visitor.
    expect((await get(createTestDb(), "/no-such-page", ACCESS_VARS, "finance.example.com")).status).toBe(403);
  });
});

describe("quick-add forms", () => {
  const post = (db: D1Database, path: string, fields: Record<string, string | string[]>, origin: string | null = "http://localhost") => {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) body.append(k, one);
    const headers: Record<string, string> = { host: "localhost", "content-type": "application/x-www-form-urlencoded" };
    if (origin) headers.origin = origin;
    return app.request(`http://localhost${path}`, { method: "POST", headers, body }, env(db));
  };
  const seeded = async () => {
    const db = createTestDb();
    await db.batch(["me", "parent1"].map((id) => db.prepare("INSERT INTO people (id, display_name) VALUES (?, ?)").bind(id, id)));
    return db;
  };

  it("adds a gold item and a policy, keeping only the last 4 digits", async () => {
    const db = await seeded();
    const gold = await post(db, "/quick-add/gold_item", { personId: "parent1", label: "Chain", weightG: "12.5", purity: "22", goldValue: "", acquiredOn: "" });
    expect(gold.status).toBe(303);
    expect(gold.headers.get("location")).toBe("/wealth/assets?added=gold_item#saved");
    expect(await db.prepare("SELECT purity FROM manual_assets").first<number>("purity")).toBe(0.916);

    const policy = await post(db, "/quick-add/policy", { insurer: "Insurer", kind: "health", policyNumber: "1234567890", cover: "500000", insured: ["me", "parent1"] });
    expect(policy.headers.get("location")).toBe("/wealth/insurance?added=policy#saved");
    expect(await db.prepare("SELECT masked_number FROM policies").first<string>("masked_number")).toBe("XXXX7890");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM policy_insured").first<number>("n")).toBe(2);
  });

  it("redirects back with field errors, never the submitted values", async () => {
    const res = await post(await seeded(), "/quick-add/deposit", { personId: "me", kind: "FD", institution: "Bank", accountNumber: "9876543210", ratePct: "7", compounding: "quarterly", startDate: "2026-01-01", maturityDate: "2025-01-01" });
    const location = decodeURIComponent(res.headers.get("location") ?? "");
    expect(location).toMatch(/^\/wealth\/assets\?error=.*#saved$/);
    expect(location).not.toContain("9876543210");
  });

  it("rejects cross-site posts", async () => {
    const res = await post(await seeded(), "/quick-add/cash", { personId: "me", label: "Wallet", amount: "100" }, "https://evil.example");
    expect(res.status).toBe(403);
  });
});

describe("Ledger helpers", () => {
  it("names who a bank row paid from its narration, and labels days", () => {
    expect(payeeFromNarration("UPI/DR/123456/SAMPLE GROCER/PAY")).toBe("Sample Grocer");
    expect(payeeFromNarration("WDL TFR UPI/DR/000000000001/Sample Store/BANK/samplest")).toBe("Sample Store");
    expect(payeeFromNarration("UPI/SAMPLE ENTERP/XX0000@ok/UPI/SAMPLE BANK L/000000001")).toBe("Sample Enterp");
    expect(payeeFromNarration("NEFT CR PENSION SAMPLE")).toBe("Pension Sample");
    expect(payeeFromNarration("WDL TFR NEFT UTR NO: BANK000000000001 000000000002")).toBeNull();
    expect(tidyName("STATE BANK OF INDIA")).toBe("State Bank of India");
    expect(tidyName("sample p")).toBe("Sample P");
    expect(tidyName("McDonald's")).toBe("McDonald's");
    expect(dayLabel("2026-12-08", "2026-12-08")).toBe("Today");
    expect(dayLabel("2026-12-07", "2026-12-08")).toBe("Yesterday");
    expect(dayLabel("2026-12-06", "2026-12-08")).toBe("Sun 6 Dec");
    expect(dayLabel("2025-12-31", "2026-01-02")).toBe("Wed 31 Dec 2025");
  });

  it("rounds compact figures half up, as the full figure beside them reads", () => {
    // 1.15 and 1.005 have no exact binary form, so toFixed alone gave ₹1.1 L and ₹1.00 Cr.
    expect(compactInr(1_15_000_00)).toBe("₹1.2 L");
    expect(compactInr(-1_15_000_00)).toBe("−₹1.2 L");
    expect(compactInr(1_00_50_000_00)).toBe("₹1.01 Cr");
    expect(compactInr(3_02_000_00)).toBe("₹3 L");
    expect(compactInr(12_300_00)).toBe("₹12,300");
  });

  it("says My for Me, never Me's", () => {
    expect(whose("Me")).toBe("My");
    expect(whose("Parent 1")).toBe("Parent 1's");
  });

  it("adds a month up day by day beside a usual one", () => {
    const days = [
      { month: "2026-12", day: 2, minor: 100 }, { month: "2026-12", day: 5, minor: 50 },
      { month: "2026-11", day: 1, minor: 200 }, { month: "2026-10", day: 3, minor: 400 },
    ];
    const { now, usual } = paceOf(days, "2026-12", "2026-12-06", ["2026-10", "2026-11"]);
    // Only as far as today, carried over the days with no payment.
    expect(now).toEqual([0, 100, 100, 100, 150, 150]);
    expect(usual!.slice(0, 4)).toEqual([100, 100, 300, 300]);
    expect(paceOf(days.slice(0, 2), "2026-12", "2026-12-06", []).usual).toBeNull();
  });

  it("lists what falls due soonest first, each for the people it is about", () => {
    const assets = {
      manual: [], own: [], reported: [], ious: [],
      deposits: [{ id: 1, personId: "parent2", kind: "FD", institution: "Sample Bank", maskedNumber: "XXXX4321", principalMinor: 5_000_000, installmentMinor: null, ratePct: 7, compounding: "quarterly", startDate: "2026-01-01", maturityDate: "2026-12-20", status: "active" }],
      policies: [{ id: 2, insurer: "Sample Health", kind: "health", planName: null, coverMinor: null, premiumMinor: 1_800_000, premiumFrequency: "yearly", renewalDate: "2027-03-01", insured: "me,parent1" }],
    };
    const dues = upcomingDues(assets, (id) => id.toUpperCase(), "2026-12-07", 366);
    expect(dues.map((d) => [d.id, d.days])).toEqual([["dep-1", 13], ["pol-2", 84]]);
    // One person's view keeps their own dues: Parent 2's FD, and the policy that insures Me and Parent 1.
    expect(duesFor(dues, "parent2").map((d) => d.id)).toEqual(["dep-1"]);
    expect(duesFor(dues, "me").map((d) => d.id)).toEqual(["pol-2"]);
    expect(duesFor(dues, "sibling")).toEqual([]);
    expect(duesFor(dues, null)).toEqual(dues);
  });
});

describe("suggestion actions", () => {
  const post = (db: D1Database, path: string, fields: Record<string, string>) =>
    app.request(`http://localhost${path}`, { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) }, env(db));

  it("keeps done, snoozed and dismissed cards, and undoes them", async () => {
    const db = createTestDb();
    const done = await post(db, "/cards", { id: "idle:2026-12", action: "done", back: "/?person=me" });
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe("/?person=me&card=done&id=idle%3A2026-12#needs");
    await post(db, "/cards", { id: "steer:2026-12", action: "snooze", back: "/" });
    const rows = await db.prepare("SELECT card_id, state, until FROM card_states ORDER BY card_id").all();
    expect(rows.results).toMatchObject([{ card_id: "idle:2026-12", state: "done", until: null }, { card_id: "steer:2026-12", state: "snoozed" }]);
    await post(db, "/cards", { id: "idle:2026-12", action: "undo", back: "/" });
    expect((await db.prepare("SELECT COUNT(*) AS n FROM card_states").first<{ n: number }>())?.n).toBe(1);
    expect((await post(db, "/cards", { id: "idle:2026-12", action: "delete-everything" })).status).toBe(400);
    expect((await post(db, "/cards", { id: "../../x", action: "done" })).status).toBe(400);
  });

  it("saves a target mix that adds up to 100 and refuses one that doesn't", async () => {
    const db = createTestDb();
    expect((await post(db, "/settings/target-mix", { india: "60", us: "20", gold: "10", debt: "5" })).headers.get("location")).toContain("error=");
    expect((await post(db, "/settings/target-mix", { india: "60", us: "20", gold: "10", debt: "10" })).headers.get("location")).toBe("/wealth/mix?added=mix");
    // Set from Wealth's own question, it goes back there and answers it at once.
    expect((await post(db, "/settings/target-mix", { india: "0", us: "0", gold: "0", debt: "100", back: "wealth" })).headers.get("location")).toBe("/wealth#decide");
    expect(await (await get(db, "/wealth")).text()).toMatch(/Debt first|Nothing held yet|No holdings yet/);
    await post(db, "/settings/target-mix", { india: "60", us: "20", gold: "10", debt: "10" });
    expect(JSON.parse((await db.prepare("SELECT value FROM settings WHERE key = 'target_mix'").first<string>("value"))!)).toEqual({ india: 0.6, us: 0.2, gold: 0.1, debt: 0.1 });
  });
});
