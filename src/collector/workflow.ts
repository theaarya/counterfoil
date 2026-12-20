import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { dailyLinkRange, linkOwnTransfers } from "../db/ingest";
import type { Fetcher } from "../prices/sources";
import { pullIndmoney, pullIndmoneyMarket } from "../sources/pull";
import {
  fetchFxHistory,
  fetchPriceHistory,
  fillHistoryDays,
  firstTradeDate,
  HISTORY_DAYS_PER_STEP,
  historyStart,
  listHistoryPriceTargets,
  historyDays,
  PAST_PRICES_SOURCE,
} from "../valuation/backfill";
import { recordDividends } from "../valuation/events";
import { rebuildLots, valuePortfolio } from "../valuation/run";
import { storePeriodReturns } from "../db/periods";
import { sortNews } from "../ai/decide";
import { refreshDecisions } from "../db/decisions";
import { sendAlerts, sendStopped } from "../db/alerts";
import { nightNeeds } from "../db/needs";
import { buildSheets, compareSubjects, neuronsLeft, nightFailed, nightWithin, saveNight, type NightNotes } from "../db/ai";
import {
  backfillNseIndex,
  computeFundStats,
  computeSignals,
  computeUsMood,
  fetchNews,
  lastTradingDay,
  listFundTargets,
  listNewsTargets,
  listSignalSeries,
  NSE_BACKFILL_CHUNKS_PER_RUN,
  NSE_CHUNKS_PER_INDEX,
  planMarkets,
  pruneNews,
  recordMarketReadings,
  SIGNAL_SERIES_PER_STEP,
  syncFundHoldings,
  updateFundSeries,
  updateNseIndices,
  updateYahooSeries,
} from "../markets/collect";
import type { CollectorParams, CollectorPart } from "./params";
import {
  deriveGoldPrice,
  fetchFxRates,
  fetchPrice,
  listPriceTargets,
  recordSourceRuns,
  resolveMfSchemes,
  type StepOutcome,
} from "./steps";

// Daily collector: INDmoney, NAVs, prices, FX → value → holdings_daily → XIRR → net worth
// → net worth for any day not valued yet → source_runs.
// Every fetch is its own step so each stays inside the Free plan's 10 ms CPU.
//
// Workers Free allows 50 outside calls per invocation, and steps that run back to back share one: a
// first full pull can use them up, and every later step is then refused. So one run is a chain
// of instances (indmoney → prices → history → markets → research → ai → alerts); each part starts the next and hands on
// its outcomes, and the last part records them. D1 allows 50 queries per invocation too, so the markets part only
// fetches and stores, and the research part computes from what is stored. ⚠ That a new instance gets a fresh budget is inferred; the docs don't say.

// A source step that still fails after one retry (say, over the CPU limit) is recorded and the run goes on,
// so one source can't stop the valuation.
const SOURCE_STEP: WorkflowStepConfig = { retries: { limit: 1, delay: "30 seconds", backoff: "constant" }, timeout: "5 minutes" };
/** Past-price fetches per run: each takes a query or two of the 50 the history part may make; any left over run the next night. */
const HISTORY_FETCHES_PER_RUN = 18;

async function sourceStep(step: WorkflowStep, name: string, source: string, run: () => Promise<StepOutcome[]>): Promise<StepOutcome[]> {
  try {
    return await step.do(name, SOURCE_STEP, run);
  } catch (error) {
    return [{ source, ok: false, rows: 0, detail: `step failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}` }];
  }
}

/** sourceStep for a step that returns one outcome. */
const NEWS_QUERY_PAUSE = "1 second";
const NEWS_RETRY_PAUSE = "20 seconds";

async function sourceStep1(step: WorkflowStep, name: string, source: string, run: () => Promise<StepOutcome>): Promise<StepOutcome> {
  return (await sourceStep(step, name, source, async () => [await run()]))[0] as StepOutcome;
}

export class CollectorWorkflow extends WorkflowEntrypoint<Env, CollectorParams> {
  override async run(event: WorkflowEvent<CollectorParams>, step: WorkflowStep): Promise<void> {
    try {
      await this.collect(event, step);
    } catch (error) {
      // A step out of retries ends the night here: say so, then let the run show as failed.
      await step.do("tell the phone", { retries: { limit: 0, delay: 0 } }, () => sendStopped(this.env.DB, this.env, (input, init) => fetch(input, init), event.payload.asOf)).catch(() => undefined);
      throw error;
    }
  }

