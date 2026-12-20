import type { Child, FC } from "hono/jsx";
import { ASSET_CLASS_LABELS, type AccountDetail, type AccountView, type HoldingDetail, type AssetsView, type DataHealth, type HoldingRow, type NetWorthSnapshot, type ReturnRow } from "../db/queries";
import { WORDS, type Verdict, type Word } from "../analysis/advice";
import { DAYS_PER_YEAR, daysBetween } from "../lib/dates";
import { depositValueMinor, type Compounding } from "../valuation/deposits";
import { OWN_KINDS, OWN_STALE_DAYS, ownBalanceMinor } from "../valuation/own";
import { dueLevel, sourceLabel, type Due } from "./attention";
import { Ico, StatusIcon, Timeline, type Level } from "./charts";
import { categoryLabel, compactInr, dayMonth, dueIn, inr, longDate, money, monthName, monthYear, pct, shortMonthYear, signedInr, changeTone, unitPrice, units } from "./format";
import { insuranceView, type Cover } from "../analysis/insurance";
import { CashFields, ClaimFields, CorrectForm, DepositFields, GoldFields, LoanFields, PolicyFields } from "./typed";
import { Term } from "./glossary";
import { TxnList } from "./payments";

// Page bodies in the Ledger look. Data arrives precomputed from routes.tsx; nothing here queries D1.

export type Person = { id: string; displayName: string };
export type Range = "1m" | "6m" | "1y" | "all";
export const RANGES: { id: Range; label: string; months: number | null }[] = [
  { id: "1m", label: "1M", months: 1 },
  { id: "6m", label: "6M", months: 6 },
  { id: "1y", label: "1Y", months: 12 },
  { id: "all", label: "All", months: null },
];
export const DEFAULT_RANGE: Range = "1y";
export const parseRange = (value: string | undefined): Range => RANGES.find((r) => r.id === value)?.id ?? DEFAULT_RANGE;

/** Amounts, units and grams inside running text, so hiding amounts masks them too. */
const FIGURE_IN_TEXT = /([+−-]?(?:₹|\$)\s?[\d,]+(?:\.\d+)?(?:\s?(?:L|Cr))?(?:\/g)?|\b\d[\d,]*(?:\.\d+)?\s(?:units?|g)\b)/;
export const Figs: FC<{ text: string }> = ({ text }) => (
  <>{text.split(FIGURE_IN_TEXT).map((part, i) => (i % 2 === 1 ? <span class="fig">{part}</span> : part))}</>
);
const withFigs = (c: Child) => (typeof c === "string" ? <Figs text={c} /> : c);

const WORD_CLASS: Record<Word, string> = { continue: "gain", watch: "warn", review: "loss", pause_sip: "loss", exit: "loss", none: "muted" };

/** A holding's one word, coloured by how much it asks of you. */
export const WordTag: FC<{ verdict: Pick<Verdict, "word"> }> = ({ verdict }) => <span class={`word ${WORD_CLASS[verdict.word]}`}>{WORDS[verdict.word].label}</span>;

export const Section: FC<{ id?: string; title: string; meta?: Child; cls?: string; children?: Child }> = ({ id, title, meta, cls, children }) => (
  <section class={cls ? `sec ${cls}` : "sec"} id={id}>
    <header>
      <h2>{title}</h2>
      {meta ? <span class="meta">{withFigs(meta)}</span> : null}
    </header>
    {children}
  </section>
);

/** XIRR once there is a year of history; before that, the plain gain on the cost of what is held (XIRR overstates short periods). */
export function returnLabel(r: ReturnRow | undefined, asOf: string): { text: string; cls: string; ratio: number | null; basis: "xirr" | "abs" | null } {
  if (!r) return { text: "—", cls: "muted", ratio: null, basis: null };
  const young = r.firstFlowDate !== null && daysBetween(r.firstFlowDate, asOf) < DAYS_PER_YEAR;
  if (young || r.xirr === null) {
    if (r.investedInrPaise <= 0) return { text: "—", cls: "muted", ratio: null, basis: null };
    const gain = (r.valueInrPaise - r.investedInrPaise) / r.investedInrPaise;
    return { text: `${pct(gain, true)} abs`, cls: gain >= 0 ? "gain" : "loss", ratio: gain, basis: "abs" };
  }
  return { text: `${pct(r.xirr, true)} XIRR`, cls: r.xirr >= 0 ? "gain" : "loss", ratio: r.xirr, basis: "xirr" };
}


/** CSS-only switch between three lists (radio + :has); on a laptop all three show side by side. */
export const Split: FC<{ id: string; title: string; meta?: Child; legend: string; tabs: { key: string; label: string; heading: string; body: Child }[] }> = ({ id, title, meta, legend, tabs }) => (
  <Section id={id} title={title} meta={meta} cls="split">
    <fieldset class="seg">
      <legend class="sr">{legend}</legend>
      {tabs.map((t, i) => (
        <>
          <input type="radio" name={id} id={`${id}-${t.key}`} checked={i === 0} />
          <label for={`${id}-${t.key}`}>{t.label}</label>
        </>
      ))}
    </fieldset>
    <div class="lists">
      {tabs.map((t) => (
        <div class="list">
          <div class="dlabel">
            <h3>{t.heading}</h3>
          </div>
          {t.body}
        </div>
      ))}
    </div>
  </Section>
);

// ── Home ────────────────────────────────────────────────────────

/** Asset-class colours: fixed per class, so a colour follows its class on every page and never its rank. Past these, the muted mark. */
export const CLASS_COLOURS: Record<string, string> = {
  equity: "var(--c1)",
  debt: "var(--c2)",
  cash: "var(--c3)",
  gold: "var(--c4)",
  hybrid: "var(--c5)",
  crypto: "var(--c0)",
  // Quieter shades of the five, so what is kept outside the markets tells apart too; a name always stands beside each.
  deposits: "color-mix(in oklab, var(--c3) 45%, var(--text-2))",
  real_estate: "color-mix(in oklab, var(--c2) 45%, var(--text-2))",
  retirement: "color-mix(in oklab, var(--c5) 50%, var(--text-2))",
};
export const classColour = (key: string) => CLASS_COLOURS[key] ?? "var(--mark-muted)";
/**
 * Where a row of an asset-class breakdown leads: classes with holdings to Wealth's holdings, cash to the accounts on
 * Home, everything else (jewellery gold, deposits, IOUs, property) to Wealth's other assets.
 */
