import type { Child, FC } from "hono/jsx";
import { DICGC_COVER, FRSB_SPREAD, rateRows } from "../analysis/fixedincome";
import { MATTERS_FROM } from "../analysis/news";
import { marketReading, mmiWord, technicalView, VIX_CALM, vixWord } from "../analysis/reading";
import type { FlowMonth, MarketOverview, NewsItem, Reading, SignalEvent } from "../db/markets";
import { VALUATION_INDICES } from "../markets/collect";
import { Ico, Spark } from "./charts";
import { dayMonth, longDate, pct, shortMonthYear } from "./format";
import { Term } from "./glossary";
import { Section } from "./pages";
import { Bars, More, MoreList } from "./parts";
import { crore, DirectionList, Explain, Gauge, lakhs, numberDate, ordinal, p0, Readings, SortedNews, tone } from "./research";
import { Table } from "./taxsheet";

// Markets: the background to what is held, in plain words. One page to read, the figures behind it a page each. None of it
// forecasts: the signals were tested and none was worth acting on (rules/README.md).

const WHOLE = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const rate2 = (percent: number) => `${percent.toFixed(2)}%`;
const usVixWord = (v: number) => vixWord(v, VIX_CALM.us);

/** Interest rates shown before the rest are asked for. */
const MAIN_RATES = ["ss_ppf", "ss_nsc", "bank_fd_high", "ss_td_1y", "tbill_364d"];
const MAIN_STORIES = 5;

/**
 * Selling an index when it closed below its 200-day average and buying it back once above, against staying in: what each
 * made a year. The app's own rule run over real past closes, before tax and dividends (19 December 2026). It can't be
 * worked out nightly: the database keeps two years, the test needs decades.
 */
export const SOLD_ON_DIPS = [
  { index: "Nasdaq 100", since: 1986, stayed: 0.138, sold: 0.108 },
  { index: "Nifty 50", since: 2008, stayed: 0.106, sold: 0.078 },
  { index: "S&P 500", since: 1970, stayed: 0.08, sold: 0.068 },
] as const;

const AllRates: FC<{ readings: Record<string, Reading> }> = ({ readings }) => {
  const rows = rateRows(readings);
  const maturity = readings.gsec_10y_maturity;
  const top = rows[0]?.rate ?? 0;
  return (
    <details class="tview">
      <summary>
        <Ico name="down" cls="sm" />
        {`All ${rows.length} rates`}
      </summary>
      <ol class="meters">
        {rows.map((r) => (
          <Gauge name={r.name} word={r.metric === "gsec_10y" && maturity ? `matures ${maturity.value}` : r.meta} value={r.low !== null ? `${r.low.toFixed(2)}–${rate2(r.rate)}` : rate2(r.rate)} share={top > 0 ? r.rate / top : undefined} />
        ))}
      </ol>
      {/* The bond's line only when its row is listed (it needs the NSC rate). */}
      <p class="note">{`Bank FDs are insured to ${lakhs(DICGC_COVER)} a person at each bank${rows.some((r) => r.metric === "frsb") ? `; the floating rate bond pays NSC plus ${FRSB_SPREAD}%, reset twice a year` : ""}. Who in the family keeps most of it after tax: Tax, Whose name next.`}</p>
    </details>
  );
};

