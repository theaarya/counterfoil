import { describe, expect, it } from "vitest";
import { addDays, addMonths } from "../src/lib/dates";
import { app } from "../src/app";
import { rateRows } from "../src/analysis/fixedincome";
import { fundOverlap, latestReadings, marketOverview } from "../src/db/markets";
import type { Fetcher } from "../src/prices/sources";
import type { HoldingRow } from "../src/db/queries";
import { recordMarketReadings, benchmarkFor, computeFundStats, computeSignals, computeUsMood, fetchNews, quarterStart, isListingTitle, newsName, passesGate, planOf, seekingAlphaUrl, syncFundHoldings, updateFundSeries, updateYahooSeries, US_VIX_SERIES, yahooSymbol, type NewsTarget } from "../src/markets/collect";
import { createTestDb } from "./helpers/d1";
import { companyKey, feedDate, lookupInJsonMap, parseFundDataMonth, parseFundPortfolio, parseIndexHistory, parseIndexSnapshot, parseMarketMood, parseMmi, parseNsdlFpi, parseNsiRates, parseParticipantOi, parseRbiRates, parseRss, parseSebiMfDaily, parseValuation } from "../src/markets/sources";

// Shapes captured from each source, trimmed; values are public market data.

describe("NSE MCP payloads", () => {
  it("reads index rows from a snapshot and a history chunk", () => {
    const snap = parseIndexSnapshot({
      date: "2026-12-11",
      indices: [
        { indexName: "Nifty 50", close: 25921.8, pe: 21.11, pb: 3.18, divYield: 1.32, date: "2026-12-11" },
        { indexName: "India VIX", close: 14.85, date: "2026-12-11" },
      ],
    });
    expect(snap).toEqual([
      { name: "Nifty 50", date: "2026-12-11", close: 25921.8, pe: 21.11, pb: 3.18, divYield: 1.32 },
      { name: "India VIX", date: "2026-12-11", close: 14.85, pe: null, pb: null, divYield: null },
    ]);
    const hist = parseIndexHistory({ index: "Nifty 50", data: [{ close: 25299.35, pe: 20.62, date: "2026-11-12" }], next_end_date: "2026-11-11" });
    expect(hist.nextEndDate).toBe("2026-11-11");
    expect(hist.days[0]?.name).toBe("Nifty 50");
  });

  it("reads mood and valuation", () => {
    const mood = parseMarketMood({
      date: "2026-12-11",
      index_breadth: { up: 100, down: 45, up_pct: 68.5 },
      stock_breadth: { up: 1248, down: 1715 },
      india_vix: { level: 14.85, range: { percentile: 58.5 } },
    });
    expect(mood).toEqual({ date: "2026-12-11", vix: 14.85, vixPercentile1y: 58.5, stocksUp: 1248, stocksDown: 1715, indicesUpShare: 0.685 });
    const v = parseValuation({ date: "2026-12-11", window_from: "2024-10-07", pe: { current: 21.11, percentile: 40.1, median: 21.67 }, pb: { current: 3.18, percentile: 25 }, div_yield_pct: { current: 1.32 } });
    expect(v.pe).toBe(21.11);
    expect(v.pePercentile).toBe(40.1);
    expect(v.windowFrom).toBe("2024-10-07");
  });
});

describe("flows and mood", () => {
  it("reads NSDL's daily FPI table: equity sub-total and all debt sub-totals", () => {
    const row = (...cells: string[]) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
    const html = [
      "<table>",
      row("Reporting Date", "Debt/Debt-VRR/Equity/Hybrid", "Investment Route", "Gross Purchases(Rs. Crore)", "Gross Sales (Rs. Crore)", "Net Investment (Rs. Crore)", "Net Investment US($) million"),
      row("11-Dec-2026", "Equity", "Stock Exchange", "21182.31", "15291.61", "5890.70", "635.36", "Rs.92.7148"),
      row("Primary market &amp; others", "1101.23", "4.93", "1096.30", "118.24"),
      row("Sub-total", "22283.54", "15296.54", "6987.00", "753.60"),
      row("Debt-General Limit", "Stock Exchange", "264.77", "20.29", "244.48", "26.37"),
      row("Sub-total", "292.87", "20.29", "272.58", "29.40"),
      row("Debt-VRR", "Stock Exchange", "0.00", "2.97", "(2.97)", "(0.32)"),
      row("Sub-total", "0.00", "2.97", "(2.97)", "(0.32)"),
      row("Mutual Funds", "Equity schemes", "7.24", "1.72", "5.52", "0.60"),
      row("Sub-total", "8.88", "1.88", "7.00", "0.75"),
      "</table>",
    ].join("");
    const f = parseNsdlFpi(html);
    expect(f.date).toBe("2026-12-11");
    expect(f.equityCr).toBe(6987);
    expect(f.debtCr).toBeCloseTo(269.61, 2);
  });

  it("reads participants' index-futures long share", () => {
    const csv = [
      '""Participant wise Open Interest (no. of contracts) in Equity Derivatives as on Dec 11, 2026"",,,',
      "Client Type,Future Index Long,Future Index Short,Future Stock Long",
      "Client,156871,82239,3301787",
      "DII,43710,29663,350578",
      "FII,48515,131265,3483753",
      "Pro,35048,40977,747221",
    ].join("\n");
    const oi = parseParticipantOi(csv);
    expect(oi.fiiIndexFuturesLong).toBeCloseTo(48515 / (48515 + 131265), 6);
    expect(oi.clientIndexFuturesLong).toBeGreaterThan(0.6);
  });

  it("reads the Market Mood Index", () => {
    expect(parseMmi({ success: true, data: { date: "2026-12-11T14:20:00.990Z", currentValue: 61.19, indicator: 61.19 } })).toEqual({ date: "2026-12-11", value: 61.19 });
  });
});