export function classHref(key: string, personId: string | null, investmentClasses: readonly string[]): string {
  if (investmentClasses.includes(key)) return `/wealth?${personId ? `person=${encodeURIComponent(personId)}&` : ""}class=${encodeURIComponent(key)}`;
  if (key === "cash") return "#accounts";
  return "/wealth/assets";
}

/** Every asset class against every person, as one table. */
export const WhoHoldsWhat: FC<{ snapshot: NetWorthSnapshot; people: Person[] }> = ({ snapshot, people }) => {
  const held = people.filter((p) => snapshot.personAssetClasses.some((r) => r.personId === p.id));
  if (held.length < 2) return null;
  const cell = (key: string, personId: string) => snapshot.personAssetClasses.find((r) => r.key === key && r.personId === personId)?.valueInrPaise ?? 0;
  const figure = (paise: number) => (paise === 0 ? "—" : compactInr(paise));
  return (
    <details class="tview whohas">
      <summary>
        <Ico name="down" cls="sm" />
        Who holds what
      </summary>
      <div class="xscroll">
        <table class="data cmpt">
          <thead>
            <tr>
              <th scope="col">Type</th>
              {held.map((p) => (
                <th scope="col" class="num">{p.displayName}</th>
              ))}
              <th scope="col" class="num">All</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.byAssetClass.map((c) => (
              <tr>
                <th scope="row">{c.label}</th>
                {held.map((p) => (
                  <td class="num"><span class="fig">{figure(cell(c.key, p.id))}</span></td>
                ))}
                <td class="num"><span class="fig">{figure(c.valueInrPaise)}</span></td>
              </tr>
            ))}
            <tr class="sum">
              <th scope="row">All</th>
              {held.map((p) => (
                <td class="num"><span class="fig">{figure(snapshot.byPerson.find((r) => r.key === p.id)?.valueInrPaise ?? 0)}</span></td>
              ))}
              <td class="num"><span class="fig">{figure(snapshot.totalInrPaise)}</span></td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  );
};

/** Bank, demat and wallet accounts; a joint account shows the chosen person's share, so it never looks counted twice. */
export const AccountRows: FC<{ accounts: AccountView[]; personId: string | null; held: Map<string, number> }> = ({ accounts, personId, held }) => (
  <ol class="panel rows">
    {accounts.length === 0 ? (
      <li>
        <p class="empty">No accounts linked.</p>
      </li>
    ) : (
      accounts.map((a) => {
        const part = personId ? (a.owners.find((o) => o.personId === personId)?.share ?? 1) : 1;
        const jointNote = part < 1 ? `${Math.round(part * 100)}% ${a.balanceInrPaise === null ? "share" : `of ${inr(a.balanceInrPaise)}`}` : null;
        // A demat, folio or crypto account has holdings, not a balance or bank rows: show their value and open them on Wealth.
        const holdings = a.balanceInrPaise === null ? held.get(a.id) : undefined;
        if (holdings !== undefined) {
          return (
            <li>
              <a class="row" href={`/wealth?platform=${encodeURIComponent(a.platform)}`}>
                <span style="min-width:0">
                  <span class="t">{a.label}</span>
                  <span class="s">{withFigs([a.platform, a.maskedNumber, a.source, part < 1 ? `${Math.round(part * 100)}% share` : null].filter(Boolean).join(" · "))}</span>
                </span>
                <span class="r">
                  <span class="v">{inr(Math.round(holdings * part))}</span>
                  <span class="w muted">holdings</span>
                </span>
              </a>
            </li>
          );
        }
        return (
          <li>
            <a class="row" href={`/accounts/${encodeURIComponent(a.id)}`}>
              <span style="min-width:0">
                <span class="t">{a.label}</span>
                <span class="s">{withFigs([a.platform, a.maskedNumber, a.source, jointNote].filter(Boolean).join(" · "))}</span>
              </span>
              <span class="r">
                {a.balanceInrPaise === null ? <span class="v muted">—</span> : <span class="v">{inr(Math.round(a.balanceInrPaise * part))}</span>}
                {a.balanceDate ? <span class="w muted">{dayMonth(a.balanceDate)}</span> : null}
              </span>
            </a>
          </li>
        );
      })
    )}
  </ol>
);

// ── Investments ─────────────────────────────────────────────────

/** Gold and crypto by what they are (a gold ETF or fund is gold), the rest by how they are held. */
const groupOf = (h: HoldingRow) =>
  h.assetClass === "gold" ? "Gold" : h.assetClass === "crypto" ? "Crypto" : h.listedIn === "USD" ? "US stocks" : h.kind === "mf" ? "Mutual funds" : "Stocks & ETFs";

export interface Position {
  instrumentId: number;
  name: string;
  group: string;
  platforms: string[];
  valueInrPaise: number;
  costInrPaise: number;
  priceDate: string;
  quantity: number;
  /** Last price in its own currency. */
  price: number;
  currency: string;
}

/** One line per instrument across accounts. */
export function positions(holdings: HoldingRow[]): Position[] {
  const byId = new Map<number, Position>();
  for (const h of holdings) {
    const p = byId.get(h.instrumentId) ?? {
      instrumentId: h.instrumentId, name: h.name ?? h.symbol, group: groupOf(h), platforms: [], valueInrPaise: 0, costInrPaise: 0, priceDate: h.priceDate,
      quantity: 0, price: h.price, currency: h.currency,
    };
    p.valueInrPaise += h.valueInrPaise;
    p.costInrPaise += h.costInrPaise;
    p.quantity += h.quantity;
    if (!p.platforms.includes(h.platform)) p.platforms.push(h.platform);
    if (h.priceDate < p.priceDate) p.priceDate = h.priceDate;
    byId.set(h.instrumentId, p);
  }
  return [...byId.values()].sort((a, b) => b.valueInrPaise - a.valueInrPaise);
}

export interface InvestmentFilter {
  assetClass?: string;
  platform?: string;
}

