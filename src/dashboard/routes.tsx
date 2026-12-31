import { plainName } from "../ai/questions";
import { type Context, Hono } from "hono";
import { csrf } from "hono/csrf";
import type { Child } from "hono/jsx";
import { caseAgainst, PRESETS } from "../ai/questions";
import { currentMix, checkup, idleCash, periodOf, weekNotes } from "../analysis/advice";
import { overInsuredLimit } from "../analysis/insurance";
import { checkHoldings } from "../analysis/checks";
import { meanings, questions } from "../analysis/decide";
import { newsTone } from "../analysis/news";
import { threeViews } from "../analysis/reading";
import { fullMonths, moneyFlow, moneyView, paceOf } from "../analysis/money";
import { byPayee, loansByPerson } from "../analysis/payees";
import { regularBuys } from "../analysis/sips";
import { taxYearOf } from "../analysis/tax";
import { requireAccess } from "../auth/guard";
import { buildAdvice, cashPosition, clearCardState, fxStatement, holdingFacts, monthlyLiving, readAdvice, saveCardState, saveTargetMix, USUAL_MONTHS, targetMix } from "../db/advice";
import { aiSummary, ask, askInput, askNote, compareView, latestNote, nightChanges, recentAsks, vote, voteInput } from "../db/ai";
import { addCash, addClaim, addDeposit, addGoldItem, addIou, addPolicy, correctTyped, isTypedKind, takeOffTyped } from "../db/assets";
import { checkBuy, searchFunds } from "../db/check";
import { addDecision, answerCheck, dueChecks, listDecisions, parseSubject, removeDecision } from "../db/decisions";
import { analystView, closesOf, closesStatement, flowMonths, fundOverlap, fundScorecard, holdingSignal, holdingsNews, latestReadings, marketOverview, moodHistory, newsFor, overlapData, weekTones, type MarketOverview } from "../db/markets";
import { gather } from "../db/gather";
import { payeeParts } from "../db/payees";
import { buildNeeds, readNeeds } from "../db/needs";
import { answerPeriod, FAMILY, loadPortfolio, MAIN_INDEX, monthsInvested, periodTable } from "../db/periods";
import { addOwnBalance, addTrade, closeOwnBalance, pasteTrades, removeTypedTrade, tradeForm, updateOwnBalance, type TradesAdded } from "../db/portfolio";
import { readPrefs, saveKinds, saveLimits } from "../db/prefs";
import {
  ASSET_CLASS_LABELS,
  accountDetail,
  accountsWithBalances,
  assetsView,
  countActiveClaims,
  dataHealth,
  flowsByMonth,
  goldInrPerGram,
  holdingDetail,
  holdingsOn,
  investmentKeys,
  listTrades,
  listTransactions,
  netWorthHistory,
  netWorthSnapshot,
  paymentsCsv,
  returnsOn,
  spentByDay,
  type ReturnRow,
} from "../db/queries";
import { addTaxEntry, removeTaxEntry, saleOf, savePayers, saveTaxProfile, taxPosition, taxSheet } from "../db/tax";
import { readWatching, saveWatching } from "../db/watching";
import { changeTag, tagChoice, undoTag, type TaggedRow } from "../db/tags";
import { addDays, addMonths, istDate, nowIso } from "../lib/dates";
import { FormError, formError, isCalendarDate } from "../lib/inputs";
import { addFile, parsePdfRead } from "../db/files";
import { forwardingCheck, inboxFile, settleFile, sha256, waitingFiles } from "../db/inbox";
import { FileError } from "../importers/table";
import { INDEX_FUNDS, seriesKey } from "../markets/collect";
import { FUND_DATA } from "../markets/sources";
import { safeErrorText } from "../sources/pull";
import { connectFlash, connectionsView } from "../sources/routes";
import { GOLD_GRAM_INSTRUMENT } from "../valuation/run";
import { ChangedSection, MixSection, VerdictSection } from "./advice";
import { AiDataSection, AiRead, AnswerPart, AskHome, AskPage, ComparePage } from "./ai";
import { duesFor, mergeDues, STATEMENT_STALE_DAYS, taxDues, upcomingDues } from "./attention";
import { FamilySheetPage } from "./familysheet";
import { sharedFile } from "./files";
import { categoryLabel, dayLabel, dayMonth, longDate, whose } from "./format";
import { front, lookOf, nameFor, opensOnFamily, personChoice, saveLook, saveNeeds, saveOpensOn, show, type Ctx, type PageOptions } from "./frame";
import { HomePage, NeedsBoard, WorthCard } from "./home";
import { AskMore } from "./layout";
import { DirectionPage, FlowsMarketPage, MarketNewsPage, MarketsPage, MoodPage, SignalsPage, ValuePage } from "./markets";
import { BankSection, FlowsPage, MonthsPage, PayeePage, PayeesList, PayeesPage, PeoplePage, SpendingBody, SpendingPage, TagPage, type Listing } from "./money";
import { AccountPage, AddForm, AddSection, DueSections, Flash, HealthPage, HoldingPage, OtherAssets, parseRange, PoliciesSection, positions, RANGES, returnLabel, returnsScope, Section, type Position } from "./pages";
import { isKind, payee } from "./payee";
import { TagData } from "./payments";
import { CheckPage, DecisionsPage, InvestedSection, OwnBalanceForm, ReturnsPage, SameMoney, type CheckAsk } from "./portfolio";
import { fundRecord, HoldingResearch, Readings } from "./research";
import { ConnectPage } from "./connect";
import { SettingsPage } from "./settings";
import { tagLook } from "./tags";
import { NamesPage, RulesPage, SellPage, SheetsPage, TaxPage, TypedPage, type HoldingSale } from "./tax";
import { TaxSheetPage } from "./taxsheet";
import { PolicyFields } from "./typed";
import { AssetsPage, CheckLines, FundsPage, HoldingFacts, HoldingRowPart, InsidePage, InsurancePage, InvestmentsPage, PriceLine, ReturnsTop, SamePicture, SipsPage, TradesPage, WatchForm, WatchingSection, type HoldingLook } from "./wealth";

// Server-rendered pages. Every number comes from precomputed tables (net_worth_daily, holdings_daily, returns,
// balances_daily) and small sums over them; handlers only read and render. `?part=` asks for one piece of a page, which
// its script puts in place; without scripts the same address opens the whole page.

export const dashboard = new Hono<{ Bindings: Env }>();
/** When each request came in, for the timing it carries back. */
const cameIn = new WeakMap<Ctx, number>();
dashboard.use("*", async (c, next) => {
  cameIn.set(c, Date.now());
  await next();
});
dashboard.use("*", requireAccess);
// A page's reads start in many functions at once and go to the database together. Saving is left as it is written.
dashboard.use("*", async (c, next) => {
  const signedIn = Date.now();
  if (c.req.method === "GET") c.env = { ...c.env, DB: gather(c.env.DB) };
  await next();
  // Shown by the browser's network panel: how long the sign-in check and the page itself took here, in milliseconds.
  c.header("server-timing", `signin;dur=${signedIn - (cameIn.get(c) ?? signedIn)}, page;dur=${Date.now() - signedIn}`);
});
dashboard.get("/s/:name", (c) => sharedFile(c.req.param("name")) ?? c.notFound());
// Forms post here; the Origin check stops another site from submitting them with the Access cookie.
for (const path of ["/quick-add/*", "/cards", "/settings/*", "/wealth/*", "/cash/*", "/tax/*", "/ask", "/ai/*"]) dashboard.use(path, csrf());

/** At most this many rows of one month are read: the totals are summed in the database, whatever their number. */
const MONTH_TXNS = 500;
const FLOW_MONTHS = 6;
/** Ten years of daily valuations: the "All" range. */
const HISTORY_MAX_POINTS = 3660;
/** Dues on Coming up: the next 12 months (overdue ones too). */
const DUES_HORIZON_DAYS = 366;
const MAX_CATEGORY_LENGTH = 60;
const MAX_NAME_LENGTH = 60;
/** Payees are listed over this many days. */
const PAYEE_DAYS = 365;
/** Points in a holding's small line, and in its own price line over the same year. */
const SPARK_POINTS = 27;
const PRICE_POINTS = 105;

/** What nearly every page starts with: whose money, and the day the figures are from. */
async function start(c: Ctx) {
  const { asOf, people } = await front(c);
  const personId = personChoice(c, people);
  const today = istDate(new Date());
  return { db: c.env.DB, today, asOf, people, personId, name: nameFor(people), day: asOf ?? today };
}

/** Any address with no page, and c.notFound(): the usual menu and a way back (app.notFound; Access has already passed). */
export const notFoundPage = (c: Context<{ Bindings: Env }>) =>
  show(
    c,
    "",
    <div class="page">
      <Section title="No page here">
        <p class="empty">
          Nothing is at this address. <a href="/">Back to Home</a>
        </p>
      </Section>
    </div>,
    { title: "Not found", status: 404, questions: null },
  );