export const MarketsPage: FC<{
  overview: MarketOverview;
  today: string;
  /** A year of closes for each index, by its series. */
  year: ReadonlyMap<string, readonly { value: number }[]>;
  /** Headlines on what is held, for the person in view. */
  news: readonly (NewsItem & { label: string })[];
  read: Child;
}> = ({ overview, today, year, news, read }) => {
  const reading = marketReading(overview);
  const rates = rateRows(overview.readings);
  const repo = overview.readings.rbi_repo;
  const savings = overview.readings.bank_savings;
  const kept = news.filter((n) => n.matters >= MATTERS_FROM);
  const bars = [
    ...rates.filter((r) => MAIN_RATES.includes(r.metric)).map((r) => ({ label: r.metric === "ss_ppf" ? "PPF, tax-free" : `${r.name}, ${r.meta.split(" · ")[0]}`, value: r.rate, text: rate2(r.rate) })),
    ...(savings ? [{ label: "Savings account", value: savings.value, text: rate2(savings.value) }] : []),
  ];
  return (
    <div class="page full">
      <div class="grid12">
        {read || reading.length > 0 ? (
          <div class="c12 stack">
            {read}
            {reading.length > 0 ? (
              <Section title="In short" meta="tap a line for its figures">
                <Readings lines={reading} />
              </Section>
            ) : null}
          </div>
        ) : null}
        <section class="sec c7" id="indices">
          <header>
            <h2>How markets are doing</h2>
            <span class="muted sm">past year</span>
          </header>
          {overview.indices.length === 0 ? (
            <p class="empty">Fills after the nightly run (8 am).</p>
          ) : (
            <div>
              {overview.indices.map((s) => {
                const line = year.get(s.series)?.map((p) => p.value) ?? [];
                const up = (s.ret1y ?? 0) >= 0;
                return (
                  <div class="mkrow">
                    <span>
                      <b>{s.label}</b>
                      <small>{[technicalView(s).label, s.fromHigh > -0.0005 ? "at its year's high" : `${pct(Math.abs(s.fromHigh))} under its year's high`].join(", ")}</small>
                    </span>
                    {line.length > 2 ? <Spark values={line} cls={up ? "gain" : "loss"} /> : <span />}
                    <b class={`num ${tone(s.ret1y) ?? "muted"}`}>{s.ret1y === null ? "—" : pct(s.ret1y, true)}</b>
                  </div>
                );
              })}
            </div>
          )}
        </section>
        <section class="sec c5" id="rates">
          <header>
            <h2>Interest rates</h2>
            <span class="muted sm">a year</span>
          </header>
          {bars.length === 0 ? <p class="empty">Fills after the nightly run (8 am).</p> : <Bars rows={bars} />}
          {repo ? <p class="note">{`The Reserve Bank's own rate, which the others follow, is ${rate2(repo.value)} as of ${dayMonth(repo.asOf)}.`}</p> : null}
          {rates.length > 0 ? <AllRates readings={overview.readings} /> : null}
        </section>
        <section class="sec c7" id="news">
          <header>
            <h2>News on what you hold</h2>
            {news.length > 0 ? <span class="muted sm">{`${kept.length} of ${news.length} headlines kept`}</span> : null}
          </header>
          {kept.length === 0 ? (
            <p class="empty">{news.length === 0 ? "No headlines lately." : "Nothing that changes the business: only price moves and opinions."}</p>
          ) : (
            <ul class="news">
              {kept.slice(0, MAIN_STORIES).map((n) => (
                <li>
                  <small>{n.label}</small>
                  <a href={n.url} target="_blank" rel="noopener noreferrer">{n.title}</a>
                  <small>{[n.publisher, dayMonth(n.publishedAt.slice(0, 10)), n.more > 0 ? `${n.more} more like it` : null].filter(Boolean).join(", ")}</small>
                </li>
              ))}
            </ul>
          )}
          <p>
            <More href="/markets/news">All headlines, and market news</More>
          </p>
        </section>
        <section class="sec c5">
          <header>
            <h2>What if you sold on every dip?</h2>
          </header>
          <p class="muted sm">Sold when an index fell below its long-run average, bought back once above. Yearly return, real past prices, before tax and dividends.</p>
          <Bars
            rows={SOLD_ON_DIPS.flatMap((r) => [
              { head: `${r.index} since ${r.since}`, label: "Stayed in", value: r.stayed, text: pct(r.stayed), own: true },
              { label: "Sold, returned", value: r.sold, text: pct(r.sold) },
            ])}
          />
          <p class="note">Tested 19 December 2026. The falls were smaller when selling, but most round trips bought back at a higher price.</p>
        </section>
        <MoreList
          items={[
            ["Mood", "Fear and greed in India and the US", "/markets/mood"],
            ["Is the market dear?", "Price against earnings, ranked against its own past", "/markets/value"],
            ["Who is buying", "Foreign investors and mutual funds, month by month", "/markets/flows"],
            ["Signals", "Every change this month, in plain words, with what it meant before", "/markets/signals"],
            ["Direction", "Each index, check by check", "/markets/direction"],
            ["News", "Market headlines, and all of them on what you hold", "/markets/news"],
          ]}
        />
      </div>
      <p class="note">{`Sources: NSE, NSDL, SEBI, RBI, Tickertape, Yahoo, Bing News, Economic Times, as of ${longDate(today)}. These describe the market; they are not forecasts.`}</p>
    </div>
  );
};

