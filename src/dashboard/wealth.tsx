import type { Child, FC } from "hono/jsx";
import { plainName } from "../ai/questions";
import type { Mix } from "../analysis/advice";
import type { CheckedHolding } from "../analysis/checks";
import { todoOf, type Question } from "../analysis/decide";
import { DICGC_COVER, rateRows, type Reading } from "../analysis/fixedincome";
import type { Sip } from "../analysis/sips";
import type { SaleTax } from "../analysis/tax";
import type { FundCard, FundOverlap } from "../db/markets";
import type { PeriodTable, StoredPeriod } from "../db/periods";
import type { TradeForm } from "../db/portfolio";
import { STALE_PRICE_DAYS, type AssetsView, type NetWorthSnapshot, type ReturnRow, type TradeRow } from "../db/queries";
import type { Watched } from "../db/watching";
import { daysBetween } from "../lib/dates";
import { MixForm, VerdictLine } from "./advice";
import { Ico, PriceChart, Spark } from "./charts";
import { changeTone, compactInr, dayMonth, inr, longDate, pct, share, shortMonthYear, signedInr, unitPrice, units } from "./format";
import { Bars, More, MoreList, SplitBar } from "./parts";
import { classColour, ReturnsRecon, personReturnRows, returnRowsBy, Section, Split, type Position } from "./pages";
import { Behind, drawnFund, RatesTable, SameLine, TradeForms, WealthTabs } from "./portfolio";
import { FundScorecard, OverlapSections } from "./research";
import { Table } from "./taxsheet";

// Wealth: what is held and how it is doing. The first page has the value, the index beside it and every holding; a holding
// opens under its own row. Other assets, insurance and the check before buying have a tab each, the rest a page under More.

const paise = (rupees: number) => Math.round(rupees * 100);

// ── Investments ─────────────────────────────────────────────────

/** Kinds of holding as the map shows them, in a fixed order and colour. */
const KINDS = [
  { name: "Indian funds", colour: "var(--c1)" },
  { name: "Indian shares and ETFs", colour: "var(--c2)" },
  { name: "US funds and shares", colour: "var(--c3)" },
  { name: "Gold", colour: "var(--c4)" },
  { name: "Crypto", colour: "var(--c0)" },
] as const;
/** The map's names for the groups a position falls in. */
const KIND_OF: Record<string, (typeof KINDS)[number]["name"]> = { "Mutual funds": "Indian funds", "Stocks & ETFs": "Indian shares and ETFs", "US stocks": "US funds and shares", Gold: "Gold", Crypto: "Crypto" };
/** Tiles in one column; the smallest ones past that share the last. */
const MAP_ROWS = 5;
/** A tile below this share of everything has no room for its own figure. */
const MAP_SAYS_FROM = 0.04;

const SizeMap: FC<{ list: readonly Position[]; total: number }> = ({ list, total }) => {
  const columns = KINDS.map((k) => ({ ...k, rows: list.filter((p) => KIND_OF[p.group] === k.name && p.valueInrPaise > 0) }))
    .filter((k) => k.rows.length > 0)
    .map((k) => ({ ...k, sum: k.rows.reduce((s, p) => s + p.valueInrPaise, 0) }))
    .sort((a, b) => b.sum - a.sum);
  if (columns.length === 0) return null;
  return (
    <section class="sec c12">
      <header>
        <h2>What you hold, by size</h2>
        <ul class="key flat">
          {columns.map((c) => (
            <li>
              <i style={`--c:${c.colour}`} aria-hidden="true" />
              <span class="kn">{c.name}</span>
              <small>{share(c.sum, total)}</small>
            </li>
          ))}
        </ul>
      </header>
      <div class="map">
        {columns.map((c) => {
          const shown = c.rows.length > MAP_ROWS ? c.rows.slice(0, MAP_ROWS - 1) : c.rows;
          const rest = c.rows.slice(shown.length);
          const tile = (name: string, sum: number, href: string) => (
            <a href={href} style={`--c:${c.colour};--part:${(sum / c.sum).toFixed(4)};flex:${(sum / c.sum).toFixed(4)} 1 0`} title={`${name}, ${share(sum, total)}`}>
              <b>{name}</b>
              {sum / total >= MAP_SAYS_FROM ? <span>{share(sum, total)}</span> : null}
            </a>
          );
          return (
            <div style={`--of:${(c.sum / total).toFixed(4)};width:${((c.sum / total) * 100).toFixed(2)}%`}>
              {shown.map((p) => tile(plainName(p.name), p.valueInrPaise, `/wealth/${p.instrumentId}`))}
              {rest.length > 0 ? tile(`${rest.length} more`, rest.reduce((s, p) => s + p.valueInrPaise, 0), "#holdings") : null}
            </div>
          );
        })}
      </div>
    </section>
  );
};