const asOfLine = (asOf: string | null) => (asOf ? `As of ${longDate(asOf)}` : null);
const WEALTH_BACK = { href: "/wealth", label: "Wealth" };
const CASH_BACK = { href: "/cash", label: "Spending" };
const MARKETS_BACK = { href: "/markets", label: "Markets" };
const TAX_BACK = { href: "/tax", label: "Tax" };
const SETTINGS_BACK = { href: "/settings", label: "Settings" };

/** A page under Wealth, Spending, Markets or Tax, with its own name and the way back. */
const under = (c: Ctx, back: { href: string; label: string }, title: string, body: Child, more: PageOptions = {}) => show(c, back.href, body, { title, back, ...more });

/** A class's return for Home's split: its yearly rate, or the plain gain while that would mislead. */
function classReturnText(r: ReturnRow | undefined, asOf: string): string | undefined {
  if (!r || r.investedInrPaise <= 0) return undefined;
  return returnLabel(r, asOf).text;
}

// ── Home ────────────────────────────────────────────────────────

/** The fund asked for in `vs`, else the Nifty 50. */
const fundAsked = (c: Ctx) => {
  const vs = c.req.query("vs");
  return vs !== undefined && Object.hasOwn(INDEX_FUNDS, vs) ? vs : MAIN_INDEX;
};

dashboard.get("/", async (c) => {
  const { db, today, asOf, people, personId, name, day } = await start(c);
  const range = parseRange(c.req.query("range"));
  const months = RANGES.find((r) => r.id === range)!.months;
  const rangeStart = months === null ? undefined : addMonths(day, -months);
  const scope = personId ?? FAMILY;
  const history = netWorthHistory(db, HISTORY_MAX_POINTS, rangeStart, personId ?? undefined);
  // What markets did to what is held over the year shown: kept beside the returns, so nothing is worked out here.
  const worth = async (table: Awaited<ReturnType<typeof periodTable>>) => (
    <WorthCard
      points={(await history).map((h) => ({ date: h.asOf, valueInrPaise: h.valueInrPaise }))}
      range={range}
      who={personId ? name(personId) : "Family"}
      markets={range === "1y" ? (table.find((t) => t.scopeKey === scope && t.period === "1y")?.result.gainPaise ?? null) : null}
    />
  );
  // A range tapped on the chart, or another fund to hold the investments against: only that part comes back.
  if (c.req.query("part") === "worth") return c.html(await worth(await periodTable(db)));
  const vs = fundAsked(c);
  const sinceStart = (table: Awaited<ReturnType<typeof periodTable>>) => table.find((t) => t.scopeKey === scope && t.period === "all")?.result;
  if (c.req.query("part") === "same") return c.html(<SameMoney result={sinceStart(await periodTable(db))} chosen={vs} />);

  const [table, snapshot, claims, health, assets, flows, days, investments, accounts, adviceRows, holdings, changes, lookBacks, classReturns, reads] = await Promise.all([
    periodTable(db),
    asOf ? netWorthSnapshot(db, asOf, "names", personId ?? undefined) : null,
    countActiveClaims(db),
    dataHealth(db, asOf),
    assetsView(db),
    // This month, and the full months before it for the usual month.
    flowsByMonth(db, today, USUAL_MONTHS + 1, personId ?? undefined),
    spentByDay(db, today, USUAL_MONTHS + 1, personId ?? undefined),
    asOf ? investmentKeys(db, asOf) : { classes: [], platforms: [] },
    accountsWithBalances(db, asOf),
    asOf ? readAdvice(db, today, asOf, personId) : null,
    // What each demat, folio or crypto account holds, as they have no balance of their own.
    asOf ? holdingsOn(db, asOf) : [],
    asOf ? nightChanges(db, asOf) : null,
    dueChecks(db, today),
    asOf ? returnsOn(db, asOf, personId ? "person_asset_class" : "asset_class") : [],
    readNeeds(db, today, personId),
  ]);
  if (!asOf || !snapshot || !adviceRows) {
    return show(
      c,
      "/",
      <div class="page">
        <Section title="No figures yet">
          <p class="empty">
            They arrive with the first nightly run (8 am). First <a href="/settings/connect">add your money</a>: a statement, a broker or what you hold by hand.
          </p>
        </Section>
      </div>,
    );
  }
  const { limits, off } = reads.prefs;
  const advice = buildAdvice(adviceRows, { today, asOf, personId, people, accounts, assets, snapshot, flows, keepMonths: limits.idle, maxShare: limits.share / 100 });
  const money = moneyView(flows, today, USUAL_MONTHS);
  const needs = buildNeeds(reads, { today, personId, nameOf: name, advice, money, assets, health, tax: adviceRows.tax, lookBacks });
  const open = needs.items.filter((n) => !advice.hidden.has(n.key));
  const act = open.filter((n) => n.act).length;
  const know = open.length - act;
  saveNeeds(c, personId, act);

  const held = new Map<string, number>();
  for (const h of holdings) held.set(h.accountId, (held.get(h.accountId) ?? 0) + h.valueInrPaise);
  // In one person's view, only what they hold (and the market).
  const theirs = personId === null ? null : new Set(advice.facts.holdings.map((h) => `holding:${h.instrumentId}`));
  const changed = changes && theirs ? changes.filter((x) => x.subject === "market" || theirs.has(x.subject)) : changes;
  const night = periodOf(advice.night);
  const week = periodOf(advice.week);
  return show(
    c,
    "/",
    <HomePage
      worth={await worth(table)}
      money={money}
      pace={paceOf(days, today.slice(0, 7), today, fullMonths(flows, today.slice(0, 7), USUAL_MONTHS))}
      today={today}
      needs={<NeedsBoard open={open} aside={needs.items.filter((n) => advice.hidden.has(n.key))} fine={needs.fine} said={c.req.query("card")} saidId={c.req.query("id")} />}
      versus={sinceStart(table)}
      vs={vs}
      holdings={off.includes("strong") ? null : needs.holdings}
      checks={checkup(advice.facts)}
      changed={(night.change ?? week.change) !== null ? <ChangedSection night={night} week={week} changes={changed} notes={weekNotes(advice.facts, advice.week)} /> : null}
      where={{ snapshot, people, personId, investments, accounts, held, claims, classReturn: (key) => classReturnText(classReturns.find((r) => r.key === (personId ? `${personId}:${key}` : key)), asOf) }}
    />,
    {
      title: act > 0 ? `${act} ${act === 1 ? "thing needs" : "things need"} you${know > 0 ? `, ${know} to know` : ""}` : know > 0 ? `Nothing needs you, ${know} to know` : "All fine",
      sub: `${dayLabel(today, "")}, figures as of ${dayMonth(asOf)}`,
    },
  );
});

/** Done, not now or not for me, on a thing Home listed. Back to the page it was on. */
dashboard.post("/cards", async (c) => {
  const form = await c.req.parseBody();
  const id = String(form.id ?? "");
  const action = String(form.action ?? "");
  const back = String(form.back ?? "/");
  const to = back.startsWith("/") && !back.startsWith("//") ? back : "/";
  if (action === "undo") {
    await clearCardState(c.env.DB, id);
    return c.redirect(`${to}#needs`, 303);
  }
  if (!(await saveCardState(c.env.DB, id, action, istDate(new Date())))) return c.text("Unknown card action", 400);
  return c.redirect(`${to}${to.includes("?") ? "&" : "?"}card=${encodeURIComponent(action)}&id=${encodeURIComponent(id)}#needs`, 303);
});

// ── Wealth ──────────────────────────────────────────────────────

/** One look at a holding: its price line, five checks and tax if sold, in its row and on its own page. */
async function holdingLook(db: D1Database, instrumentId: number, personId: string | null, asOf: string, today: string): Promise<HoldingLook & { position: Position | undefined }> {
  const [[closes, currency, buys], holdings, cards, reads, tax] = await Promise.all([
    db.batch<unknown>([
      closesStatement(db, [seriesKey.instrument(instrumentId)], addMonths(asOf, -12), asOf, PRICE_POINTS),
      db.prepare("SELECT currency FROM instruments WHERE id = ?").bind(instrumentId),
      db
        .prepare("SELECT DISTINCT trade_date AS date FROM inv_txns WHERE instrument_id = ?1 AND kind = 'buy' AND trade_date >= ?3 AND (?2 IS NULL OR account_id IN (SELECT account_id FROM account_owners WHERE person_id = ?2))")
        .bind(instrumentId, personId, addMonths(asOf, -12)),
    ]),
    holdingsOn(db, asOf, { personId: personId ?? undefined }),
    fundScorecard(db),
    readNeeds(db, today, personId),
    taxPosition(db, today),
  ]);
  const checked = checkAll(holdings, cards, reads, today);
  return {
    id: instrumentId,
    price: closesOf(closes!.results).get(seriesKey.instrument(instrumentId)) ?? [],
    currency: (currency!.results[0] as { currency: string } | undefined)?.currency ?? "INR",
    buys: (buys!.results as { date: string }[]).map((b) => b.date),
    checked: checked.get(instrumentId),
    sale: saleOf(tax, instrumentId, personId),
    position: positions(holdings).find((p) => p.instrumentId === instrumentId),
  };
}

