import type { Child, FC } from "hono/jsx";
import { SLEEVES, type Mix, type Sleeve } from "../analysis/advice";
import { checkPoints, shareAfter } from "../analysis/check";
import type { InvestedMonth, PathPoint } from "../analysis/period";
import type { CheckResult, FundHit } from "../db/check";
import { ACTIONS, VERDICTS, type Action, type Decision, type DecisionCheck } from "../db/decisions";
import { FAMILY, INVESTED_GROUPS, MAIN_INDEX, PERIODS, type Period, type PeriodAnswer, type PeriodAsk, type PeriodTable, type StoredPeriod } from "../db/periods";
import type { TradeForm } from "../db/portfolio";
import { ASSET_CLASS_LABELS } from "../db/queries";
import { DAYS_PER_YEAR } from "../lib/dates";
import { OWN_KINDS, type OwnKind } from "../valuation/own";
import { ColumnChart, Ico, Legend, LineChart } from "./charts";
import { changeTone, dayMonth, inr, longDate, monthName, monthYear, pct, signedInr, unitPrice } from "./format";
import { AddForm, CLASS_COLOURS, Figs, Section, type Person } from "./pages";
import { PersonSelect } from "./typed";

// The pages under Wealth: returns against an index, the check before buying, and the decision log; and the forms
// for what only its owner can tell.

const WEALTH_TABS = [
  { href: "/wealth", label: "Investments" },
  { href: "/wealth/assets", label: "Other assets" },
  { href: "/wealth/insurance", label: "Insurance" },
  { href: "/wealth/check", label: "Before you buy" },
] as const;

export const WealthTabs: FC<{ current: (typeof WEALTH_TABS)[number]["href"] }> = ({ current }) => (
  <nav class="subnav" aria-label="Wealth">
    <div class="range">
      {WEALTH_TABS.map((p) => (
        <a href={p.href} aria-current={p.href === current ? "page" : undefined}>
          {p.label}
        </a>
      ))}
    </div>
  </nav>
);

// ── Returns ─────────────────────────────────────────────────────

/** A year or more reads as a yearly rate; less, as what it made over the period itself. */
const rateOf = (r: { yearly: number | null; overPeriod: number | null }, days: number) => (days >= DAYS_PER_YEAR ? r.yearly : r.overPeriod);
const rateText = (rate: number | null) => (rate === null ? "—" : pct(rate, true));
const toneOf = (n: number | null) => (n === null ? "muted" : changeTone(n * 1e4));

/** How a sentence names what stands in for an index: a real fund's price, costs and dividends in it. */
const FUND_WORDS: Record<string, string> = { "S&P 500": "an S&P 500 fund", Gold: "a gold fund" };
const fundWords = (name: string) => FUND_WORDS[name] ?? `a ${name} fund`;
const leftOutText = (n: number) => (n > 0 ? ` ${n} holding${n === 1 ? "" : "s"} without buy dates left out on both sides.` : "");

/** The fund asked for, or the first there is when that one was left out for want of a price. */
export const drawnFund = (result: StoredPeriod | undefined, asked: string) => (!result || result.index[asked] ? asked : (Object.keys(result.index)[0] ?? asked));

/** The investments' line beside the same money in one fund. */
export const SameLine: FC<{ path: readonly PathPoint[]; chosen: string }> = ({ path, chosen }) =>
  path.length > 2 ? (
    <div class="chart">
      <LineChart
        points={path.map((p) => ({ date: p.date, valueInrPaise: p.paise }))}
        name="You"
        compare={{ label: `Same money in ${fundWords(chosen)}`, values: path.map((p) => p.index[chosen] ?? null) }}
        label={`Your investments beside the same money in ${fundWords(chosen)}`}
      />
    </div>
  ) : (
    <p class="empty">The line is drawn after the next nightly run (8 am).</p>
  );

