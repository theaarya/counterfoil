import type { Child, FC } from "hono/jsx";
import { plainName } from "../ai/questions";
import { afterTax, rateRows, type Reading } from "../analysis/fixedincome";
import { RULES, type EntryKind, type Income, type Room, type SaleTax } from "../analysis/tax";
import type { Payer, PersonTax, TaxPosition } from "../db/tax";
import type { Due } from "./attention";
import { Ico } from "./charts";
import { changeTone, dayMonth, inr, longDate, MINUS, pct, signedInr } from "./format";
import { Term } from "./glossary";
import { Figs, Flash, Section } from "./pages";
import { Bars, More, MoreList } from "./parts";
import { lakhs, p0 } from "./research";

// Tax: one person's year from 1 April to 31 March, as it stands and as it may end, with everything behind it. The family
// view sets the people side by side. Rules are in src/analysis/tax.ts, figures in src/db/tax.ts; arithmetic, not advice.

const rate2 = (percent: number) => `${percent.toFixed(2)}%`;
const rs = (rupees: number) => inr(Math.round(rupees * 100));
/** When the rules were last held against the Act's own text. */
const RULES_CHECKED = "2026-12-19";

const BASIS_WORDS = { salary: "Salary or pension", presumptive_professional: "Freelance or profession, taxed on half (presumptive)", none: "Not pay: leave it out" } as const;
export const ENTRY_WORDS: Record<EntryKind, string> = {
  salary: "Salary, before any deduction",
  professional: "Freelance or professional fees",
  business: "Business receipts (6% / 8%)",
  rent: "Rent received",
  other: "Other income",
  ded_80c: "80C: PF, PPF, ELSS, life cover, tuition",
  ded_nps: "NPS, over and above 80C",
  ded_health: "Health insurance, own family",
  ded_health_parents: "Health insurance, parents",
  ded_interest: "Savings account interest",
  ded_hra: "HRA, the exempt part",
  ded_home_loan: "Home loan interest",
  tds: "TDS deducted",
  advance: "Advance tax paid",
};
/** Extra words in the Kind list only. */
const ENTRY_HINTS: Partial<Record<EntryKind, string>> = { ded_hra: " (from Form 16)", ded_home_loan: " (a home you live in)", other: " (interest, small side income)", business: " (a CA's call for small side income)" };
const ENTRY_GROUPS: { label: string; kinds: readonly EntryKind[] }[] = [
  { label: "Income for the year", kinds: ["salary", "professional", "business", "rent", "other"] },
  { label: "Deductions, old regime only", kinds: ["ded_80c", "ded_nps", "ded_health", "ded_health_parents", "ded_interest", "ded_hra", "ded_home_loan"] },
  { label: "Tax already paid", kinds: ["tds", "advance"] },
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const incomeSum = (i: Income) => i.normal + i.stcgEquity + i.ltcgEquity + i.ltcgOther + i.vda;
const KINDS: { key: "normal" | "ltcgEquity" | "stcgEquity"; label: string }[] = [
  { key: "normal", label: "Interest · FD · debt" },
  { key: "ltcgEquity", label: "Equity held 1Y+" },
  { key: "stcgEquity", label: "Equity under 1Y" },
];
/** Room at or above this shows as unlimited (no tax at any realistic amount). */
const UNLIMITED_ROOM = 10_000_000;
const afterRoom = (room: Room) => (room.cliff ? "then cliff" : `then ${p0(room.rateAfter)}`);


/** Where the person's tax starts: the income that still carries none. */
function taxStart(p: PersonTax): number {
  const room = p.rooms.normal.taxFree;
  return room > 0 && room < UNLIMITED_ROOM ? p.income.normal + room : p.regime === "new" ? RULES.newRebate.incomeUpTo : RULES.oldRebate.incomeUpTo;
}

const YearCard: FC<{ p: PersonTax; label: string }> = ({ p, label }) => {
  const start = taxStart(p);
  const room = p.rooms.normal.taxFree;
  const most = Math.max(start * 1.25, p.income.normal * 1.1);
  const at = (n: number) => `${Math.min(100, (n / most) * 100).toFixed(1)}%`;
  const paid = p.paid.tds + p.paid.advance;
  const over = paid - p.tax.total;
  return (
    <section class="sec c7">
      <header>
        <h2>Tax this year</h2>
        <span class="muted sm">{`${label}, estimate`}</span>
      </header>
      <p class="total fig">{rs(p.tax.total)}</p>
      <p class="lede">
        {p.minor ? (
          "A minor's income is taxed with a parent's."
        ) : room > 0 ? (
          <>
            <span class="fig">{rs(room)}</span> {p.tax.total > 0 ? "more income before income is taxed too: the tax above is on gains" : "more income this year before any tax starts"}
          </>
        ) : p.due > 0 ? (
          <>
            <span class="fig">{rs(p.due)}</span> still to pay
          </>
        ) : over >= 1 ? (
          <>
            <span class="fig">{rs(over)}</span> paid too much: it comes back as a refund
          </>
        ) : (
          "All paid"
        )}
      </p>
      <div class="gauge" aria-hidden="true">
        <i style={`width:${at(p.income.normal)}`} />
        <u style={`left:${at(start)}`} />
      </div>
      <p class="scale">
        <span style="left:0">You <b class="fig">{lakhs(p.income.normal)}</b></span>
        <span class="edge" style={`left:${at(start)}`}>{`Tax starts past ${lakhs(start)}`}</span>
      </p>
      <p class="note">{`Counts what came in since 1 April and what the rest of the year may bring. ${p.regime === "new" ? "New" : "Old"} regime${p.regimeSet ? "" : ", as nothing else was chosen"}.${p.lower !== p.regime && Math.abs(p.taxNew.total - p.taxOld.total) >= 1 ? ` The ${p.lower} one works out ${rs(Math.abs(p.taxNew.total - p.taxOld.total))} lower.` : ""}`}</p>
    </section>
  );
};

const DatesCard: FC<{ dues: readonly Due[]; yearEnd: string; withNames: boolean; wide: boolean }> = ({ dues, yearEnd, withNames, wide }) => {
  const rows = [...dues.map((d) => ({ date: d.date, what: d.title, says: withNames || d.amount === null ? d.detail : "estimate, pay by this day", amount: d.amount })), { date: yearEnd, what: "Last day to use this year's tax-free gains", says: "and to pay anything that should count for this year", amount: null }].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <section class={wide ? "sec c12" : "sec c5"} id="dates">
      <header>
        <h2>Dates</h2>
      </header>
      <ul class="sum">
        {rows.map((r) => (
          <li>
            <span>
              {r.what}
              <small>{r.says}</small>
            </span>
            <b>
              {dayMonth(r.date)}
              {r.amount ? <small class="fig">{r.amount}</small> : null}
            </b>
          </li>
        ))}
      </ul>
    </section>
  );
};