const checkAll = (holdings: Parameters<typeof holdingFacts>[0], cards: Parameters<typeof holdingFacts>[1], reads: Awaited<ReturnType<typeof readNeeds>>, today: string) =>
  new Map(checkHoldings(holdingFacts(holdings, cards), reads.signals, reads.news, reads.index, today, reads.prefs.limits.share / 100).map((h) => [h.fact.instrumentId, h] as const));

dashboard.get("/wealth", async (c) => {
  const { db, today, asOf, personId } = await start(c);
  // What was typed in is saved from other tabs now; an old link with a word on it still lands where it belongs.
  if (c.req.query("added") ?? c.req.query("error")) return c.redirect(`/wealth/assets${new URL(c.req.url).search}#saved`);
  if (!asOf) return show(c, "/wealth", <div class="page"><Section title="No holdings yet"><p class="empty">They arrive with the first nightly run (8 am).</p></Section></div>);
  const vs = fundAsked(c);
  if (c.req.query("part") === "same") return c.html(<SamePicture result={(await periodTable(db)).find((t) => t.scopeKey === (personId ?? FAMILY) && t.period === "all")?.result} chosen={vs} />);
  const askedClass = c.req.query("class");
  const assetClass = askedClass && askedClass in ASSET_CLASS_LABELS ? askedClass : undefined;
  const askedPlatform = c.req.query("platform")?.trim();
  // One filter at a time: each has its returns worked out in advance (class wins if both are given).
  const platform = !assetClass && askedPlatform && askedPlatform.length <= MAX_CATEGORY_LENGTH ? askedPlatform : undefined;
  const filtered = Boolean(assetClass || platform);
  const [everything, returns, cards, reads, table, read, family, target, snapshot] = await Promise.all([
    // Every holding: one's share is of all investments, also when a class or platform is shown.
    holdingsOn(db, asOf, { personId: personId ?? undefined }),
    returnsOn(db, asOf, undefined, "names"),
    fundScorecard(db),
    readNeeds(db, today, personId),
    periodTable(db),
    // Counterfoil's read is of the whole family's holdings, so it shows only on that view.
    filtered || personId ? null : latestNote(db, "portfolio"),
    // The target mix is the family's, whoever is in view.
    filtered || !personId ? null : holdingsOn(db, asOf),
    filtered ? null : targetMix(db),
    assetClass ? netWorthSnapshot(db, asOf, "names", personId ?? undefined) : null,
  ]);
  const holdings = filtered ? everything.filter((h) => (assetClass ? h.assetClass === assetClass : h.platform === platform)) : everything;
  const list = positions(holdings);
  const closes = closesOf(list.length > 0 ? (await closesStatement(db, list.map((p) => seriesKey.instrument(p.instrumentId)), addMonths(asOf, -12), asOf, SPARK_POINTS).all()).results : []);
  const { scope, key } = returnsScope(personId, { assetClass, platform });
  const prefix = personId ? `${personId}:` : "";
  const yearly = new Map(
    returns
      .filter((r) => r.scope === (personId ? "person_instrument" : "instrument") && r.key.startsWith(prefix))
      .flatMap((r) => {
        const label = returnLabel(r, asOf);
        return label.basis === "xirr" ? [[Number(r.key.slice(prefix.length)), { text: label.text, cls: label.cls }] as const] : [];
      }),
  );
  const checked = checkAll(everything, cards, reads, today);
  const together = holdingFacts(family ?? everything, []);
  return show(
    c,
    "/wealth",
    <InvestmentsPage
      vs={vs}
      positions={list}
      checked={checked}
      year={new Map(list.map((p) => [p.instrumentId, (closes.get(seriesKey.instrument(p.instrumentId)) ?? []).map((x) => x.value)] as const))}
      returns={yearly}
      asOf={asOf}
      total={everything.reduce((s, h) => s + Math.max(0, h.valueInrPaise), 0)}
      table={table}
      scope={personId ?? FAMILY}
      decisions={{ questions: questions({ held: [...checked.values()], family: together, target, limitPercent: reads.prefs.limits.share, name: (h) => plainName(h.name), day: dayMonth }), mix: currentMix(together).mix, target }}
      read={read ? <AiRead note={read} /> : null}
      part={filtered ? { label: assetClass ? (ASSET_CLASS_LABELS[assetClass] as string) : (platform as string), ret: returns.find((r) => r.scope === scope && r.key === key), netWorth: snapshot ? (snapshot.byAssetClass.find((b) => b.key === assetClass)?.valueInrPaise ?? 0) : null } : null}
    />,
    { sub: "What you hold and how it's doing" },
  );
});

/** What was just saved or refused, on the two tabs where things are typed in. */
const saidOf = (c: Ctx) => {
  const added = c.req.query("added");
  const error = c.req.query("error");
  return added || error ? (
    <div id="saved">
      <Flash added={added} error={error} />
    </div>
  ) : null;
};

dashboard.get("/wealth/assets", async (c) => {
  const { db, today, asOf, people, personId, day } = await start(c);
  // Valued on the valuation's date, as Home's net worth is.
  const [assets, goldPerGram, snapshot, holdings, readings] = await Promise.all([
    assetsView(db),
    goldInrPerGram(db, day, GOLD_GRAM_INSTRUMENT.symbol),
    asOf ? netWorthSnapshot(db, asOf, "names", personId ?? undefined) : null,
    asOf ? holdingsOn(db, asOf, { personId: personId ?? undefined }) : [],
    latestReadings(db),
  ]);
  const invested = new Map<string, number>();
  for (const h of holdings) invested.set(h.assetClass, (invested.get(h.assetClass) ?? 0) + h.valueInrPaise);
  return show(
    c,
    "/wealth",
    <AssetsPage
      snapshot={snapshot}
      invested={invested}
      assets={assets}
      personId={personId}
      readings={readings}
      said={saidOf(c)}
      list={<OtherAssets people={people} assets={assets} asOf={day} goldPerGram={goldPerGram ?? null} personId={personId} />}
      add={<AddSection people={people} personId={personId} more={<OwnBalanceForm people={people} personId={personId} today={today} />} />}
    />,
    { sub: asOfLine(asOf) },
  );
});

dashboard.get("/wealth/insurance", async (c) => {
  const { db, today, asOf, people, personId } = await start(c);
  // What a month costs the family, to hold a life cover against.
  const [assets, flows] = await Promise.all([assetsView(db), flowsByMonth(db, today, USUAL_MONTHS + 1)]);
  return show(
    c,
    "/wealth",
    <InsurancePage
      said={saidOf(c)}
      policies={<PoliciesSection people={people} assets={assets} personId={personId} monthlySpend={monthlyLiving(flows, today)} />}
      add={
        <Section id="add" title="Add">
          <div class="panel">
            <AddForm label="Insurance policy" action="/quick-add/policy" submit="Add policy">
              <PolicyFields people={people} />
            </AddForm>
          </div>
        </Section>
      }
    />,
    { sub: asOfLine(asOf) },
  );
});

dashboard.get("/wealth/sips", async (c) => {
  const { db, today, people, personId, day } = await start(c);
  const [reads, portfolio] = await Promise.all([readNeeds(db, today, personId), loadPortfolio(db)]);
  const seenFrom = personId === null || portfolio.lines.some((l) => l.seen && l.personId === personId) ? portfolio.seenFrom : null;
  return under(c, WEALTH_BACK, "SIPs", <SipsPage sips={regularBuys(reads.buys, today)} invested={<InvestedSection months={monthsInvested(portfolio, day, personId)} seenFrom={seenFrom} fundedOn={seenFrom ? portfolio.fundedOn : null} />} today={today} />, { sub: personId ? nameFor(people)(personId) : "Family" });
});

// You against an index, over any dates and for any holding, then what all of it made.
dashboard.get("/wealth/returns", async (c) => {
  const { db, asOf, people, personId, day: end } = await start(c);
  const text = (key: string) => c.req.query(key)?.trim().slice(0, MAX_CATEGORY_LENGTH) || null;
  const date = (key: string, fallback: string) => (isCalendarDate(text(key) ?? "") ? (text(key) as string) : fallback);
  const to = date("to", end) > end ? end : date("to", end);
  const ask = { from: date("from", addMonths(end, -12)), to, personId, assetClass: text("class"), platform: text("platform"), instrumentId: Number(text("holding")) || null };
  const [portfolio, table, returns] = await Promise.all([loadPortfolio(db), periodTable(db), asOf ? returnsOn(db, asOf, undefined, "names") : []]);
  const backwards = ask.from >= ask.to;
  const answer = await answerPeriod(db, portfolio, backwards ? { ...ask, from: addMonths(ask.to, -12) } : ask);
  const { scope, key } = returnsScope(personId, {});
  return under(
    c,
    WEALTH_BACK,
    "Returns",
    <ReturnsPage
      table={table}
      people={people}
      personId={personId}
      ask={ask}
      today={end}
      answer={answer}
      top={<ReturnsTop ret={returns.find((r) => r.scope === scope && r.key === key)} returns={returns} personId={personId} asOf={end} undated={portfolio.seenFrom !== null} />}
      error={backwards ? "The first date must come before the last; this shows the year up to the last one." : undefined}
    />,
    { sub: asOfLine(asOf) },
  );
});

