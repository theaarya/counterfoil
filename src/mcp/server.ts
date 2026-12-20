import { createMcpHandler } from "agents/mcp/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { addCash, addClaim, addDeposit, addGoldItem, addIou, cashInput, claimInput, depositInput, goldItemInput, iouInput } from "../db/assets";
import {
  assetsView,
  dataHealth,
  holdingsOn,
  latestValuationDate,
  listPeople,
  listTransactions,
  narrationRail,
  netWorthHistory,
  netWorthSnapshot,
  returnsOn,
} from "../db/queries";
import { fundScorecard, holdingSignals, holdingsNews, marketOverview } from "../db/markets";
import { taxPosition } from "../db/tax";
import { istDate } from "../lib/dates";
import { majorToMinor } from "../lib/money";
import { calendarDate } from "../lib/inputs";

// Our MCP server: read tools for reviews plus quick-add tools that write to our own D1 only.
// Nothing here can move money or write to a bank or broker.
// Privacy: answers go into an LLM prompt, so raw narrations and account numbers never leave;
// transactions carry the rail (UPI, NEFT, …) and category instead. Money is in rupees.

export const MCP_SERVER_INFO = { name: "family-finance", version: "0.1.0" } as const;

const rupees = (minor: number | null | undefined) => (minor == null ? null : Math.round(minor) / 100);
const isoDate = calendarDate;
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;
const QUICK_ADD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