describe("flows and rates", () => {
  it("reads SEBI's daily mutual fund trades, brackets as negatives", () => {
    const html = `<table class="statistics-table"><thead><tr><th>Trading Date</th><th>Debt/Equity</th><th>Gross Purchases(Rs Crore)</th><th>Gross Sales(Rs Crore)</th><th>Net Investment (Rs Crore)</th></tr></thead>
      <tbody><tr><td rowspan="2">07 Dec, 2026</td><td>Equity</td><td>11613.38</td><td>9155.80</td><td>2457.58</td></tr>
      <tr><td>Debt</td><td>26793.10</td><td>31331.31</td><td>(4538.21)</td></tr><tr><td colspan="6">The above report is compiled ...</td></tr></tbody></table>
      <table><tbody><tr><td rowspan="2">April 2008-Mar 2009</td><td>Equity</td><td>1</td><td>2</td><td>3</td></tr></tbody></table>`;
    expect(parseSebiMfDaily(html)).toEqual({ date: "2026-12-07", equityCr: 2457.58, debtCr: -4538.21 });
  });

  it("reads RBI's current rates box, dating it by the G-sec yields", () => {
    const html = `<div><h3>Policy&nbsp; Rates</h3><span>Policy Repo Rate</span><span>: 6.00%</span><span>Bank Rate</span><span>: 6.25%</span>
      <span>Savings Deposit Rate</span><span>: 2.50%</span>
      <span>Term Deposit Rate > 1 Year</span><span>: 6.00% - 6.80%</span>
      <h3>Government Securities Market</h3><span>6.20% GS 2029</span><span>: 6.9468% #</span><span>6.94% GS 2036</span><span>: 7.2519% #</span>
      <span>91 day T-bills</span><span>: 6.1449%*</span><span>182 day T-bills</span><span>: 6.6486%*</span><span>364 day T-bills</span><span>: 6.7478%*</span>
      <span>#</span><span>as on</span><span>December 10, 2026</span></div><script>var x = "Policy Repo Rate : 9.99%";</script>`;
    expect(parseRbiRates(html)).toEqual({
      date: "2026-12-10", repo: 6, savings: 2.5, bankDepositLow: 6, bankDepositHigh: 6.8, tbill91: 6.1449, tbill182: 6.6486, tbill364: 6.7478,
      gsecs: [{ year: 2029, yield: 6.9468 }, { year: 2036, yield: 7.2519 }],
    });
    expect(() => parseRbiRates("<html>maintenance</html>")).toThrow(/not found/);
  });
});

