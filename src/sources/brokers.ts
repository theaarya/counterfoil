import { gridOf, type HoldingsRead, merged, parseHoldingsGrid } from "../importers/holdings";
import { FileError } from "../importers/table";
import type { BrokerId, SourceClient, ToolOffered } from "./connection";
import type { McpToolResult } from "./mcp";

// What each broker holds, through its own MCP server. Several of these servers can also place orders, so nothing is ever
// called but the tools named here, or, where a broker doesn't publish their names, one that says holdings, needs no
// input and isn't marked as changing anything. Answers are rows of holdings, read by their field names.

type Call = { name: string; arguments?: Record<string, unknown>; paged?: true };

/** Tools as the broker documents them. The others are found by findCalls. */
const DOCUMENTED: Partial<Record<BrokerId, Call[]>> = {
  // github.com/zerodha/kite-mcp-server, mcp/portfolio_tool.go and mutual_funds_tool.go
  zerodha: [{ name: "portfolio", arguments: { mode: "holdings", type: "full" }, paged: true }, { name: "mutual_funds", arguments: { mode: "holdings" } }],
  // fyers.in/mcp
  fyers: [{ name: "get_holdings" }, { name: "get_mutual_fund_holdings" }],
};
const PAGE = 500;
const MOST_PAGES = 4;

const CHANGES_THINGS = /order|place|buy|sell|trade|cancel|modify|exit|convert|pledge|withdraw|transfer|login|create|update|delete/i;
export const findCalls = (tools: ToolOffered[]): Call[] =>
  tools.filter((t) => /holdings?/i.test(t.name) && !CHANGES_THINGS.test(t.name) && t.needs.length === 0 && t.readOnly !== false).slice(0, 4).map((t) => ({ name: t.name }));

function answerOf(result: McpToolResult): unknown {
  // The broker's own words may name the person or the account, so they are not repeated.
  if (result.isError) throw new Error("the broker refused the request");
  const text = result.content?.find((c) => c.type === "text")?.text;
  const first = result.structuredContent ?? text;
  let value = first;
  // Some wrap JSON text inside JSON.
  for (let i = 0; i < 3 && typeof value === "string"; i++) {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error("the answer wasn't in a form that can be read");
    }
  }
  return value;
}

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);

/** Every list of records in an answer, wherever each is wrapped (shares and funds can come apart); null when there is no list at all. */
export function listsIn(value: unknown, depth = 0): Row[][] | null {
  if (typeof value === "string" && /^\s*[[{]/.test(value) && depth < 5) {
    try {
      return listsIn(JSON.parse(value), depth + 1);
    } catch {
      return null;
    }
  }
  if (Array.isArray(value)) return value.every(isRow) ? (value.length > 0 ? [value] : []) : null;
  if (!isRow(value) || depth > 5) return null;
  const inner = Object.values(value).flatMap((v) => {
    const lists = listsIn(v, depth + 1);
    return lists ? [lists] : [];
  });
  return inner.length > 0 ? inner.flat() : null;
}

async function listsOf(mcp: SourceClient, call: Call): Promise<Row[][]> {
  const all: Row[][] = [];
  for (let page = 0; page < MOST_PAGES; page++) {
    const lists = listsIn(answerOf(await mcp.callTool({ name: call.name, arguments: { ...call.arguments, ...(call.paged && { from: page * PAGE, limit: PAGE }) } })));
    if (lists === null) throw new Error(`${call.name} gave no list of holdings`);
    all.push(...lists);
    if (!call.paged || lists.every((rows) => rows.length < PAGE)) return all;
  }
  throw new Error(`${call.name} lists more than can be read at once`);
}

/** Everything held there. Throws rather than give part of it: what is missing from a full list counts as sold. */
export async function readBroker(source: BrokerId, mcp: SourceClient): Promise<HoldingsRead> {
  const calls = DOCUMENTED[source] ?? findCalls(await mcp.tools());
  if (calls.length === 0) throw new Error("it offers no way to read holdings alone");
  const reads: HoldingsRead[] = [];
  for (const call of calls)
    for (const rows of await listsOf(mcp, call)) {
      try {
        reads.push(parseHoldingsGrid(gridOf(rows), "INR"));
      } catch (error) {
        // Field names only, never what is in them: enough to teach it a new one.
        if (error instanceof FileError) throw new Error(`${call.name} answered with fields that aren't known: ${Object.keys(rows[0] as Row).slice(0, 12).join(", ")}`);
        throw error;
      }
    }
  return { holdings: merged(reads.flatMap((r) => r.holdings)), leftOut: reads.reduce((n, r) => n + r.leftOut, 0) };
}