// ── The pages under More ────────────────────────────────────────

export const MoodPage: FC<{ overview: MarketOverview }> = ({ overview }) => {
  const get = (k: string): Reading | undefined => overview.readings[k];
  const [vix, vixPct, mmi, up, down, fiiLong] = [get("vix"), get("vix_pct_1y"), get("mmi"), get("stocks_up"), get("stocks_down"), get("fii_index_futures_long")];
  const [usVix, usVixPct, spx] = [get("us_vix"), get("us_vix_pct_1y"), get("spx_vs_125d")];
  return (
    <div class="page">
      <Section id="mood" title="India" meta={vix ? dayMonth(vix.asOf) : undefined}>
        {!mmi && !vix && !up ? (
          <p class="empty">No readings yet.</p>
        ) : (
          <ol class="meters">
            {mmi ? <Gauge name={<Term k="mmi" />} word={mmiWord(mmi.value)} value={Math.round(mmi.value)} side="/100" share={mmi.value / 100} /> : null}
            {vix ? <Gauge name={<Term k="vix" />} word={vixPct ? `${vixWord(vix.value, VIX_CALM.india)}, higher than ${Math.round(vixPct.value)}% of the past year` : vixWord(vix.value, VIX_CALM.india)} value={vix.value.toFixed(1)} share={vixPct ? vixPct.value / 100 : undefined} /> : null}
            {up && down ? <Gauge name={<Term k="breadth" />} word={`${WHOLE.format(up.value)} up, ${WHOLE.format(down.value)} down`} value={p0(up.value / (up.value + down.value))} side="up" share={up.value / (up.value + down.value)} /> : null}
            {fiiLong ? <Gauge name={<Term k="fiiLong" />} word="index futures held long" value={p0(fiiLong.value)} side="long" share={fiiLong.value} /> : null}
          </ol>
        )}
      </Section>
      {usVix || spx ? (
        <Section title="The US" meta={dayMonth((usVix ?? spx)!.asOf)}>
          <ol class="meters">
            {usVix ? <Gauge name={<Term k="usVix" />} word={usVixPct ? `${usVixWord(usVix.value)}, higher than ${Math.round(usVixPct.value)}% of the past year` : usVixWord(usVix.value)} value={usVix.value.toFixed(1)} share={usVixPct ? usVixPct.value / 100 : undefined} /> : null}
            {spx ? <Gauge name={<Term k="spx125" />} word="against its 125-day average" value={pct(spx.value, true)} valueCls={tone(spx.value)} /> : null}
          </ol>
        </Section>
      ) : null}
      <Explain>
        <p>
          <b>Mood index</b>: Tickertape's fear and greed gauge. <b>VIX</b>: the yearly swing the Nifty's options expect. <b>Breadth</b>: share of NSE stocks that rose. <b>FII futures</b>: share of foreign investors' index futures betting on a rise.
        </p>
        <p>
          <b>US VIX</b>: the same for the S&amp;P 500. <b>S&amp;P 500</b> against its 125-day average is CNN's measure of momentum.
        </p>
      </Explain>
    </div>
  );
};