/** The precomputed returns row for what is on screen: a person or the family, within a class or platform when filtered. */
export function returnsScope(personId: string | null, filter: InvestmentFilter): { scope: string; key: string } {
  const sub = filter.assetClass ? { scope: "asset_class", key: filter.assetClass } : filter.platform ? { scope: "platform", key: filter.platform } : null;
  if (!personId) return sub ?? { scope: "family", key: "family" };
  return sub ? { scope: `person_${sub.scope}`, key: `${personId}:${sub.key}` } : { scope: "person", key: personId };
}

/** Gain on what is held, gain booked on sales, and the annualised return over both. */
export const ReturnsRecon: FC<{ ret: ReturnRow | undefined; asOf: string; undated: boolean }> = ({ ret, asOf, undated }) => {
  if (!ret) return <p class="empty">No returns worked out for this selection yet.</p>;
  const held = ret.valueInrPaise - ret.investedInrPaise;
  const total = held + ret.realisedInrPaise;
  const label = returnLabel(ret, asOf);
  const since = ret.firstFlowDate ? `${dayMonth(ret.firstFlowDate)} ${ret.firstFlowDate.slice(0, 4)}` : null;
  const ratio = (n: number) => (ret.investedInrPaise > 0 ? <small class={n < 0 ? "loss" : "gain"}>{pct(n / ret.investedInrPaise, true)}</small> : null);
  const share = ret.valueInrPaise > 0 ? Math.min(100, (Math.min(ret.investedInrPaise, ret.valueInrPaise) / ret.valueInrPaise) * 100) : 0;
  return (
    <div class="panel">
      <div class="segbar" role="img" aria-label={`Value ${inr(ret.valueInrPaise)}: invested ${inr(ret.investedInrPaise)}, ${held < 0 ? "loss" : "gain"} ${signedInr(held)}`}>
        <span style={`width:${share.toFixed(2)}%;background:var(--mark)`} />
        {held > 0 ? <span style={`width:${(100 - share).toFixed(2)}%;background:var(--mark-gain)`} /> : null}
      </div>
      <dl class="recon">
        <div>
          <dt>
            <i class="sw" style="background:var(--mark)" />
            Invested
            <small>What the units you still hold cost</small>
          </dt>
          <dd>{inr(ret.investedInrPaise)}</dd>
        </div>
        <div>
          <dt>
            <i class="sw" style={held > 0 ? "background:var(--mark-gain)" : "visibility:hidden"} />
            On what you hold
            <small>Value today minus invested, not yet sold</small>
          </dt>
          <dd class={changeTone(held)}>
            {signedInr(held)}
            {ratio(held)}
          </dd>
        </div>
        <div>
          <dt>
            Booked on sales
            <small>Sale price minus what the sold units cost</small>
          </dt>
          <dd class={ret.realisedInrPaise < 0 ? "loss" : ret.realisedInrPaise > 0 ? "gain" : "muted"}>{signedInr(ret.realisedInrPaise)}</dd>
        </div>
        <div>
          <dt>
            Total gain
            <small>Both together</small>
          </dt>
          <dd class={changeTone(total)}>{signedInr(total)}</dd>
        </div>
        <div>
          <dt>
            {label.basis === "xirr" ? <Term k="xirr" /> : "Return"}
            <small>
              {label.basis === "xirr"
                ? `Per year, over every buy and sale${since ? ` since ${since}` : ""} and today's value`
                : "Plain gain on invested: under a year of history, so not annualised"}
              {undated ? ". Holdings with no buy dates are left out of it" : ""}
            </small>
          </dt>
          <dd class={label.cls}>{label.ratio === null ? "—" : pct(label.ratio, true)}</dd>
        </div>
      </dl>
    </div>
  );
};

/** Returns by asset class or platform, each row leading to its own holdings; null when there are none. */
export function returnRowsBy(returns: readonly ReturnRow[], by: "asset_class" | "platform", personId: string | null, asOf: string): Child {
  const prefix = personId ? `${personId}:` : "";
  const rows = returns.filter((r) => r.scope === (personId ? `person_${by}` : by) && r.key.startsWith(prefix));
  if (rows.length === 0) return null;
  return (
    <ol class="panel rows wrap">
      {rows.map((r) => {
        const ret = returnLabel(r, asOf);
        const part = r.key.slice(prefix.length);
        return (
          <li>
            <a class="row" href={`/wealth?${by === "asset_class" ? "class" : "platform"}=${encodeURIComponent(part)}`}>
              <span style="min-width:0">
                <span class="t">
                  {by === "asset_class" ? <i class="sw" style={`background:${classColour(part)}`} /> : null}
                  {r.label}
                </span>
                <span class="s">
                  Invested <span class="fig">{inr(r.investedInrPaise)}</span>
                  {r.realisedInrPaise !== 0 ? <> · booked <span class="fig">{signedInr(r.realisedInrPaise)}</span></> : null}
                </span>
              </span>
              <span class="r">
                <span class="v">{inr(r.valueInrPaise)}</span>
                <span class={`w ${ret.cls}`}>{ret.text}</span>
              </span>
            </a>
          </li>
        );
      })}
    </ol>
  );
}

/** Family view: one row per person, leading to that person's investments. */
export const personReturnRows = (returns: ReturnRow[], asOf: string) => (
  <ol class="panel rows wrap">
    {returns
      .filter((r) => r.scope === "person")
      .map((r) => {
        const ret = returnLabel(r, asOf);
        return (
          <li>
            <a class="row" href={`/wealth?person=${encodeURIComponent(r.key)}`}>
              <span style="min-width:0">
                <span class="t">{r.label}</span>
                <span class="s">
                  Invested <span class="fig">{inr(r.investedInrPaise)}</span>
                  {r.realisedInrPaise !== 0 ? <> · booked <span class="fig">{signedInr(r.realisedInrPaise)}</span></> : null}
                </span>
              </span>
              <span class="r">
                <span class="v">{inr(r.valueInrPaise)}</span>
                <span class={`w ${ret.cls}`}>{ret.text}</span>
              </span>
            </a>
          </li>
        );
      })}
  </ol>
);

// ── One holding ─────────────────────────────────────────────────

const TRADE_WORDS: Record<string, string> = { buy: "Bought", sell: "Sold", bonus: "Bonus", split: "Split", dividend: "Dividend" };