dashboard.get("/wealth/funds", async (c) => {
  const { db, asOf, personId } = await start(c);
  const [cards, holdings] = await Promise.all([fundScorecard(db), asOf ? holdingsOn(db, asOf, { personId: personId ?? undefined }) : []]);
  return under(c, WEALTH_BACK, "Fund scorecard", <FundsPage cards={cards} held={new Map(positions(holdings).map((p) => [p.instrumentId, p.valueInrPaise] as const))} />, { sub: asOfLine(asOf) });
});

dashboard.get("/wealth/inside", async (c) => {
  const { db, asOf } = await start(c);
  const [inputs, holdings] = await Promise.all([overlapData(db), asOf ? holdingsOn(db, asOf) : []]);
  return under(c, WEALTH_BACK, "Inside your funds", <InsidePage overlap={inputs ? fundOverlap(inputs, holdings) : null} credit={FUND_DATA.credit} />);
});

dashboard.get("/wealth/trades", async (c) => {
  const { db, today, personId } = await start(c);
  const [trades, form] = await Promise.all([listTrades(db, personId), tradeForm(db)]);
  const count = (key: string) => Number(c.req.query(key)) || 0;
  const said =
    c.req.query("added") === "trade_removed"
      ? "Removed. Figures follow in tonight's run (8 am)."
      : c.req.query("trades") === undefined
        ? null
        : `${count("trades")} trade${count("trades") === 1 ? "" : "s"} added${count("already") > 0 ? `, ${count("already")} already here and left out` : ""}. Figures follow in tonight's run (8 am).`;
  return under(c, WEALTH_BACK, "Buys and sales", <TradesPage trades={trades} form={form} said={said} error={c.req.query("error")} today={today} />);
});

dashboard.get("/wealth/mix", async (c) => {
  const { db, asOf } = await start(c);
  const [holdings, target] = await Promise.all([asOf ? holdingsOn(db, asOf) : [], targetMix(db)]);
  return under(
    c,
    WEALTH_BACK,
    "Target mix",
    <div class="page">
      {saidOf(c)}
      <MixSection holdings={holdingFacts(holdings, [])} target={target} />
      <p class="note">The whole family's investments together. You don't need one: without a target, Counterfoil says nothing about the split.</p>
    </div>,
  );
});

const WHERE_SUFFIX = { in: ".NS", us: "" } as const;

// Before you buy: one fund's or share's record, set beside what is held. Only the code or symbol asked about goes out.
dashboard.get("/wealth/check", async (c) => {
  const { db, asOf, people, personId } = await start(c);
  const where = c.req.query("where");
  const fund = c.req.query("fund");
  const ask: CheckAsk = { q: c.req.query("q")?.trim().slice(0, 80) ?? "", where: where === "in" || where === "us" ? where : "fund", amount: Math.max(0, Math.min(1e11, Number(c.req.query("amount")) || 0)) };
  const watching = await readWatching(db);
  const symbol = ask.q.toUpperCase();
  const subject = parseSubject(fund ? `mf:${fund}` : ask.where === "fund" || !ask.q ? undefined : `yahoo:${/\.(NS|BO)$/.test(symbol) ? symbol : `${symbol}${WHERE_SUFFIX[ask.where]}`}`);
  const render = (parts: Partial<Parameters<typeof CheckPage>[0]>) =>
    show(c, "/wealth", <CheckPage ask={ask} hits={null} result={null} subject={subject?.subject ?? null} people={people} personId={personId} watching={<WatchingSection list={watching} />} {...parts} />, { sub: "Its record, and what it does to yours" });
  const get = (input: string, init?: RequestInit) => fetch(input, init);
  if (!subject) {
    if (ask.q === "") return render({ error: c.req.query("error") });
    if (ask.where !== "fund") return render({ error: "Type the share's exchange symbol, such as INFY or NVDA." });
    try {
      return render({ hits: await searchFunds(get, ask.q) });
    } catch {
      return render({ error: "The fund list did not answer. Try again in a minute." });
    }
  }
  const [holdings, cards, overlap, target] = await Promise.all([asOf ? holdingsOn(db, asOf) : [], fundScorecard(db), overlapData(db), targetMix(db)]);
  try {
    const result = await checkBuy(db, get, { subject, amount: ask.amount, asOf: istDate(new Date()), facts: holdingFacts(holdings, cards), holdings, overlap, target });
    return render({
      result,
      ask: { ...ask, q: subject.kind === "mf" ? result.facts.name : ask.q },
      watch: <WatchForm subject={subject.subject} name={result.facts.name} watched={watching.some((w) => w.subject === subject.subject)} />,
    });
  } catch {
    return render({ error: subject.kind === "mf" ? "No prices came back for that fund. Try again in a minute." : `No prices for ${subject.key}. Check the symbol, or try again in a minute.` });
  }
});

dashboard.post("/wealth/watching", async (c) => {
  const saved = await saveWatching(c.env.DB, await c.req.parseBody());
  return c.redirect(saved ? "/wealth/check#watching" : `/wealth/check?error=${encodeURIComponent("The list is full: take something off it first.")}`, 303);
});

dashboard.get("/wealth/decisions", async (c) => {
  const { db, today, people } = await start(c);
  const said = { saved: "Decision saved. Counterfoil asks about it again in 3 months.", checked: "Look back saved.", removed: "Decision removed." }[c.req.query("added") ?? ""];
  return under(c, WEALTH_BACK, "Your decisions", <DecisionsPage decisions={await listDecisions(db)} people={people} today={today} added={said} error={c.req.query("error")} />);
});

/** Runs one change to the decision log and returns to it with a word on how it went. */
const decisionPost = (path: string, said: string, run: (db: D1Database, input: Record<string, unknown>, today: string) => Promise<unknown>) =>
  dashboard.post(path, async (c) => {
    try {
      await run(c.env.DB, formToInput(await c.req.parseBody()), istDate(new Date()));
    } catch (error) {
      return c.redirect(`/wealth/decisions?error=${encodeURIComponent(formError(error))}`, 303);
    }
    return c.redirect(`/wealth/decisions?added=${said}`, 303);
  });
decisionPost("/wealth/decisions", "saved", (db, input, today) => addDecision(db, input as never, today));
decisionPost("/wealth/decisions/check", "checked", (db, input, today) => answerCheck(db, input as never, today));
decisionPost("/wealth/decisions/remove", "removed", (db, input) => removeDecision(db, Number(input.id)));

/** Everything the family has and where, to print. */
dashboard.get("/wealth/sheet", async (c) => {
  const { db, asOf, people, day } = await start(c);
  const [accounts, holdings, assets, goldPerGram] = await Promise.all([accountsWithBalances(db, asOf), asOf ? holdingsOn(db, asOf) : [], assetsView(db), goldInrPerGram(db, day, GOLD_GRAM_INSTRUMENT.symbol)]);
  return under(c, WEALTH_BACK, "Family sheet", <FamilySheetPage people={people} accounts={accounts} holdings={holdings} assets={assets} asOf={day} goldPerGram={goldPerGram ?? null} />);
});

dashboard.get("/wealth/:id{[0-9]+}", async (c) => {
  const { db, today, asOf, personId, name } = await start(c);
  const instrumentId = Number(c.req.param("id"));
  if (!asOf) return c.notFound();
  if (c.req.query("part") === "row") {
    const look = await holdingLook(db, instrumentId, personId, asOf, today);
    return look.position ? c.html(<HoldingRowPart look={look} />) : c.notFound();
  }
  const [detail, look, returns, signal, analysts, news, cards, read] = await Promise.all([
    holdingDetail(db, instrumentId, personId ?? undefined),
    holdingLook(db, instrumentId, personId, asOf, today),
    returnsOn(db, asOf, personId ? "person_instrument" : "instrument"),
    holdingSignal(db, instrumentId),
    analystView(db, instrumentId),
    newsFor(db, `ins:${instrumentId}`, today),
    fundScorecard(db),
    latestNote(db, `holding:${instrumentId}`),
  ]);
  if (!detail?.held) return c.notFound();
  const holdings = (await holdingsOn(db, asOf, { personId: personId ?? undefined })).filter((h) => h.instrumentId === instrumentId);
  const title = detail.instrument.name ?? detail.instrument.symbol;
  const card = cards.find((f) => f.instrumentId === instrumentId) ?? null;
  const views = threeViews({ record: card && fundRecord(card), analysts, signal, tone: newsTone(news, today), kind: detail.instrument.kind, hasNews: news.length > 0 });
  return show(
    c,
    "/wealth",
    <>
      <HoldingPage
        asOf={asOf}
        detail={detail}
        holdings={holdings}
        ret={returns.find((r) => r.key === (personId ? `${personId}:${instrumentId}` : String(instrumentId)))}
        whose={personId ? `${whose(name(personId))} units` : "Whole family"}
        look={
          <>
            <Section title="Price, past year">
              <PriceLine look={look} />
              <HoldingFacts look={look} />
            </Section>
            <Section id="views" title="Three views" meta="tap a line for its figures">
              <Readings lines={views} />
            </Section>
            <Section id="checks" title="Five checks">
              <CheckLines checked={look.checked} />
            </Section>
          </>
        }
        reading={
          <>
            {look.checked ? <VerdictSection verdict={look.checked.verdict} /> : null}
            <AiRead note={read} />
          </>
        }
      />
      <HoldingResearch signal={signal} analysts={analysts} card={card} news={news} today={today} />
    </>,
    { title, sub: asOfLine(asOf), back: { href: `/wealth#h-${instrumentId}`, label: "Holdings" }, questions: [caseAgainst(title), PRESETS.trailing.question] },
  );
});

