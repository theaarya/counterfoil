import type { Child, FC } from "hono/jsx";
import { DICGC_LIMIT_MINOR } from "../analysis/insurance";
import { DUES_DAYS } from "../analysis/advice";
import { different, moneyByMonth, monthsOf, UNTAGGED, type MoneyView } from "../analysis/money";
import type { TagChoice } from "../db/tags";
import type { AccountView, InvoiceRow, MonthlyFlow, TxnRow } from "../db/queries";
import { ColumnChart, Ico, Legend, Meters, PaceChart, type MeterRow } from "./charts";
import { categoryLabel, compactInr, dayMonth, inr, longDate, monthName, pct, shortMonthYear, whose } from "./format";
import type { Pace } from "./home";
import { Figs, Section, Split, type Person } from "./pages";
import { EVEN_PAISE, MoreList } from "./parts";
import { payee } from "./payee";
import { TxnList } from "./payments";
import { tagLook } from "./tags";

// Spending: the month beside a usual one, every payment with its tag, and where it went; and the pages behind it.

const FLOW_COLOURS = { spent: "var(--c2)", invested: "var(--c1)", left: "var(--c3)" } as const;
const DIFFERENT_SHOWN = 8;
const TABLE_CATEGORIES = 12;
const PAYEES_SHOWN = 20;
const BIGGEST_SHOWN = 10;
/** Payments listed before the rest wait for a tap. */
const ROWS_SHOWN = 40;
const CATEGORIES_SHOWN = 9;
/** Months one tap away. */
const MONTHS_SHOWN = 6;

/** Rupees in the bank and what of it no bill or buffer needs; null when there are too few months to tell. */
export interface BankCash {
  savings: number;
  monthlySpend: number | null;
  duesSoon: number;
  /** Months of spending kept back (Settings). */
  keepMonths: number;
  free: number | null;
}
const rupees = (amount: number) => inr(Math.round(amount) * 100);

/** A month's payments, or one category's, on the Spending page. */
export const paymentsHref = (month: string, category?: string) => `/cash?month=${month}${category ? `&category=${encodeURIComponent(category)}` : ""}#payments`;

const Figure: FC<{ label: Child; minor: number; usual: number | null | undefined; href?: string }> = ({ label, minor, usual, href }) => (
  <div>
    <span>{href ? <a href={href}>{label}</a> : label}</span>
    <b class={`fig${minor < 0 ? " loss" : ""}`}>{inr(minor)}</b>
    {usual === null || usual === undefined ? null : (
      <small>
        usually <span class="fig">{compactInr(usual)}</span>
      </small>
    )}
  </div>
);

const CategoryBars: FC<{ view: MoneyView; month: string; category?: string }> = ({ view, month, category }) => {
  const rows = view.categories.filter((c) => c.now > 0);
  const most = Math.max(1, ...rows.map((c) => Math.max(c.now, c.usual)));
  const bar = (c: MoneyView["categories"][number]) => {
    const look = tagLook(c.category);
    const on = category === c.category;
    return (
      <a class="cat" style={`--c:${look.colour}`} href={on ? `/cash?month=${month}` : paymentsHref(month, c.category).replace("#payments", "")} data-swap="spending" data-at="payments" aria-current={on ? "true" : undefined}>
        <span class="tile">
          <Ico name={look.icon} />
        </span>
        <span class="n">{c.category === UNTAGGED ? "No tag" : categoryLabel(c.category)}</span>
        <span class="v">
          <span class="fig">{inr(c.now)}</span>
        </span>
        <span class="cbar" aria-hidden="true">
          <i style={`width:${((c.now / most) * 100).toFixed(1)}%`} />
          {c.usual > 0 ? <u style={`left:${((c.usual / most) * 99.4).toFixed(1)}%`} /> : null}
        </span>
        {c.usual > 0 ? <span class="sr">{`usually ${inr(c.usual)} in a month`}</span> : null}
      </a>
    );
  };
  return (
    <Section id="where" title="Where it went" meta={view.usual ? "mark = usual month" : undefined}>
      {rows.length === 0 ? <p class="empty">{`Nothing spent in ${monthName(month, true)}.`}</p> : null}
      {rows.slice(0, CATEGORIES_SHOWN).map(bar)}
      {rows.length > CATEGORIES_SHOWN ? (
        <details class="fine">
          <summary>
            {rows.length - CATEGORIES_SHOWN} more
            <Ico name="right" cls="sm chev" />
          </summary>
          {rows.slice(CATEGORIES_SHOWN).map(bar)}
        </details>
      ) : null}
    </Section>
  );
};