function json(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

async function requireValuationDate(db: D1Database, asOf?: string): Promise<string> {
  const date = asOf ?? (await latestValuationDate(db));
  if (!date) throw new Error("No valuation yet: run the daily collector first");
  return date;
}

export function createFinanceMcpServer(db: D1Database): McpServer {
  const server = new McpServer(MCP_SERVER_INFO);

  server.registerTool(
    "get_net_worth",
    {
      description: "Family net worth on a date (default: latest valuation), split by person, asset class and platform. Rupees. Claims are not counted.",
      inputSchema: z.object({ as_of: isoDate.optional() }),
      annotations: READ_ONLY,
    },
    async ({ as_of }) => {
      const s = await netWorthSnapshot(db, await requireValuationDate(db, as_of));
      const rows = (list: typeof s.byPerson) => list.map((r) => ({ key: r.key, label: r.label, value: rupees(r.valueInrPaise) }));
      return json({ as_of: s.asOf, total: rupees(s.totalInrPaise), by_person: rows(s.byPerson), by_asset_class: rows(s.byAssetClass), by_platform: rows(s.byPlatform) });
    },
  );

  server.registerTool(
    "get_net_worth_history",
    { description: "Daily family net worth totals, oldest first. Rupees.", inputSchema: z.object({ days: z.number().int().min(1).max(3650).default(180) }), annotations: READ_ONLY },
    async ({ days }) => json((await netWorthHistory(db, days)).map((r) => ({ as_of: r.asOf, total: rupees(r.valueInrPaise) }))),
  );

  server.registerTool(
    "list_holdings",
    {
      description: "Investment holdings on the latest valuation date with quantity, price, price date, value and cost (rupees). Filter by person id, asset class or platform.",
      inputSchema: z.object({
        person: z.string().optional().describe("person id from list_people"),
        asset_class: z.enum(["equity", "debt", "hybrid", "gold", "crypto", "other"]).optional(),
        platform: z.string().optional(),
      }),
      annotations: READ_ONLY,
    },
    async ({ person, asset_class, platform }) => {
      const asOf = await requireValuationDate(db);
      const rows = await holdingsOn(db, asOf, { personId: person, assetClass: asset_class, platform });
      return json({
        as_of: asOf,
        holdings: rows.map((h) => ({
          instrument: h.name ?? h.symbol, symbol: h.symbol, kind: h.kind, asset_class: h.assetClass, category: h.sebiCategory, platform: h.platform,
          account: h.accountLabel, quantity: h.quantity, price: h.price, price_date: h.priceDate, currency: h.currency,
          value: rupees(h.valueInrPaise), cost: rupees(h.costInrPaise), gain: rupees(h.valueInrPaise - h.costInrPaise),
        })),
      });
    },
  );

  server.registerTool(
    "list_transactions",
    {
      description:
        "Bank transactions, newest first, own-account transfers excluded unless asked. Each row has date, account, amount (rupees; negative = debit), category, payment rail and flow: earned, spent, invested, returned (refund, redemption, or a loan borrowed, lent or paid back) or transfer (own accounts). Raw narrations are withheld for privacy.",
      inputSchema: z.object({
        from: isoDate.optional(),
        to: isoDate.optional(),
        person: z.string().optional(),
        account: z.string().optional().describe("account id"),
        category: z.string().optional(),
        direction: z.enum(["debit", "credit"]).optional(),
        min_amount: z.number().nonnegative().optional(),
        max_amount: z.number().nonnegative().optional(),
        include_transfers: z.boolean().default(false),
        limit: z.number().int().min(1).max(500).default(100),
      }),
      annotations: READ_ONLY,
    },
    async (f) => {
      const rows = await listTransactions(db, {
        from: f.from, to: f.to, personId: f.person, accountId: f.account, category: f.category, direction: f.direction,
        minAmountInrPaise: f.min_amount === undefined ? undefined : majorToMinor(f.min_amount),
        maxAmountInrPaise: f.max_amount === undefined ? undefined : majorToMinor(f.max_amount),
        includeTransfers: f.include_transfers, limit: f.limit,
      });
      return json(
        rows.map((t) => ({
          date: t.txnDate, account: t.accountLabel, platform: t.platform, amount: rupees(t.amountMinor), currency: t.currency,
          category: t.category ?? "uncategorised", rail: narrationRail(t.narration), flow: t.flow,
        })),
      );
    },
  );

  server.registerTool(
    "get_returns",
    {
      description: "XIRR (annualised; under a year of history it overstates) with invested and current value, by family, person, asset class, platform, account or instrument. Rupees.",
      inputSchema: z.object({ scope: z.enum(["family", "person", "asset_class", "platform", "account", "instrument"]).optional() }),
      annotations: READ_ONLY,
    },
    async ({ scope }) => {
      const asOf = await requireValuationDate(db);
      return json({
        as_of: asOf,
        returns: (await returnsOn(db, asOf, scope)).map((r) => ({
          scope: r.scope, key: r.key, label: r.label, invested: rupees(r.investedInrPaise), value: rupees(r.valueInrPaise),
          xirr_pct: r.xirr === null ? null : Math.round(r.xirr * 10_000) / 100, since: r.firstFlowDate,
        })),
      });
    },
  );

  server.registerTool(
    "get_assets",
    { description: "Cash, gold items, claims, fixed holdings, FDs/RDs, loans/IOUs and insurance policies as entered. Rupees (or the item's currency).", inputSchema: z.object({}), annotations: READ_ONLY },
    async () => {
      const a = await assetsView(db);
      return json({
        manual: a.manual.map((m) => ({ id: m.id, person: m.personId, kind: m.kind, label: m.label, currency: m.currency, amount: rupees(m.amountMinor), weight_g: m.weightG, purity: m.purity, quantity: m.quantity, acquired_on: m.acquiredOn })),
        deposits: a.deposits.map((d) => ({ id: d.id, person: d.personId, kind: d.kind, institution: d.institution, principal: rupees(d.principalMinor), monthly: rupees(d.installmentMinor), rate_pct: d.ratePct, compounding: d.compounding, start: d.startDate, maturity: d.maturityDate, status: d.status })),
        loans: a.ious.map((l) => ({ id: l.id, person: l.personId, counterparty: l.counterparty, direction: l.direction, principal: rupees(l.principalMinor), outstanding: rupees(l.outstandingMinor), currency: l.currency, start: l.startDate, due: l.dueDate, status: l.status })),
        policies: a.policies.map((p) => ({ id: p.id, insurer: p.insurer, kind: p.kind, plan: p.planName, cover: rupees(p.coverMinor), premium: rupees(p.premiumMinor), frequency: p.premiumFrequency, renewal: p.renewalDate, insured: p.insured })),
      });
    },
  );

  server.registerTool(
    "get_data_health",
    { description: "Freshness of each data source, recent imports, statement accounts' last dates, stale prices and open review items.", inputSchema: z.object({}), annotations: READ_ONLY },
    async () => {
      const h = await dataHealth(db);
      return json({
        latest_valuation: h.latestValuation,
        sources: h.sources,
        statement_accounts: h.statementAccounts,
        stale_prices: h.stalePrices,
        open_review_items: h.openReviewItems.map((r) => ({ id: r.id, kind: r.kind, detail: r.detail, created_at: r.createdAt })),
        recent_imports: h.imports.map((i) => ({ kind: i.kind, account: i.accountId, from: i.periodFrom, to: i.periodTo, parsed: i.parsed, new: i.inserted, duplicates: i.duplicates, warnings: i.warnings })),
      });
    },
  );

  server.registerTool(
    "list_people",
    { description: "Family members' ids and labels, for the person arguments of other tools.", inputSchema: z.object({}), annotations: READ_ONLY },
    async () => json(await listPeople(db)),
  );

  server.registerTool(
    "get_market_signals",
    {
      description:
        "Market picture from the nightly run: Indian and US indices and each holding with 200-day EMA distance and zone, 50/200-day averages, RSI 14, 52-week range and returns; India VIX, breadth, Market Mood Index, foreign investors' (FPI) net equity flows in ₹ crore, index P/E percentiles, index-futures positioning; zone changes in the last N days; recent headlines per holding and for the market. Describes the market; no forecasts.",
      inputSchema: z.object({ event_days: z.number().int().min(1).max(365).default(30) }),
      annotations: READ_ONLY,
    },
    async ({ event_days }) => {
      const [overview, holdings, news] = await Promise.all([marketOverview(db, istDate(new Date()), event_days), holdingSignals(db), holdingsNews(db, 40)]);
      const readings = Object.fromEntries(Object.entries(overview.readings).map(([k, r]) => [k, { value: r.value, as_of: r.asOf }]));
      return json({ indices: overview.indices, holdings: [...holdings.values()], readings, fpi_equity_5d_cr: overview.fpi5d, fpi_equity_20d_cr: overview.fpi20d, mf_equity_5d_cr: overview.mf5d, mf_equity_20d_cr: overview.mf20d, zone_changes: overview.events, holding_news: news, market_news: overview.news });
    },
  );

  server.registerTool(
    "get_fund_scorecard",
    {
      description:
        "Each held mutual fund against its index: 1/3/5-year returns (yearly), rolling 3-year median and share of windows it beat the index, 3-year volatility, Sharpe, Sortino, beta, up and down capture, worst fall, expense ratio and plan. Ratios as fractions (0.12 = 12%).",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () => json(await fundScorecard(db)),
  );

  server.registerTool(
    "get_tax_position",
    {
      description:
        "Tax year 2026-27 (Income-tax Act 2025) arithmetic per person, in rupees: regime, income basis, estimated income and tax, tax-free room left for slab income and for short- and long-term equity gains (and the rate after it), gains booked since 1 April, harvestable long-term gains and lots. Arithmetic on the family's data, not tax advice.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async () => {
      const t = await taxPosition(db, istDate(new Date()), "roles");
      return json({ ...t, people: t.people.map(({ lots, ...p }) => ({ ...p, lots: lots.map((l) => ({ ...l, gain: Math.round(l.gain) })) })) });
    },
  );

  // Quick-add: amounts in rupees (or the given currency); one row in our D1 per call.
  server.registerTool(
    "add_cash",
    { description: "Record cash on hand for a person.", inputSchema: cashInput, annotations: QUICK_ADD },
    async (input) => json({ added: "cash", id: await addCash(db, input) }),
  );
  server.registerTool(
    "add_gold_item",
    { description: "Record a physical gold item: weight in grams, purity as karat (22) or fineness (0.916), optional bill split.", inputSchema: goldItemInput, annotations: QUICK_ADD },
    async (input) => json({ added: "gold_item", id: await addGoldItem(db, input) }),
  );
  server.registerTool(
    "add_deposit",
    { description: "Record an FD (principal) or RD (monthlyInstallment) with rate, compounding and dates. Only the last 4 digits of any account number are kept.", inputSchema: depositInput, annotations: QUICK_ADD },
    async (input) => json({ added: "deposit", id: await addDeposit(db, input) }),
  );
  server.registerTool(
    "add_loan",
    { description: "Record a loan or IOU: money lent to or borrowed from someone outside the family.", inputSchema: iouInput, annotations: QUICK_ADD },
    async (input) => json({ added: "loan", id: await addIou(db, input) }),
  );
  server.registerTool(
    "add_claim",
    { description: "Record a claim, e.g. an exchange bankruptcy distribution still to be received. Not counted in net worth.", inputSchema: claimInput, annotations: QUICK_ADD },
    async (input) => json({ added: "claim", id: await addClaim(db, input) }),
  );

  return server;
}

/** One request to /mcp, answered by a server of its own. */
export const serveMcp = (request: Request, db: D1Database) => createMcpHandler(() => createFinanceMcpServer(db), { route: "/mcp" }).fetch(request);