describe("small savings", () => {
  // NSI's table as served (Excel-exported HTML), cut to four schemes; Jan-Mar 2027 not yet set.
  const row = (name: string, v: string) => `<tr><td>${name}</td>${Array(7).fill(`<td>${v}</td>`).join("")}<td></td></tr>`;
  const html = `<h2>Scheme Wise Interest Rate</h2><table><tr><td></td><td colspan="4">2025- 2026</td><td colspan="4">2026- 2027</td></tr>
    <tr><td></td><td>April-June</td><td>July-Sep</td><td>Oct-Dec</td><td>Jan-Mar</td><td>April-June</td><td>July-Sep</td><td>Oct-Dec</td><td>Jan-Mar</td></tr>
    ${row("Savings Account", "4.0")}${row("1 Year Time Deposit", "6.9")}${row("2 Year Time Deposit", "7.0")}${row("3 Year Time Deposit", "7.1")}${row("5 Year Time Deposit", "7.5")}
    ${row("5 Year Recurring Deposit", "6.7")}${row("5 Year Senior Citizens Savings Scheme", "8.2")}${row("5 Year Monthly Income Account", "7.4")}${row("5 Year National Savings Certificate", "7.7")}
    ${row("Public Provident Fund", "7.1")}${row("Sukanya Samriddhi Account Scheme", "8.2")}${row("Kisan Vikas Patra", "7.5 (will mature in 115 months)")}</table>`;

  it("reads the newest filled quarter of NSI's table", () => {
    const got = parseNsiRates(html);
    expect(got.quarterStart).toBe("2026-10-01");
    expect(got.rates).toContainEqual({ metric: "ss_ppf", rate: 7.1 });
    expect(got.rates).toContainEqual({ metric: "ss_kvp", rate: 7.5 });
    expect(got.rates.map((r) => r.metric)).not.toContain("ss_savings");
    expect(got.rates).toHaveLength(11);
    expect(() => parseNsiRates("<p>Service unavailable</p>")).toThrow(/not found/);
  });

  it("dates a January to March column in the later calendar year", () => {
    const jan = html.replaceAll("<td></td></tr>", "<td>7.2</td></tr>");
    expect(parseNsiRates(jan).quarterStart).toBe("2027-01-01");
    expect(parseNsiRates(jan).bondNsc).toEqual({ quarterStart: "2027-01-01", rate: 7.2 });
  });

  it("takes the floating rate bond's NSC rate from the quarter it last reset in, not the newest", () => {
    const nsc = (values: string[]) => html.replace(row("5 Year National Savings Certificate", "7.7"), `<tr><td>5 Year National Savings Certificate</td>${values.map((v) => `<td>${v}</td>`).join("")}</tr>`);
    // Changed on 1 October: the bond keeps July's until 1 January.
    expect(parseNsiRates(nsc(["7.7", "7.7", "7.7", "7.7", "7.6", "7.5", "7.2", ""])).bondNsc).toEqual({ quarterStart: "2026-07-01", rate: 7.5 });
    // Changed on 1 April: January's stands.
    expect(parseNsiRates(nsc(["7.7", "7.7", "7.7", "7.4", "7.1", "", "", ""])).bondNsc).toEqual({ quarterStart: "2026-01-01", rate: 7.4 });
  });

  it("leaves out a scheme whose newest cell is still empty, and asks again until NSC's is there", async () => {
    const db = await createTestDb();
    const filled = html.replaceAll("<td></td></tr>", "<td>7.2</td></tr>");
    const waiting = filled.replace(/(National Savings Certificate<\/td>(?:<td>7\.7<\/td>){7})<td>7\.2<\/td>/, "$1<td></td>");
    const got = parseNsiRates(waiting);
    expect([got.quarterStart, got.rates.some((r) => r.metric === "ss_nsc"), got.rates.length, got.bondNsc]).toEqual(["2027-01-01", false, 10, { quarterStart: "2026-07-01", rate: 7.7 }]);
    const night = (page: string) => recordMarketReadings(db, async (url) => (String(url).includes("nsiindia") ? new Response(page) : new Response("", { status: 503 })), null, "2027-01-01");
    await night(html);
    await night(waiting);
    await night(filled);
    const now = await latestReadings(db);
    expect([now.ss_nsc, now.frsb!.asOf, rateRows(now).find((r) => r.metric === "frsb")!.rate.toFixed(2)]).toEqual([{ value: 7.2, asOf: "2027-01-01" }, "2027-01-01", "7.55"]);
  });

  it("stores the bond at the rate of its last reset, beside the quarter's own rates", async () => {
    const db = await createTestDb();
    const changed = html.replace(row("5 Year National Savings Certificate", "7.7"), `<tr><td>5 Year National Savings Certificate</td>${["7.7", "7.7", "7.7", "7.7", "7.7", "7.5", "7.2", ""].map((v) => `<td>${v}</td>`).join("")}</tr>`);
    const only: Fetcher = async (url) => (String(url).includes("nsiindia") ? new Response(changed) : new Response("", { status: 503 }));
    await recordMarketReadings(db, only, null, "2026-12-12");
    const { results } = await db.prepare("SELECT metric, value, as_of AS asOf FROM market_daily WHERE metric IN ('frsb', 'ss_nsc') ORDER BY metric").all();
    expect(results).toEqual([{ metric: "frsb", value: 7.85, asOf: "2026-07-01" }, { metric: "ss_nsc", value: 7.2, asOf: "2026-10-01" }]);
    expect(rateRows(await latestReadings(db)).find((r) => r.metric === "frsb")!.rate).toBe(7.85);
  });

  it("finds the quarter a day falls in", () => {
    expect(quarterStart("2026-12-12")).toBe("2026-10-01");
    expect(quarterStart("2027-01-01")).toBe("2027-01-01");
    expect(quarterStart("2026-06-30")).toBe("2026-04-01");
  });
});