/** The last months, one tap each, newest at the right; a tap swaps the page's middle in place. */
const MonthPick: FC<{ path: string; months: string[]; month: string; swap?: string }> = ({ path, months, month, swap }) =>
  months.length > 1 ? (
    <nav class="subnav" aria-label="Month">
      <div class="range">
        {months.slice(-MONTHS_SHOWN).map((m) => (
          <a href={`${path}?month=${m}`} data-swap={swap} aria-current={m === month ? "true" : undefined}>
            {monthName(m)}
          </a>
        ))}
      </div>
    </nav>
  ) : null;

/** Everything that changes with the month or the category: swapped as one part, so the list and the bars always agree. */
export const SpendingBody: FC<{ view: MoneyView; pace: Pace; month: string; months: string[]; today: string; rows: TxnRow[]; category?: string; all: boolean }> = ({ view, pace, month, months, today, rows, category, all }) => {
  const now = month === today.slice(0, 7);
  const listed = category ? rows.filter((t) => t.countedAs === category) : rows;
  const { usual, usualByToday } = view;
  const gap = now && usualByToday && usualByToday.spent > 0 ? view.now.spent - usualByToday.spent : null;
  const chip = (label: Child, on: boolean, to?: string) => (
    <a class="fchip" href={to ? paymentsHref(month, to).replace("#payments", "") : `/cash?month=${month}`} data-swap="spending" aria-current={on ? "true" : undefined}>
      {label}
    </a>
  );
  return (
    <div id="spending" class="stack">
      <MonthPick path="/cash" months={months} month={month} swap="spending" />
      <div class="grid12">
        <div class="c8 stack">
          <Section id="sofar" title={now ? `${monthName(month, true)} so far` : shortMonthYear(month)} meta={now ? `1 to ${dayMonth(today)}` : "the whole month"}>
            <div class="figs">
              <Figure label="Spent" minor={view.now.spent} usual={usual?.spent} />
              <Figure label="Came in" minor={view.now.earned} usual={usual?.earned} href={`/cash/in?month=${month}`} />
              <Figure label="Invested" minor={view.now.invested} usual={usual?.invested} href="/wealth/sips" />
              <Figure label="Left over" minor={view.now.left} usual={usual?.left} />
            </div>
            <div class="chart">
              <PaceChart now={pace.now} usual={pace.usual} month={month} label={`Spending in ${monthName(month, true)} against a usual month`} />
            </div>
            {gap !== null ? (
              <p class="muted sm">
                {Math.abs(gap) < EVEN_PAISE ? "As much" : <><span class="fig">{inr(Math.abs(gap))}</span> {gap < 0 ? "less" : "more"}</>} {Math.abs(gap) < EVEN_PAISE ? "as" : "than"} by this day in a usual month, the average of the last {view.usualMonths}.
              </p>
            ) : null}
            {view.other !== 0 ? (
              <p class="muted sm">
                <Figs text={`Not counted: ${inr(Math.abs(view.other))} net ${view.other > 0 ? "came in" : "went out"} as loans, repayments and refunds.`} />
              </p>
            ) : null}
          </Section>
          <Section id="payments" title="Payments" meta={<>{listed.length} · <span class="fig">{inr(listed.reduce((s, t) => s + t.countedMinor, 0))}</span></>}>
            <div class="fchips">
              {chip("All", !category)}
              {view.untagged > 0 || category === UNTAGGED ? chip(`Untagged ${view.untagged}`, category === UNTAGGED, UNTAGGED) : null}
              {category && category !== UNTAGGED ? chip(categoryLabel(category), true, category) : null}
            </div>
            <div class="panel">
              <TxnList rows={all ? listed : listed.slice(0, ROWS_SHOWN)} today={today} empty={category === UNTAGGED ? "All tagged. Nothing left here." : "No payments."} />
              {!all && listed.length > ROWS_SHOWN ? (
                <a class="more-link" href={`/cash?month=${month}${category ? `&category=${encodeURIComponent(category)}` : ""}&show=all`} data-swap="spending" data-at="payments">
                  Show all {listed.length}
                  <Ico name="down" cls="sm" />
                </a>
              ) : null}
            </div>
          </Section>
        </div>
        <div class="c4 sticky">
          <CategoryBars view={view} month={month} category={category} />
        </div>
      </div>
    </div>
  );
};