// ── Spending ────────────────────────────────────────────────────

/** The month asked for, when it is one Counterfoil reads; else this one. */
const monthOf = (c: Ctx, today: string) => {
  const asked = c.req.query("month");
  return asked && isCalendarDate(`${asked}-01`) && asked <= today.slice(0, 7) ? asked : today.slice(0, 7);
};

dashboard.get("/cash", async (c) => {
  const { db, today, personId } = await start(c);
  const raw = c.req.query("category")?.trim();
  const category = raw && raw.length <= MAX_CATEGORY_LENGTH ? raw : undefined;
  const month = monthOf(c, today);
  const list = c.req.query("list");
  const of: Listing | undefined = !category && (list === "in" || list === "all") ? list : undefined;
  // One day of it; a category asked for as well comes first, and a day the month hasn't had is no day.
  const asked = c.req.query("day") ?? "";
  const day = !category && !of && /^\d{1,2}$/.test(asked) && isCalendarDate(`${month}-${asked.padStart(2, "0")}`) && `${month}-${asked.padStart(2, "0")}` <= today ? Number(asked) : undefined;
  // The month shown and the ones its usual month is made of, however far back it is.
  const ago = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - Number(month.slice(0, 4)) * 12 - Number(month.slice(5, 7));
  const read = Math.max(FLOW_MONTHS, ago + 1) + USUAL_MONTHS;
  const [flows, days, rows, others] = await Promise.all([
    flowsByMonth(db, today, read, personId ?? undefined),
    spentByDay(db, today, read, personId ?? undefined),
    listTransactions(db, { flow: "spent", month, personId: personId ?? undefined, limit: MONTH_TXNS }),
    of ? listTransactions(db, { month, direction: of === "in" ? "credit" : undefined, includeTransfers: true, personId: personId ?? undefined, limit: MONTH_TXNS }) : null,
  ]);
  const first = addMonths(`${today.slice(0, 7)}-01`, 1 - FLOW_MONTHS).slice(0, 7);
  const months = [...new Set([today.slice(0, 7), month, ...flows.filter((f) => f.flow === "spent" && f.month >= first).map((f) => f.month)])].sort().reverse();
  const props = { view: moneyView(flows, today, USUAL_MONTHS, month), flow: moneyFlow(flows, month), pace: paceOf(days, month, today, fullMonths(flows, month, USUAL_MONTHS)), month, months, today, rows, listing: of && others ? { of, rows: others } : undefined, category, day, all: c.req.query("show") === "all" };
  if (c.req.query("part") === "spending") return c.html(<SpendingBody {...props} />);
  return show(c, "/cash", <SpendingPage {...props} />, { sub: rows[0] ? `Latest payment ${dayMonth(rows[0].txnDate)}` : null, tags: <TagData /> });
});

dashboard.get("/cash/months", async (c) => {
  const { db, today, personId } = await start(c);
  const flows = await flowsByMonth(db, today, FLOW_MONTHS, personId ?? undefined);
  return under(c, CASH_BACK, "Month by month", <MonthsPage view={moneyView(flows, today, USUAL_MONTHS)} flows={flows} today={today} />);
});

dashboard.get("/cash/bank", async (c) => {
  const { db, today, asOf, personId, name, day } = await start(c);
  const [flows, assets, accounts, fx, prefs] = await Promise.all([
    flowsByMonth(db, today, USUAL_MONTHS + 1, personId ?? undefined),
    assetsView(db),
    accountsWithBalances(db, asOf),
    fxStatement(db).all<{ base: string; rate: number }>(),
    readPrefs(db),
  ]);
  const cash = { ...cashPosition({ today, personId, accounts, assets, flows }, fx.results), keepMonths: prefs.limits.idle };
  return under(
    c,
    CASH_BACK,
    "Money in the bank",
    <div class="page">
      <BankSection bank={{ ...cash, free: idleCash(cash) }} accounts={accounts} personId={personId} overLimit={overInsuredLimit(accounts, assets.deposits, day, personId).map((o) => ({ who: name(o.personId), bank: o.bank, minor: o.minor }))} />
    </div>,
    { sub: asOfLine(asOf) },
  );
});

dashboard.get("/cash/coming", async (c) => {
  const { db, today, personId, name } = await start(c);
  const [assets, tax] = await Promise.all([assetsView(db), taxPosition(db, today)]);
  return under(
    c,
    CASH_BACK,
    "Coming up",
    <div class="page">
      <DueSections dues={duesFor(mergeDues(upcomingDues(assets, name, today, DUES_HORIZON_DAYS), taxDues(tax, today, DUES_HORIZON_DAYS)), personId)} today={today} />
    </div>,
  );
});

for (const kind of ["spending", "income"] as const) {
  dashboard.get(kind === "spending" ? "/cash/out" : "/cash/in", async (c) => {
    const { db, today, people, personId } = await start(c);
    // One category's payments are on Spending itself now.
    if (kind === "spending" && c.req.query("category")) return c.redirect(`/cash${new URL(c.req.url).search}#payments`);
    const month = monthOf(c, today);
    const [flows, rows] = await Promise.all([
      flowsByMonth(db, today, FLOW_MONTHS, personId ?? undefined),
      listTransactions(db, { flow: kind === "spending" ? "spent" : "earned", month, personId: personId ?? undefined, limit: MONTH_TXNS }),
    ]);
    return under(
      c,
      CASH_BACK,
      kind === "spending" ? "Who it went to" : "Money in",
      <FlowsPage kind={kind} flows={flows} rows={rows} month={month} today={today} people={people} personId={personId} />,
      { sub: rows[0] ? `Latest ${dayMonth(rows[0].txnDate)}` : null, tags: <TagData /> },
    );
  });
}

/** Everyone money went to or came from, most paid first; a name typed there is posted here, so it is never in an address. */
const payeesPage = async (c: Ctx, asked?: string, all = false, listOnly = false) => {
  const { db, today, personId } = await start(c);
  const payees = byPayee(await payeeParts(db, { since: addDays(today, -PAYEE_DAYS), personId }), payee);
  const props = { payees, today, asked, all };
  return listOnly ? c.html(<PayeesList {...props} />) : under(c, CASH_BACK, "Payees", <PayeesPage {...props} family={!personId} />);
};
dashboard.get("/cash/payees", (c) => payeesPage(c, undefined, c.req.query("show") === "all", c.req.query("part") === "payees"));
dashboard.post("/cash/payees", async (c) => {
  const { q } = await c.req.parseBody();
  return payeesPage(c, typeof q === "string" ? q.trim().slice(0, MAX_NAME_LENGTH) : undefined, false, c.req.header("x-part") === "list");
});

/** Every payment with the payee of one payment: asked for by its number, so no name is in the address. */
dashboard.get("/cash/payee/:id{[0-9]+}", async (c) => {
  const [{ db, today, people, personId }, row] = await Promise.all([
    start(c),
    c.env.DB.prepare("SELECT merchant, narration FROM bank_txns WHERE id = ?").bind(Number(c.req.param("id"))).first<{ merchant: string | null; narration: string | null }>(),
  ]);
  if (!row) return c.notFound();
  const name = payee(row);
  const [found, loans] = await Promise.all([
    listTransactions(db, { payee: { name, byKind: isKind(name) }, personId: personId ?? undefined }),
    payeeParts(db, { since: null, personId, loans: true }),
  ]);
  return show(
    c,
    "/cash",
    <PayeePage
      id={Number(c.req.param("id"))}
      rows={found.filter((t) => payee(t) === name)}
      loans={loansByPerson(loans, payee).find((l) => l.name === name) ?? null}
      today={today}
      whom={personId ? `${whose(people.find((p) => p.id === personId)?.displayName ?? personId)} accounts` : "any account"}
      all={c.req.query("show") === "all"}
    />,
    { title: name, back: { href: "/cash/payees", label: "Payees" }, tags: <TagData /> },
  );
});