/** What was put in, on the same days, in each fund: what it would be now. A tap on one draws it (the layout's script). */
export const SameMoney: FC<{ result: StoredPeriod | undefined; chosen: string }> = ({ result, chosen: asked }) => {
  const chosen = drawnFund(result, asked);
  const same = result?.index[chosen];
  if (!result || !same) return <p class="empty" id="same">Worked out in the next nightly run (8 am).</p>;
  const ahead = (worth: number) => result.endPaise - worth;
  const words = (gap: number) => (gap < 0 ? "behind" : "ahead");
  return (
    <div id="same">
      <p class="mid">
        {inr(Math.abs(ahead(same.endPaise)))} <small>{`${words(ahead(same.endPaise))} ${ahead(same.endPaise) < 0 ? "" : "of "}${fundWords(chosen)}`}</small>
      </p>
      <p class="muted sm">{`Everything put in since ${longDate(result.from)}, on the same days, in each fund instead.${leftOutText(result.leftOut.length)}`}</p>
      <SameLine path={result.path ?? []} chosen={chosen} />
      <table class="data cmpt same">
        <thead>
          <tr>
            <th scope="col">Same money in <small class="muted">tap one to draw it</small></th>
            <th scope="col" class="num">Now</th>
            <th scope="col" class="num">You are</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Your investments</th>
            <td class="num fig">{inr(result.endPaise)}</td>
            <td />
          </tr>
          {Object.entries(result.index).map(([name, r]) => (
            <tr>
              <th scope="row">
                <a href={`/?vs=${encodeURIComponent(name)}#same`} data-swap="same" aria-current={name === chosen ? "true" : undefined}>
                  {name}
                </a>
              </th>
              <td class="num fig">{inr(r.endPaise)}</td>
              <td class={`num ${changeTone(ahead(r.endPaise))}`}>
                <span class="fig">{inr(Math.abs(ahead(r.endPaise)))}</span> {words(ahead(r.endPaise))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

/** How far the investments are from the same money in the main fund, since the start. */
export const Behind: FC<{ table: PeriodTable; scope: string }> = ({ table, scope }) => {
  const all = table.find((t) => t.scopeKey === scope && t.period === "all")?.result;
  const same = all?.index[MAIN_INDEX];
  if (!all || !same) return null;
  const ahead = all.endPaise - same.endPaise;
  return (
    <>
      <p class="mid">
        <span class="fig">{inr(Math.abs(ahead))}</span> <small>{`${ahead < 0 ? "behind" : "ahead of"} ${fundWords(MAIN_INDEX)}`}</small>
      </p>
      <p class="muted sm">{`The same money, put in and taken out on the same days since ${longDate(all.from)}.${leftOutText(all.leftOut.length)}`}</p>
    </>
  );
};

/** What you made beside each fund, over the usual periods. */
export const RatesTable: FC<{ table: PeriodTable; scope: string }> = ({ table, scope }) => {
  const rows = (Object.keys(PERIODS) as Period[]).flatMap((period) => table.filter((t) => t.scopeKey === scope && t.period === period));
  const main = rows.find((r) => r.period === "all") ?? rows[0];
  if (!main) return <p class="empty">Worked out in the next nightly run (8 am).</p>;
  return (
    <table class="data cmpt">
      <thead>
        <tr>
          <th scope="col">Return</th>
          {rows.map(({ period, result }) => (
            <th scope="col" class="num">
              {PERIODS[period]}
              <small>{result.days >= DAYS_PER_YEAR ? "a year" : "in all"}</small>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">You</th>
          {rows.map(({ result }) => (
            <td class={`num ${toneOf(rateOf(result, result.days))}`}>{rateText(rateOf(result, result.days))}</td>
          ))}
        </tr>
        {Object.keys(main.result.index).map((name) => (
          <tr>
            <th scope="row">{name}</th>
            {rows.map(({ result }) => {
              const index = result.index[name];
              return <td class="num">{index ? rateText(rateOf(index, result.days)) : "—"}</td>;
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
};

/** Each person's rate over each period: a small table, family last. */
const EachPerson: FC<{ table: PeriodTable; people: Person[] }> = ({ table, people }) => {
  const scopes = [...people.map((p) => ({ key: p.id, name: p.displayName })), { key: FAMILY, name: "Family" }].filter((s) => table.some((t) => t.scopeKey === s.key));
  if (scopes.length < 3) return null;
  return (
    <Section title="Each person" meta="a year; under a year, in all">
      <div class="panel">
        <div class="xscroll">
        <table class="data cmpt">
          <thead>
            <tr>
              <th scope="col">Who</th>
              {Object.values(PERIODS).map((label) => (
                <th scope="col" class="num">{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {scopes.map((s) => (
              <tr class={s.key === FAMILY ? "sum" : undefined}>
                <th scope="row">{s.name}</th>
                {(Object.keys(PERIODS) as Period[]).map((period) => {
                  const r = table.find((t) => t.scopeKey === s.key && t.period === period)?.result;
                  const rate = r ? rateOf(r, r.days) : null;
                  return <td class={`num ${toneOf(rate)}`}>{rateText(rate)}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    </Section>
  );
};

const GROUP_COLOURS: Record<(typeof INVESTED_GROUPS)[number], string> = { India: CLASS_COLOURS.equity as string, US: CLASS_COLOURS.cash as string, Gold: CLASS_COLOURS.gold as string, Other: CLASS_COLOURS.crypto as string };

export const InvestedSection: FC<{ months: InvestedMonth[]; seenFrom: string | null; fundedOn: string | null }> = ({ months, seenFrom, fundedOn }) => {
  const groups = INVESTED_GROUPS.filter((g) => months.some((m) => (m.bought[g] ?? 0) > 0));
  // The month under way is part of a month: it stays out of the average.
  const full = months.slice(0, -1);
  const began = full.findIndex((m) => m.boughtPaise > 0);
  const counted = began < 0 ? [] : full.slice(began);
  const average = counted.length > 0 ? counted.reduce((s, m) => s + m.boughtPaise, 0) / counted.length : 0;
  const out = months.reduce((s, m) => s + m.takenOutPaise, 0);
  return (
    <Section id="invested" title="Invested each month" meta={average > 0 ? `${inr(average)} a month on average` : undefined}>
      {groups.length === 0 ? (
        <div class="panel">
          <p class="empty">Nothing bought in the last {months.length} months.</p>
        </div>
      ) : (
        <div class="chart">
          <Legend items={groups.map((g) => ({ label: g, colour: GROUP_COLOURS[g] }))} />
          <ColumnChart
            label="Money invested each month"
            head="All"
            columns={months.map((m, i) => ({
              label: monthName(`${m.month}-01`),
              tableLabel: monthYear(`${m.month}-01`),
              valueInrPaise: m.boughtPaise,
              current: i === months.length - 1,
              parts: groups.map((g) => ({ label: g, valueInrPaise: m.bought[g] ?? 0, colour: GROUP_COLOURS[g] })),
            }))}
          />
        </div>
      )}
      <p class="note">
        What you bought, before anything sold.{out > 0 ? <> Sold over the same months: <span class="fig">{inr(out)}</span>.</> : null}
        {fundedOn
          ? ` INDmoney gives no buy dates: what was held when Counterfoil first read it counts from the day its money left the bank, ${longDate(fundedOn)}.`
          : seenFrom
            ? ` INDmoney gives no buy dates, so US buys show only from ${longDate(seenFrom)}, when Counterfoil first saw them.`
            : ""}
      </p>
    </Section>
  );
};

/** `money`: rupees, hidden with the other amounts. */
const Row: FC<{ label: Child; you: Child; index?: Child; money?: boolean }> = ({ label, you, index, money = true }) => (
  <tr>
    <th scope="row">{label}</th>
    <td class="num">{money ? <span class="fig">{you}</span> : you}</td>
    <td class="num">{money && index !== "—" ? <span class="fig">{index}</span> : index}</td>
  </tr>
);

const Answer: FC<{ answer: PeriodAnswer }> = ({ answer }) => {
  const { result: r, path, leftOut } = answer;
  const same = r.index[MAIN_INDEX];
  const rate = rateOf(r, r.days);
  return (
    <>
      <div class="panel">
        <table class="data cmpt">
          <thead>
            <tr>
              <th scope="col">{`${longDate(r.from)} to ${longDate(r.to)}`}</th>
              <th scope="col" class="num">You</th>
              <th scope="col" class="num">{MAIN_INDEX}</th>
            </tr>
          </thead>
          <tbody>
            <Row label="Worth at the start" you={inr(r.startPaise)} index={inr(r.startPaise)} />
            <Row label="Put in" you={inr(r.inPaise)} index={inr(r.inPaise)} />
            <Row label="Taken out, with dividends" you={inr(r.outPaise)} index={inr(r.outPaise)} />
            <Row label="Worth at the end" you={inr(r.endPaise)} index={same ? inr(same.endPaise) : "—"} />
            <Row label="Gain" you={<span class={changeTone(r.gainPaise)}>{signedInr(r.gainPaise)}</span>} index={same ? signedInr(r.gainPaise + same.endPaise - r.endPaise) : "—"} />
            <Row money={false} label={r.days >= DAYS_PER_YEAR ? "Yearly rate" : "Return over the period"} you={<span class={toneOf(rate)}>{rateText(rate)}</span>} index={same ? rateText(rateOf(same, r.days)) : "—"} />
          </tbody>
        </table>
      </div>
      {path.length > 2 ? <SameLine path={path} chosen={MAIN_INDEX} /> : null}
      {leftOut.length > 0 ? (
        <p class="note">
          ⚠ Left out of both sides: {leftOut.join(", ")}. {answer.seenFrom ? `Their buy dates are not known; from ${longDate(answer.seenFrom)} on they count. ` : ""}
        </p>
      ) : null}
    </>
  );
};

export const ReturnsPage: FC<{
  table: PeriodTable;
  people: Person[];
  personId: string | null;
  ask: PeriodAsk;
  today: string;
  answer: PeriodAnswer | null;
  /** What was invested, booked and made in all. */
  top: Child;
  error?: string;
}> = ({ table, people, personId, ask, today, answer, top, error }) => (
  <div class="page">
    {answer && answer.options.holdings.length === 0 ? (
      <div class="panel">
        <p class="empty">{personId ? `No investments in ${people.find((p) => p.id === personId)?.displayName ?? "this person"}'s name.` : "No investments yet."}</p>
      </div>
    ) : (
      <>
    <Section title="You against the index" meta={personId ? people.find((p) => p.id === personId)?.displayName : "Family"}>
      <div class="panel">
        <div class="foot lead">
          <Behind table={table} scope={personId ?? FAMILY} />
        </div>
        <RatesTable table={table} scope={personId ?? FAMILY} />
      </div>
      <p class="note">Each is a real fund's price (UTI Nifty 50, Motilal Oswal S&amp;P 500, ICICI Prudential Nasdaq 100, SBI Gold), in rupees, with its costs and dividends in it. A year or more shows the yearly rate (XIRR).</p>
    </Section>
    {personId ? null : <EachPerson table={table} people={people} />}
    <Section id="any" title="Any dates, any holding">
      {error ? <p class="flash error" role="alert">{error}</p> : null}
      <form class="quick panel pad" method="get" action="/wealth/returns#any">
        <div class="pair">
          <label>From<input type="date" name="from" required value={ask.from} max={today} /></label>
          <label>To<input type="date" name="to" required value={ask.to} max={today} /></label>
        </div>
        <div class="pair">
          <label>
            Type
            <select name="class">
              <option value="">All</option>
              {(answer?.options.classes ?? []).map((k) => (
                <option value={k} selected={k === ask.assetClass}>{ASSET_CLASS_LABELS[k] ?? k}</option>
              ))}
            </select>
          </label>
          <label>
            Platform
            <select name="platform">
              <option value="">All</option>
              {(answer?.options.platforms ?? []).map((k) => (
                <option value={k} selected={k === ask.platform}>{k}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Holding
          <select name="holding">
            <option value="">All, sold ones too</option>
            {(answer?.options.holdings ?? []).map((h) => (
              <option value={String(h.id)} selected={h.id === ask.instrumentId}>{h.name}</option>
            ))}
          </select>
        </label>
        <div class="actions">
          <button type="submit">Work it out</button>
        </div>
      </form>
      {answer ? <Answer answer={answer} /> : <p class="empty">No buys with dates yet.</p>}
    </Section>
    {top}
      </>
    )}
  </div>
);

// ── Target mix, drawn ───────────────────────────────────────────

/** Now against target for each sleeve: the bar is now, the tick is the target, and the gap is in rupees. */
export const MixBars: FC<{ mix: Mix; target: Mix | null; total: number }> = ({ mix, target, total }) => {
  const sleeves = Object.keys(SLEEVES) as Sleeve[];
  const width = (x: number) => `${(x * 100).toFixed(1)}%`;
  const furthest = target ? sleeves.reduce((a, b) => (target[b] - mix[b] > target[a] - mix[a] ? b : a)) : null;
  return (
    <>
      <ol class="meters mixbars">
        {sleeves.map((s) => {
          const gap = target ? Math.round((target[s] - mix[s]) * total * 100) : null;
          return (
            <li class="mrow">
              <span class="mline">
                <span class="name">{SLEEVES[s]}</span>
                <span class="val">{gap === null ? "" : Math.abs(gap) < 100 ? "on target" : <>{inr(Math.abs(gap))} <small>{gap > 0 ? "short" : "over"}</small></>}</span>
                <span class="pct">{`${Math.round(mix[s] * 100)}%`}{target ? <small>{` of ${Math.round(target[s] * 100)}%`}</small> : null}</span>
              </span>
              <span class="meter tall" aria-hidden="true">
                <span style={`width:${width(mix[s])}`} />
                {target ? <i style={`left:${width(target[s])}`} /> : null}
              </span>
            </li>
          );
        })}
      </ol>
      {furthest && target && target[furthest] - mix[furthest] > 0.005 ? <p class="foot">{SLEEVES[furthest]} is furthest below your target: new money there moves the mix back without selling.</p> : null}
    </>
  );
};

/**
 * What ₹20,000 a month from July 2007 to October 2026 became in three mixes held throughout, after tax, from the rule lab
 * (rules/reports/allocation.md). History, not a forecast.
 */
export const MIX_PAST = [
  { label: "India 60, US 15, gold 10, debt 15", yearly: "10.9%", fall: "37%", under: "27 months" },
  { label: "All Nifty 50", yearly: "9.8%", fall: "55%", under: "69 months" },
  { label: "All US shares", yearly: "16.8%", fall: "36%", under: "37 months" },
];

export const MixPast: FC = () => (
  <details class="tview">
    <summary>
      <Ico name="down" cls="sm" />
      How mixes did, 2007 to 2026
    </summary>
    <div class="xscroll">
    <table class="data">
      <thead>
        <tr>
          <th scope="col">A monthly SIP in</th>
          <th scope="col" class="num">A year</th>
          <th scope="col" class="num">Worst fall</th>
          <th scope="col" class="num">Longest under water</th>
        </tr>
      </thead>
      <tbody>
        {MIX_PAST.map((m) => (
          <tr>
            <th scope="row">{m.label}</th>
            <td class="num">{m.yearly}</td>
            <td class="num">{m.fall}</td>
            <td class="num">{m.under}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
    <p class="note">After tax, from Counterfoil's own test. US shares led these 19 years; nothing says they lead the next. The numbers are yours to choose: Counterfoil is not a licensed adviser.</p>
  </details>
);

// ── Before you buy ──────────────────────────────────────────────

export interface CheckAsk {
  q: string;
  where: "fund" | "in" | "us";
  amount: number;
}

const Figure: FC<{ label: string; value: string; index?: string; cls?: string }> = ({ label, value, index, cls }) => (
  <tr>
    <th scope="row">{label}</th>
    <td class={`num ${cls ?? ""}`}>{value}</td>
    <td class="num muted">{index ?? ""}</td>
  </tr>
);
const perYear = (x: number | null) => (x === null ? "—" : pct(x, true));

const CheckAnswer: FC<{ result: CheckResult; subject: string; people: Person[]; personId: string | null }> = ({ result, subject, people, personId }) => {
  const { facts: f, price, category, holdingsMonth } = result;
  const points = checkPoints(f);
  const against = points.filter((p) => p.side === "against");
  const know = points.filter((p) => p.side === "know");
  const list = (rows: typeof points) => (
    <ul class="panel bullets">
      {rows.map((p) => (
        <li>{p.text}.</li>
      ))}
    </ul>
  );
  return (
    <>
      <Section title={f.name} meta={`${unitPrice(price.value, price.currency)} · ${dayMonth(price.date)}`}>
        {category ? <p class="note">{category}</p> : null}
        <div class="panel">
          <table class="data cmpt">
            <thead>
              <tr>
                <th scope="col">Its record</th>
                <th scope="col" class="num">A year</th>
                <th scope="col" class="num">{f.indexName}</th>
              </tr>
            </thead>
            <tbody>
              <Figure label="1 year" value={perYear(f.stats.return1y)} index={perYear(f.stats.benchmark1y)} />
              <Figure label="3 years" value={perYear(f.stats.return3y)} index={perYear(f.stats.benchmark3y)} />
              <Figure label="5 years" value={perYear(f.stats.return5y)} index={perYear(f.stats.benchmark5y)} />
              {f.worstFall ? <Figure label={`Worst fall, ${f.worstFall.years} year${f.worstFall.years === 1 ? "" : "s"}`} value={pct(-Math.abs(f.worstFall.share))} cls="loss" /> : null}
              {f.amount > 0 ? <Figure label="Share of your investments after" value={pct(shareAfter(f))} /> : null}
            </tbody>
          </table>
        </div>
        {f.kind === "stock" && price.currency !== "INR" ? <p class="note">Its own returns are in {price.currency}; the index is in rupees, so a falling rupee flatters the index a little.</p> : null}
      </Section>
      <Section title="The case against" meta={`${against.length}`}>
        {against.length > 0 ? list(against) : <p class="empty">Nothing in these figures counts against it. That is not a reason to buy.</p>}
      </Section>
      {know.length > 0 ? <Section title="Worth knowing">{list(know)}</Section> : null}
      <p class="note">
        Facts from public prices{holdingsMonth ? ` and ${holdingsMonth} fund portfolios (Capital Friends, CC BY 4.0)` : ""}, not advice: they describe the past, and Counterfoil is not a licensed adviser. A fund's yearly cost is not in these sources; check it on the fund's page.
      </p>
      <Section id="log" title="Write the decision down" meta="buying or not">
        <DecisionForm subject={subject} name={f.name} price={price.inr} amount={f.amount} people={people} personId={personId} />
      </Section>
    </>
  );
};

export const CheckPage: FC<{ ask: CheckAsk; hits: FundHit[] | null; result: CheckResult | null; subject: string | null; people: Person[];
  personId: string | null; error?: string; /** Keeps what was looked up on the watch list. */ watch?: Child; /** What is watched. */ watching?: Child }> = ({ ask, hits, result, subject, people, personId, error, watch, watching }) => (
  <div class="page">
    <WealthTabs current="/wealth/check" />
    <Section title="Check anything before you buy">
      <p class="muted">Shows its record against the index, its cost, the case against it and what you already own inside it.</p>
      {error ? <p class="flash error" role="alert">{error}</p> : null}
      <form class="quick panel pad" method="get" action="/wealth/check">
        <div class="pair">
          <label>
            What
            <select name="where">
              <option value="fund" selected={ask.where === "fund"}>Mutual fund</option>
              <option value="in" selected={ask.where === "in"}>Indian share or ETF</option>
              <option value="us" selected={ask.where === "us"}>US share or ETF</option>
            </select>
          </label>
          <label>Amount (₹)<input name="amount" type="number" min="0" step="1" inputmode="numeric" value={ask.amount > 0 ? String(ask.amount) : ""} placeholder="25000" /></label>
        </div>
        <label>Fund name, or the share's symbol<input name="q" required maxlength={80} value={ask.q} placeholder="flexi cap, INFY or NVDA" autocapitalize="off" /></label>
        <div class="actions">
          <button type="submit">Look it up</button>
        </div>
      </form>
    </Section>
    {hits ? (
      <Section title="Which one?" meta={String(hits.length)}>
        {hits.length === 0 ? (
          <p class="empty">No growth option of a fund has all those words in its name.</p>
        ) : (
          <ol class="panel rows">
            {hits.map((h) => (
              <li>
                <a class="row" href={`/wealth/check?fund=${h.code}${ask.amount > 0 ? `&amount=${ask.amount}` : ""}`}>
                  <span class="t wrap">{h.name}</span>
                  <Ico name="chev" />
                </a>
              </li>
            ))}
          </ol>
        )}
      </Section>
    ) : null}
    {result && subject ? <CheckAnswer result={result} subject={subject} people={people} personId={personId} /> : null}
    {watch}
    {watching}
  </div>
);

// ── Decision log ────────────────────────────────────────────────

const DecisionForm: FC<{ subject: string; name: string; price: number | null; amount: number; people: Person[]; personId: string | null }> = ({ subject, name, price, amount, people, personId }) => (
  <form class="quick panel pad" method="post" action="/wealth/decisions">
    <input type="hidden" name="subject" value={subject} />
    <input type="hidden" name="name" value={name} />
    {price !== null ? <input type="hidden" name="price" value={String(price)} /> : null}
    <div class="pair">
      <label>
        Decision
        <select name="action">
          {(Object.keys(ACTIONS) as Action[]).map((a) => (
            <option value={a}>{ACTIONS[a]}</option>
          ))}
        </select>
      </label>
      <label>Amount (₹)<input name="amount" type="number" min="0" step="1" inputmode="numeric" value={amount > 0 ? String(amount) : ""} /></label>
    </div>
    {people.length > 1 ? <PersonSelect people={people} personId={personId} /> : null}
    <label>Why<textarea name="reason" required maxlength={1000} rows={2} placeholder="What you expect, and by when" /></label>
    <label>What would change your mind<textarea name="changeMind" maxlength={1000} rows={2} placeholder="Two weak quarters, a new fund manager…" /></label>
    <div class="actions">
      <button type="submit">Save decision</button>
    </div>
  </form>
);

/** What it did against the index between two days, and whether the decision reads right by that alone. */
const Since: FC<{ d: Decision; price: number | null; index: number | null }> = ({ d, price, index }) => {
  if (d.price === null || price === null) return <span class="muted">no price yet</span>;
  const own = price / d.price - 1;
  const against = d.indexLevel !== null && index !== null ? index / d.indexLevel - 1 : null;
  return (
    <>
      <span class={toneOf(own)}>{pct(own, true)}</span>
      {against === null ? null : <span class="muted">{` · ${d.indexName} ${pct(against, true)}`}</span>}
    </>
  );
};

const CheckRow: FC<{ d: Decision; c: DecisionCheck; today: string }> = ({ d, c, today }) => {
  const due = c.dueOn <= today;
  if (!due) return null;
  return (
    <div class="lookback">
      <p class="s">
        <b>After {c.months} months</b> · <Since d={d} price={c.price ?? d.latestPrice} index={c.indexLevel ?? d.latestIndex} />
      </p>
      {c.verdict ? (
        <p class="s">
          {VERDICTS[c.verdict]}
          {c.note ? `: ${c.note}` : ""}
        </p>
      ) : (
        <form class="quick" method="post" action="/wealth/decisions/check">
          <input type="hidden" name="id" value={String(d.id)} />
          <input type="hidden" name="months" value={String(c.months)} />
          <div class="pair">
            <label>
              How does it look now?
              <select name="verdict">
                {Object.entries(VERDICTS).map(([k, label]) => (
                  <option value={k}>{label}</option>
                ))}
              </select>
            </label>
            <label>What you learnt<input name="note" maxlength={1000} /></label>
          </div>
          <div class="actions">
            <button type="submit">Save</button>
          </div>
        </form>
      )}
    </div>
  );
};

export const DecisionsPage: FC<{ decisions: Decision[]; people: Person[]; today: string; added?: string; error?: string }> = ({ decisions, people, today, added, error }) => {
  const answered = decisions.flatMap((d) => d.checks.filter((c) => c.verdict === "right" || c.verdict === "wrong"));
  const right = answered.filter((c) => c.verdict === "right").length;
  return (
    <div class="page">
        {error ? <p class="flash error" role="alert">{error}</p> : added ? <p class="flash" role="status">{added}</p> : null}
      <Section title="Decisions" meta={answered.length > 0 ? `${right} of ${answered.length} look backs were right` : decisions.length > 0 ? String(decisions.length) : undefined}>
        {decisions.length === 0 ? (
          <div class="panel">
            <p class="empty">
              Nothing written down yet. <a href="/wealth/check">Look something up</a>, then write what you decided and why, buying or not. Counterfoil asks about it again after 3, 6 and 12 months.
            </p>
          </div>
        ) : (
          <ol class="declog">
            {decisions.map((d) => {
              const next = d.checks.find((c) => c.dueOn > today);
              return (
                <li class="panel" id={`d-${d.id}`}>
                  <p class="t">
                    {ACTIONS[d.action]}: {d.name}
                    {d.amountMinor ? <span class="fig">{` · ${inr(d.amountMinor)}`}</span> : null}
                  </p>
                  <p class="s">
                    {[longDate(d.madeOn), people.find((p) => p.id === d.personId)?.displayName].filter(Boolean).join(" · ")} · since then <Since d={d} price={d.latestPrice} index={d.latestIndex} />
                  </p>
                  <p class="why">
                    <Figs text={d.reason} />
                  </p>
                  {d.changeMind ? <p class="s">Would change my mind: {d.changeMind}</p> : null}
                  {d.checks.map((c) => (
                    <CheckRow d={d} c={c} today={today} />
                  ))}
                  <form class="foot acts" method="post" action="/wealth/decisions/remove">
                    <span>{next ? `Next look back ${longDate(next.dueOn)}` : "All look backs done"}</span>
                    <input type="hidden" name="id" value={String(d.id)} />
                    <button type="submit" class="ghost">Remove</button>
                  </form>
                </li>
              );
            })}
          </ol>
        )}
      </Section>
    </div>
  );
};

// ── Forms: own balances and trades ──────────────────────────────

export const OwnBalanceForm: FC<{ people: Person[]; personId: string | null; today: string }> = ({ people, personId, today }) => (
  <AddForm label="EPF, PPF, NPS, property, vehicle or loan" action="/quick-add/own" submit="Add balance">
    <div class="pair">
      <PersonSelect people={people} personId={personId} />
      <label>
        What
        <select name="kind">
          {(Object.keys(OWN_KINDS) as OwnKind[]).map((k) => (
            <option value={k}>{OWN_KINDS[k].label}</option>
          ))}
        </select>
      </label>
    </div>
    <label>Name<input name="label" required maxlength={120} placeholder="EPF, flat, car…" /></label>
    <div class="pair">
      <label>Worth, or owed (₹)<input name="balance" type="number" step="0.01" min="0" required inputmode="decimal" /></label>
      <label>As of<input name="asOf" type="date" required value={today} max={today} /></label>
    </div>
    <div class="pair">
      <label>Added each month, or EMI (₹)<input name="monthly" type="number" step="0.01" min="0" inputmode="decimal" /></label>
      <label>Interest or growth a year (%)<input name="ratePct" type="number" step="0.01" min="-60" max="60" /></label>
    </div>
    <p class="note">Counterfoil carries it forward by itself and asks again after 45 days. For a car, a rate below zero (−15) lets it lose value.</p>
  </AddForm>
);

const AccountSelect: FC<{ form: TradeForm }> = ({ form }) => (
  <label>
    Account
    <select name="accountId" required>
      {form.accounts.map((a) => (
        <option value={a.id}>{`${a.label}${a.currency === "INR" ? "" : ` (${a.currency})`}`}</option>
      ))}
    </select>
  </label>
);

const NewHolding: FC = () => (
  <label class="tick">
    <input type="checkbox" name="create" value="1" /> This is a new holding
  </label>
);

export const TradeForms: FC<{ form: TradeForm; today: string }> = ({ form, today }) =>
  form.accounts.length === 0 ? null : (
    <>
      <AddForm label="A trade" action="/wealth/trades" submit="Add trade">
        <div class="pair">
          <AccountSelect form={form} />
          <label>
            Type
            <select name="kind">
              <option value="buy">Buy, SIP or vest</option>
              <option value="sell">Sell</option>
              <option value="dividend">Dividend</option>
              <option value="bonus">Bonus units</option>
            </select>
          </label>
        </div>
        <label>
          Holding
          <select name="instrumentId">
            <option value="">Not listed: type its symbol</option>
            {form.instruments.map((i) => (
              <option value={String(i.id)}>{i.name}</option>
            ))}
          </select>
        </label>
        <label>Or its symbol<input name="symbol" maxlength={30} placeholder="INFY or NVDA" autocapitalize="characters" /></label>
        <div class="pair">
          <label>Date<input name="date" type="date" required max={today} /></label>
          <label>Units<input name="units" type="number" step="any" min="0" required inputmode="decimal" /></label>
        </div>
        <div class="pair">
          <label>Price per unit<input name="price" type="number" step="any" min="0" inputmode="decimal" /></label>
          <label>Fees<input name="fees" type="number" step="any" min="0" inputmode="decimal" /></label>
        </div>
        <NewHolding />
        <p class="note">A trade already here is left out. Prices are in the account's own currency.</p>
      </AddForm>
      <AddForm label="Many trades (paste a CSV)" action="/wealth/trades/paste" submit="Add trades">
        <AccountSelect form={form} />
        <label>
          Trades
          <textarea name="csv" required rows={6} placeholder={"Date,Symbol,Type,Units,Price\n2026-04-25,NVDA,Buy,0.5,180.20"} spellcheck={false} />
        </label>
        <NewHolding />
        <p class="note">
          Zerodha's tradebook export works as it is. Anything else needs the headings Date, Symbol, Type, Units, Price. US buys at INDmoney can't be typed here: it reports their units itself.
        </p>
      </AddForm>
    </>
  );