export const SpendingPage: FC<Parameters<typeof SpendingBody>[0]> = (props) => (
  <div class="page full">
    <SpendingBody {...props} />
    <div class="grid12">
      <MoreList
        items={[
          ["Month by month", "What was spent, invested and left over, and each category by month", "/cash/months"],
          ["Who it went to", "Every payee, most first, the account it left from, and the biggest payments", `/cash/out?month=${props.month}`],
          ["Money in", "Salary, interest and invoices, month by month", `/cash/in?month=${props.month}`],
          ["Money in the bank", "What is free after the bills due soon and the months of spending you keep", "/cash/bank"],
          ["Coming up", "Bills, premiums, deposits and tax dates over the next year", "/cash/coming"],
          ["Download", "This tax year's payments as a file, for a spreadsheet or a CA", "/cash/payments.csv"],
        ]}
      />
    </div>
  </div>
);

// ── Month by month ──────────────────────────────────────────────

/** What is different from a usual month by this day, furthest first. */
const DifferentSection: FC<{ view: MoneyView; today: string }> = ({ view, today }) => {
  const rows = different(view, DIFFERENT_SHOWN);
  if (view.usual === null || rows.length === 0) return null;
  return (
    <Section title="Different this month" meta={`by ${dayMonth(today)}, against a usual month`}>
      <ol class="panel rows">
        {rows.map((c) => (
          <li>
            <a class="row" href={paymentsHref(today.slice(0, 7), c.category)}>
              <span style="min-width:0">
                <span class="t">{categoryLabel(c.category)}</span>
                <span class="s">
                  <span class="fig">{inr(c.now)}</span> so far · usually <span class="fig">{inr(c.usualByToday)}</span>
                </span>
              </span>
              <span class="r">
                <span class="v">{compactInr(Math.abs(c.gap))}</span>
                <span class="w muted">{c.gap > 0 ? "more" : "less"}</span>
              </span>
            </a>
          </li>
        ))}
      </ol>
    </Section>
  );
};