dashboard.get("/cash/people", async (c) => {
  const { db, today, personId } = await start(c);
  return under(c, CASH_BACK, "People", <PeoplePage loans={loansByPerson(await payeeParts(db, { since: null, personId, loans: true }), payee)} today={today} />);
});

/** This tax year's bank rows as a file (?year=2025 for the one that began in April 2025). */
dashboard.get("/cash/payments.csv", async (c) => {
  const { db, today, personId } = await start(c);
  const asked = c.req.query("year") ?? "";
  const year = taxYearOf(/^20\d{2}$/.test(asked) ? `${asked}-04-01` : today);
  const csv = await paymentsCsv(db, year.start, year.end, personId);
  return c.body(csv, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="payments-${year.label}.csv"`, "cache-control": "no-store" });
});

/** One row's payee, as the lists name it. */
const payeeOf = (row: TaggedRow) => payee(row);
/** The page's script asks for JSON and changes the row where it stands; a form gets its page back. */
const wantsJson = (c: Ctx) => (c.req.header("accept") ?? "").includes("application/json");
const shownTags = (rows: { id: number; category: string | null }[]) => rows.map((r) => ({ id: r.id, name: r.category ? categoryLabel(r.category) : "", ...tagLook(r.category ?? "uncategorised") }));

dashboard.get("/cash/tag/:id{[0-9]+}", async (c) => {
  const choice = await tagChoice(c.env.DB, Number(c.req.param("id")), payeeOf);
  if (!choice) return c.notFound();
  const count = (key: string) => Number(c.req.query(key)) || undefined;
  const back = { href: `/cash?month=${choice.row.txnDate.slice(0, 7)}#p-${choice.row.id}`, label: "Spending" };
  return show(c, "/cash", <TagPage choice={choice} name={payeeOf(choice.row)} saved={count("saved")} undone={count("undone")} error={c.req.query("error")} />, { title: "Change a tag", back });
});

dashboard.post("/cash/tag/:id{[0-9]+}", async (c) => {
  const db = c.env.DB;
  const id = Number(c.req.param("id"));
  const form = await c.req.parseBody();
  const was = typeof form.was === "string" ? form.was : undefined;
  const choice = await tagChoice(db, id, payeeOf, was);
  if (!choice) return c.notFound();
  const all = form.all === "1";
  try {
    const rows = await changeTag(db, choice, String(form.categoryId ?? ""), all);
    if (!wantsJson(c)) return c.redirect(`/cash/tag/${id}?saved=${rows.length}`, 303);
    return c.json({ rows: shownTags(rows), others: all ? 0 : choice.others.length, was: choice.row.category ?? "", payee: payeeOf(choice.row), saved: rows.length });
  } catch (error) {
    return wantsJson(c) ? c.json({ error: tagError(error) }) : c.redirect(`/cash/tag/${id}?error=${encodeURIComponent(tagError(error))}`, 303);
  }
});

dashboard.post("/cash/tag/undo", async (c) => {
  const id = Number((await c.req.parseBody()).id) || 0;
  try {
    const rows = await undoTag(c.env.DB, id);
    return wantsJson(c) ? c.json({ rows: shownTags(rows), undone: rows.length }) : c.redirect(`/cash/tag/${id}?undone=${rows.length}`, 303);
  } catch (error) {
    return wantsJson(c) ? c.json({ error: tagError(error) }) : c.redirect(`/cash/tag/${id}?error=${encodeURIComponent(tagError(error))}`, 303);
  }
});

/** What went wrong, in words that say what to do. */
function tagError(error: unknown): string {
  if (error instanceof FormError) return formError(error);
  console.error("tag change failed", safeErrorText(error));
  return "That didn't go through. Nothing was changed; try again";
}

dashboard.get("/accounts/:id{[a-z0-9-]{1,64}}", async (c) => {
  const { db, today, asOf, name } = await start(c);
  const account = (await accountsWithBalances(db, asOf)).find((a) => a.id === c.req.param("id"));
  if (!account) return c.notFound();
  const detail = await accountDetail(db, account.id, today);
  const asked = c.req.query("month");
  const month = asked && /^\d{4}-\d{2}$/.test(asked) && detail.months.some((m) => m.month === asked) ? asked : null;
  const owners = account.owners.map((o) => `${name(o.personId)}${o.share < 1 ? ` ${Math.round(o.share * 100)}%` : ""}`).join(", ");
  return show(c, "/", <AccountPage account={account} detail={detail} month={month} whose={owners} today={today} />, { title: account.label, sub: asOfLine(asOf), back: { href: "/#accounts", label: "Accounts" }, tags: <TagData /> });
});

// ── Markets: the background to what is held ─────────────────────

/** Headlines read on holdings before they are sorted. */
const HELD_NEWS = 60;
/** Headlines on what the person in view, or the family, holds now: a share that was sold is left out. */
async function newsHeld(db: D1Database, asOf: string | null, personId: string | null) {
  const [news, holdings] = await Promise.all([holdingsNews(db, HELD_NEWS), asOf ? holdingsOn(db, asOf, personId ? { personId } : {}) : null]);
  const held = holdings && new Set(holdings.map((h) => `ins:${h.instrumentId}`));
  return held ? news.filter((n) => held.has(n.subject)) : news;
}

dashboard.get("/markets", async (c) => {
  const { db, today, asOf, personId } = await start(c);
  const [overview, read, headlines, holdings, everyone, target] = await Promise.all([
    marketOverview(db, today),
    latestNote(db, "market"),
    holdingsNews(db, HELD_NEWS),
    asOf ? holdingsOn(db, asOf, { personId: personId ?? undefined }) : [],
    // The target mix is the family's, whoever is in view.
    asOf && personId ? holdingsOn(db, asOf) : null,
    targetMix(db),
  ]);
  const gold = seriesKey.mfapi(INDEX_FUNDS.Gold as string);
  const year = closesOf((await closesStatement(db, [...overview.indices.map((s) => s.series), gold], addMonths(today, -12), today, SPARK_POINTS).all()).results);
  const held = new Set(holdings.map((h) => `ins:${h.instrumentId}`));
  const news = asOf ? headlines.filter((n) => held.has(n.subject)) : headlines;
  const goldLine = year.get(gold) ?? [];
  const goldYear = goldLine.length > 1 ? goldLine.at(-1)!.value / goldLine[0]!.value - 1 : null;
  const rows = meanings({ overview, goldYear, held: holdingFacts(holdings, []), family: holdingFacts(everyone ?? holdings, []), target, news });
  return show(c, "/markets", <MarketsPage overview={overview} today={overview.indices[0]?.asOf ?? today} year={year} news={news} means={{ rows, target: target !== null }} read={<AiRead note={read} />} />, { sub: "The background, in plain words" });
});

const marketPage = (path: string, title: string, body: (o: MarketOverview, c: Ctx, today: string) => Child | Promise<Child>) =>
  dashboard.get(path, async (c) => {
    const today = istDate(new Date());
    return under(c, MARKETS_BACK, title, await body(await marketOverview(c.env.DB, today), c, today));
  });
marketPage("/markets/mood", "Mood", async (o, c, today) => {
  const db = c.env.DB;
  const { asOf, people } = await front(c);
  const personId = personChoice(c, people);
  const [history, tones, holdings] = await Promise.all([moodHistory(db, today), weekTones(db, today), asOf ? holdingsOn(db, asOf, personId ? { personId } : {}) : []]);
  const held = new Set(holdings.map((h) => h.instrumentId));
  return <MoodPage overview={o} history={history} tones={tones.filter((t) => held.has(t.instrumentId))} />;
});
marketPage("/markets/value", "Is the market dear?", (o) => <ValuePage overview={o} />);
marketPage("/markets/signals", "Signals", (o) => <SignalsPage events={o.events} />);
marketPage("/markets/direction", "Direction", (o) => <DirectionPage overview={o} />);
marketPage("/markets/flows", "Who is buying", async (o, c) => <FlowsMarketPage overview={o} months={await flowMonths(c.env.DB)} />);
marketPage("/markets/news", "News", async (o, c, today) => {
  const { asOf, people } = await front(c);
  return <MarketNewsPage overview={o} held={await newsHeld(c.env.DB, asOf, personChoice(c, people))} today={today} />;
});

// ── Tax ─────────────────────────────────────────────────────────

dashboard.get("/tax", async (c) => {
  const { db, today, personId } = await start(c);
  const position = await taxPosition(db, today);
  return show(c, "/tax", <TaxPage position={position} personId={personId} dues={duesFor(taxDues(position, today, DUES_HORIZON_DAYS), personId).sort((a, b) => a.date.localeCompare(b.date))} saved={c.req.query("added") === "payers"} error={c.req.query("error")} />, { sub: "An estimate until the year ends" });
});

/** The first tax year Counterfoil can have anything for: the one before its first rows. */
const taxYears = (today: string) => {
  const now = taxYearOf(today);
  return [now.label, taxYearOf(addDays(now.start, -1)).label];
};

dashboard.get("/tax/sheets", async (c) => {
  const { db, today } = await start(c);
  return under(c, TAX_BACK, "Sheet for your CA", <SheetsPage people={(await taxPosition(db, today)).people} years={taxYears(today)} />);
});

/** One person's year on a page, to print or save as a PDF for their CA: this year, or ?year=2025-26 for the one that ended. */
dashboard.get("/tax/sheet/:person", async (c) => {
  const today = istDate(new Date());
  const asked = c.req.query("year");
  const year = taxYears(today).find((y) => y === asked) ?? taxYearOf(today).label;
  const end = `${Number(year.slice(0, 4)) + 1}-03-31`;
  const sheet = await taxSheet(c.env.DB, c.req.param("person"), end < today ? end : today);
  return sheet ? under(c, TAX_BACK, "Tax sheet", <TaxSheetPage sheet={sheet} years={taxYears(today)} />) : c.notFound();
});

dashboard.get("/tax/sell", async (c) => {
  const { db, today, asOf, personId } = await start(c);
  const [position, holdings] = await Promise.all([taxPosition(db, today), asOf ? holdingsOn(db, asOf, { personId: personId ?? undefined }) : []]);
  const rows: HoldingSale[] = positions(holdings).map((p) => ({ instrumentId: p.instrumentId, name: p.name, who: p.platforms.join(", "), sale: saleOf(position, p.instrumentId, personId) }));
  return under(c, TAX_BACK, "If you sell something", <SellPage rows={rows} />);
});

dashboard.get("/tax/names", async (c) => {
  const { db, today } = await start(c);
  const [position, readings] = await Promise.all([taxPosition(db, today), latestReadings(db)]);
  return under(c, TAX_BACK, "Whose name next", <NamesPage position={position} readings={readings} />);
});

dashboard.get("/tax/typed", async (c) => {
  const { db, today, personId } = await start(c);
  return under(c, TAX_BACK, "Typed in", <TypedPage position={await taxPosition(db, today)} personId={personId} added={c.req.query("added")} error={c.req.query("error")} />);
});

dashboard.get("/tax/rules", (c) => under(c, TAX_BACK, "How it's worked out", <RulesPage />));

/** Which payers are pay for work: nothing else tagged Earnings or Salary counts as income. */
dashboard.post("/tax/payers", async (c) => {
  const form = await c.req.parseBody({ all: true });
  const list = (v: unknown) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
  try {
    await savePayers(c.env.DB, { personId: form.personId, payer: list(form.payer), work: list(form.work) });
  } catch (error) {
    return c.redirect(`/tax?error=${encodeURIComponent(formError(error))}`, 303);
  }
  return c.redirect("/tax?added=payers#payers", 303);
});

/** Takes a typed-in tax line off the year (kept, marked removed). */
dashboard.post("/tax/entries/remove", async (c) => {
  const id = Number((await c.req.parseBody()).id);
  if (!Number.isInteger(id) || !(await removeTaxEntry(c.env.DB, id))) return c.redirect(`/tax/typed?error=${encodeURIComponent("That line was already removed")}#entries`, 303);
  return c.redirect("/tax/typed?added=removed#entries", 303);
});

// ── Settings: look, connections, data and what Home tells ────────────

dashboard.get("/settings", async (c) => {
  const { db, today, asOf } = await start(c);
  const [view, health, prefs, ai] = await Promise.all([connectionsView(db), dataHealth(db, asOf), readPrefs(db), aiSummary(db)]);
  const saved = { look: "Saved.", kinds: "Saved.", limits: "Limits saved. Home uses them from now on." }[c.req.query("saved") ?? ""];
  const said = saved ? { ok: true, text: saved } : connectFlash(c.req.query("connected"), c.req.query("error"));
  return show(
    c,
    "/settings",
    <SettingsPage look={lookOf(c)} family={opensOnFamily(c)} view={view} health={health} prefs={prefs} compare={ai.open} today={today} environment={c.env.ENVIRONMENT} said={said} />,
    { title: "Settings", sub: "Look, connections, what Home tells you and data" },
  );
});

dashboard.post("/settings/look", async (c) => {
  saveLook(c, String((await c.req.parseBody()).theme ?? ""));
  return c.redirect("/settings#look", 303);
});

dashboard.post("/settings/open", async (c) => {
  saveOpensOn(c, String((await c.req.parseBody()).open ?? ""));
  return c.redirect("/settings#look", 303);
});

dashboard.post("/settings/kinds", async (c) => {
  const on = (await c.req.parseBody({ all: true })).on;
  await saveKinds(c.env.DB, (Array.isArray(on) ? on : [on]).filter((k): k is string => typeof k === "string"));
  return c.redirect("/settings#alerts", 303);
});

dashboard.post("/settings/limits", async (c) => {
  const saved = await saveLimits(c.env.DB, await c.req.parseBody());
  return c.redirect(saved ? "/settings?saved=limits#limits" : `/settings?error=${encodeURIComponent("One of those limits is out of its range. Nothing was changed.")}#limits`, 303);
});

// ── Everything a family has, brought in ──────────────────────────

const CONNECT = "/settings/connect";
const LAST_ADDED = "file_said";
/** A statement of a few years is well under this. */
const MOST_UPLOAD_BYTES = 5_000_000;

dashboard.get(CONNECT, async (c) => {
  const { db, people, personId } = await start(c);
  const [view, waiting, check, said] = await Promise.all([
    connectionsView(db),
    waitingFiles(db),
    forwardingCheck(db),
    c.req.query("added") ? db.prepare("SELECT value FROM settings WHERE key = ?").bind(LAST_ADDED).first<string>("value") : null,
  ]);
  const from = waiting.find((f) => f.id === Number(c.req.query("file"))) ?? null;
  const flash = c.req.query("started") ? { ok: true, text: "Working them out now. It takes a few minutes; Home shows them when it is done." } : connectFlash(c.req.query("connected"), c.req.query("error"));
  return under(c, SETTINGS_BACK, "Add your money", <ConnectPage people={people} personId={personId} view={view} waiting={waiting} from={from} check={check} said={said ? (JSON.parse(said) as string[]) : null} flash={flash} />, { sub: "Banks, brokers and funds, all in one place" });
});

const connectError = (c: Ctx, error: unknown) => {
  // Only messages written for this page; anything else could name what is in the file.
  if (!(error instanceof FileError || error instanceof FormError)) console.error("file not added", safeErrorText(error));
  const text = error instanceof FileError || error instanceof FormError ? error.message : "That file couldn't be added. Nothing was changed.";
  return c.redirect(`${CONNECT}?error=${encodeURIComponent(text)}`, 303);
};

dashboard.post("/settings/connect/file", async (c) => {
  if (Number(c.req.header("content-length") ?? 0) > MOST_UPLOAD_BYTES) return connectError(c, new FileError("That file is too large. Add a shorter period at a time."));
  const db = c.env.DB;
  const form = await c.req.parseBody();
  const text = (name: string) => (typeof form[name] === "string" ? form[name].trim() : "");
  try {
    const inboxId = Number(text("inboxId")) || null;
    const stored = inboxId && text("pdf") === "" ? await inboxFile(db, inboxId) : null;
    if (inboxId && text("pdf") === "" && !stored) throw new FileError("That file was already added or dropped.");
    const bytes = stored?.content ?? (form.file instanceof File ? new Uint8Array(await form.file.arrayBuffer()) : null);
    if (text("pdf") === "" && !bytes?.length) throw new FileError("Choose a file first.");
    if (bytes && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") throw new FileError("PDFs are opened in the browser, which needs JavaScript turned on for this page.");
    const pdf = text("pdf") === "" ? null : parsePdfRead(text("pdf"));
    const newPerson = text("newPerson").slice(0, 40);
    const done = await addFile(db, {
      file: pdf ? { pdf } : { content: bytes as Uint8Array },
      sha256: await sha256(pdf ? new TextEncoder().encode(text("pdf")) : (bytes as Uint8Array)),
      personId: text("personId"),
      newPerson,
      platform: text("platform").slice(0, 60),
      currency: text("currency") === "USD" ? "USD" : "INR",
    });
    if (inboxId) await settleFile(db, inboxId, "added");
    await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(LAST_ADDED, JSON.stringify(done.said), nowIso()).run();
  } catch (error) {
    return connectError(c, error);
  }
  return c.redirect(`${CONNECT}?added=1`, 303);
});

/** A waiting file for the page's own PDF reader, never shown as a page: it came from outside. */
dashboard.get("/settings/connect/inbox/:id{[0-9]+}", async (c) => {
  const file = await inboxFile(c.env.DB, Number(c.req.param("id")));
  if (!file) return c.notFound();
  return c.body(file.content, 200, { "content-type": "application/octet-stream", "content-disposition": "attachment", "x-content-type-options": "nosniff", "cache-control": "no-store" });
});

dashboard.post("/settings/connect/drop", async (c) => {
  await settleFile(c.env.DB, Number((await c.req.parseBody()).id), "dropped");
  return c.redirect(CONNECT, 303);
});

/** The nightly run, now. One in ten minutes: the id is the same until then, and a second is refused. */
const RUN_AGAIN_MS = 600_000;
dashboard.post("/settings/connect/run", async (c) => {
  const asOf = istDate(new Date());
  try {
    await c.env.COLLECTOR.create({ id: `now-${asOf}-${Math.floor(Date.now() / RUN_AGAIN_MS)}`, params: { asOf } });
  } catch (error) {
    if (!/already exists/i.test(safeErrorText(error))) return connectError(c, new FormError("The run couldn't be started. The figures follow in tonight's run (8 am)."));
  }
  return c.redirect(`${CONNECT}?started=1`, 303);
});

/** How fresh each source is, and what needs a hand. */
dashboard.get("/settings/data", async (c) => {
  const { db, today, asOf } = await start(c);
  const [health, ai] = await Promise.all([dataHealth(db, asOf), aiSummary(db)]);
  return under(c, SETTINGS_BACK, "Data", <HealthPage health={health} today={today} staleDays={STATEMENT_STALE_DAYS} ai={<AiDataSection summary={ai} />} />, { sub: asOfLine(health.latestValuation) });
});

dashboard.get("/settings/data/compare", async (c) =>
  under(c, { href: "/settings/data", label: "Data" }, "Compare AI answers", <ComparePage view={await compareView(c.env.DB)} saved={c.req.query("saved")} />),
);

// Where connections and sources used to live. A source's sign-in may still return here.
dashboard.get("/data", (c) => c.redirect(`/settings${new URL(c.req.url).search}`));
dashboard.get("/data/compare", (c) => c.redirect("/settings/data/compare"));

dashboard.post("/ai/vote", async (c) => {
  const parsed = voteInput.safeParse(await c.req.parseBody());
  if (parsed.success) await vote(c.env.DB, parsed.data);
  return c.redirect("/settings/data/compare?saved=1", 303);
});

/** The family's target mix. All zero clears it. */
dashboard.post("/settings/target-mix", async (c) => {
  const form = await c.req.parseBody();
  const saved = await saveTargetMix(c.env.DB, form);
  return c.redirect(saved ? (form.back === "wealth" ? "/wealth#decide" : "/wealth/mix?added=mix") : `/wealth/mix?error=${encodeURIComponent("The four parts must add up to 100%")}`, 303);
});

// ── Ask Counterfoil: answered from the stored figures and headlines ───

dashboard.get("/ask", async (c) => show(c, "/ask", <AskHome recent={await recentAsks(c.env.DB)} error={c.req.query("error")} />, { title: "Ask Counterfoil", questions: null }));

/** The box at the foot of a page asks for the answer alone and shows it there; a form gets the answer's own page. */
dashboard.post("/ask", async (c) => {
  const part = c.req.header("x-part") === "answer";
  const no = (message: string) => (part ? c.html(<div class="buba">{message}</div>) : c.redirect(`/ask?error=${encodeURIComponent(message)}`, 303));
  const parsed = askInput.safeParse({ question: (await c.req.parseBody()).question });
  if (!parsed.success) return no("Ask a question of 3 to 300 characters");
  const { db, today, asOf, personId } = await start(c);
  const result = await ask(db, c.env.AI, parsed.data.question, today, asOf, personId);
  if (!result) return no("Nothing is valued yet, so there is nothing to answer from");
  if (!part) return c.redirect(`/ask/${result.id}`, 303);
  const note = await askNote(db, result.id);
  if (!note) return no("That answer couldn't be kept. Ask again in a minute");
  return c.html(
    <div>
      <AnswerPart note={note} />
      <AskMore questions={Object.values(PRESETS).map((p) => p.question).filter((q) => q !== parsed.data.question).slice(0, 2)} />
    </div>,
  );
});

dashboard.get("/ask/:id{[0-9]+}", async (c) => {
  const [note, recent] = await Promise.all([askNote(c.env.DB, Number(c.req.param("id"))), recentAsks(c.env.DB)]);
  if (!note) return c.notFound();
  return show(c, "/ask", <AskPage note={note} recent={recent} />, { title: "Ask Counterfoil", questions: null });
});

// ── The forms ───────────────────────────────────────────────────

// Quick-add: form fields arrive as strings; blanks become undefined, numeric fields become numbers.
const NUMERIC_FIELDS = new Set(["paidBack", "birthYear", "birthMonth", "digitalShare", "amount", "weightG", "purity", "goldValue", "making", "gst", "principal", "monthlyInstallment", "ratePct", "expectedAmount", "cover", "premium", "balance", "monthly", "units", "price", "fees"]);

function formToInput(form: Record<string, string | File | (string | File)[]>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(form)) {
    if (key === "insured") {
      out[key] = (Array.isArray(raw) ? raw : [raw]).filter((v): v is string => typeof v === "string" && v !== "");
      continue;
    }
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== "string" || value.trim() === "") continue;
    out[key] = NUMERIC_FIELDS.has(key) ? Number(value) : value.trim();
  }
  return out;
}