const paymentsOf = (x: Payer) => `${x.count} payment${x.count === 1 ? "" : "s"}`;

const PayersForm: FC<{ p: PersonTax }> = ({ p }) => (
  <>
    <p class="muted">
      Everyone whose payments are tagged Earnings or Salary since 1 April. Tick the ones that are pay for your work: only those count as income. Rewards, refunds, share sales and friends stay out.
    </p>
    <form method="post" action="/tax/payers">
      <input type="hidden" name="personId" value={p.id} />
      <ul class="ticklist">
        {p.payers.map((x) => (
          <li>
            <label class="check">
              <input type="hidden" name="payer" value={x.key} />
              <input type="checkbox" name="work" value={x.key} checked={x.work === true} />
              <span>
                <b>{x.name}</b>
                <small>{`${paymentsOf(x)}${x.work === null ? ", not said yet" : ""}`}</small>
              </span>
              <span class="fig num">{rs(x.amount)}</span>
            </label>
          </li>
        ))}
      </ul>
      <p>
        <button type="submit" class="btn">Save</button>
      </p>
    </form>
  </>
);

/** Whose payments are pay. Nothing else in the tax counts until this is said, so it asks first; once said, only those who pay are listed. */
const PayersCard: FC<{ p: PersonTax; saved: boolean }> = ({ p, saved }) => {
  const work = p.payers.filter((x) => x.work);
  if (p.payers.length === 0 || p.basis === "none") return null;
  return (
    <section class="sec c12" id="payers">
      <header>
        <h2>{p.asksPayers ? "Who pays you for work?" : "Who pays you for work"}</h2>
        <span class="muted sm">{p.asksPayers ? `${p.payers.filter((x) => x.work === null).length} to say` : "since 1 April"}</span>
      </header>
      {saved ? <p class="flash" role="status">Saved. The figures here follow it.</p> : null}
      {p.asksPayers ? (
        <PayersForm p={p} />
      ) : (
        <>
          {work.length > 0 ? (
            <ul class="sum">
              {work.map((x) => (
                <li>
                  <span>
                    {x.name}
                    <small>{paymentsOf(x)}</small>
                  </span>
                  <b class="fig">{rs(x.amount)}</b>
                </li>
              ))}
            </ul>
          ) : (
            <p class="muted">Nobody yet this year.</p>
          )}
          <details class="tview">
            <summary>
              Change
              <Ico name="down" cls="sm" />
            </summary>
            <PayersForm p={p} />
          </details>
        </>
      )}
    </section>
  );
};