describe("feeds", () => {
  it("splits a trailing publisher off a title and dates items in UTC", () => {
    const xml = `<rss><channel><item><title>Nifty may rally 16% in 2027 - Moneycontrol.com</title><link>https://news.google.com/rss/articles/abc</link>
      <pubDate>Sat, 12 Dec 2026 13:29:50 GMT</pubDate><source url="https://www.moneycontrol.com">Moneycontrol.com</source></item></channel></rss>`;
    expect(parseRss(xml)).toEqual([
      { title: "Nifty may rally 16% in 2027", url: "https://news.google.com/rss/articles/abc", publisher: "Moneycontrol.com", publishedAt: "2026-12-12T13:29:50.000Z", description: null, guid: null },
    ]);
  });

  it("takes the publisher's link and name from a Bing News item", () => {
    const xml = `<rss xmlns:News="https://www.bing.com/news/search?q=x"><channel><item><title>Globex Stock Faces a New Headache</title>
      <link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=6b1d&amp;url=https%3a%2f%2fwww.livemint.com%2fmarket%2fglobex-123.html&amp;c=62&amp;mkt=en-in</link>
      <description>Shares fell.</description><pubDate>Sat, 12 Dec 2026 04:13:00 GMT</pubDate><News:Source>Mint</News:Source></item></channel></rss>`;
    expect(parseRss(xml)).toEqual([
      { title: "Globex Stock Faces a New Headache", url: "https://www.livemint.com/market/globex-123.html", publisher: "Mint", publishedAt: "2026-12-12T04:13:00.000Z", description: "Shares fell.", guid: null },
    ]);
  });

  it("searches the name headlines use and drops quote and fact-sheet pages", () => {
    expect(newsName("Acme Financial Services Limited")).toBe("Acme Financial Services");
    expect(newsName("Initech Class A")).toBe("Initech");
    expect(newsName("Example Flexi Cap Fund")).toBe("Example Flexi Cap");
    expect(newsName("Sample Flexi Cap Fund - Direct Plan - Growth")).toBe("Sample Flexi Cap");
    expect(isListingTitle("ACME FINANCIAL SERVICES LTD", ["Acme Financial", "ACMEFIN"])).toBe(true);
    expect(isListingTitle("Example Flexi Cap Fund Direct Plan Growth", ["Example"])).toBe(true);
    expect(isListingTitle("Acme Financial Services Q3 profit rises 5%", ["Acme Financial", "ACMEFIN"])).toBe(false);
  });

  it("keeps a headline only when its title names the holding, as whole words", () => {
    expect(passesGate("Acme Financial shares jump on AcmeFund launch", ["Acme Financial", "ACMEFIN"])).toBe(true);
    expect(passesGate("Oil prices today: Brent slips below $90", ["Acme Financial", "ACMEFIN"])).toBe(false);
    expect(passesGate("From Sample to Example: how consistent are the largest funds?", ["Example"])).toBe(true);
    expect(passesGate("A&B Global (ABGL) presents at Goldman Sachs conference", ["A&B Global", "ABGL"])).toBe(true);
    expect(passesGate("Globexesque rally in chips", ["Globex", "GLBX"])).toBe(false);
  });

  it("links Seeking Alpha news by its story id, and analysis by its own page", () => {
    const base = { title: "t", publisher: null, publishedAt: "2026-12-11T00:00:00.000Z", description: null };
    expect(seekingAlphaUrl({ ...base, url: "https://seekingalpha.com/symbol/GLBX/news?source=feed_symbol_GLBX", guid: "https://seekingalpha.com/MarketCurrent:4681805" })).toBe("https://seekingalpha.com/news/4681805");
    expect(seekingAlphaUrl({ ...base, url: "https://seekingalpha.com/article/4977234-globex-x?source=feed_symbol_GLBX", guid: "https://seekingalpha.com/Article:4977234" })).toBe("https://seekingalpha.com/article/4977234-globex-x");
  });

  it("reads NSE's announcement dates as IST and matches companies without Limited", () => {
    expect(feedDate("12-Dec-2026 18:46:10")).toBe("2026-12-12T13:16:10.000Z");
    expect(companyKey("Acme Financial Services Limited")).toBe(companyKey("ACME FINANCIAL SERVICES LTD."));
  });
});