export interface HoldingsList {
  positions: Position[];
  checked: ReadonlyMap<number, CheckedHolding>;
  /** A year of closes a holding, for its line. */
  year: ReadonlyMap<number, readonly number[]>;
  returns: ReadonlyMap<number, { text: string; cls: string }>;
  asOf: string;
  total: number;
}

const ToDo: FC<{ holding: CheckedHolding }> = ({ holding }) => {
  const { asks, says } = todoOf(holding);
  return <span class={`wants ${asks}`}>{says}</span>;
};

/** The five questions at the top of Wealth. `mix` is the family's split now, for the target under the first one. */
export interface Decisions {
  questions: readonly Question[];
  mix: Mix;
  target: Mix | null;
}

const Decide: FC<Decisions> = ({ questions, mix, target }) => {
  const asking = questions.filter((q) => q.asks !== "none").length;
  return (
    <section class="sec c12" id="decide">
      <header>
        <h2>What asks for a decision</h2>
        <span class="muted sm">{asking === 0 ? "nothing now" : `${asking} of ${questions.length}`}</span>
      </header>
      <ul class="ask5">
        {questions.map((q) => (
          <li class={q.asks}>
            <div>
              <b>{q.ask}</b>
              <small>{q.why}</small>
            </div>
            <span class="ans">{q.answer}</span>
            {q.key === "new" ? (
              <details>
                <summary>{target ? "Your target" : "Set it"}</summary>
                <MixForm mix={mix} target={target} back="wealth" />
              </details>
            ) : q.asks === "none" ? null : (
              <a href={q.instrumentId === undefined ? "#holdings" : `/wealth/${q.instrumentId}${q.key === "news" ? "#news" : ""}`}>{q.key === "news" ? "Read" : "See"}</a>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
};

const HoldingsSection: FC<HoldingsList & { title?: string }> = ({ positions: list, checked, year, returns, asOf, total, title = "Holdings" }) => (
  <section class="sec c12" id="holdings">
    <header>
      <h2>{title}</h2>
      {list.length > 0 ? <span class="muted sm">tap one for its price and checks</span> : null}
    </header>
    {list.length === 0 ? (
      <p class="empty">No investments here yet.</p>
    ) : (
      <div>
        <div class="hrow hhead" aria-hidden="true">
          <span>Name</span>
          <span class="x">1 year</span>
          <span class="num">Gain</span>
          <span class="num">Invested / now</span>
          <span class="wants">To do</span>
        </div>
        {list.map((p) => {
          const c = checked.get(p.instrumentId);
          const line = year.get(p.instrumentId);
          const gain = p.valueInrPaise - p.costInrPaise;
          const yearly = returns.get(p.instrumentId);
          const stale = daysBetween(p.priceDate, asOf) > STALE_PRICE_DAYS;
          return (
            <details class="hold1" id={`h-${p.instrumentId}`} data-load={`/wealth/${p.instrumentId}?part=row`}>
              <summary class="hrow">
                <span class="nm">
                  <b>{plainName(p.name)}</b>
                  <small>
                    {`${share(p.valueInrPaise, total)} of investments · ${p.platforms.join(", ")}`}
                    {stale ? <span class="warn">{` · price from ${dayMonth(p.priceDate)}`}</span> : null}
                  </small>
                </span>
                <span class="x">{line && line.length > 2 ? <Spark values={line} cls={(line.at(-1) as number) >= (line[0] as number) ? "gain" : "loss"} /> : null}</span>
                <span class={`num ${changeTone(gain)}`}>
                  <b class="fig">{signedInr(gain)}</b>
                  <small>{p.costInrPaise > 0 ? pct(gain / p.costInrPaise, true) : "no cost known"}</small>
                  {yearly ? <small class="x">{yearly.text}</small> : null}
                </span>
                <span class="num">
                  <small class="fig">{inr(p.costInrPaise)}</small>
                  <b class="fig">{inr(p.valueInrPaise)}</b>
                </span>
                {c ? <ToDo holding={c} /> : <span class="wants none" />}
              </summary>
              <div class="drop" data-into>
                <p class="muted">
                  <a class="link" href={`/wealth/${p.instrumentId}`}>Open its page</a>
                </p>
              </div>
            </details>
          );
        })}
        <p class="note">A holding asks for something only when it costs too much, is over your own limit, trails its index or has news against it. A falling price never does.</p>
      </div>
    )}
  </section>
);

/** The line beside one fund, and a tap for each of the others (the layout's script swaps just this). */
export const SamePicture: FC<{ result: StoredPeriod | undefined; chosen: string }> = ({ result, chosen: asked }) => {
  const chosen = drawnFund(result, asked);
  return (
  <div id="same">
    {result ? (
      <div class="fchips">
        {Object.keys(result.index).map((name) => (
          <a class="fchip" href={`/wealth?vs=${encodeURIComponent(name)}#same`} data-swap="same" aria-current={name === chosen ? "true" : undefined}>
            {name}
          </a>
        ))}
      </div>
    ) : null}
    <SameLine path={result?.path ?? []} chosen={chosen} />
  </div>
  );
};

/** One class or platform, reached from Home's split: what is in it, and what it returned. */
export interface PartOf {
  label: string;
  ret: ReturnRow | undefined;
  /** What net worth counts under this class, when that is more than these holdings. */
  netWorth: number | null;
}

/** Under a rupee apart, two sums differ only by rounding. */
const ROUNDING_PAISE = 100;

export const InvestmentsPage: FC<HoldingsList & { table: PeriodTable; scope: string; vs: string; decisions: Decisions; read: Child; part: PartOf | null }> = ({ table, scope, vs, decisions, read, part, ...held }) => {
  const { positions: list, asOf, total } = held;
  const value = list.reduce((s, p) => s + p.valueInrPaise, 0);
  const cost = list.reduce((s, p) => s + p.costInrPaise, 0);
  const all = table.find((t) => t.scopeKey === scope && t.period === "all")?.result;
  const head = (
    <>
      <p class="total fig">{inr(value)}</p>
      <p class="delta">
        <span class={`fig ${changeTone(value - cost)}`}>{signedInr(value - cost)}</span>
        {cost > 0 ? <span class={changeTone(value - cost)}>{pct((value - cost) / cost, true)}</span> : null}
        <span class="muted">on what you put in</span>
      </p>
    </>
  );
  if (part) {
    return (
      <div class="page full">
        <WealthTabs current="/wealth" />
        <div class="grid12">
          <section class="sec c12">
            <header>
              <h2>{part.label}</h2>
              <a class="link" href="/wealth">All investments</a>
            </header>
            {head}
            {part.netWorth !== null && Math.abs(part.netWorth - value) >= ROUNDING_PAISE ? (
              <p class="muted sm">
                Investments only. Net worth counts <span class="fig">{inr(part.netWorth)}</span> here, with what is under <a href="/wealth/assets">Other assets</a>.
              </p>
            ) : null}
            <ReturnsRecon ret={part.ret} asOf={asOf} undated={list.some((p) => p.group === "US stocks")} />
          </section>
          <HoldingsSection {...held} title={`Holdings in ${part.label}`} />
        </div>
      </div>
    );
  }
  return (
    <div class="page full">
      <WealthTabs current="/wealth" />
      <div class="grid12">
        <section class="sec c8">
          <header>
            <h2>Investments</h2>
            <span class="muted sm">{`as of ${dayMonth(asOf)}`}</span>
          </header>
          {head}
          <SamePicture result={all} chosen={vs} />
        </section>
        <section class="sec c4">
          <header>
            <h2>Against the index</h2>
          </header>
          <Behind table={table} scope={scope} />
          <RatesTable table={table} scope={scope} />
        </section>
        {list.length > 0 ? <Decide {...decisions} /> : null}
        {read ? <div class="c12 stack">{read}</div> : null}
        <SizeMap list={list} total={total} />
        <HoldingsSection {...held} />
        <MoreList
          items={[
            ["SIPs", "What goes in each month, the next date, and any that went missing", "/wealth/sips"],
            ["Returns, any dates", "Any holding or person, any period, against any index", "/wealth/returns"],
            ["Fund scorecard", "Each fund against its index and others of its kind", "/wealth/funds"],
            ["Inside your funds", "Biggest companies you own through them, and what overlaps", "/wealth/inside"],
            ["Buys and sales", "Every order, and where to add one no source reports", "/wealth/trades"],
            ["Your decisions", "What you decided, why, and how it turned out", "/wealth/decisions"],
            ["Target mix", "Your split against the one you set, if you want one", "/wealth/mix"],
          ]}
        />
      </div>
    </div>
  );
};

// ── One holding, opened in its row or on its own page ───────────

export interface HoldingLook {
  id: number;
  price: { date: string; value: number }[];
  currency: string;
  buys: string[];
  checked: CheckedHolding | undefined;
  /** Extra tax this year if all of it were sold today; null without buy dates. */
  sale: SaleTax | null;
  position: Position | undefined;
}

export const PriceLine: FC<{ look: HoldingLook }> = ({ look }) => (
  <div class="chart">
    <PriceChart points={look.price} buys={look.buys} currency={look.currency} label="Price over the past year, with the days it was bought" />
  </div>
);

export const CheckLines: FC<{ checked: CheckedHolding | undefined }> = ({ checked }) =>
  checked ? (
    <ul class="lines">
      {checked.checks.list.map((c) => (
        <li>
          <Ico name={c.mark === null ? "info" : c.mark ? "check" : "warn"} cls={c.mark === null ? "muted" : c.mark ? "gain" : "warn"} />
          <span>
            <b>{c.label}</b>
            <br />
            <span class="muted">{c.label === "News" && checked.story ? <a href={checked.story.url} rel="noreferrer">{c.says}</a> : c.says}</span>
          </span>
        </li>
      ))}
    </ul>
  ) : (
    <p class="empty">No checks yet.</p>
  );

/** What selling all of it today would add to this year's tax. */
export const SaleText: FC<{ sale: SaleTax | null }> = ({ sale }) =>
  sale === null ? (
    <>
      <b>Can't tell</b>
      <small class="muted">its buy dates aren't known</small>
    </>
  ) : (
    <>
      <b class="fig">{sale.tax < 1 ? "No tax" : `${inr(paise(sale.tax))} tax`}</b>
      <small class="muted">
        on a gain of <span class="fig">{signedInr(paise(sale.gain))}</span>
        {sale.nextLong ? `; more units turn long-term ${dayMonth(sale.nextLong)}` : ""}
      </small>
    </>
  );

export const HoldingFacts: FC<{ look: HoldingLook }> = ({ look: { position: p, checked, sale } }) => (
  <div class="facts">
    {checked ? (
      <div>
        <span>Share of your investments</span>
        <b>{pct(checked.share, false, checked.share < 0.1 ? 1 : 0)}</b>
      </div>
    ) : null}
    {p ? (
      <div>
        <span>Units</span>
        <b class="fig">{units(p.quantity)}</b>
      </div>
    ) : null}
    {p && p.quantity > 0 && p.costInrPaise > 0 ? (
      <div>
        <span>Average cost, price now</span>
        <b>{`${unitPrice(p.costInrPaise / 100 / p.quantity, "INR")}, ${unitPrice(p.price, p.currency)}`}</b>
      </div>
    ) : null}
    <div>
      <span>If you sold it all today</span>
      <SaleText sale={sale} />
    </div>
  </div>
);

/** Inside its own row on Wealth. */
export const HoldingRowPart: FC<{ look: HoldingLook }> = ({ look }) => (
  <div class="drop" data-part>
    <div class="two">
      <div>
        <PriceLine look={look} />
        <HoldingFacts look={look} />
      </div>
      <div>
        {look.checked && look.checked.verdict.word !== "none" ? <VerdictLine verdict={look.checked.verdict} /> : null}
        <CheckLines checked={look.checked} />
        <More href={`/wealth/${look.id}`}>Everything on this holding</More>
      </div>
    </div>
  </div>
);

// ── Other assets ────────────────────────────────────────────────

export const AssetsPage: FC<{ snapshot: NetWorthSnapshot | null; invested: ReadonlyMap<string, number>; assets: AssetsView; personId: string | null; readings: Record<string, Reading>; said: Child; list: Child; add: Child }> = ({ snapshot, invested, assets, personId, readings, said, list, add }) => {
  // What is held in funds and shares is on the Investments tab: only the rest of a class (gold coins, not a gold fund) counts here.
  const parts = (snapshot?.byAssetClass ?? [])
    .map((k) => ({ label: k.label, key: k.key, minor: k.valueInrPaise - (invested.get(k.key) ?? 0) }))
    .filter((k) => Math.abs(k.minor) >= ROUNDING_PAISE)
    .sort((a, b) => b.minor - a.minor);
  const mine = assets.deposits.filter((d) => d.status === "active" && (personId === null || d.personId === personId));
  const open = rateRows(readings).filter((r) => !r.minAge && r.metric !== "ss_ssy");
  const fd = open.find((r) => r.metric === "bank_fd_high");
  const savings = readings.bank_savings;
  const rates = [
    ...mine.map((d) => ({ label: `Yours: ${d.institution}`, value: d.ratePct, text: `${d.ratePct.toFixed(2)}%`, own: true })),
    ...open.filter((r) => ["ss_nsc", "ss_td_1y", "tbill_364d"].includes(r.metric)).map((r) => ({ label: `${r.name}, ${r.meta}`, value: r.rate, text: `${r.rate.toFixed(2)}%` })),
    ...(fd ? [{ label: "Bank FDs over a year, best big bank", value: fd.rate, text: `${fd.rate.toFixed(2)}%` }] : []),
    ...(savings ? [{ label: "Savings account", value: savings.value, text: `${savings.value.toFixed(2)}%` }] : []),
  ].sort((a, b) => b.value - a.value);
  return (
    <div class="page full">
      <WealthTabs current="/wealth/assets" />
      <div class="grid12">
        {parts.length > 0 ? (
          <section class="sec c7">
            <header>
              <h2>Besides investments</h2>
              <span class="muted sm">as net worth counts it</span>
            </header>
            <SplitBar parts={parts.map((p) => ({ label: p.label, minor: p.minor, colour: classColour(p.key) }))} />
          </section>
        ) : null}
        <section class={parts.length > 0 ? "sec c5" : "sec c12"}>
          <header>
            <h2>{mine.length > 0 ? "Is your deposit rate good?" : "What deposits pay now"}</h2>
            <More href="/markets#rates">All rates</More>
          </header>
          {rates.length === 0 ? <p class="empty">Rates come with the next nightly run (8 am).</p> : <Bars rows={rates} />}
          <p class="note">{`Interest a year, before tax. Banks' deposits are insured up to ${compactInr(DICGC_COVER * 100)} a person at each bank.`}</p>
        </section>
        <div class="c12 stack">
          {said}
          {list}
          {add}
        </div>
      </div>
    </div>
  );
};

export const InsurancePage: FC<{ said: Child; policies: Child; add: Child }> = ({ said, policies, add }) => (
  <div class="page">
    <WealthTabs current="/wealth/insurance" />
    {said}
    {policies}
    <p class="note">A policy's value is never counted in net worth.</p>
    {add}
    <p class="note">
      <a href="/wealth/sheet">Family sheet</a>: every account, deposit and policy on paper, for whoever may need to find it.
    </p>
  </div>
);

// ── Before you buy: what is being watched ───────────────────────

export const checkHref = (subject: string) =>
  subject.startsWith("mf:") ? `/wealth/check?fund=${encodeURIComponent(subject.slice(3))}` : `/wealth/check?where=${/\.(NS|BO)$/.test(subject) ? "in" : "us"}&q=${encodeURIComponent(subject.replace(/^yahoo:/, "").replace(/\.NS$/, ""))}`;

export const WatchingSection: FC<{ list: readonly Watched[] }> = ({ list }) => (
  <Section id="watching" title="Watching" meta="not held">
    {list.length === 0 ? (
      <p class="empty">Nothing yet. Look something up and keep it here to come back to its record.</p>
    ) : (
      <ul class="lines plain">
        {list.map((w) => (
          <li>
            <a class="link" href={checkHref(w.subject)}>{plainName(w.name)}</a>
            <form method="post" action="/wealth/watching">
              <input type="hidden" name="subject" value={w.subject} />
              <button type="submit" class="ghost" name="off" value="1" aria-label={`Stop watching ${w.name}`}>Stop watching</button>
            </form>
          </li>
        ))}
      </ul>
    )}
  </Section>
);

export const WatchForm: FC<{ subject: string; name: string; watched: boolean }> = ({ subject, name, watched }) => (
  <form method="post" action="/wealth/watching">
    <input type="hidden" name="subject" value={subject} />
    <input type="hidden" name="name" value={name} />
    {watched ? <button type="submit" class="btn-line" name="off" value="1">Stop watching</button> : <button type="submit" class="btn-line">Watch it without buying</button>}
  </form>
);

// ── The pages under More ────────────────────────────────────────

export const SipsPage: FC<{ sips: readonly Sip[]; invested: Child; today: string }> = ({ sips, invested, today }) => {
  const month = sips.reduce((s, x) => s + x.monthMinor, 0);
  const late = sips.filter((x) => x.late > 0);
  return (
    <div class="page">
      <Section title="Regular buys" meta={sips.length > 0 ? <>{"last 30 days "}<span class="fig">{inr(month)}</span></> : undefined}>
        {sips.length === 0 ? (
          <p class="empty">No fund or share has been bought in a steady rhythm lately.</p>
        ) : (
          <ul class="lines">
            {sips.map((s) => (
              <li>
                <Ico name={s.late > 0 ? "warn" : "check"} cls={s.late > 0 ? "warn" : "gain"} />
                <span>
                  <a href={`/wealth/${s.instrumentId}`}>
                    <b>{plainName(s.name)}</b>
                  </a>
                  <br />
                  <span class="muted">{s.late > 0 ? `Usually here by ${dayMonth(s.next)}; no units yet` : `Last ${dayMonth(s.last)}, next about ${dayMonth(s.next)}`}</span>
                </span>
                <span class="num">
                  <b class="fig">{inr(s.usualMinor)}</b>
                  <br />
                  <span class="muted">{`a ${s.every}`}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <p class="note">
          {late.length > 0 ? "The money may have left the bank with the units still to come: they show a few working days later. " : ""}
          No source lists SIPs, so these are read off your own buys, and the dates ahead are when the next one would usually show. US buys through INDmoney come without dates and aren't here.
        </p>
      </Section>
      {invested}
      <p class="note">{`As of ${longDate(today)}. A SIP is changed or stopped where it was set up; Counterfoil only reads.`}</p>
    </div>
  );
};

export const FundsPage: FC<{ cards: readonly FundCard[]; held: ReadonlyMap<number, number> }> = ({ cards, held }) => {
  const list = cards.filter((c) => held.has(c.instrumentId)).sort((a, b) => (held.get(b.instrumentId) ?? 0) - (held.get(a.instrumentId) ?? 0));
  return (
    <div class="page">
      <Section title="Each fund against its index">
        {list.length === 0 ? (
          <p class="empty">No fund's record is in yet. Records are read each night for the funds held.</p>
        ) : (
          <div>
            {list.map((f) => {
              const three = f.return3y !== null && (f.benchmarkTri3y ?? f.benchmark3y) !== null;
              const fund = three ? f.return3y : f.return1y;
              const index = three ? (f.benchmarkTri3y ?? f.benchmark3y) : (f.benchmarkTri1y ?? f.benchmark1y);
              const gap = fund !== null && index !== null ? fund - index : null;
              return (
                <details class="hold1" id={`f-${f.instrumentId}`}>
                  <summary class="hrow fund">
                    <span class="nm">
                      <b>{plainName(f.name)}</b>
                      <small>{[f.category, f.categoryRank3y !== null && f.categoryCount3y !== null ? `${f.categoryRank3y} of ${f.categoryCount3y} in its category` : null].filter(Boolean).join(" · ")}</small>
                    </span>
                    <span class="num">
                      <b>{fund === null ? "—" : pct(fund, true)}</b>
                      <small>{index === null ? "no index" : `index ${pct(index, true)}`}</small>
                    </span>
                    <span class={`num ${gap === null ? "muted" : changeTone(gap * 1e4)}`}>
                      <b>{gap === null ? "—" : `${Math.abs(gap * 100).toFixed(1)} points ${gap < 0 ? "behind" : "ahead"}`}</b>
                      <small>{three ? "a year, 3 years" : "1 year"}</small>
                    </span>
                  </summary>
                  <div class="drop">
                    <FundScorecard f={f} />
                    <More href={`/wealth/${f.instrumentId}`}>Everything on this fund</More>
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </Section>
    </div>
  );
};

export const InsidePage: FC<{ overlap: FundOverlap | null; credit: string }> = ({ overlap, credit }) => (
  <div class="page">
    {overlap && overlap.funds > 0 && overlap.month ? (
      <OverlapSections overlap={overlap} credit={credit} />
    ) : (
      <Section title="Inside your funds">
        <p class="empty">The funds' own holdings aren't in yet. They are published once a month.</p>
      </Section>
    )}
    <p class="note">This looks at the whole family's funds together.</p>
  </div>
);

export const TradesPage: FC<{ trades: readonly (TradeRow & { instrumentId: number; name: string })[]; form: TradeForm; said: string | null; error?: string; today: string }> = ({ trades, form, said, error, today }) => {
  const byMonth = new Map<string, (typeof trades)[number][]>();
  for (const t of trades) byMonth.set(t.date.slice(0, 7), [...(byMonth.get(t.date.slice(0, 7)) ?? []), t]);
  const months = [...byMonth];
  return (
    <div class="page">
      {said || error ? (
        <p id="saved" class={error ? "flash error" : "flash"} role={error ? "alert" : "status"}>
          {error ?? said}
        </p>
      ) : null}
      <Section title="Buys and sales" meta={trades.length > 0 ? `${trades.length}, newest first` : undefined}>
        {trades.length === 0 ? (
          <p class="empty">No orders yet.</p>
        ) : (
          months.map(([month, rows], i) => (
            <details class="grp ordm" open={i < 3}>
              <summary>
                <Ico name="down" cls="sm" />
                <b>{shortMonthYear(month)}</b>
                <span class="muted">{`${rows.length} order${rows.length === 1 ? "" : "s"}`}</span>
              </summary>
              <Table
                head={["What", "Units", "Price", "Amount"]}
                rows={rows.map((t) => [
                  <>
                    <a href={`/wealth/${t.instrumentId}`}>{plainName(t.name)}</a>
                    <small>{`${t.kind === "sell" ? "Sold" : "Bought"} ${dayMonth(t.date)}, ${t.platform}`}</small>
                  </>,
                  <span class="money">{units(t.quantity)}</span>,
                  t.price === null ? "—" : unitPrice(t.price, t.currency),
                  <span class={`money ${t.kind === "sell" ? "gain" : ""}`}>{t.currency === "INR" ? inr(t.amountMinor) : `${t.currency} ${(t.amountMinor / 100).toFixed(2)}`}</span>,
                ])}
              />
            </details>
          ))
        )}
        <p class="note">US buys through INDmoney aren't here: it reports only units and what they cost. Each holding's page has its units by buy date.</p>
      </Section>
      <Section id="add" title="Add an order" meta="only what no source reports">
        <div class="panel">
          <TradeForms form={form} today={today} />
        </div>
      </Section>
    </div>
  );
};

/** What was invested, booked and made, then the same by person, class and platform: above Returns, any dates. */
export const ReturnsTop: FC<{ ret: ReturnRow | undefined; returns: ReturnRow[]; personId: string | null; asOf: string; undated: boolean }> = ({ ret, returns, personId, asOf, undated }) => {
  const by = (kind: "asset_class" | "platform") => returnRowsBy(returns, kind, personId, asOf);
  const classes = by("asset_class");
  const platforms = by("platform");
  const tabs = [
    ...(personId === null && returns.some((r) => r.scope === "person") ? [{ key: "person", label: "Person", heading: "By person", body: personReturnRows(returns, asOf) }] : []),
    ...(classes ? [{ key: "class", label: "Class", heading: "By asset class", body: classes }] : []),
    ...(platforms ? [{ key: "platform", label: "Platform", heading: "By platform", body: platforms }] : []),
  ];
  return (
    <>
      <Section title="All of it">
        <ReturnsRecon ret={ret} asOf={asOf} undated={undated} />
      </Section>
      {tabs.length > 0 ? <Split id="returns" title="Returns by" legend="Returns by" tabs={tabs} /> : null}
      <p class="note">XIRR is the yearly rate that makes every buy, every sale and today's value add up. It counts gains already booked, so it can be above zero while what you hold is below its cost.</p>
    </>
  );
};