const SumCard: FC<{ p: PersonTax }> = ({ p }) => {
  const t = p.tax;
  const gains = t.stcgTax + t.ltcgTax + t.vdaTax;
  return (
    <section class="sec c7" id="sum">
      <header>
        <h2>How it adds up</h2>
        <More href="/tax/typed">Add a line</More>
      </header>
      <ul class="sum">
        {workings(p).map(([label, note, value]) => (
          <li>
            <span>
              {label}
              <small>{note}</small>
            </span>
            <b class="fig">{value}</b>
          </li>
        ))}
        <li class="t">
          <span>Income that counts</span>
          <b class="fig">{lakhs(incomeSum(p.income))}</b>
        </li>
        {t.total > 0 || t.rebate > 0 ? (
          <li>
            <span>
              Tax on it
              <small>{[`${rs(t.slabTax)} by slab`, gains > 0 ? `${rs(gains)} on gains` : null, t.rebate > 0 ? `less ${rs(t.rebate)} rebate` : null, t.surcharge > 0 ? `${rs(t.surcharge)} surcharge` : null, t.cess > 0 ? `${rs(t.cess)} cess` : null].filter(Boolean).join(", ")}</small>
            </span>
            <b class="fig">{rs(t.total)}</b>
          </li>
        ) : null}
        {p.paid.tds + p.paid.advance > 0 ? (
          <li>
            <span>
              Already paid
              <small>{`${rs(p.paid.tds)} deducted, ${rs(p.paid.advance)} in advance`}</small>
            </span>
            <b class="fig">{rs(p.paid.tds + p.paid.advance)}</b>
          </li>
        ) : null}
      </ul>
      {p.leftOut.length > 0 ? (
        <div class="leftout">
          <h3>Not counted</h3>
          <ul>
            {p.leftOut.map((l) => (
              <li>
                <Figs text={l} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
};

const GainsCard: FC<{ p: PersonTax; yearEnd: string }> = ({ p, yearEnd }) => {
  const used = Math.max(0, p.booked.ltcgEquity);
  const left = Math.max(0, RULES.equityLtcgExempt - used);
  const soon = p.lots.filter((l) => !l.longTerm && l.gain > 0 && l.longTermFrom <= yearEnd).length;
  const other = [
    p.booked.stcgEquity !== 0 ? ["Shares and equity funds under a year", "taxed at 20%", p.booked.stcgEquity] : null,
    p.booked.ltcgOther !== 0 ? ["Other long-term gains", "taxed at 12.5%", p.booked.ltcgOther] : null,
    p.booked.normal !== 0 ? ["Gains taxed like income", "debt funds, short-term gold and US", p.booked.normal] : null,
    p.booked.vda > 0 ? ["Crypto", "taxed at 30%", p.booked.vda] : null,
  ].filter((x): x is [string, string, number] => x !== null);
  return (
    <section class="sec c5" id="gains">
      <header>
        <h2>Gains from selling</h2>
        <span class="muted sm">since 1 April</span>
      </header>
      <Bars
        rows={[
          { label: "Tax-free, used", value: used, text: lakhs(used), own: true },
          { label: "Tax-free, in all", value: RULES.equityLtcgExempt, text: lakhs(RULES.equityLtcgExempt) },
        ]}
      />
      <p class="muted sm">{`Long-term gains on shares and equity funds up to ${lakhs(RULES.equityLtcgExempt)} a year carry no tax.`}</p>
      <ul class="sum">
        {other.map(([label, says, amount]) => (
          <li>
            <span>
              {label}
              <small>{says}</small>
            </span>
            <b class={`fig ${changeTone(amount)}`}>{signedInr(Math.round(amount * 100))}</b>
          </li>
        ))}
        {p.harvestable > 0 ? (
          <li>
            <span>
              Could be booked now, free of tax
              <small>{`of the ${lakhs(left)} left, from units held over a year`}</small>
            </span>
            <b class="fig gain">{rs(p.harvestable)}</b>
          </li>
        ) : null}
        {soon > 0 ? (
          <li>
            <span>
              Buys turning a year old before April
              <small>their gains then join the tax-free kind</small>
            </span>
            <b>{soon}</b>
          </li>
        ) : null}
        {p.unrealisedLosses < 0 ? (
          <li>
            <span>
              Losses not booked
              <small>booked, they cancel gains</small>
            </span>
            <b class="fig loss">{rs(p.unrealisedLosses)}</b>
          </li>
        ) : null}
      </ul>
    </section>
  );
};

/** Adults a sheet makes sense for. */
const withSheet = (people: readonly PersonTax[]) => people.filter((p) => !p.minor && (incomeSum(p.income) > 0 || p.entries.length > 0 || p.tax.total > 0 || p.lots.length > 0));

/** What the family's figures leave out, each line once with the people it is about. */
const NotCounted: FC<{ people: readonly PersonTax[] }> = ({ people }) => {
  const lines = new Map<string, string[]>();
  for (const p of people.filter((x) => !x.minor)) for (const l of p.leftOut) lines.set(l, [...(lines.get(l) ?? []), p.name]);
  return (
    <Section title="Not counted">
      <div class="leftout flat">
        <ul>
          {[...lines].map(([text, names]) => (
            <li>
              <b>{`${names.join(", ")}: `}</b>
              <Figs text={text} />
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
};

export const TaxPage: FC<{ position: TaxPosition; personId: string | null; dues: readonly Due[]; saved: boolean; error?: string }> = ({ position, personId, dues, saved, error }) => {
  const { people, year } = position;
  const p = people.find((x) => x.id === personId);
  const open = people.filter((x) => x.asksPayers);
  const sheet = personId && withSheet(people).some((x) => x.id === personId) ? `/tax/sheet/${encodeURIComponent(personId)}` : "/tax/sheets";
  const more = (
    <MoreList
      items={[
        ["Sheet for your CA", "One page with every figure and the rows behind it", sheet],
        ["If you sell something", "Tax on any holding before you sell it", "/tax/sell"],
        ["Whose name next", "Who in the family has tax-free room", "/tax/names"],
        ["Typed in", "Income, deductions and tax already paid", "/tax/typed"],
        ["How it's worked out", "Each rule, its source and when it was last checked", "/tax/rules"],
      ]}
    />
  );
  return (
    <div class="page full">
      <Flash error={error} />
      <div class="grid12">
        {p ? (
          <>
            {p.asksPayers ? <PayersCard p={p} saved={saved} /> : null}
            <YearCard p={p} label={year.label} />
            <DatesCard dues={dues} yearEnd={year.end} withNames={false} wide={false} />
            <SumCard p={p} />
            <GainsCard p={p} yearEnd={year.end} />
            {p.asksPayers ? null : <PayersCard p={p} saved={saved} />}
          </>
        ) : (
          <>
            <div class="c12 stack">
              {open.length > 0 ? (
                <p class="flash">
                  {"Work pay isn't counted until you say who pays for work: "}
                  {open.map((x, i) => (
                    <>
                      {i > 0 ? ", " : ""}
                      <a href={`/tax?person=${encodeURIComponent(x.id)}#payers`}>{x.name}</a>
                    </>
                  ))}
                </p>
              ) : null}
              <TaxByPerson people={people} />
              <NotCounted people={people} />
            </div>
            <DatesCard dues={dues} yearEnd={year.end} withNames wide />
            <div class="c12 stack">
              <FamilyGains people={people} yearEnd={year.end} />
            </div>
          </>
        )}
        {more}
      </div>
      <p class="note">Arithmetic on your own figures, not tax advice: confirm with your CA before filing.</p>
    </div>
  );
};

const FamilyGains: FC<{ people: PersonTax[]; yearEnd: string }> = ({ people, yearEnd }) => {
  const booked = people.filter((p) => p.booked.ltcgEquity || p.booked.stcgEquity || p.booked.ltcgOther || p.booked.normal || p.booked.crypto);
  const holders = people.filter((p) => p.lots.length > 0);
  return (
    <>
      <Section title="Gains from selling" meta="since 1 April">
        <div class="panel">
          {booked.length === 0 ? (
            <p class="empty">No sales this year.</p>
          ) : (
            <table class="data">
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  <th scope="col" class="num">
                    Long
                  </th>
                  <th scope="col" class="num">
                    Short
                  </th>
                  <th scope="col" class="num">
                    ₹1.25L left
                  </th>
                </tr>
              </thead>
              <tbody>
                {booked.map((p) => (
                  <tr>
                    <th scope="row">{p.name}</th>
                    <td class="num money">{lakhs(p.booked.ltcgEquity)}</td>
                    <td class="num money">{lakhs(p.booked.stcgEquity)}</td>
                    <td class="num money">{lakhs(Math.max(0, RULES.equityLtcgExempt - Math.max(0, p.booked.ltcgEquity)))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Section>

      <Section title="Gains not yet booked" meta="tax-free by 31 March">
        <div class="panel">
          {holders.length === 0 ? (
            <p class="empty">No equity held.</p>
          ) : (
            <table class="data">
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  <th scope="col" class="num">
                    Tax-free now
                  </th>
                  <th scope="col" class="num">
                    Turn 1Y
                  </th>
                  <th scope="col" class="num">
                    Losses
                  </th>
                </tr>
              </thead>
              <tbody>
                {holders.map((p) => {
                  const soon = p.lots.filter((l) => !l.longTerm && l.gain > 0 && l.longTermFrom <= yearEnd).length;
                  return (
                    <tr>
                      <th scope="row">{p.name}</th>
                      <td class={`num money${p.harvestable > 0 ? " gain" : ""}`}>{lakhs(p.harvestable)}</td>
                      <td class="num">{soon > 0 ? `${soon} lot${soon === 1 ? "" : "s"}` : "–"}</td>
                      <td class={`num money${p.unrealisedLosses < 0 ? " loss" : ""}`}>{p.unrealisedLosses < 0 ? lakhs(p.unrealisedLosses) : "–"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </Section>

    </>
  );
};

// ── The pages under More ────────────────────────────────────────

export const SheetsPage: FC<{ people: readonly PersonTax[]; years: readonly string[] }> = ({ people, years }) => (
  <div class="page">
    <Section title="Sheet for your CA" meta="to print or save">
      <ul class="sum">
        {withSheet(people).flatMap((p) =>
          years.map((y) => (
            <li>
              <a class="link" href={`/tax/sheet/${encodeURIComponent(p.id)}?year=${y}`}>{`${p.name}, ${y}`}</a>
            </li>
          )),
        )}
      </ul>
    </Section>
  </div>
);

export interface HoldingSale {
  instrumentId: number;
  name: string;
  who: string | null;
  sale: SaleTax | null;
}

export const SellPage: FC<{ rows: readonly HoldingSale[] }> = ({ rows }) => (
  <div class="page">
    <Section title="If you sold all of it today" meta="extra tax this year">
      {rows.length === 0 ? (
        <p class="empty">Nothing held.</p>
      ) : (
        <ul class="sum">
          {rows.map((r) => (
            <li>
              <span>
                <a href={`/wealth/${r.instrumentId}`}>{plainName(r.name)}</a>
                <small>
                  {[
                    r.who,
                    r.sale === null ? "its buy dates aren't known, so its tax can't be worked out" : null,
                  ].filter(Boolean).join(" · ")}
                  {r.sale ? (
                    <>
                      {r.who ? " · " : ""}gain <span class="fig">{signedInr(Math.round(r.sale.gain * 100))}</span>
                      {r.sale.gain > 0 && r.sale.longGain > 0 ? `, ${pct(Math.min(1, r.sale.longGain / r.sale.gain), false, 0)} of it long-term` : ""}
                      {r.sale.nextLong ? `, more units turn long-term ${longDate(r.sale.nextLong)}` : ""}
                    </>
                  ) : null}
                </small>
              </span>
              <b class="fig">{r.sale === null ? "—" : r.sale.tax < 1 ? "No tax" : rs(r.sale.tax)}</b>
            </li>
          ))}
        </ul>
      )}
      <p class="note">Each line on its own, on top of this year's income as estimated. Selling two together can add up to more, as they share one tax-free amount. Exit loads and charges aren't in it.</p>
    </Section>
  </div>
);

export const NamesPage: FC<{ position: TaxPosition; readings: Record<string, Reading> }> = ({ position, readings }) => {
  // The highest taxable rate anyone can take today (Markets, Interest rates): what the next rupee of interest keeps in each name.
  const best = rateRows(readings).find((r) => !r.taxFree && r.minAge === undefined);
  const { people } = position;
  const eligible = people.filter((p) => p.eligible);
  const missing = people.filter((p) => p.birthYear === null).map((p) => p.name);
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? id;
  const minors = people.filter((p) => p.minor).map((p) => (p.clubbedInto ? `${p.name} counts as ${nameOf(p.clubbedInto)}'s` : `${p.name} is a minor: tick a parent in Profiles`));
  return (
    <div class="page">
      <Section title="Whose name next" meta="tax-free room">
        {eligible.length === 0 ? (
          <div class="panel">
            <p class="empty">Set birth years under Typed in, Profiles.</p>
          </div>
        ) : (
          <div class="panel">
            <table class="data room">
              <thead>
                <tr>
                  <th scope="col">Income</th>
                  {eligible.map((p) => (
                    <th scope="col" class="num">
                      {p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {KINDS.map((k) => {
                  const best = Math.max(...eligible.map((p) => p.rooms[k.key].taxFree));
                  return (
                    <tr>
                      <th scope="row">{k.label}</th>
                      {eligible.map((p) => {
                        const room = p.rooms[k.key];
                        const top = best > 0 && room.taxFree === best;
                        return (
                          <td class={`num${top ? " gain" : room.taxFree === 0 ? " muted" : ""}`}>
                            <span class="money">{room.taxFree >= UNLIMITED_ROOM ? "∞" : room.taxFree > 0 ? lakhs(room.taxFree) : "0"}</span>
                            {top ? " ✓" : ""}
                            <small>{afterRoom(room)}</small>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {best ? (
                  <tr>
                    <th scope="row">
                      <Term k="afterTax" label="Keeps" />
                      <small>{`of ${rate2(best.rate)}`}</small>
                    </th>
                    {eligible.map((p) => {
                      const room = p.rooms.normal;
                      const marginal = room.taxFree > 0 ? 0 : room.rateAfter;
                      const most = Math.max(...eligible.map((o) => (o.rooms.normal.taxFree > 0 ? 1 : 1 - o.rooms.normal.rateAfter)));
                      return <td class={`num${1 - marginal >= most ? " gain" : ""}`}>{rate2(afterTax(best, marginal))}</td>;
                    })}
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
        <p class="note">{`✓ most room · cliff: past ₹12L (old regime ₹5L) the rebate goes and tax jumps · gift to each parent directly.${minors.length > 0 ? ` ${minors.join("; ")}.` : ""}${missing.length > 0 ? ` Birth year not set: ${missing.join(", ")}.` : ""}`}</p>
      </Section>

    </div>
  );
};

export const TypedPage: FC<{ position: TaxPosition; personId: string | null; added?: string; error?: string }> = ({ position: { people, today }, personId, added, error }) => (
  <div class="page">
    <Flash error={error} />
    {added ? <p class="flash" role="status">Saved.</p> : null}
    <TaxEntries people={personId ? [...people].sort((a, b) => Number(b.id === personId) - Number(a.id === personId)) : people} />
      <Section id="profiles" title="Profiles">
        <div class="panel">
          <ol class="rows">
            {people.map((p) => (
              <li>
                <details class="grp">
                  <summary>
                    <span class="t">{p.name}</span>
                    <span class="s wrap">{[p.birthYear ? `born ${p.birthMonth ? `${MONTHS[p.birthMonth - 1]} ` : ""}${p.birthYear}` : "birth year ⚠", `${p.regime} regime`, p.basis === "none" ? null : BASIS_WORDS[p.basis], p.isParent ? "parent" : null].filter(Boolean).join(" · ")}</span>
                  </summary>
                  <ProfileForm p={p} maxYear={today.slice(0, 4)} />
                </details>
              </li>
            ))}
          </ol>
        </div>
      </Section>

  </div>
);

export const RulesPage: FC = () => (
  <div class="page">
    <Section title="How it's worked out" meta={`checked ${longDate(RULES_CHECKED)}`}>
      <dl class="rules">
        <dt>The year</dt>
        <dd>1 April to 31 March, under the Income-tax Act 2025 (tax year 2026-27; Budget 2026 changed no rates). What came in so far is as it is. The rest of the year is estimated: work pay at the average of full months since April, interest and dividends at what the same months brought last year.</dd>
        <dt>Salary</dt>
        <dd>Only payers you said are work. What reaches the bank is after PF and tax, so for a salary choose "Not pay" under Profiles and type the yearly gross and the TDS from your payslip or Form 16. ₹75,000 comes off it (₹50,000 in the old regime).</dd>
        <dt>Freelance and professional work</dt>
        <dd>A listed profession is taxed on half of what it receives, up to ₹75 lakh a year. Whether your work counts as one is your CA's call.</dd>
        <dt>New regime</dt>
        <dd>No tax up to ₹12 lakh of ordinary income: the rebate takes it away. The rebate never covers gains on shares or crypto. Past ₹12 lakh the whole slab tax comes back, softened so it never takes more than what was earned past the line.</dd>
        <dt>Shares and equity funds</dt>
        <dd>20% when held under a year. Held longer, 12.5% past ₹1.25 lakh of gains a year. Any unused basic exemption counts against them.</dd>
        <dt>Gold, US shares and other funds</dt>
        <dd>Gold ETFs turn long-term after a year, US shares and funds of overseas funds after two, then 12.5%, with no ₹1.25 lakh. Before that they are taxed like income. Debt funds bought since April 2023 always are.</dd>
        <dt>Crypto</dt>
        <dd>30% flat on each gain; a loss counts for nothing.</dd>
        <dt>Rent and business</dt>
        <dd>Rent less 30%. Business at 6% of what is received digitally and 8% of the rest, up to ₹2 crore. Small side income outside these is often shown as other income; ask your CA.</dd>
        <dt>Old regime</dt>
        <dd>Deductions count only there, each up to its cap: 80C ₹1.5 lakh, extra NPS ₹50,000, interest on a home you live in ₹2 lakh. HRA is the exempt part your employer worked out.</dd>
        <dt>Advance tax</dt>
        <dd>Due once the year's tax after what was deducted reaches ₹10,000. In four parts, by 15 June, September, December and March; income taxed on half pays it all by 15 March. Paid by 31 March it still counts for the year.</dd>
        <dt>Minors and gifts</dt>
        <dd>A minor's income, other than from their own work, is taxed with the parent who has more. Income from money you gift a parent is the parent's.</dd>
      </dl>
      <p class="note">Read from the Act and the department's own pages. Return dates are last year's until this year's are announced.</p>
    </Section>
  </div>
);

const ProfileForm: FC<{ p: PersonTax; maxYear: string }> = ({ p, maxYear }) => (
  <form class="quick" method="post" action="/quick-add/tax_profile">
    <input type="hidden" name="personId" value={p.id} />
    <div class="pair">
      <label>
        Birth year
        <input name="birthYear" type="number" inputmode="numeric" min="1900" max={maxYear} value={p.birthYear ?? ""} />
      </label>
      <label>
        Birth month
        <select name="birthMonth">
          <option value="">–</option>
          {MONTHS.map((m, i) => (
            <option value={String(i + 1)} selected={p.birthMonth === i + 1}>
              {m}
            </option>
          ))}
        </select>
      </label>
    </div>
    <div class="pair">
      <label>
        Regime
        <select name="regime">
          <option value="new" selected={p.regime === "new"}>
            New
          </option>
          <option value="old" selected={p.regime === "old"}>
            Old
          </option>
        </select>
      </label>
    </div>
    <label>
      Payments tagged Earnings or Salary are
      <select name="basis">
        {(Object.keys(BASIS_WORDS) as (keyof typeof BASIS_WORDS)[]).map((b) => (
          <option value={b} selected={p.basis === b}>
            {BASIS_WORDS[b]}
          </option>
        ))}
      </select>
    </label>
    <label class="check">
      <input type="checkbox" name="isParent" value="1" checked={p.isParent} />
      Parent of the family's minors
    </label>
    <div class="actions">
      <button type="submit">Save</button>
    </div>
  </form>
);

const nextInstalment = (p: PersonTax) =>
  !p.advance.required ? <span class="muted">none due</span> : p.advance.next ? (
    <>
      {dayMonth(p.advance.next.date)}
      <small>{p.advance.next.byThen > 0 ? lakhs(p.advance.next.byThen) : "paid up"}</small>
    </>
  ) : (
    <span class="warn">
      pay by 31 March<small>it still counts as advance tax; after that, with the return</small>
    </span>
  );

/** Each adult with income: taxable income, tax under both regimes, paid, due and the next advance tax date. */
const TaxByPerson: FC<{ people: PersonTax[] }> = ({ people }) => {
  const shown = people.filter((p) => !p.minor && (incomeSum(p.income) > 0 || p.entries.length > 0 || p.tax.total > 0));
  const none = people.filter((p) => !p.minor && !shown.includes(p)).map((p) => p.name);
  const switchers = shown.filter((p) => p.lower !== p.regime && Math.abs(p.taxNew.total - p.taxOld.total) >= 1);
  if (shown.length === 0) {
    return (
      <Section id="people" title="By person">
        <div class="panel">
          <p class="empty">No income yet: add it under Income, deductions, tax paid.</p>
        </div>
      </Section>
    );
  }
  const row = (label: Child, cell: (p: PersonTax) => Child, cls: (p: PersonTax) => string = () => "") => (
    <tr>
      <th scope="row">{label}</th>
      {shown.map((p) => (
        <td class={`num ${cls(p)}`}>{cell(p)}</td>
      ))}
    </tr>
  );
  const differs = (p: PersonTax) => Math.abs(p.taxNew.total - p.taxOld.total) >= 1;
  return (
    <Section id="people" title="By person" meta="this year, est.">
      <div class="panel">
        <table class="data room">
          <thead>
            <tr>
              <th scope="col">
                <span class="sr">Figure</span>
              </th>
              {shown.map((p) => (
                <th scope="col" class="num">
                  {p.name}
                  <small>{`${p.regime} regime`}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {row(
              <>
                Taxable<small>slab + gains</small>
              </>,
              (p) => <span class="money">{lakhs(incomeSum(p.income))}</span>,
            )}
            {row("Tax · new", (p) => <span class="money">{`${lakhs(p.taxNew.total)}${differs(p) && p.lower === "new" ? " ✓" : ""}`}</span>, (p) => (differs(p) && p.lower === "new" ? "gain" : ""))}
            {row("Tax · old", (p) => <span class="money">{`${lakhs(p.taxOld.total)}${differs(p) && p.lower === "old" ? " ✓" : ""}`}</span>, (p) => (differs(p) && p.lower === "old" ? "gain" : ""))}
            {row(
              <>
                Paid<small>TDS + advance</small>
              </>,
              (p) => <span class="money">{p.paid.tds + p.paid.advance > 0 ? lakhs(p.paid.tds + p.paid.advance) : "–"}</span>,
            )}
            {/* Paid past the year's tax shows as overpaid (a refund on filing), not as nothing due. */}
            {row(
              "Due",
              (p) => {
                const over = p.paid.tds + p.paid.advance - p.tax.total;
                return over >= 1 && p.due <= 0 ? (
                  <>
                    <span class="money">{lakhs(over)}</span>
                    <small>overpaid</small>
                  </>
                ) : (
                  <span class="money">{p.due > 0 ? lakhs(p.due) : "–"}</span>
                );
              },
              (p) => (p.due > 0 ? "warn" : p.paid.tds + p.paid.advance - p.tax.total >= 1 ? "gain" : "muted"),
            )}
            {row("Advance tax", nextInstalment)}
          </tbody>
        </table>
      </div>
      <p class="note">
        {[
          "✓ lower regime",
          ...switchers.map((p) => `${p.name}: the ${p.lower} regime would save ${lakhs(Math.abs(p.taxNew.total - p.taxOld.total))}${p.slab.professional + p.slab.business > 0 ? " (with business income, coming back to the new regime is allowed once)" : ""}`),
          ...shown.flatMap((p) => p.clubbedFrom.map((c) => `${p.name}'s includes ${c.name}'s ${lakhs(c.amount)}`)),
          none.length > 0 ? `No income: ${none.join(", ")}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <details class="tview">
        <summary>How it's worked out</summary>
        <div class="panel">
          {shown.map((p) => (
            <dl class="recon">
              <div>
                <dt>{p.name}</dt>
                <dd class="plain">{`${p.regime} regime`}</dd>
              </div>
              {workings(p).map(([label, note, value]) => (
                <div>
                  <dt>
                    {label}
                    <small>{note}</small>
                  </dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ))}
        </div>
      </details>
    </Section>
  );
};

/** The lines behind a person's taxable income: [label, how, amount]. */
function workings(p: PersonTax): [string, string, string][] {
  const g = p.gross;
  const s = p.slab;
  const business = g.businessDigital + g.businessOther;
  const lines: [string, string, string][] = [
    ["Profession", `${lakhs(g.professional)} receipts × 50%${p.overPresumptiveLimit && s.professional === g.professional ? " · over ₹75L: books ⚠" : ""}`, lakhs(s.professional)],
    ["Business", `${lakhs(business)} receipts × 6% digital, 8% rest`, lakhs(s.business)],
    ["Salary", `${lakhs(g.salary)} less standard deduction`, lakhs(s.salary)],
    ["Rent", `${lakhs(g.rent)} less 30%`, lakhs(s.rent)],
    ["Interest, dividends, other", p.depositInterest > 0 ? `at slab rates · ${lakhs(p.depositInterest)} of it building up in FDs and RDs` : "at slab rates", lakhs(s.other)],
    ["Gains at slab rates", "debt funds, short-term gold and US", lakhs(p.booked.normal)],
    ["Equity gains", "booked since 1 Apr", lakhs(p.booked.stcgEquity + p.booked.ltcgEquity)],
    ["Crypto gains", "30% flat", lakhs(p.booked.vda)],
  ];
  const shown = lines.filter(([label]) => {
    if (label === "Profession") return g.professional > 0;
    if (label === "Business") return business > 0;
    if (label === "Salary") return g.salary > 0;
    if (label === "Rent") return g.rent > 0;
    if (label === "Interest, dividends, other") return g.other > 0;
    if (label === "Gains at slab rates") return p.booked.normal !== 0;
    if (label === "Equity gains") return p.booked.stcgEquity + p.booked.ltcgEquity !== 0;
    return p.booked.vda > 0;
  });
  if (p.regime === "old" && p.deductions > 0) shown.push(["Deductions", "old regime, after caps", `${MINUS}${lakhs(p.deductions)}`]);
  for (const c of p.clubbedFrom) shown.push([`${c.name}'s income`, p.regime === "old" ? "a minor's, less ₹1,500" : "a minor's", lakhs(c.amount)]);
  return shown;
}

/** Income no source reports, old-regime deductions and tax already paid: typed in, one line each. */
const TaxEntries: FC<{ people: PersonTax[] }> = ({ people }) => {
  const rows = people.flatMap((p) => p.entries.map((e) => ({ p, e })));
  return (
    <Section id="entries" title="Income, deductions, tax paid" meta="typed in · this year">
      <div class="panel">
        {rows.length === 0 ? (
          <p class="empty">Nothing typed in yet.</p>
        ) : (
          <ol class="rows">
            {rows.map(({ p, e }) => (
              <li class="row">
                <span style="min-width:0">
                  <span class="t">{ENTRY_WORDS[e.kind]}</span>
                  <span class="s">{[p.name, e.label, e.kind === "business" ? `${Math.round((e.digitalShare ?? 0) * 100)}% digital` : null, e.paidOn ? dayMonth(e.paidOn) : null].filter(Boolean).join(" · ")}</span>
                </span>
                <span class="r">
                  <span class="v">{lakhs(e.amount)}</span>
                  <form method="post" action="/tax/entries/remove">
                    <input type="hidden" name="id" value={String(e.id)} />
                    <button type="submit" class="ghost">
                      Remove
                    </button>
                  </form>
                </span>
              </li>
            ))}
          </ol>
        )}
        <details class="add">
          <summary>
            <svg class="ico" aria-hidden="true">
              <use href="#i-plus" />
            </svg>
            Add a line
          </summary>
          <form class="quick" method="post" action="/quick-add/tax_entry">
            <div class="pair">
              <label>
                Person
                <select name="personId" required>
                  {people.map((p) => (
                    <option value={p.id}>{p.name}</option>
                  ))}
                </select>
              </label>
              <label>
                Kind
                <select name="kind" required>
                  {ENTRY_GROUPS.map((g) => (
                    <optgroup label={g.label}>
                      {g.kinds.map((k) => (
                        <option value={k}>{`${ENTRY_WORDS[k]}${ENTRY_HINTS[k] ?? ""}`}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            </div>
            <div class="pair">
              <label>
                Amount (₹)
                <input name="amount" type="number" step="1" min="1" required inputmode="numeric" />
              </label>
              <label>
                Note
                <input name="label" maxlength={60} placeholder="Interest" />
              </label>
            </div>
            <div class="pair">
              <label>
                Digital % (business)
                <input name="digitalShare" type="number" step="1" min="0" max="100" inputmode="numeric" />
              </label>
              <label>
                Paid on (tax paid)
                <input name="paidOn" type="date" />
              </label>
            </div>
            <div class="actions">
              <button type="submit">Add line</button>
            </div>
          </form>
        </details>
      </div>
      <p class="note">Income: the year's gross. Deductions count only in the old regime, each up to its cap.</p>
    </Section>
  );
};