describe("benchmarks and symbols", () => {
  it("picks a fund's index from its name, else its category", () => {
    expect(benchmarkFor("Other Scheme - Index Funds", "Sample Nifty Midcap 150 Index Fund")).toBe("Nifty Midcap 150");
    expect(benchmarkFor("Equity Scheme - Flexi Cap Fund", "Sample Flexi Cap Fund")).toBe("Nifty 500");
    expect(benchmarkFor("Equity Scheme - Large Cap Fund", "Some Bluechip Fund")).toBe("Nifty 100");
    expect(benchmarkFor("Equity Scheme - Large & Mid Cap Fund", "Some Fund")).toBe("Nifty 500");
    expect(benchmarkFor("Debt Scheme - Liquid Fund", "Some Liquid Fund")).toBeNull();
    expect(benchmarkFor("Other Scheme - Index Funds", "HDFC Index Fund-NIFTY 50 Plan - Direct Plan")).toBe("Nifty 50");
  });

  it("gives a strategy index fund no parent index to track", () => {
    // "Nifty 500 Momentum 50" holds 50 of the 500; against the Nifty 500 its gap isn't tracking error.
    expect(benchmarkFor(null, "UTI Nifty 500 Value 50 Index Fund")).toBeNull();
    expect(benchmarkFor("Other Scheme - Index Funds", "Sample Nifty 500 Momentum 50 Index Fund - Direct Plan")).toBeNull();
    expect(benchmarkFor("Other Scheme - Index Funds", "Tata Nifty Midcap 150 Momentum 50 Index Fund")).toBeNull();
    expect(benchmarkFor("Other Scheme - Index Funds", "DSP Nifty 50 Equal Weight Index Fund")).toBeNull();
  });

  it("reads a fund's plan from its name, and says so when it can't", () => {
    expect(planOf(" EXAMPLE FLEXI CAP FUND - DIRECT PLAN")).toBe("direct");
    expect(planOf("MOTILAL OSWAL NIFTY MIDCAP 150 INDEX FUNDDIRECT GR")).toBe("direct");
    expect(planOf("Some Indirect Exposure Fund")).toBeNull();
    expect(planOf("Example Flexi Cap Fund - Regular Plan - Growth")).toBe("regular");
    expect(planOf("Sample Flexi Cap Fund")).toBeNull();
  });

  it("maps holdings to Yahoo symbols, including London listings", () => {
    expect(yahooSymbol({ ticker: "ACMEFIN.NS", symbol: "ACMEFIN", currency: "INR", kind: "stock" })).toBe("ACMEFIN.NS");
    expect(yahooSymbol({ ticker: null, symbol: "GLBX", currency: "USD", kind: "stock" })).toBe("GLBX");
    expect(yahooSymbol({ ticker: null, symbol: "LSE~ABCD", currency: "USD", kind: "stock" })).toBe("ABCD.L");
    expect(yahooSymbol({ ticker: null, symbol: "XETRA~ABC", currency: "EUR", kind: "stock" })).toBeNull();
    expect(yahooSymbol({ ticker: null, symbol: "Some Fund", currency: "INR", kind: "mf" })).toBeNull();
  });
});

describe("news in D1", () => {
  const rss = (items: string[]) => `<rss><channel>${items.join("")}</channel></rss>`;
  const bingItem = (title: string, source: string, link: string) =>
    `<item><title>${title}</title><link>http://www.bing.com/news/apiclick.aspx?url=${encodeURIComponent(link)}</link><pubDate>Fri, 11 Dec 2026 10:00:00 GMT</pubDate><News:Source>${source}</News:Source></item>`;
  const saItem = (title: string, link: string, guid: string) => `<item><title>${title}</title><link>${link}</link><guid isPermaLink="false">${guid}</guid><pubDate>Fri, 11 Dec 2026 16:56:11 -0500</pubDate></item>`;
  const target: NewsTarget = { subject: "ins:5", kind: "holding", query: '"Globex" GLBX', edition: "US", gate: ["Globex", "GLBX"], ticker: "GLBX" };
  const now = new Date("2026-12-12T15:00:00Z");

  it("stores gated Bing headlines and Seeking Alpha's feed for a US stock", async () => {
    const db = createTestDb();
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      if (url.includes("bing.com")) {
        return new Response(rss([
          bingItem("Globex plans to retain ownership of systems", "Reuters", "https://www.reuters.com/a"),
          bingItem("S&P 500 ends lower as oil slips", "Yahoo Finance", "https://finance.yahoo.com/b"),
          bingItem("P/E at 85 vs industry: what the data shows for Globex", "marketsmojo", "https://www.marketsmojo.com/c"),
        ]));
      }
      return new Response(rss([
        saItem("Globex: the late 10-Q was worth the wait", "https://seekingalpha.com/article/4977176-globex-late?source=feed_symbol_GLBX", "https://seekingalpha.com/Article:4977176"),
        saItem("Globex chip prices surge on China black market", "https://seekingalpha.com/symbol/GLBX/news?source=feed_symbol_GLBX", "https://seekingalpha.com/MarketCurrent:4681805"),
      ]));
    };
    expect(await fetchNews(db, fetcher, target, now)).toEqual({ source: "news", ok: true, rows: 3 });
    expect(asked.some((u) => u.includes("setlang=en-US") && u.includes("interval"))).toBe(true);
    const { results } = await db.prepare("SELECT title, url, publisher FROM news_items ORDER BY url").all<{ title: string; url: string; publisher: string }>();
    expect(results).toEqual([
      { title: "Globex: the late 10-Q was worth the wait", url: "https://seekingalpha.com/article/4977176-globex-late", publisher: "Seeking Alpha" },
      { title: "Globex chip prices surge on China black market", url: "https://seekingalpha.com/news/4681805", publisher: "Seeking Alpha" },
      { title: "Globex plans to retain ownership of systems", url: "https://www.reuters.com/a", publisher: "Reuters" },
    ]);
  });

  it("keeps one source's headlines when the other fails, and says which failed", async () => {
    const db = createTestDb();
    const fetcher = async (url: string) =>
      url.includes("bing.com") ? new Response("busy", { status: 503 }) : new Response(rss([saItem("Globex beats estimates", "https://seekingalpha.com/symbol/GLBX/news", "https://seekingalpha.com/MarketCurrent:1")]));
    const got = await fetchNews(db, fetcher, target, now);
    expect(got).toMatchObject({ source: "news", ok: false, rows: 1 });
    expect(got.detail).toMatch(/^ins:5: bing:/);
  });
});