export const ValuePage: FC<{ overview: MarketOverview }> = ({ overview }) => {
  const get = (k: string): Reading | undefined => overview.readings[k];
  const list = VALUATION_INDICES.filter((i) => get(`pe:${i}`));
  const from = list.map((i) => get(`pe_window_from:${i}`)).find(Boolean);
  return (
    <div class="page">
      <Section id="valuation" title="Price against earnings" meta={<Term k="pe" label={from ? `ranked since ${longDate(numberDate(from.value))}` : "ranked against its past"} />}>
        {list.length === 0 ? (
          <p class="empty">No readings yet.</p>
        ) : (
          <ol class="meters">
            {list.map((index) => {
              const pe = get(`pe:${index}`)!;
              const rank = get(`pe_pct:${index}`);
              const median = get(`pe_median:${index}`);
              return <Gauge name={index} word={median ? `usually about ${median.value.toFixed(1)}` : undefined} value={`P/E ${pe.value.toFixed(1)}`} side={rank ? ordinal(rank.value) : ""} share={rank ? rank.value / 100 : undefined} />;
            })}
          </ol>
        )}
        <p class="note">The bar is how many past days were cheaper than today. Low has led to better returns over ten years and says little about the next one.</p>
      </Section>
    </div>
  );
};

export const FlowsMarketPage: FC<{ overview: MarketOverview; months: readonly FlowMonth[] }> = ({ overview, months }) => {
  const day = (k: string) => overview.readings[k];
  const fpi = day("fpi_equity_cr");
  const mf = day("mf_equity_cr");
  const sums = (d5: number | null, d20: number | null) => [d5 !== null ? `${crore(d5)} in 5 days` : null, d20 !== null ? `${crore(d20)} in 20` : null].filter(Boolean).join(", ");
  const cell = (n: number | null) => (n === null ? "—" : <span class={tone(n)}>{crore(n)}</span>);
  return (
    <div class="page">
      <Section id="flows" title="Who is buying Indian shares" meta="bought less sold">
        {!fpi && !mf ? (
          <p class="empty">No readings yet.</p>
        ) : (
          <ol class="meters">
            {fpi ? <Gauge name={<Term k="fpi" />} word={sums(overview.fpi5d, overview.fpi20d) || dayMonth(fpi.asOf)} value={crore(fpi.value)} side={dayMonth(fpi.asOf)} valueCls={tone(fpi.value)} /> : null}
            {mf ? <Gauge name={<Term k="mf" />} word={sums(overview.mf5d, overview.mf20d) || dayMonth(mf.asOf)} value={crore(mf.value)} side={dayMonth(mf.asOf)} valueCls={tone(mf.value)} /> : null}
          </ol>
        )}
      </Section>
      {months.length > 0 ? (
        <Section title="Month by month">
          <Table head={["Month", "Foreign investors", "Indian mutual funds"]} rows={months.map((m) => [shortMonthYear(m.month), cell(m.fpi), cell(m.mf)])} />
          <p class="note">{`Counterfoil has kept these since ${shortMonthYear(months.at(-1)!.month)}, so the first month and the current one are part months. Foreign flows are from NSDL, funds' from SEBI, about three days behind.`}</p>
        </Section>
      ) : null}
    </div>
  );
};