/** Where each form returns: the page, then the spot that shows the saved message. */
const ASSETS = "/wealth/assets";
const POLICIES = "/wealth/insurance";
const QUICK_ADD: Record<string, { add: (db: D1Database, input: never) => Promise<number>; back: string; at: string }> = {
  cash: { add: addCash, back: ASSETS, at: "#saved" },
  gold_item: { add: addGoldItem, back: ASSETS, at: "#saved" },
  deposit: { add: addDeposit, back: ASSETS, at: "#saved" },
  loan: { add: addIou, back: ASSETS, at: "#saved" },
  claim: { add: addClaim, back: ASSETS, at: "#saved" },
  policy: { add: addPolicy, back: POLICIES, at: "#saved" },
  own: { add: addOwnBalance, back: ASSETS, at: "#saved" },
  tax_profile: { add: saveTaxProfile, back: "/tax/typed", at: "#profiles" },
  tax_entry: { add: addTaxEntry, back: "/tax/typed", at: "#entries" },
};

/** Back to the page a form was on, with what was wrong. */
const wealthError = (c: Ctx, page: string, error: unknown) => c.redirect(`${page}?error=${encodeURIComponent(formError(error))}#saved`, 303);

dashboard.post("/wealth/own", async (c) => {
  const input = formToInput(await c.req.parseBody());
  try {
    if (input.close) {
      if (!(await closeOwnBalance(c.env.DB, Number(input.id), istDate(new Date())))) throw new FormError("That balance was already taken off");
      return c.redirect(`${ASSETS}?added=own_closed#saved`, 303);
    }
    await updateOwnBalance(c.env.DB, input as never);
  } catch (error) {
    return wealthError(c, ASSETS, error);
  }
  return c.redirect(`${ASSETS}?added=own#saved`, 303);
});