describe("fund holdings (Capital Friends)", () => {
  const scheme = {
    month: "2026-11",
    assets: { equityIndia: 77.8, equityAbroad: 9.4 },
    holdings: [
      { name: "HDFC Bank Ltd.", isin: "INE040A01034", industry: "Banks", asset: "Equity", cap: "Large", weight: 8.59 },
      { name: "HDFC Bank Ltd. (warrant)", isin: "INE040A01034", industry: "Banks", asset: "Equity", cap: "Large", weight: 0.41 },
      { name: "Initech Inc", isin: "US0000000002", industry: "Internet", asset: "Foreign Equity", cap: null, weight: 3.1 },
      { name: "TREPS", isin: "", asset: "Cash", weight: 2.7 },
    ],
  };

  it("reads a scheme file, keeping ISIN rows and summing repeats", () => {
    const p = parseFundPortfolio(scheme);
    expect(p).toMatchObject({ month: "2026-11", equityIndia: 77.8, equityAbroad: 9.4 });
    expect(p.holdings.map((h) => [h.isin, h.weight])).toEqual([["INE040A01034", 9], ["US0000000002", 3.1]]);
    expect(parseFundDataMonth({ months: [{ month: "2026-10" }, { month: "2026-11" }] })).toBe("2026-11");
  });

  it("finds one key in a large map without parsing it", () => {
    const text = '{"codes":{\n"100001":"sample-amc/sample-flexi-cap-fund",\n"100003":"example-amc/example-flexi-cap-fund"}}';
    expect(lookupInJsonMap(text, "100003")).toBe("example-amc/example-flexi-cap-fund");
    expect(lookupInJsonMap('{"isins":{\n"INF000E01012":100002,\n"X":1}}', "INF000E01012")).toBe("100002");
    expect(lookupInJsonMap(text, "999")).toBeNull();
  });

  it("stores held funds' holdings once per month, matching ETFs by ISIN", async () => {
    const db = createTestDb();
    await db.prepare("INSERT INTO accounts (id, kind, platform, label, currency, source) VALUES ('demat', 'demat', 'X', 'Demat', 'INR', 'manual')").run();
    await db.batch([
      db.prepare("INSERT INTO instruments (id, symbol, isin, amfi_code, kind, asset_class, currency) VALUES (1, 'SAMPLEFLEXI', 'INF000S01027', '100001', 'mf', 'equity', 'INR')"),
      db.prepare("INSERT INTO instruments (id, symbol, isin, kind, asset_class, currency) VALUES (2, 'SAMPLEETF', 'INF000E01012', 'etf', 'equity', 'INR')"),
      db.prepare("INSERT INTO lots (account_id, instrument_id, acquired_on, quantity_open, cost_per_unit, currency) VALUES ('demat', 1, '2025-01-01', 10, 50, 'INR'), ('demat', 2, '2025-01-01', 5, 250, 'INR')"),
    ]);
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url.replace(/^.*\/v1\//, ""));
      if (url.endsWith("/index.json")) return Response.json({ months: [{ month: "2026-11" }] });
      if (url.endsWith("/amfi-codes.json")) return new Response('{"codes":{"100001":"sample-amc/sample-flexi-cap-fund","100002":"example-amc/example-nifty-50-etf"}}');
      if (url.endsWith("/fund-isins.json")) return new Response('{"isins":{"INF000E01012":100002}}');
      return Response.json(scheme);
    };
    expect(await syncFundHoldings(db, fetcher)).toEqual({ source: "fund_holdings", ok: true, rows: 4 });
    expect(asked).toEqual(["index.json", "latest/amfi-codes.json", "latest/fund-isins.json", "latest/sample-amc/sample-flexi-cap-fund.json", "latest/example-amc/example-nifty-50-etf.json"]);
    const { results } = await db.prepare("SELECT instrument_id AS id, scheme_id AS scheme, month FROM fund_portfolios ORDER BY id").all();
    expect(results).toEqual([
      { id: 1, scheme: "sample-amc/sample-flexi-cap-fund", month: "2026-11" },
      { id: 2, scheme: "example-amc/example-nifty-50-etf", month: "2026-11" },
    ]);
    // Same month again: only the small index is read.
    asked.length = 0;
    expect(await syncFundHoldings(db, fetcher)).toEqual({ source: "fund_holdings", ok: true, rows: 0 });
    expect(asked).toEqual(["index.json"]);
  });
});

