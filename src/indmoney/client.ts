import { z } from "zod";
import type { McpToolCaller, McpToolResult } from "../sources/mcp";

// Read-only wrapper over the INDmoney MCP server (US stocks and the USD wallet behind them).
// Shapes checked against live responses, values left out:
// every payload is `{ "result": "<JSON string>" }`, so it is parsed twice ⚠ whether it arrives as
// structuredContent or a text block wasn't visible, so both are read. Amounts without a `_usd` suffix
// are INR. There is no transactions tool, so holdings are snapshots (no XIRR from this source).

// INDmoney also exposes a write tool (save_analysis). Only these may be called.
export const INDMONEY_READ_TOOLS = [
  "networth_snapshot",
  "networth_holdings",
  // Market data (scope market:read), shapes checked against live responses.
  "lookup_ind_keys",
  "get_mf_funds_details",
  "get_indian_stocks_details",
  "get_us_stocks_details",
] as const;
type IndmoneyReadTool = (typeof INDMONEY_READ_TOOLS)[number];

export const US_STOCK = "US_STOCK";
export const US_STOCK_WALLET = "US_STOCK_WALLET";

export const indUsStockHolding = z.looseObject({
  investment_code: z.string().min(1), // ticker; non-US listings read EXCH~SYMBOL
  investment: z.string().nullish(),
  asset_type: z.string(),
  total_units: z.number(),
  unit_price: z.number(), // INR
  invested_amount: z.number(), // INR
  market_value: z.number(), // INR
});
export type IndUsStockHolding = z.infer<typeof indUsStockHolding>;

const holdingsPayload = z.looseObject({
  holdings: z.array(z.unknown()),
  source_status: z.looseObject({ holdings: z.string() }).optional(),
});

const snapshotPayload = z.looseObject({
  investments: z.array(z.looseObject({ asset_type: z.string(), invested_value: z.number(), current_value: z.number() })),
});

/** At most this many names or ids per market-data call (INDmoney's own limit). */
export const INDMONEY_BATCH = 10;

const lookupPayload = z.array(z.looseObject({ ind_key: z.string().nullable(), name: z.string() }));

// Percent figures as INDmoney sends them; ranks read "1/18", or "--" when the fund isn't ranked.
const periods = z.looseObject({ "1Y": z.number().nullish(), "3Y": z.number().nullish(), "5Y": z.number().nullish() });
const fundDetailsPayload = z.looseObject({
  data: z.array(
    z.looseObject({
      fund_id: z.number(),
      data: z.looseObject({
        fund_detail: z.looseObject({ name: z.string(), category: z.string().nullish(), expense_ratio: z.number().nullish(), benchmark_name: z.string().nullish() }),
        fund_performance: z
          .looseObject({ benchmark_returns: periods.nullish(), category_returns: periods.nullish(), category_rank: z.looseObject({ "3Y": z.string().nullish() }).nullish() })
          .nullish(),
      }),
    }),
  ),
});
export type IndFundDetails = z.infer<typeof fundDetailsPayload>["data"][number];

const analystForecast = z
  .looseObject({
    consensus: z
      .looseObject({
        num_analysts: z.number().nullish(),
        consensus: z.string().nullish(), // US: "StrongBuy"
        sentiment: z.string().nullish(), // India: "BUY"
        buy_per: z.number().nullish(),
        hold_per: z.number().nullish(),
        sell_per: z.number().nullish(),
      })
      .nullish(),
    target_price: z.looseObject({ upside_per: z.number().nullish() }).nullish(),
  })
  .nullish();
const stockDetailsPayload = z.record(z.string(), z.looseObject({ entity_class: z.string().nullish(), analyst_forecast: analystForecast }));
export type IndAnalystForecast = z.infer<typeof analystForecast>;

function payloadOf(tool: IndmoneyReadTool, result: McpToolResult): unknown {
  if (result.isError) throw new Error(`INDmoney ${tool} returned an error`);
  let outer = result.structuredContent;
  if (outer === undefined) {
    const text = result.content?.find((c) => c.type === "text")?.text;
    if (text === undefined) throw new Error(`INDmoney ${tool}: empty tool result`);
    outer = JSON.parse(text);
  }
  const inner = z.looseObject({ result: z.unknown() }).safeParse(outer);
  if (!inner.success) return outer;
  return typeof inner.data.result === "string" ? JSON.parse(inner.data.result) : inner.data.result;
}

export class IndmoneyClient {
  constructor(private readonly mcp: McpToolCaller) {}

  private async call(name: IndmoneyReadTool, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!(INDMONEY_READ_TOOLS as readonly string[]).includes(name)) throw new Error(`INDmoney tool not allowed: ${name}`);
    return payloadOf(name, await this.mcp.callTool({ name, arguments: args }));
  }

  /** Throws unless INDmoney says the list is complete, so a failed fetch never reads as "sold everything". */
  async usStockHoldings(): Promise<IndUsStockHolding[]> {
    const payload = holdingsPayload.parse(await this.call("networth_holdings", { asset_type: US_STOCK }));
    const status = payload.source_status?.holdings;
    if (status !== undefined && status !== "success") throw new Error(`INDmoney holdings status: ${status}`);
    return payload.holdings.map((row) => indUsStockHolding.parse(row)).filter((h) => h.asset_type === US_STOCK);
  }

  /** Candidate ids for names (up to INDMONEY_BATCH), all in one flat list; a name INDmoney rejects comes back with a null id. */
  async lookup(names: string[], filterType: "MF" | "IN_STOCKS"): Promise<{ indKey: string; name: string }[]> {
    const rows = lookupPayload.parse(await this.call("lookup_ind_keys", { names, filter_type: filterType }));
    return rows.flatMap((r) => (r.ind_key ? [{ indKey: r.ind_key, name: r.name }] : []));
  }

  /** Fund facts and performance against category and benchmark (up to INDMONEY_BATCH ids). */
  async fundDetails(fundIds: string[]): Promise<IndFundDetails[]> {
    return fundDetailsPayload.parse(await this.call("get_mf_funds_details", { fund_ids: fundIds.join(","), includes: ["fund_performance"] })).data;
  }

  /** Analyst consensus per Indian stock key, or per US ticker (up to INDMONEY_BATCH). */
  async analystViews(market: "IN" | "US", keys: string[]): Promise<Map<string, IndAnalystForecast>> {
    const payload =
      market === "IN"
        ? await this.call("get_indian_stocks_details", { ind_keys: keys, segments: ["analyst"] })
        : await this.call("get_us_stocks_details", { symbols: keys, segments: ["analyst"] });
    const rows = stockDetailsPayload.parse(payload);
    return new Map(Object.entries(rows).map(([key, row]) => [key, row.analyst_forecast]));
  }

  /** The USD cash wallet's value in INR (0 when there is none). */
  async walletInr(): Promise<number> {
    const { investments } = snapshotPayload.parse(await this.call("networth_snapshot"));
    return investments.filter((i) => i.asset_type === US_STOCK_WALLET).reduce((sum, i) => sum + i.current_value, 0);
  }
}