/** Saves what was corrected in a typed entry's own form, or takes it off. */
dashboard.post("/wealth/typed/:kind", async (c) => {
  const kind = c.req.param("kind");
  if (!isTypedKind(kind)) return c.notFound();
  const page = kind === "policy" ? POLICIES : ASSETS;
  const input = formToInput(await c.req.parseBody({ all: true }));
  try {
    if (input.off) await takeOffTyped(c.env.DB, kind, input.id);
    else await correctTyped(c.env.DB, kind, input, istDate(new Date()));
  } catch (error) {
    return wealthError(c, page, error);
  }
  return c.redirect(`${page}?added=${input.off ? "typed_off" : "typed"}#saved`, 303);
});

for (const [path, add] of [["/wealth/trades", addTrade], ["/wealth/trades/paste", pasteTrades]] as const) {
  dashboard.post(path, async (c) => {
    let done: TradesAdded;
    try {
      done = await add(c.env.DB, formToInput(await c.req.parseBody()) as never);
    } catch (error) {
      return wealthError(c, "/wealth/trades", error);
    }
    return c.redirect(`/wealth/trades?trades=${done.added}&already=${done.already}#saved`, 303);
  });
}

dashboard.post("/wealth/trades/remove", async (c) => {
  if (!(await removeTypedTrade(c.env.DB, Number((await c.req.parseBody()).id)))) return wealthError(c, "/wealth/trades", new FormError("Only trades typed in here can be removed"));
  return c.redirect("/wealth/trades?added=trade_removed#saved", 303);
});

dashboard.post("/quick-add/:kind", async (c) => {
  const kind = c.req.param("kind");
  const handler = QUICK_ADD[kind];
  if (!handler) return c.notFound();
  const input = formToInput(await c.req.parseBody({ all: true }));
  try {
    await handler.add(c.env.DB, input as never);
  } catch (error) {
    // Validation messages only (field paths and rules); never the submitted values.
    const message = formError(error);
    return c.redirect(`${handler.back}?error=${encodeURIComponent(message)}${handler.at}`, 303);
  }
  return c.redirect(`${handler.back}?added=${kind}${handler.at}`, 303);
});