describe("fund NAVs in D1", () => {
  it("asks for the last month once history is stored, and retries a request that fails", async () => {
    const db = createTestDb();
    const asked: string[] = [];
    const fetcher = async (url: string) => {
      asked.push(url);
      if (asked.length === 1) throw new Error("The operation was aborted due to timeout");
      return Response.json({ status: "SUCCESS", data: [{ date: "11-12-2026", nav: "92.5" }, { date: "10-12-2026", nav: "92.1" }] });
    };
    const got = await updateFundSeries(db, fetcher, { series: "mfapi:100001", source: "mfapi", key: "100001", stored: 2000 }, "2026-12-12");
    expect(got).toEqual({ source: "mfapi", ok: true, rows: 2 });
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain("startDate=2026-11-11&endDate=2026-12-12");
    const row = await db.prepare("SELECT close FROM series_daily WHERE series = 'mfapi:100001' AND as_of = '2026-12-11'").first<number>("close");
    expect(row).toBe(92.5);
  });
});

describe("US mood in D1", () => {
  it("rates VIX against its past year and the S&P 500 against its 125-day average", async () => {
    const db = createTestDb();
    const days = Array.from({ length: 252 }, (_, i) => addDays("2026-01-01", i));
    const rows = [
      ...days.map((d, i) => db.prepare("INSERT INTO series_daily (series, as_of, close, source) VALUES (?, ?, ?, 'yahoo')").bind(US_VIX_SERIES, d, 10 + (i % 20))),
      ...days.map((d, i) => db.prepare("INSERT INTO series_daily (series, as_of, close, source) VALUES ('yahoo:^GSPC', ?, ?, 'yahoo')").bind(d, i < 251 ? 100 : 112.5)),
    ];
    await db.batch(rows);
    expect(await computeUsMood(db)).toEqual({ source: "us_mood", ok: true, rows: 3 });
    const got = await db.prepare("SELECT metric, value FROM market_daily ORDER BY metric").all<{ metric: string; value: number }>();
    const value = (m: string) => got.results.find((r) => r.metric === m)?.value;
    expect(value("us_vix")).toBe(10 + (251 % 20));
    // Closes run 10..29 in a cycle; the last (21) is above 11 of every 20.
    expect(value("us_vix_pct_1y")).toBeCloseTo((days.filter((_, i) => 10 + (i % 20) < 21).length / 252) * 100, 6);
    expect(value("spx_vs_125d")).toBeCloseTo(112.5 / ((124 * 100 + 112.5) / 125) - 1, 9);
  });
});

describe("signals in D1", () => {
  const SERIES = "nse:Nifty 50";
  const LAST = "2026-12-11";
  const insert = (db: D1Database, days: number) =>
    db.batch(
      Array.from({ length: days }, (_, i) =>
        db.prepare("INSERT OR REPLACE INTO series_daily (series, as_of, close, source) VALUES (?, ?, ?, 'test')").bind(SERIES, addDays(LAST, -i), 20_000 + (days - i) * 10),
      ),
    );

  it("scores a day again once a backfill lengthens its history, without raising events", async () => {
    const db = createTestDb();
    await insert(db, 1);
    await computeSignals(db, [SERIES]);
    const before = await db.prepare("SELECT sma200 FROM signals_daily WHERE series = ? AND as_of = ?").bind(SERIES, LAST).first<{ sma200: number | null }>();
    expect(before?.sma200).toBeNull();

    await insert(db, 300);
    await computeSignals(db, [SERIES]);
    const after = await db.prepare("SELECT sma200, trend FROM signals_daily WHERE series = ? AND as_of = ?").bind(SERIES, LAST).first<{ sma200: number | null; trend: string | null }>();
    expect(after?.sma200).not.toBeNull();
    expect(after?.trend).toBe("above");
    expect(await db.prepare("SELECT COUNT(*) AS n FROM signal_events").first<number>("n")).toBe(0);
  });

  it("rescales older closes when Yahoo's last month comes back split-adjusted, so a split isn't read as a fall", async () => {
    const db = createTestDb();
    const HOLDING = "ins:5";
    await db.batch(
      Array.from({ length: 450 }, (_, i) =>
        db.prepare("INSERT INTO series_daily (series, as_of, close, source) VALUES (?, ?, ?, 'yahoo')").bind(HOLDING, addDays(LAST, -450 + i), 190 + (i / 449) * 10),
      ),
    );
    await computeSignals(db, [HOLDING]);
    // A 1:2 split today: the month Yahoo sends is halved, the rows before it are not.
    const days = Array.from({ length: 31 }, (_, i) => addDays(LAST, -30 + i));
    const chart = { chart: { result: [{ meta: { gmtoffset: 19800 }, timestamp: days.map((d) => Date.parse(`${d}T03:45:00Z`) / 1000), indicators: { quote: [{ close: days.map((d) => (d === LAST ? 100 : 99.9)) }] } }] } };
    expect(await updateYahooSeries(db, async () => Response.json(chart), { series: HOLDING, source: "yahoo", key: "X.NS", stored: 450 })).toMatchObject({ ok: true });
    await computeSignals(db, [HOLDING]);
    const s = await db.prepare("SELECT from_high, drawdown_zone FROM signals_daily WHERE series = ? AND as_of = ?").bind(HOLDING, LAST).first<{ from_high: number; drawdown_zone: string }>();
    expect(s?.drawdown_zone).toBe("near_high");
    expect(s!.from_high).toBeGreaterThan(-0.02);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM signal_events").first<number>("n")).toBe(0);
  });
});