/** Where each month's money went: spent, invested and left over, as columns and as shares of what came in. */
const MonthsSection: FC<{ flows: MonthlyFlow[]; today: string }> = ({ flows, today }) => {
  const months = moneyByMonth(flows, monthsOf(flows, today));
  if (months.length === 0) return null;
  const thisMonth = today.slice(0, 7);
  const KEYS = ["spent", "invested", "left"] as const;
  const label = { spent: "Spent", invested: "Invested", left: "Left over" };
  return (
    <Section id="months" title="Spent, invested and left over" meta={`last ${months.length} month${months.length === 1 ? "" : "s"}`} cls="chart">
      <Legend items={KEYS.map((k) => ({ label: label[k], colour: FLOW_COLOURS[k] }))} />
      <ColumnChart
        label="Where each month's money went"
        head="All"
        columns={months.map((m) => ({
          label: monthName(m.month),
          tableLabel: shortMonthYear(m.month),
          valueInrPaise: KEYS.reduce((s, k) => s + Math.max(0, m[k]), 0),
          current: m.month === thisMonth,
          note: m.month === thisMonth ? "so far" : undefined,
          parts: KEYS.map((k) => ({ label: label[k], valueInrPaise: Math.max(0, m[k]), colour: FLOW_COLOURS[k] })),
        }))}
      />
      <div class="panel xscroll" style="margin-top:12px">
        <table class="data cmpt tight">
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col" class="num">Came in</th>
              {KEYS.map((k) => (
                <th scope="col" class="num">{label[k]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...months].reverse().map((m) => (
              <tr>
                <th scope="row">
                  <a href={`/cash?month=${m.month}`} aria-label={shortMonthYear(m.month)}>{monthName(m.month)}</a>
                </th>
                <td class="num">
                  <span class="money">{compactInr(m.earned)}</span>
                </td>
                {KEYS.map((k) => (
                  <td class="num">
                    <span class={`money${m[k] < 0 ? " loss" : ""}`}>{compactInr(m[k])}</span>
                    {m.earned > 0 && m[k] > 0 ? <small>{pct(m[k] / m.earned, false, 0)}</small> : null}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p class="note">Percentages are of what came in. Invested is after money taken back out, so selling one fund to buy another doesn't count twice. Moves between your own accounts, loans and refunds are left out.</p>
    </Section>
  );
};

/** Categories down, months across, newest first, so a phone shows this month beside the last few. */
const CategoryMonths: FC<{ flows: MonthlyFlow[]; months: string[] }> = ({ flows, months }) => {
  const totals = new Map<string, number>();
  for (const f of flows) totals.set(f.category, (totals.get(f.category) ?? 0) + f.totalMinor);
  const names = [...totals].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const shown = names.slice(0, TABLE_CATEGORIES);
  const rest = new Set(names.slice(TABLE_CATEGORIES));
  const cell = (month: string, of: (category: string) => boolean) => flows.reduce((s, f) => (f.month === month && of(f.category) ? s + f.totalMinor : s), 0);
  const line = (label: Child, of: (category: string) => boolean, cls?: string) => (
    <tr class={cls}>
      <th scope="row">{label}</th>
      {months.map((m) => {
        const v = cell(m, of);
        return <td class="num">{v > 0 ? <span class="money">{compactInr(v)}</span> : <span class="muted">—</span>}</td>;
      })}
    </tr>
  );
  return (
    <Section id="by-month" title="Each category by month">
      <div class="panel xscroll">
        <table class="data cmpt">
          <thead>
            <tr>
              <th scope="col">Category</th>
              {months.map((m) => (
                <th scope="col" class="num">{monthName(m)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((name) => line(categoryLabel(name), (c) => c === name))}
            {rest.size > 0 ? line(`${rest.size} more`, (c) => rest.has(c)) : null}
            {line("All", () => true, "sum")}
          </tbody>
        </table>
      </div>
    </Section>
  );
};

export const MonthsPage: FC<{ view: MoneyView; flows: MonthlyFlow[]; today: string }> = ({ view, flows, today }) => {
  const spent = flows.filter((f) => f.flow === "spent");
  const months = monthsOf(spent, today);
  return (
    <div class="page">
      <MonthsSection flows={flows} today={today} />
      <DifferentSection view={view} today={today} />
      {months.length > 1 ? <CategoryMonths flows={spent} months={[...months].reverse()} /> : null}
    </div>
  );
};

// ── Money in the bank ───────────────────────────────────────────

/** One person's money at one bank, past what deposit insurance covers. */
export interface BankOverLimit {
  who: string;
  bank: string;
  minor: number;
}

/** What is in the bank, what of it is spoken for, and what is free. */
export const BankSection: FC<{ bank: BankCash; accounts: AccountView[]; personId: string | null; overLimit: BankOverLimit[] }> = ({ bank, accounts, personId, overLimit }) => {
  const rows: MeterRow[] = accounts
    .filter((a) => a.kind === "bank" && a.currency === "INR" && a.balanceInrPaise !== null)
    .map((a) => ({
      label: a.label,
      valueInrPaise: Math.round((a.balanceInrPaise as number) * (personId ? (a.owners.find((o) => o.personId === personId)?.share ?? 0) : 1)),
      href: `/accounts/${encodeURIComponent(a.id)}`,
      sub: a.balanceDate ? `as of ${dayMonth(a.balanceDate)}` : undefined,
    }))
    .filter((r) => r.valueInrPaise !== 0)
    .sort((a, b) => b.valueInrPaise - a.valueInrPaise);
  const line = (label: Child, value: Child, cls = "") => (
    <tr class={cls}>
      <th scope="row">{label}</th>
      <td class="num">{value}</td>
    </tr>
  );
  return (
    <Section id="bank" title="Money in the bank" meta={<span class="fig">{rupees(bank.savings)}</span>}>
      <Meters rows={rows} base={bank.savings * 100} empty="No bank accounts linked." />
      <div class="panel" style="margin-top:12px">
        {bank.monthlySpend === null || bank.free === null ? (
          <p class="empty">What is free shows once there are three full months of spending.</p>
        ) : (
          <table class="data cmpt">
            <tbody>
              {line("In the bank", <span class="money">{rupees(bank.savings)}</span>)}
              {line(
                <>
                  {`Kept for ${bank.keepMonths} month${bank.keepMonths === 1 ? "" : "s"} of spending`} <small>at <span class="money">{rupees(bank.monthlySpend)}</span> a month, tax left out</small>
                </>,
                <span class="money">{rupees(-bank.keepMonths * bank.monthlySpend)}</span>,
              )}
              {line(`Bills due in ${DUES_DAYS} days`, <span class="money">{rupees(-bank.duesSoon)}</span>)}
              {line("Free", <span class="money">{rupees(bank.free)}</span>, "sum")}
            </tbody>
          </table>
        )}
      </div>
      <p class="note">
        How many months to keep is your choice, in <a href="/settings#limits">Settings</a>.
      </p>
      {overLimit.length > 0 ? (
        <p class="note">
          <Figs
            text={`Banks insure up to ${inr(DICGC_LIMIT_MINOR)} per person per bank, savings and FDs together (DICGC). Over it: ${overLimit.map((o) => `${o.who} at ${o.bank}, ${inr(o.minor)}`).join("; ")}.`}
          />
        </p>
      ) : null}
    </Section>
  );
};

// ── Who it went to, and money in ─────────────────────────────────

/** Sums what is counted of each row under a name, largest first. */
function grouped(rows: readonly TxnRow[], name: (t: TxnRow) => string): { name: string; paise: number; count: number }[] {
  const by = new Map<string, { name: string; paise: number; count: number }>();
  for (const t of rows) {
    const key = name(t);
    const g = by.get(key) ?? { name: key, paise: 0, count: 0 };
    g.paise += t.countedMinor;
    g.count++;
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => b.paise - a.paise);
}

/** One direction of money: a month at a time, by who it went to or came from, and by account. */
export const FlowsPage: FC<{
  kind: "spending" | "income";
  flows: MonthlyFlow[];
  /** The chosen month's rows of this kind, newest first. */
  rows: TxnRow[];
  month: string;
  invoices?: InvoiceRow[];
  today: string;
  people: Person[];
  personId: string | null;
}> = ({ kind, flows: allFlows, rows, month, invoices, today, people, personId }) => {
  const out = kind === "spending";
  const path = out ? "/cash/out" : "/cash/in";
  const flows = allFlows.filter((f) => f.flow === (out ? "spent" : "earned"));
  const months = monthsOf(flows, today);
  const totalOf = (m: string) => flows.reduce((s, f) => (f.month === m ? s + f.totalMinor : s), 0);
  const total = totalOf(month);
  const name = `${monthName(month, true)}${month === today.slice(0, 7) ? " so far" : ""}`;
  const nothing = `Nothing in ${monthName(month, true)}.`;
  const meters = (of: { name: string; paise: number; count: number }[]): MeterRow[] => [
    ...of.slice(0, PAYEES_SHOWN).map((g) => ({ label: g.name, valueInrPaise: g.paise, sub: g.count > 1 ? `${g.count} payments` : undefined })),
    ...(of.length > PAYEES_SHOWN ? [{ label: `${of.length - PAYEES_SHOWN} more`, valueInrPaise: of.slice(PAYEES_SHOWN).reduce((s, g) => s + g.paise, 0) }] : []),
  ];
  const tabs = [
    { key: "payee", label: out ? "Paid to" : "From", heading: out ? "Who it went to" : "Who it came from", body: <Meters rows={meters(grouped(rows, payee))} base={total} empty={nothing} /> },
    { key: "account", label: "Account", heading: out ? "Paid from" : "Came into", body: <Meters rows={meters(grouped(rows, (t) => t.accountLabel))} base={total} empty={nothing} /> },
    ...(out ? [] : [{ key: "category", label: "Kind", heading: "By kind", body: <Meters rows={flows.filter((f) => f.month === month).map((f) => ({ label: categoryLabel(f.category), valueInrPaise: f.totalMinor }))} base={total} empty={nothing} /> }]),
  ];
  return (
    <div class="page">
      <MonthPick path={path} months={months} month={month} />
      <Section title={`${out ? "Spent" : "Came in"}, ${name}`} meta={personId ? `${whose(people.find((p) => p.id === personId)?.displayName ?? personId)} accounts` : "all accounts"}>
        <p class="mid">{inr(total)}</p>
        <div class="chart">
          <ColumnChart
            label={`${out ? "Spent" : "Came in"} per month`}
            head={out ? "Spent" : "Came in"}
            columns={months.map((m) => ({ label: monthName(m), tableLabel: shortMonthYear(m), valueInrPaise: totalOf(m), current: m === month, note: m === today.slice(0, 7) ? "so far" : undefined }))}
          />
        </div>
        <p class="note">
          {out ? "Moves between your own accounts and investments are left out; linked refunds are netted." : "Moves between your own accounts, refunds, money back from investments and borrowing are left out."}
        </p>
      </Section>
      <Split id="by" title={`${name}, by`} meta={<span class="fig">{inr(total)}</span>} legend={`${name} by`} tabs={tabs} />
      {invoices && invoices.length > 0 ? (
        <Section title="Invoices" meta={String(invoices.length)}>
          <ol class="panel rows">
            {invoices.map((i) => (
              <li class="row">
                <span style="min-width:0">
                  <span class="t">{i.invoiceNo}</span>
                  <span class="s">
                    {longDate(i.invoiceDate)} · <span class="fig">{(i.amountMinor / 100).toLocaleString("en-IN", { style: "currency", currency: i.currency })}</span>
                  </span>
                </span>
                <span class="r">{i.receivedInrPaise === null ? <span class="w warn">Unmatched</span> : <span class="v">{inr(i.receivedInrPaise)}</span>}</span>
              </li>
            ))}
          </ol>
        </Section>
      ) : null}
      <Section id="payments" title={out ? "Biggest payments" : "Money in"} meta={name}>
        <div class="panel">
          <TxnList rows={out ? [...rows].sort((a, b) => b.countedMinor - a.countedMinor).slice(0, BIGGEST_SHOWN).sort((a, b) => b.txnDate.localeCompare(a.txnDate) || b.id - a.id) : rows} today={today} />
        </div>
      </Section>
    </div>
  );
};

// ── One payment's tag ───────────────────────────────────────────

/** Changes a payment's tag, with the last change one tap from undone. */
export const TagPage: FC<{ choice: TagChoice; name: string; saved?: number; undone?: number; error?: string }> = ({ choice, name, saved, undone, error }) => {
  const { row, others, categories } = choice;
  const out = row.amountMinor < 0;
  const alike = others.length;
  const count = (n: number) => `${n} payment${n === 1 ? "" : "s"}`;
  return (
    <div class="page">
      {error ? (
        <p class="flash error" role="alert">
          {error}
        </p>
      ) : null}
      {undone ? <p class="flash" role="status">{`${count(undone)} put back as before.`}</p> : null}
      {saved ? (
        <form class="flash" method="post" action="/cash/tag/undo" role="status">
          <input type="hidden" name="id" value={String(row.id)} />
          <span>{`${count(saved)} changed. `}</span>
          <button type="submit" class="linkish">
            Undo
          </button>
        </form>
      ) : null}
      <Section title={name} meta={longDate(row.txnDate)}>
        <div class="panel">
          <table class="data cmpt">
            <tbody>
              <tr>
                <th scope="row">{out ? "Paid" : "Came in"}</th>
                <td class="num">
                  <span class="money">{inr(Math.abs(row.amountMinor))}</span>
                </td>
              </tr>
              <tr>
                <th scope="row">Account</th>
                <td class="num">{row.accountLabel}</td>
              </tr>
              <tr>
                <th scope="row">Tag now</th>
                <td class="num">{row.category ? categoryLabel(row.category) : "None"}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {row.paired ? (
          <p class="note">This is a move between your own accounts, so it has no tag of its own.</p>
        ) : (
          <form class="quick pad panel" style="margin-top:12px" method="post" action={`/cash/tag/${row.id}`}>
            <label>
              New tag
              <select name="categoryId" required>
                <option value="">Choose</option>
                {categories.map((c) => (
                  <option value={c.id} disabled={c.name === row.category}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {alike > 0 ? (
              <label class="check">
                <input type="checkbox" name="all" value="1" />
                {`Also the other ${count(alike)} ${out ? "to" : "from"} ${name} tagged ${row.category ? categoryLabel(row.category) : "nothing"}`}
              </label>
            ) : null}
            <div class="actions">
              <button type="submit">Change it</button>
            </div>
          </form>
        )}
      </Section>
    </div>
  );
};