export const HoldingPage: FC<{
  asOf: string;
  detail: HoldingDetail;
  holdings: HoldingRow[];
  ret: ReturnRow | undefined;
  whose: string;
  /** Its price line, five checks and tax if sold. */
  look: Child;
  /** The holding's verdict and Counterfoil's read. */
  reading?: Child;
}> = ({ asOf, detail, holdings, ret, whose, look, reading }) => {
  const { instrument, trades, lots, reportedOnly } = detail;
  // A reported holding with a buy date and cost is in the return; only one without is left out.
  const undated = reportedOnly.some((r) => r.acquiredOn === null || r.costMinor === null);
  const value = holdings.reduce((s, h) => s + h.valueInrPaise, 0);
  const quantity = holdings.reduce((s, h) => s + h.quantity, 0);
  const price = holdings[0];
  const cls = ASSET_CLASS_LABELS[instrument.assetClass] ?? instrument.assetClass;
  return (
    <div class="page">
      <p class="fchips">
        <a class="fchip" href={`/wealth?class=${encodeURIComponent(instrument.assetClass)}`}>
          <i class="sw" style={`background:${classColour(instrument.assetClass)}`} />
          {cls}
        </a>
        <span class="muted">{whose}</span>
      </p>
      <section class="hero" aria-label={instrument.name ?? instrument.symbol}>
        <p class="total">{inr(value)}</p>
        <p class="delta">
          <span class="muted">
            <Figs text={`${units(quantity)} units`} />
            {price ? ` at ${unitPrice(price.price, price.currency)} on ${dayMonth(price.priceDate)}` : ""}
          </span>
        </p>
      </section>
      {look}
      {reading}
      <Section title="Returns">
        <ReturnsRecon ret={ret} asOf={asOf} undated={undated} />
      </Section>
      <Section title="Buys and sales" meta={trades.length > 0 ? `${trades.length} · newest first` : undefined}>
        <div class="panel">
          {trades.length === 0 ? (
            <p class="empty">{reportedOnly.length > 0 ? "The platform reports only units and total cost for this holding, not its trades." : "No trades stored."}</p>
          ) : (
            <ol class="stmt">
              {trades.map((t) => (
                <li>
                  <span class="d">
                    {dayMonth(t.date)}
                    <small>{t.date.slice(0, 4)}</small>
                  </span>
                  <span style="min-width:0">
                    <span class="t wrap">
                      {TRADE_WORDS[t.kind] ?? t.kind} <span class="fig">{units(t.quantity)}</span> {t.quantity === 1 ? "unit" : "units"}
                      {t.price !== null ? ` at ${unitPrice(t.price, t.currency)}` : ""}
                    </span>
                    <span class="s wrap">{t.accountLabel}{t.source === "dividend_per_unit" ? " · units held × the dividend announced, before tax" : ""}</span>
                    {t.typed ? (
                      <form method="post" action="/wealth/trades/remove">
                        <input type="hidden" name="id" value={String(t.id)} />
                        <button class="ghost">Remove</button>
                      </form>
                    ) : null}
                  </span>
                  <span class={`a ${t.kind === "sell" || t.kind === "dividend" ? "gain" : ""}`}>{t.amountMinor === 0 ? "" : money(t.kind === "sell" || t.kind === "dividend" ? t.amountMinor : -t.amountMinor, t.currency)}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </Section>
      {lots.length > 0 ? (
        <Section title="Units still held" meta="oldest first, sold first">
          <div class="panel">
            <ol class="stmt">
              {lots.map((l) => (
                <li>
                  <span class="d">
                    {dayMonth(l.acquiredOn)}
                    <small>{l.acquiredOn.slice(0, 4)}</small>
                  </span>
                  <span style="min-width:0">
                    <span class="t">
                      {units(l.quantity)} at {unitPrice(l.costPerUnit / 100, l.currency)}
                    </span>
                    <span class="s">{l.accountLabel}</span>
                  </span>
                  <span class="a">{money(Math.round(l.quantity * l.costPerUnit), l.currency)}</span>
                </li>
              ))}
            </ol>
          </div>
        </Section>
      ) : null}
      {reportedOnly.length > 0 ? (
        <p class="note">
          <Figs text={reportedOnly.map((r) => `${r.accountLabel}: ${units(r.quantity)} units${r.costMinor !== null ? `, cost ${money(r.costMinor, r.currency)}` : ""}${r.acquiredOn ? `, bought ${longDate(r.acquiredOn)}` : ""}`).join("; ")} />
          {undated ? ". Buy dates unknown." : "."}
        </p>
      ) : null}
    </div>
  );
};

// ── One account ─────────────────────────────────────────────────

export const AccountPage: FC<{ account: AccountView; detail: AccountDetail; month: string | null; whose: string; today: string }> = ({ account, detail, month, whose, today }) => {
  const shown = month ?? detail.months[0]?.month ?? null;
  const rows = shown ? detail.txns.filter((t) => t.txnDate.startsWith(shown)) : [];
  const at = (m: string) => `/accounts/${encodeURIComponent(account.id)}?month=${m}#rows`;
  const index = detail.months.findIndex((m) => m.month === shown);
  const newer = index > 0 ? detail.months[index - 1]!.month : null;
  const older = index >= 0 && index < detail.months.length - 1 ? detail.months[index + 1]!.month : null;
  const cur = (minor: number) => money(minor, account.currency);
  return (
    <div class="page">
      <p class="fchips">
        <a class="fchip" href="/#accounts">
          Accounts
        </a>
        <span class="muted">{whose}</span>
      </p>
      <section class="hero" aria-label={account.label}>
        <h2 class="hname">{account.label}</h2>
        <p class="total">{account.balanceInrPaise === null ? "—" : inr(account.balanceInrPaise)}</p>
        <p class="delta">
          <span class="muted">{[account.platform, account.maskedNumber, account.source, account.balanceDate && `as of ${dayMonth(account.balanceDate)}`].filter(Boolean).join(" · ")}</span>
        </p>
        {/* Demat, folio, US broker and crypto accounts hold investments, listed on Wealth; they have no bank rows. */}
        {account.kind !== "bank" && account.kind !== "wallet" ? (
          <p class="lede">
            <a href={`/wealth?platform=${encodeURIComponent(account.platform)}`}>{`${account.platform} holdings on Wealth`}</a>
          </p>
        ) : null}
      </section>
      <Section title="By month" meta="newest first">
        <ol class="panel rows wrap">
          {detail.months.length === 0 ? (
            <li>
              <p class="empty">No transactions.</p>
            </li>
          ) : (
            detail.months.map((m) => (
              <li>
                <a class="row" href={at(m.month)} aria-current={m.month === shown ? "true" : undefined}>
                  <span style="min-width:0">
                    <span class="t">{shortMonthYear(m.month)}</span>
                    <span class="s">
                      In <span class="fig">{cur(m.inMinor)}</span> · out <span class="fig">{cur(m.outMinor)}</span>
                    </span>
                  </span>
                  <span class="r">
                    <span class="v">{m.savingsMinor === null ? "—" : cur(m.savingsMinor)}</span>
                  </span>
                </a>
              </li>
            ))
          )}
        </ol>
        <p class="note">Balance at each month's end.</p>
      </Section>
      <Section id="rows" title={shown ? monthYear(shown) : "Transactions"} meta={`${rows.length} row${rows.length === 1 ? "" : "s"}`}>
        <p class="fchips">
          {older ? (
            <a class="fchip" href={at(older)}>
              ← {shortMonthYear(older)}
            </a>
          ) : null}
          {newer ? (
            <a class="fchip" href={at(newer)}>
              {shortMonthYear(newer)} →
            </a>
          ) : null}
        </p>
        <div class="panel">
          <TxnList rows={rows} today={today} currency={account.currency} showAccount={false} />
        </div>
      </Section>
    </div>
  );
};

// ── Assets ──────────────────────────────────────────────────────

/** Whose it is: the person the page is showing, else a choice that must be made. */
const ADDED: Record<string, string> = {
  own: "Balance saved. Net worth counts it from tonight's run (8 am).",
  own_closed: "Taken off. Net worth leaves it out from tonight's run (8 am).",
  mix: "Target mix saved.",
  trade_removed: "Trade removed. Figures follow in tonight's run (8 am).",
  typed: "Saved. Net worth follows in tonight's run (8 am).",
  typed_off: "Taken off. Net worth leaves it out from tonight's run (8 am).",
};

export const Flash: FC<{ added?: string; error?: string }> = ({ added, error }) =>
  error ? (
    <p class="flash error" role="alert">{error}</p>
  ) : added ? (
    <p class="flash" role="status">{ADDED[added] ?? `Added ${added.replace("_", " ")}.`}</p>
  ) : null;

const Rows: FC<{ empty: string; children?: Child; items: unknown[] }> = ({ empty, items, children }) => (
  <div class="panel">{items.length === 0 ? <p class="empty">{empty}</p> : <ol class="rows">{children}</ol>}</div>
);

const Line: FC<{ title: Child; sub?: Child; value?: Child; aside?: Child; valueCls?: string; edit?: Child }> = ({ title, sub, value, aside, valueCls, edit }) => {
  const body = (
    <>
      <span style="min-width:0">
        <span class="t">{title}</span>
        {sub ? <span class="s">{withFigs(sub)}</span> : null}
      </span>
      <span class="r">
        {value !== undefined ? <span class={valueCls ? `v ${valueCls}` : "v"}>{value}</span> : null}
        {aside ? <span class="w muted">{aside}</span> : null}
      </span>
    </>
  );
  // A typed entry opens into its own form.
  return edit ? (
    <li>
      <details class="ownrow">
        <summary class="row">{body}</summary>
        {edit}
      </details>
    </li>
  ) : (
    <li class="row">{body}</li>
  );
};

export const AddForm: FC<{ label: string; action: string; children?: Child; submit: string }> = ({ label, action, children, submit }) => (
  <details class="add">
    <summary>
      <Ico name="plus" />
      {label}
    </summary>
    <form class="quick" method="post" action={action}>
      {children}
      <div class="actions">
        <button type="submit">{submit}</button>
      </div>
    </form>
  </details>
);

/** Everything held outside the market, one list with a heading per kind that has entries (Wealth). */
export const OtherAssets: FC<{ people: Person[]; assets: AssetsView; asOf: string; goldPerGram: number | null; personId: string | null }> = ({ people, assets, asOf, goldPerGram, personId }) => {
  const name = (id: string) => people.find((p) => p.id === id)?.displayName ?? id;
  const mine = <T extends { personId: string }>(rows: T[]) => (personId ? rows.filter((r) => r.personId === personId) : rows);
  const byKind = (kind: string) => mine(assets.manual.filter((m) => m.kind === kind));
  const gold = byKind("gold_item");
  const who = { people, personId };
  const deposits = mine(assets.deposits);
  const worth = (d: (typeof deposits)[number]) => depositValueMinor({ ...d, kind: d.kind as "FD" | "RD", compounding: d.compounding as Compounding }, asOf);
  const groups: { label: string; rows: Child[] }[] = [
    {
      label: goldPerGram !== null ? `Gold · ${inr(goldPerGram * 100)}/g` : "Gold",
      rows: gold.map((g) => (
        <Line
          title={g.label}
          sub={`${name(g.personId)} · ${g.weightG} g · purity ${g.purity}`}
          value={goldPerGram !== null && g.weightG !== null && g.purity !== null ? inr(g.weightG * g.purity * goldPerGram * 100) : g.goldValueMinor !== null ? inr(g.goldValueMinor) : "—"}
          aside={goldPerGram === null && g.goldValueMinor !== null ? "bill value" : undefined}
          edit={<CorrectForm kind="gold_item" id={g.id}><GoldFields {...who} of={g} /></CorrectForm>}
        />
      )),
    },
    { label: "Cash", rows: byKind("cash").map((c) => <Line title={c.label} sub={name(c.personId)} value={inr(c.amountMinor ?? 0)} edit={<CorrectForm kind="cash" id={c.id}><CashFields {...who} of={c} /></CorrectForm>} />) },
    {
      label: deposits.length > 1 ? `FDs & RDs · ${inr(deposits.reduce((sum, d) => sum + worth(d), 0))}` : "FDs & RDs",
      rows: deposits.map((d) => (
        <Line
          title={`${d.kind} · ${d.institution}`}
          sub={[name(d.personId), d.maskedNumber, `${d.ratePct}%`, d.paysOut ? "interest paid out" : null, d.source === "linked" ? "linked" : null].filter(Boolean).join(" · ")}
          value={inr(worth(d))}
          edit={d.source === "linked" ? undefined : <CorrectForm kind="deposit" id={d.id}><DepositFields {...who} of={d} /></CorrectForm>}
          aside={`${d.autoRenews ? "renews" : "matures"} ${dayMonth(d.maturityDate)} ${d.maturityDate.slice(0, 4)}`}
        />
      )),
    },
    {
      label: "Linked",
      rows: mine(assets.reported).map((r) => (
        <Line title={r.label} sub={`${name(r.personId)} · ${ASSET_CLASS_LABELS[r.assetClass] ?? r.assetClass}`} value={inr(r.valueMinor)} valueCls={r.valueMinor < 0 ? "loss" : undefined} aside={dayMonth(r.valueDate)} />
      )),
    },
    {
      label: "Fixed holdings",
      rows: byKind("fixed_holding").map((f) => <Line title={f.label} sub={f.acquiredOn ? `since ${longDate(f.acquiredOn)}` : undefined} value={<span class="muted">{`${f.quantity} units`}</span>} />),
    },
    {
      label: "Loans & IOUs",
      rows: mine(assets.ious).map((l) => (
        <Line
          title={l.counterparty}
          sub={`${name(l.personId)} ${l.direction} · ${l.status}`}
          value={l.currency === "INR" ? inr(l.outstandingMinor) : (l.outstandingMinor / 100).toLocaleString("en-IN", { style: "currency", currency: l.currency, maximumFractionDigits: 0 })}
          valueCls={l.direction === "lent" ? "gain" : "loss"}
          aside={l.dueDate ? `due ${dayMonth(l.dueDate)}` : undefined}
          edit={l.status === "open" ? <CorrectForm kind="loan" id={l.id} off="Settled"><LoanFields {...who} of={l} today={asOf} /></CorrectForm> : undefined}
        />
      )),
    },
    {
      label: "Kept by hand",
      rows: mine(assets.own).map((b) => {
        const value = ownBalanceMinor(b, asOf);
        const old = daysBetween(b.asOf, asOf) > OWN_STALE_DAYS;
        return (
          <li>
            <details class="ownrow">
              <summary class="row">
                <span style="min-width:0">
                  <span class="t">{b.label}</span>
                  <span class="s">{`${OWN_KINDS[b.kind].label} · ${name(b.personId)}`}</span>
                </span>
                <span class="r">
                  <span class={`v fig${value < 0 ? " loss" : ""}`}>{inr(value)}</span>
                  <span class={`w ${old ? "warn" : "muted"}`}>{`typed ${dayMonth(b.asOf)}`}</span>
                </span>
              </summary>
              <form class="quick" method="post" action="/wealth/own">
                <input type="hidden" name="id" value={String(b.id)} />
                <div class="pair">
                  <label>{b.kind === "loan" ? "Owed now (₹)" : "Worth now (₹)"}<input name="balance" type="number" step="0.01" min="0" required inputmode="decimal" value={(Math.abs(value) / 100).toFixed(2)} /></label>
                  <label>As of<input name="asOf" type="date" required value={asOf} /></label>
                </div>
                <div class="pair">
                  <label>{b.kind === "loan" ? "EMI (₹)" : "Added each month (₹)"}<input name="monthly" type="number" step="0.01" min="0" inputmode="decimal" value={String(b.monthlyMinor / 100)} /></label>
                  <label>A year (%)<input name="ratePct" type="number" step="0.01" min="-60" max="60" value={String(b.ratePct)} /></label>
                </div>
                <div class="actions">
                  <button type="submit">Update</button>
                  <button type="submit" class="ghost" name="close" value="1" formnovalidate>Take off</button>
                </div>
              </form>
            </details>
          </li>
        );
      }),
    },
    {
      label: "Claims · not counted in net worth",
      rows: byKind("claim").map((c) => (
        <Line
          title={c.label}
          value={((c.amountMinor ?? 0) / 100).toLocaleString("en-IN", { style: "currency", currency: c.currency })}
          edit={<CorrectForm kind="claim" id={c.id}><ClaimFields {...who} of={c} /></CorrectForm>}
        />
      )),
    },
  ].filter((g) => g.rows.length > 0);
  return (
    <Section id="assets" title="Other assets" meta="gold, cash, deposits, PPF, loans">
      {groups.length === 0 ? (
        <div class="panel">
          <p class="empty">None recorded. Add PPF, EPF, NPS, deposits, property and loans below.</p>
        </div>
      ) : (
        <ol class="panel rows">
          {groups.map((g) => (
            <>
              <li class="month">{g.label}</li>
              {g.rows}
            </>
          ))}
        </ol>
      )}
      {assets.manual.length + assets.own.length + assets.ious.length + deposits.filter((d) => d.source !== "linked").length > 0 ? <p class="note">Tap an entry typed here to correct it or take it off.</p> : null}
      {gold.length > 0 ? <p class="note">⚠ The gold rate comes from COMEX gold × USD/INR; it leaves out Indian duty and GST, so it reads low.</p> : null}
    </Section>
  );
};

/** Every manual entry form in one place, each folded until opened (Wealth). */
export const AddSection: FC<{ people: Person[]; personId: string | null; more?: Child }> = ({ people, personId, more }) => (
  <Section id="add" title="Add" meta="what no source reports">
    <div class="panel">
          {more}
          <AddForm label="Cash" action="/quick-add/cash" submit="Add cash"><CashFields people={people} personId={personId} /></AddForm>
          <AddForm label="Gold item" action="/quick-add/gold_item" submit="Add gold item"><GoldFields people={people} personId={personId} /></AddForm>
          <AddForm label="FD or RD" action="/quick-add/deposit" submit="Add deposit"><DepositFields people={people} personId={personId} /></AddForm>
          <AddForm label="Loan or IOU" action="/quick-add/loan" submit="Add loan"><LoanFields people={people} personId={personId} /></AddForm>
          <AddForm label="Claim" action="/quick-add/claim" submit="Add claim"><ClaimFields people={people} personId={personId} /></AddForm>
          <AddForm label="Insurance policy" action="/quick-add/policy" submit="Add policy"><PolicyFields people={people} /></AddForm>
    </div>
  </Section>
);

// ── Insurance and dues ──────────────────────────────────────────

/** Dues within this many days go on the timeline. */
export const TIMELINE_DAYS = 90;

const DueRow: FC<{ due: Due }> = ({ due }) => {
  const level = dueLevel(due.days);
  return (
    <li>
      <div class="due" id={due.id}>
        <span class="day">
          <b>{Number(due.date.slice(8, 10))}</b>
          <span>{monthName(due.date)}</span>
        </span>
        <span style="min-width:0">
          <span class="t">{due.title}</span>
          <span class="s wrap">{due.detail}</span>
        </span>
        <span class="r">
          {due.amount ? <span class="v">{due.amount}</span> : null}
          <span class={`w ${level === "ok" ? "muted" : level}`}>
            {level === "ok" ? null : <Ico name="clock" />}
            {dueIn(due.days)}
          </span>
        </span>
      </div>
    </li>
  );
};

/** What falls due: premiums, deposits maturing, IOUs (Cash flow). */
export const DueSections: FC<{ dues: Due[]; today: string }> = ({ dues, today }) => {
  // Nothing dated: no section at all, so Cash flow stays short.
  if (dues.length === 0) return null;
  const soon = dues.filter((d) => d.days <= TIMELINE_DAYS);
  const groups: { label: string; items: Due[] }[] = [];
  for (const d of dues) {
    const label = d.days < 0 ? "Overdue" : monthYear(d.date);
    const group = groups.find((g) => g.label === label);
    if (group) group.items.push(d);
    else groups.push({ label, items: [d] });
  }
  return (
      <Section id="coming-up" title="Coming up" meta={`${soon.length} in ${TIMELINE_DAYS} days${dues.length > soon.length ? `, ${dues.length - soon.length} later` : ""} · premiums, FDs, loans, tax`} cls="chart">
        <Timeline
          items={soon.map((d) => ({ days: d.days, short: d.short, level: dueLevel(d.days) }))}
          horizon={TIMELINE_DAYS}
          today={today}
          label={soon.length === 0 ? `Nothing due in the next ${TIMELINE_DAYS} days` : `Dues in the next ${TIMELINE_DAYS} days: ${soon.map((d) => `${d.title} ${dueIn(d.days)}`).join(", ")}`}
        />
          <ol class="panel" style="margin-top:12px">
            {groups.map((g) => (
              <>
                <li class="month">{g.label}</li>
                {g.items.map((d) => (
                  <DueRow due={d} />
                ))}
              </>
            ))}
          </ol>
      </Section>
  );
};

/** One kind of cover in a table cell: how much, or that nothing is recorded. */
const coverText = (c: Cover) => (c.policies === 0 ? <span class="muted">none recorded</span> : c.coverMinor === 0 ? "cover not given" : <span class="money">{compactInr(c.coverMinor)}</span>);

/** Who is covered for how much and what it costs, then each policy (Wealth); the add form is under Add. `monthlySpend` in rupees. */
export const PoliciesSection: FC<{ people: Person[]; assets: AssetsView; personId: string | null; monthlySpend: number | null }> = ({ people, assets, personId, monthlySpend }) => {
  const name = (id: string) => people.find((p) => p.id === id)?.displayName ?? id;
  const policies = personId ? assets.policies.filter((p) => (p.insured ?? "").split(",").includes(personId)) : assets.policies;
  const view = insuranceView(policies, personId ? people.filter((p) => p.id === personId) : people);
  const life = view.people.reduce((most, p) => Math.max(most, p.life.coverMinor), 0);
  return (
    <Section id="policies" title="Insurance" meta={view.premiumsMinor > 0 ? `${inr(view.premiumsMinor)} a year` : undefined}>
      {policies.length === 0 ? (
        <div class="panel">
          <p class="empty">No policies yet. Add health, life, term, motor and home ones below.</p>
        </div>
      ) : (
        <>
          <div class="panel">
            <table class="data cmpt">
              <thead>
                <tr><th scope="col">Covered for</th><th scope="col" class="num">Health</th><th scope="col" class="num">Life</th></tr>
              </thead>
              <tbody>
                {view.people.map((p) => (
                  <tr><th scope="row">{p.name}</th><td class="num">{coverText(p.health)}</td><td class="num">{coverText(p.life)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {life > 0 && monthlySpend ? (
            <p class="note"><Figs text={`The largest life cover is ${(life / 100 / (monthlySpend * 12)).toFixed(1)} years of the family's spending, at ${inr(monthlySpend * 100)} a month.`} /></p>
          ) : null}
          {view.shared ? <p class="note">A family floater's cover is shared, so it shows in full beside each person it covers.</p> : null}
          <ol class="panel rows wrap" style="margin-top:12px">
            {policies.map((p) => (
              <Line
                title={`${p.insurer} · ${categoryLabel(p.kind)}`}
                sub={[p.planName, (p.insured ?? "").split(",").filter(Boolean).map(name).join(", "), p.premiumMinor !== null ? `${inr(p.premiumMinor)} ${categoryLabel(p.premiumFrequency ?? "").toLowerCase()}`.trim() : null, p.source === "linked" ? "linked" : null].filter(Boolean).join(" · ")}
                value={p.coverMinor === null ? "—" : `${compactInr(p.coverMinor)} cover`}
                aside={p.renewalDate ? `due ${dayMonth(p.renewalDate)} ${p.renewalDate.slice(0, 4)}` : undefined}
                edit={p.source === "linked" ? undefined : <CorrectForm kind="policy" id={p.id}><PolicyFields people={people} of={p} /></CorrectForm>}
              />
            ))}
          </ol>
        </>
      )}
    </Section>
  );
};

// ── Data health ─────────────────────────────────────────────────

const SOURCE_LEVEL: Record<string, Level> = { ok: "ok", partial: "warn", failing: "crit", skipped: "info" };
const SOURCE_WORD: Record<string, string> = { ok: "Up to date", partial: "Partial", failing: "Failing", skipped: "Skipped" };

/** Phone notifications for this browser: on, off and a test. It registers /sw.js and talks to /push/*. */
export const PUSH_SCRIPT = `(()=>{const box=document.getElementById("pushbox");if(!box)return;
const status=box.querySelector("[data-status]"),on=box.querySelector("[data-on]"),off=box.querySelector("[data-off]"),test=box.querySelector("[data-test]");
const say=t=>{status.textContent=t};
const show=sub=>{on.hidden=!!sub;off.hidden=!sub;test.hidden=!sub;say(sub?"On for this device":"Off on this device")};
const bytes=s=>{const b=s.replace(/-/g,"+").replace(/_/g,"/");return Uint8Array.from(atob(b+"===".slice((b.length+3)%4)),c=>c.charCodeAt(0))};
const post=(path,body)=>fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body||{})});
if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window)){say("This browser can't show notifications");return}
navigator.serviceWorker.register("/sw.js").then(r=>r.pushManager.getSubscription()).then(show,()=>say("Couldn't start notifications here"));
on.addEventListener("click",async()=>{try{
if(await Notification.requestPermission()!=="granted"){say("Blocked: allow notifications for this site in the browser's site settings");return}
const reg=await navigator.serviceWorker.ready;
const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes(box.dataset.key)});
const res=await post("/push/subscribe",sub.toJSON());
if(!res.ok){await sub.unsubscribe();say("Couldn't save it: try again");return}
show(sub)}catch(e){say("Couldn't turn on: "+(e&&e.message||e))}});
off.addEventListener("click",async()=>{try{const reg=await navigator.serviceWorker.ready;const sub=await reg.pushManager.getSubscription();
if(sub){await post("/push/unsubscribe",{endpoint:sub.endpoint});await sub.unsubscribe()}show(null)}catch(e){say("Couldn't turn off: "+(e&&e.message||e))}});
test.addEventListener("click",async()=>{say("Sending…");try{const res=await post("/push/test");const j=await res.json();
say(j.sent>0?"Sent: it should arrive in a few seconds":"Not sent"+(j.error?": "+j.error:""))}catch(e){say("Not sent: "+(e&&e.message||e))}});
})();`;

export const HealthPage: FC<{ health: DataHealth; today: string; staleDays: number; ai: Child }> = ({ health, today, staleDays, ai }) => {
  const upToDate = health.sources.filter((s) => s.status === "ok").length;
  return (
    <div class="page">
      <Section title="Sources" meta={health.sources.length > 0 ? `${upToDate} of ${health.sources.length} up to date` : undefined}>
        {health.sources.length === 0 ? (
          <div class="panel">
            <p class="empty">The collector has not run yet.</p>
          </div>
        ) : (
          <>
            <ol class="panel rows">
              {/* Anything not up to date first; the rest keep their order. */}
              {[...health.sources].sort((a, b) => Number(a.status === "ok") - Number(b.status === "ok")).map((s) => {
                const level = SOURCE_LEVEL[s.status] ?? "info";
                return (
                  <li>
                    <div class="row att noarrow" id={`src-${s.source}`}>
                      <StatusIcon level={level} />
                      <span style="min-width:0">
                        <span class="t">
                          {sourceLabel(s.source)} · <span class={level === "ok" || level === "info" ? "muted" : level}>{SOURCE_WORD[s.status] ?? s.status}</span>
                        </span>
                        {s.detail ? <span class="s wrap">{s.detail}</span> : null}
                      </span>
                      <span class="r">
                        <span class="v">{s.rows}</span>
                        <span class="w muted">{dayMonth(s.runDate)}</span>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        <p class="note" style="margin-top:8px">
          Latest valuation: {health.latestValuation ? longDate(health.latestValuation) : "none yet"} · <a href="/settings#connections">Connections</a>
        </p>
      </Section>
      <Section id="statements" title="Statement accounts">
        <div class="panel">
          {health.statementAccounts.length === 0 ? (
            <p class="empty">No statement accounts.</p>
          ) : (
            <ol class="rows">
              {health.statementAccounts.map((a) => {
                const age = a.lastTxnDate ? daysBetween(a.lastTxnDate, today) : null;
                const stale = age === null || age > staleDays;
                return (
                  <li>
                    <div class="row att noarrow">
                      <StatusIcon level={stale ? "warn" : "ok"} />
                      <span style="min-width:0">
                        <span class="t">{a.label}</span>
                        <span class="s">{a.lastTxnDate ? `Last row ${longDate(a.lastTxnDate)}, ${age === 0 ? "today" : age === 1 ? "yesterday" : `${age} days ago`}` : "Never imported"}</span>
                      </span>
                      <span class="r">
                        <span class={`w ${stale ? "warn" : "muted"}`}>{stale ? "Stale" : "Current"}</span>
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          <p class="foot">
            Put newer files in <code>imports/</code> and run <code>npm run import</code>.
          </p>
        </div>
      </Section>
      <Section id="review" title="Review queue" meta={health.openReviewItems.length > 0 ? String(health.openReviewItems.length) : undefined}>
        <Rows empty="Nothing to review." items={health.openReviewItems}>
          {health.openReviewItems.map((r) => (
            <Line title={categoryLabel(r.kind)} sub={r.detail ?? undefined} aside={dayMonth(r.createdAt.slice(0, 10))} />
          ))}
        </Rows>
      </Section>
      <Section id="prices" title="Old prices">
        <Rows empty="All prices current." items={health.stalePrices}>
          {health.stalePrices.map((s) => (
            <Line title={s.symbol} aside={<span class="warn">{longDate(s.priceDate)}</span>} />
          ))}
        </Rows>
      </Section>
      <Section title="Recent imports">
        <Rows empty="No imports." items={health.imports}>
          {health.imports.map((i) => (
            <Line
              title={categoryLabel(i.kind)}
              sub={
                <>
                  {/* The start's year only when it differs from the end's, so a December to January file reads right. */}
                  {i.periodFrom ? (i.periodTo && i.periodFrom.slice(0, 4) === i.periodTo.slice(0, 4) ? dayMonth(i.periodFrom) : longDate(i.periodFrom)) : "—"} →{" "}
                  {i.periodTo ? longDate(i.periodTo) : "—"}
                  {i.warnings ? <span class="warn"> · ⚠ {i.warnings}</span> : null}
                </>
              }
              value={`${i.inserted} new`}
              aside={`${i.duplicates} dup`}
            />
          ))}
        </Rows>
      </Section>
      {ai}
    </div>
  );
};