describe("market overview in D1", () => {
  it("sums foreign and fund flows over the same days for the reading, as SEBI reports days after NSDL", async () => {
    const db = createTestDb();
    const days = Array.from({ length: 25 }, (_, i) => addDays("2026-11-17", i));
    await db.batch([
      // NSDL has every day to 11 Dec; SEBI stops three days earlier.
      ...days.map((d) => db.prepare("INSERT INTO market_daily (as_of, metric, value, source) VALUES (?, 'fpi_equity_cr', ?, 'nsdl')").bind(d, d > "2026-12-08" ? -1000 : -100)),
      ...days.filter((d) => d <= "2026-12-08").map((d) => db.prepare("INSERT INTO market_daily (as_of, metric, value, source) VALUES (?, 'mf_equity_cr', 50, 'sebi')").bind(d)),
    ]);
    const o = await marketOverview(db, "2026-12-12");
    expect(o.fpi5d).toBe(3 * -1000 + 2 * -100);
    expect(o.paired5d).toEqual({ fpi: -500, mf: 250 });
    expect(o.paired20d).toEqual({ fpi: -2000, mf: 1000 });
  });

  it("calls the US VIX past 30 fearful on its gauge, as the summary does", async () => {
    const db = createTestDb();
    await db.prepare("INSERT INTO market_daily (as_of, metric, value, source) VALUES ('2026-12-11', 'us_vix', 32, 'yahoo'), ('2026-12-11', 'us_vix_pct_1y', 95, 'yahoo')").run();
    const html = await (await app.request("http://localhost/markets/mood", { headers: { host: "localhost" } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" })).text();
    expect(await (await app.request("http://localhost/markets", { headers: { host: "localhost" } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" })).text()).toContain("VIX fearful (32.0)");
    expect(html).toContain("fearful, higher than 95% of the past year");
  });
});

describe("overlap shares", () => {
  const holding = (instrumentId: number, kind: string, currency: string, rupees: number, name: string): HoldingRow =>
    ({ accountId: "a", accountLabel: "A", platform: "X", instrumentId, symbol: name, name, kind, assetClass: "equity", sebiCategory: null, quantity: 1, price: rupees, priceDate: "2026-12-11", currency, valueInrPaise: rupees * 100, costInrPaise: 0 }) as HoldingRow;

  it("counts every held fund and share in the whole, with or without holdings data", () => {
    const o = fundOverlap(
      { portfolios: [{ id: 1, month: "2026-11" }], holdings: [{ id: 1, isin: "INE040A01034", name: "HDFC Bank", asset: "Equity", weight: 10 }], stocks: [{ id: 3, isin: null, name: "Globex", currency: "USD" }] },
      // INDmoney prices the US share in rupees; its instrument says USD.
      [holding(1, "mf", "INR", 100_000, "Fund A"), holding(2, "mf", "INR", 100_000, "Fund B"), holding(3, "stock", "INR", 50_000, "Globex")],
    );
    // HDFC Bank is ₹10,000 of ₹2,50,000 held in funds and shares; Globex, held directly abroad, is ₹50,000 of it.
    expect(o.look.total).toBe(250_000);
    expect(o.look.top.map((e) => [e.name, e.share])).toEqual([["Globex", 0.2], ["HDFC Bank", 0.04]]);
    expect(o.look.abroadShare).toBeCloseTo(0.2, 9);
  });
});

describe("fund statistics", () => {
  it("undoes a unit change in the NAV history before working out returns", async () => {
    const db = createTestDb();
    // A fund growing 1% a month whose units went from ₹10 to ₹1,000 halfway: mfapi shows a ×100 jump.
    const rows = Array.from({ length: 25 }, (_, m) => {
      const date = addMonths("2024-12-13", m);
      const nav = 10 * 1.01 ** m * (m >= 12 ? 100 : 1);
      return db.prepare("INSERT INTO series_daily (series, source, as_of, close) VALUES ('ins:7', 'mfapi', ?, ?)").bind(date, nav);
    });
    await db.batch([db.prepare("INSERT INTO instruments (id, symbol, kind, asset_class, currency) VALUES (7, 'FUNDX', 'mf', 'debt', 'INR')"), ...rows]);
    const outcome = await computeFundStats(db, { instrumentId: 7, amfiCode: "1", name: "Fund X", plan: "direct", benchmark: null, benchmarkSeries: null }, "2026-12-13");
    expect(outcome).toMatchObject({ ok: true, detail: "instrument 7: undid 1 unit change" });
    const r1y = await db.prepare("SELECT return_1y FROM fund_stats WHERE instrument_id = 7").first<number>("return_1y");
    expect(r1y).toBeCloseTo(1.01 ** 12 - 1, 3);
  });
});