/** A change in plain words, whether it reads as a fall, and what changes like it meant when tested. */
export function signalWords(e: Pick<SignalEvent, "kind" | "fromZone" | "toZone">): { text: string; way: "up" | "down" | "flat"; before: string } {
  const noise = "In the tests, what followed looked like any other time.";
  const soldOn = "Selling on this and buying back later earned less than staying in, in every index tested.";
  if (e.kind === "trend") {
    if (e.toZone === "below") return { text: "fell below its long-run average", way: "down", before: soldOn };
    if (e.toZone === "above") return { text: "rose above its long-run average", way: "up", before: "Those who had sold had bought back dearer in 95 of 107 tries." };
    return { text: "is close to its long-run average", way: "flat", before: noise };
  }
  if (e.kind === "rsi") {
    if (e.toZone === "oversold") return { text: "fell fast over two weeks", way: "down", before: noise };
    if (e.toZone === "overbought") return { text: "rose fast over two weeks", way: "up", before: noise };
    // One zone, two opposite ways in: what it left is what says which.
    return e.fromZone === "oversold" ? { text: "stopped falling fast", way: "up", before: noise } : { text: "stopped rising fast", way: "flat", before: noise };
  }
  if (e.kind === "cross") return e.toZone === "golden" ? { text: "saw its recent average pass its long-run one", way: "up", before: noise } : { text: "saw its recent average fall under its long-run one", way: "down", before: soldOn };
  const depth = ["near_high", "dip", "correction", "bear"];
  const recovering = e.fromZone !== null && depth.indexOf(e.toZone) < depth.indexOf(e.fromZone);
  if (e.toZone === "near_high") return { text: "is back near its year's high", way: "up", before: noise };
  if (e.toZone === "dip") return recovering ? { text: "climbed back to within 10% of its year's high", way: "up", before: noise } : { text: "is 5 to 10% under its year's high", way: "down", before: noise };
  if (e.toZone === "correction") {
    return recovering
      ? { text: "climbed back to within 20% of its year's high", way: "up", before: noise }
      : { text: "is 10 to 20% under its year's high", way: "down", before: "The S&P 500 did this 36 times since 1971: a year later it was up 72% of the time, against 77% from any day, and 14 went on to fall about 20% or more." };
  }
  return { text: "is over 20% under its year's high", way: "down", before: noise };
}

const ARROWS = { up: "▲", down: "▼", flat: "●" } as const;
const TONES = { up: "gain", down: "loss", flat: "muted" } as const;

export const SignalsPage: FC<{ events: readonly SignalEvent[] }> = ({ events }) => (
  <div class="page">
    <Section id="signals" title="What changed in 30 days" meta={events.length > 0 ? `${events.length}` : undefined}>
      {events.length === 0 ? (
        <p class="empty">Nothing crossed a line this month.</p>
      ) : (
        <ul class="lines">
          {events.map((e) => {
            const w = signalWords(e);
            return (
              <li>
                <span class={TONES[w.way]} aria-hidden="true">{ARROWS[w.way]}</span>
                <span>
                  <b>{e.label}</b> {w.text}
                  <br />
                  <span class="muted">{w.before}</span>
                </span>
                <span class="muted">{dayMonth(e.asOf)}</span>
              </li>
            );
          })}
        </ul>
      )}
      <p class="note">Eight kinds of change were tested over 45,091 days of the S&amp;P 500, Nasdaq 100, Nifty 50, gold and Bitcoin. None did better than staying invested, so they are here to explain a fall, not to act on.</p>
    </Section>
  </div>
);

export const DirectionPage: FC<{ overview: MarketOverview }> = ({ overview }) => (
  <div class="page">
    <Section title="Each index" meta={<Term k="direction" label="direction from 5 checks" />}>
      <DirectionList rows={overview.indices} empty="No index history yet." />
    </Section>
    <Explain>
      <p>
        <b>200-day average</b>: how far the price is from it; near is within 2%. <b>RSI</b>: how fast it moved over 14 days; under 30 is a fast fall, over 70 a fast rise. <b>High</b>: fall from the year's high; 10% is called a correction, 20% a bear market.
      </p>
      <p>These say which way the price has been going. They don't say where it goes next.</p>
    </Explain>
  </div>
);

export const MarketNewsPage: FC<{ overview: MarketOverview; held: readonly (NewsItem & { label: string })[]; today: string }> = ({ overview, held, today }) => (
  <div class="page">
    <Section id="held" title="On what you hold" meta={held.length > 0 ? `${held.length}` : undefined}>
      <SortedNews items={[...held]} empty="No headlines lately." today={today} />
    </Section>
    <Section id="market" title="On the market">
      <SortedNews items={overview.news} empty="No headlines." today={today} />
    </Section>
  </div>
);
