import type { Child, FC } from "hono/jsx";
import { plainName } from "../ai/questions";
import { RULES } from "../analysis/tax";
import { earningsFrom, otherInText, type PersonTax, type Sale, type TaxSheet } from "../db/tax";
import { inr, longDate, shortMonthYear, units } from "./format";
import { ENTRY_WORDS } from "./tax";
import { Section } from "./pages";

// One person's tax year on a page for their CA: the Tax page's figures, the rows behind them, and what Counterfoil can't
// know. Prints black on white (the layout's print styles). No PAN or account number: those are written in by hand.

export const PRINT = `document.querySelector("[data-print]").addEventListener("click",()=>window.print())`;
const rs = (rupees: number) => inr(Math.round(rupees * 100));

const Figures: FC<{ rows: ([string, string | null, number] | null)[] }> = ({ rows }) => (
  <dl class="recon sheet">
    {rows
      .filter((r) => r !== null)
      .map(([label, note, amount]) => (
        <div>
          <dt>
            {label}
            {note ? <small>{note}</small> : null}
          </dt>
          <dd>{rs(amount)}</dd>
        </div>
      ))}
  </dl>
);

export const Table: FC<{ head: string[]; rows: Child[][]; total?: Child[] }> = ({ head, rows, total }) => (
  <div class="scroll">
    <table class="data">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th scope="col" class={i === 0 ? undefined : "num"}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {[...rows, ...(total ? [total] : [])].map((cells) => (
          <tr class={cells === total ? "sum" : undefined}>
            {cells.map((cell, i) => (i === 0 ? <th scope="row">{cell}</th> : <td class="num">{cell}</td>))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const Money: FC<{ rupees: number }> = ({ rupees }) => <span class="money">{rs(rupees)}</span>;
const HEADS: readonly Sale["head"][] = ["Equity, held over 1 year", "Equity, held under 1 year", "Other, long-term", "At slab rates", "Crypto"];

/** What the CA should settle: only what applies to this person. */
function questions({ person: p, foreign, sales }: TaxSheet): string[] {
  const asked = p.payers.filter((x) => x.work === null);
  const no = p.payers.filter((x) => x.work === false);
  const crypto = sales.some((s) => s.head === "Crypto");
  const typed = p.entries.filter((e) => e.kind === "other" && e.label).map((e) => e.label as string);
  const listed = new Intl.ListFormat("en-IN", { type: "conjunction" }).format([...new Set(typed)]);
  return [
    p.receiptsAhead > 0 ? `Work receipts are ${rs(p.receiptsYtd)} since 1 April, plus ${rs(p.receiptsAhead)} expected by 31 March (an average month of the ${p.averagedMonths} before). Use the actual figure once the year ends.` : null,
    asked.length > 0 ? `Not counted: ${earningsFrom(asked)} not yet said to be work or not.` : null,
    no.length > 0 ? `Not counted: ${earningsFrom(no)} said not to be work.` : null,
    p.otherIn.length > 0 ? `Not counted: ${otherInText(p.otherIn)}. Please say which of it is income.` : null,
    p.slab.professional > 0 ? `Profession income is taken as ${Math.round(RULES.presumptiveShare * 100)}% of receipts. Please confirm this work counts as a listed profession.` : null,
    p.overPresumptiveLimit ? "Receipts are over the presumptive limit, so books are needed." : null,
    foreign.length > 0 ? `Holds ${foreign.length} investment${foreign.length === 1 ? "" : "s"} abroad. Please fill the return's foreign-asset part, and check which return form still applies with them.` : null,
    foreign.length > 0 ? "Dividends on shares abroad, the tax withheld on them there, and any sale of them are not in this sheet: take them from the broker's yearly statement." : null,
    crypto ? "Crypto gains are at 30% flat, with no loss set off. Any tax the exchange deducted is not in this sheet." : null,
    typed.length > 0 ? `${listed} ${new Set(typed).size === 1 ? "is" : "are"} shown as other income. Please confirm the right head.` : null,
    p.lower !== p.regime ? `The ${p.lower} regime works out ${rs(Math.abs(p.taxNew.total - p.taxOld.total))} cheaper than the ${p.regime} one used here.` : null,
    ...p.clubbedFrom.map((c) => `Includes ${c.name}'s ${rs(c.amount)}, as a minor's income.`),
    p.birthYear === null ? "Birth year is not set, so age-based slabs are not applied." : null,
    "Losses brought forward from earlier years are not in this sheet.",
  ].filter((q) => q !== null);
}

const income = (p: PersonTax): ([string, string | null, number] | null)[] => {
  const { gross: g, slab: s, booked: b } = p;
  const business = g.businessDigital + g.businessOther;
  return [
    g.professional > 0 ? ["Profession", `${rs(g.professional)} received, half taken as income`, s.professional] : null,
    business > 0 ? ["Business", `${rs(business)} received, ${rs(g.businessDigital)} of it digitally`, s.business] : null,
    g.salary > 0 ? ["Salary", `${rs(g.salary)} gross, less the standard deduction`, s.salary] : null,
    g.rent > 0 ? ["Rent", `${rs(g.rent)} received, less 30%`, s.rent] : null,
    g.other > 0 ? ["Interest, dividends and other", p.depositInterest > 0 ? `at slab rates; ${rs(p.depositInterest)} of it builds up in deposits (estimate)` : "at slab rates", s.other] : null,
    b.normal !== 0 ? ["Gains at slab rates", null, b.normal] : null,
    b.stcgEquity !== 0 ? ["Equity gains, under 1 year", "20%", b.stcgEquity] : null,
    b.ltcgEquity !== 0 ? ["Equity gains, over 1 year", "12.5% past ₹1,25,000", b.ltcgEquity] : null,
    b.ltcgOther !== 0 ? ["Other long-term gains", "12.5%", b.ltcgOther] : null,
    b.vda > 0 ? ["Crypto gains", "30% flat", b.vda] : null,
    p.regime === "old" && p.deductions > 0 ? ["Deductions", "old regime, after caps", -p.deductions] : null,
  ];
};

export const TaxSheetPage: FC<{ sheet: TaxSheet; years: readonly string[] }> = ({ sheet, years }) => {
  const { person: p, year, today, sales, receipts, foreign } = sheet;
  const paid = p.paid.tds + p.paid.advance;
  const over = paid - p.tax.total;
  const lines = income(p).filter((r) => r !== null);
  const sum = (key: "earnings" | "interest" | "dividends") => receipts.reduce((s, r) => s + r[key], 0);
  const payments = p.entries.filter((e) => e.kind === "tds" || e.kind === "advance");
  const typed = p.entries.filter((e) => e.kind !== "tds" && e.kind !== "advance");
  return (
    <div class="page taxsheet">
      <div class="noprint sheet-act">
        <nav class="range" aria-label="Tax year">
          {years.map((y) => (
            <a href={`/tax/sheet/${encodeURIComponent(p.id)}?year=${y}`} aria-current={y === year.label ? "true" : undefined}>{y}</a>
          ))}
        </nav>
        <button type="button" class="btn" data-print>
          Print or save as PDF
        </button>
      </div>
      <section class="hero">
        <h2 class="sheet-h">{`Tax sheet, ${year.label}`}</h2>
        <p class="muted">{`${p.name === "Me" ? "" : `${p.name} · `}1 April ${year.start.slice(0, 4)} to 31 March ${year.end.slice(0, 4)} · figures as of ${longDate(today)}${today >= year.end ? "" : " · an estimate until the year ends"}`}</p>
        <p class="sheet-id">
          <span>Full name</span>
          <span>PAN</span>
        </p>
      </section>

      <Section title="The year in short" meta={`${p.regime} regime${p.age === null ? "" : `, age ${p.age} on 31 March`}`}>
        <div class="panel">
          <Figures
            rows={[
              ["Tax, new regime", null, p.taxNew.total],
              ["Tax, old regime", null, p.taxOld.total],
              ["Already paid", `TDS ${rs(p.paid.tds)}, advance tax ${rs(p.paid.advance)}`, paid],
              over >= 1 ? ["Overpaid", "comes back as a refund", over] : ["Still to pay", p.advance.next ? `${rs(Math.max(0, p.advance.next.byThen))} of it by ${longDate(p.advance.next.date)} as advance tax` : p.advance.required ? "past the last advance tax date: pay before filing" : "no advance tax due", p.due],
            ]}
          />
        </div>
      </Section>

      <Section title="Income">
        <div class="panel">{lines.length > 0 ? <Figures rows={lines} /> : <p class="empty">None recorded.</p>}</div>
      </Section>

      {receipts.length > 0 ? (
        <Section title="Received in the bank since 1 April" meta="as tagged">
          <div class="panel">
            <Table
              head={["Month", "Earnings", "Interest", "Dividends"]}
              rows={receipts.map((r) => [shortMonthYear(r.month), <Money rupees={r.earnings} />, <Money rupees={r.interest} />, <Money rupees={r.dividends} />])}
              total={["Total", <Money rupees={sum("earnings")} />, <Money rupees={sum("interest")} />, <Money rupees={sum("dividends")} />]}
            />
          </div>
        </Section>
      ) : null}

      {HEADS.map((head) => {
        const rows = sales.filter((s) => s.head === head);
        if (rows.length === 0) return null;
        const total = (key: "proceeds" | "cost") => rows.reduce((s, r) => s + r[key], 0);
        return (
          <Section title={`Sold: ${head}`} meta={`${rows.length} sale${rows.length === 1 ? "" : "s"}`}>
            <div class="panel">
              <Table
                head={["What", "Sold for", "Cost", "Gain"]}
                rows={rows.map((r) => [
                  <>
                    {plainName(r.name)}
                    <small>{`${units(r.quantity)} units`}</small>
                    <small>{`${longDate(r.acquiredOn)} →`} {longDate(r.soldOn)}</small>
                  </>,
                  <Money rupees={r.proceeds} />,
                  <Money rupees={r.cost} />,
                  <Money rupees={r.proceeds - r.cost} />,
                ])}
                total={["Total", <Money rupees={total("proceeds")} />, <Money rupees={total("cost")} />, <Money rupees={total("proceeds") - total("cost")} />]}
              />
            </div>
          </Section>
        );
      })}

      {typed.length > 0 ? (
        <Section title="Typed in by the family" meta="no document in Counterfoil">
          <div class="panel">
            <Figures rows={typed.map((e) => [ENTRY_WORDS[e.kind], e.label, e.amount])} />
          </div>
        </Section>
      ) : null}

      {payments.length > 0 ? (
        <Section title="Tax paid">
          <div class="panel">
            <Figures rows={payments.map((e) => [ENTRY_WORDS[e.kind], [e.paidOn ? longDate(e.paidOn) : null, e.label].filter(Boolean).join(" · ") || null, e.amount])} />
          </div>
        </Section>
      ) : null}

      {foreign.length > 0 ? (
        <Section title="Investments abroad" meta="value today">
          <div class="panel">
            <Table head={["What", "Units", "Value"]} rows={foreign.map((f) => [plainName(f.name), units(f.quantity), <Money rupees={f.value} />])} />
          </div>
        </Section>
      ) : null}

      <Section title="For the CA to settle">
        <ol class="panel sheet-q">
          {questions(sheet).map((q) => (
            <li>{q}</li>
          ))}
        </ol>
      </Section>
      <p class="note">Worked out by Counterfoil from bank, broker and typed-in figures. Arithmetic, not tax advice.</p>
      <script dangerouslySetInnerHTML={{ __html: PRINT }} />
    </div>
  );
};