  private async collect(event: WorkflowEvent<CollectorParams>, step: WorkflowStep): Promise<void> {
    const { asOf, part = "indmoney" } = event.payload;
    const db = this.env.DB;
    const fetcher: Fetcher = (input, init) => fetch(input, init);
    const startedAt = event.payload.startedAt ?? (await step.do("start", async () => new Date().toISOString()));
    const outcomes: StepOutcome[] = [...(event.payload.outcomes ?? [])];
    const next = (nextPart: CollectorPart) =>
      event.payload.single
        ? step.do("record source runs", () => recordSourceRuns(db, asOf, startedAt, outcomes))
        : step.do(`start ${nextPart}`, async () => (await this.env.COLLECTOR.create({ params: { asOf, part: nextPart, startedAt, outcomes } })).id);

    if (part === "indmoney") {
      outcomes.push(...(await sourceStep(step, "indmoney sync", "indmoney", () => pullIndmoney(db, asOf))));
      outcomes.push(...(await sourceStep(step, "indmoney market data", "indmoney_market", () => pullIndmoneyMarket(db, asOf))));
      await step.do("rebuild lots", () => rebuildLots(db));
      outcomes.push(await sourceStep1(step, "dividends", "dividends", async () => ({ source: "dividends", ok: true, ...(await recordDividends(db)) })));
      await next("prices");
      return;
    }

    if (part === "history") {
      // Days never valued (before the collector started, or a missed night), from stored data and past prices.
      const start = await step.do("history start", () => historyStart(db));
      if (start) {
        // Everything ever held needs prices and rates back to its first trade: returns over any dates are worked out from them.
        const since = await step.do("first trade", async () => [(await firstTradeDate(db)) ?? start, start].sort()[0] as string);
        outcomes.push(...(await sourceStep(step, "fx history", PAST_PRICES_SOURCE, async () => [await fetchFxHistory(db, fetcher, since, asOf)])));
        const targets = await step.do("history price targets", () => listHistoryPriceTargets(db, since, asOf));
        for (const target of targets.slice(0, HISTORY_FETCHES_PER_RUN)) {
          outcomes.push(...(await sourceStep(step, `history price instrument ${target.instrumentId}`, PAST_PRICES_SOURCE, async () => [await fetchPriceHistory(db, fetcher, target, asOf)])));
        }
        const missing = await step.do("history days", () => historyDays(db, start));
        for (let i = 0; i < missing.length; i += HISTORY_DAYS_PER_STEP) {
          const days = missing.slice(i, i + HISTORY_DAYS_PER_STEP);
          outcomes.push(
            ...(await sourceStep(step, `history from ${days[0]}`, "history", async () => {
              const filled = await fillHistoryDays(db, days);
              return [{ source: "history", ok: true, rows: filled.days, ...(filled.unpriced > 0 && { detail: `up to ${filled.unpriced} holdings a day without any price` }) }];
            })),
          );
        }
      }
      await next("markets");
      return;
    }

    if (part === "markets") {
      // Index, holding and fund series, then market-wide readings (Markets page, signals, fund scorecard).
      const plan = await step.do("markets plan", () => planMarkets(db));
      outcomes.push(await sourceStep1(step, "nse indices", "nse", () => updateNseIndices(db, fetcher)));
      let chunks = 0;
      for (const name of plan.nseBackfill) {
        let endDate: string | null = "today";
        for (let c = 0; c < NSE_CHUNKS_PER_INDEX && endDate && chunks < NSE_BACKFILL_CHUNKS_PER_RUN; c++, chunks++) {
          const from: string = endDate;
          try {
            const got = await step.do(`nse history ${name} to ${from}`, SOURCE_STEP, () => backfillNseIndex(db, fetcher, name, from));
            outcomes.push({ source: got.source, ok: got.ok, rows: got.rows, ...(got.detail && { detail: got.detail }) });
            endDate = got.nextEndDate;
          } catch (error) {
            outcomes.push({ source: "nse", ok: false, rows: 0, detail: `${name}: step failed: ${error instanceof Error ? error.message.slice(0, 160) : "unknown"}` });
            endDate = null;
          }
        }
      }
      for (const target of plan.yahoo) outcomes.push(await sourceStep1(step, `series ${target.series}`, "yahoo", () => updateYahooSeries(db, fetcher, target)));
      const tradingDay = await step.do("last trading day", () => lastTradingDay(db));
      outcomes.push(...(await sourceStep(step, "market readings", "nse", () => recordMarketReadings(db, fetcher, tradingDay, asOf))));
      // Last: when mfapi is down each is tried twice, and that must not use up the calls the readings need.
      for (const target of plan.funds) outcomes.push(await sourceStep1(step, `series ${target.series}`, "mfapi", () => updateFundSeries(db, fetcher, target, asOf)));
      await next("research");
      return;
    }

    if (part === "research") {
      // Indicators and zone changes, the fund scorecard and news, from what the markets part stored.
      const series = await step.do("signal series", () => listSignalSeries(db));
      for (let i = 0; i < series.length; i += SIGNAL_SERIES_PER_STEP) {
        const group = series.slice(i, i + SIGNAL_SERIES_PER_STEP);
        outcomes.push(await sourceStep1(step, `signals ${group[0]}`, "signals", () => computeSignals(db, group)));
      }
      outcomes.push(await sourceStep1(step, "us mood", "us_mood", () => computeUsMood(db)));
      outcomes.push(await sourceStep1(step, "period returns", "period_returns", async () => ({ source: "period_returns", ok: true, ...(await storePeriodReturns(db, asOf)) })));
      const funds = await step.do("fund targets", () => listFundTargets(db));
      for (const fund of funds) outcomes.push(await sourceStep1(step, `fund stats ${fund.instrumentId}`, "fund_stats", () => computeFundStats(db, fund, asOf)));
      const news = await step.do("news targets", () => listNewsTargets(db));
      // News sites throttle bursts from Workers (503s in testing): pause between queries, retry once.
      for (const target of news) {
        let outcome = await sourceStep1(step, `news ${target.subject}`, "news", () => fetchNews(db, fetcher, target));
        if (target.query !== null && !outcome.ok) {
          await step.sleep(`news ${target.subject} backoff`, NEWS_RETRY_PAUSE);
          outcome = await sourceStep1(step, `news ${target.subject} retry`, "news", () => fetchNews(db, fetcher, target));
        }
        outcomes.push(outcome);
        if (target.query !== null) await step.sleep(`news ${target.subject} pause`, NEWS_QUERY_PAUSE);
      }
      await step.do("prune news", () => pruneNews(db));
      outcomes.push(await sourceStep1(step, "sort news", "news_sort", () => sortNews(db, fetcher, this.env.GEMINI_API_KEY)));
      outcomes.push(await sourceStep1(step, "decisions", "decisions", () => refreshDecisions(db, fetcher, asOf)));
      outcomes.push(await sourceStep1(step, "fund holdings", "fund_holdings", () => syncFundHoldings(db, fetcher)));
      await next("ai");
      return;
    }

    if (part === "ai") {
      // Notes from an open model on Workers AI, within counterfoil's share of the free daily allowance: the sheets in one
      // read, one step per subject (each a model call, an outside call), then every note saved in one batch. A subject
      // the model can't write about still keeps its facts, so the next night has something to compare with.
      const ai = this.env.AI;
      if (ai) {
        const sheets = await step.do("ai sheets", () => buildSheets(db, asOf));
        const all = [sheets.portfolio, sheets.market, ...sheets.holdings];
        const compare = compareSubjects(all);
        const night: NightNotes[] = [];
        let left = await step.do("ai allowance", () => neuronsLeft(db));
        for (const sheet of all) {
          const before = left;
          const { took, ...notes } = await step
            .do(`ai ${sheet.subject}`, SOURCE_STEP, () => nightWithin(ai, sheet, asOf, compare.has(sheet.subject), before))
            .catch((error: unknown) => nightFailed(sheet, asOf, compare.has(sheet.subject), error));
          left -= took;
          night.push(notes);
        }
        outcomes.push(await sourceStep1(step, "ai save", "ai", () => saveNight(db, night)));
      }
      await next("alerts");
      return;
    }

    if (part === "alerts") {
      // Phone notifications from everything the run stored, then the run's one source_runs row per source.
      // Home's own list is worked out first, in its own step; without it the other messages still go.
      const needs = await step.do("needs", SOURCE_STEP, () => nightNeeds(db, asOf)).catch((error: unknown) => {
        console.error("nightly needs failed", error instanceof Error ? error.message.slice(0, 200) : "unknown");
        return null;
      });
      outcomes.push(await sourceStep1(step, "alerts", "alerts", () => sendAlerts(db, this.env, fetcher, asOf, outcomes, needs)));
      await step.do("record source runs", () => recordSourceRuns(db, asOf, startedAt, outcomes));
      return;
    }

    // ⚠ One outside call and one or two queries per price target: past about 30 instruments this part needs splitting too.
    outcomes.push(await step.do("resolve MF schemes", () => resolveMfSchemes(db, fetcher)));
    outcomes.push(await step.do("fx rates", () => fetchFxRates(db, fetcher)));
    const { targets, needsGold } = await step.do("price targets", () => listPriceTargets(db));
    for (const target of targets) {
      outcomes.push(await step.do(`price ${target.source} instrument ${target.instrumentId}`, () => fetchPrice(db, fetcher, target)));
    }
    if (needsGold) outcomes.push(await step.do("gold rate", () => deriveGoldPrice(db, fetcher)));

    // A split the prices brought today is in the lots before they are valued, or the day reads as a fall.
    await step.do("rebuild lots", () => rebuildLots(db));
    await step.do("link own transfers", async () => linkOwnTransfers(db, await dailyLinkRange(db, asOf)));
    const summary = await step.do("value portfolio", () => valuePortfolio(db, asOf));
    outcomes.push({
      source: "valuation",
      ok: summary.unvalued === 0,
      rows: summary.positions,
      ...(summary.unvalued + summary.lastTradePriced > 0 && {
        detail: `${summary.lastTradePriced} at last trade price, ${summary.unvalued} unvalued`,
      }),
    });
    await next("history");
  }
}
