import type { FC } from "hono/jsx";
import { UNTAGGED } from "../analysis/money";
import type { Flow } from "../db/queries";
import { TAGS } from "../db/tags";
import { Ico } from "./charts";
import { categoryLabel, dayLabel, inr, longDate, money } from "./format";
import { payee, type ListedTxn } from "./payee";
import { tagLook } from "./tags";

// Payments, day by day: who, the tag at the side, the amount. A row opens under itself; its tag is changed where it stands.

/** What a row without a tag of its own is. */
const FLOW_WORDS: Record<Flow, string> = { spent: "Spent", invested: "Investment", earned: "Money in", returned: "Money back", transfer: "Own transfer" };

const tagName = (category: string | null) => (category && category.toLowerCase() !== UNTAGGED ? categoryLabel(category) : null);

const Pill: FC<{ t: ListedTxn }> = ({ t }) => {
  const name = tagName(t.category);
  if (t.flow === "transfer" || t.transferGroup) {
    const look = tagLook("self transfer");
    return (
      <span class="pill" style={`--c:${look.colour}`}>
        <Ico name="repeat" />
        <span>{FLOW_WORDS.transfer}</span>
      </span>
    );
  }
  const look = tagLook(name ?? UNTAGGED);
  return (
    <a class={name ? "pill" : "pill none"} href={`/cash/tag/${t.id}`} data-tag={String(t.id)} data-dir={t.amountMinor < 0 ? "OUTGOING" : "INCOMING"} style={`--c:${look.colour}`} aria-label={name ? `Tag: ${name}. Change it` : `Add a tag to ${payee(t)}`}>
      <Ico name={look.icon} />
      <span>{name ?? "Add tag"}</span>
    </a>
  );
};

/** What a row says once it is open, besides its own facts. */
interface More {
  /** Leads on to every payment with the same payee. */
  payees?: boolean;
  /** What else was paid that day, to help place a payment nobody named. */
  sameDay?: ReadonlyMap<string, readonly ListedTxn[]>;
}
const SAME_DAY_SHOWN = 5;

const Row: FC<{ t: ListedTxn; currency: string; showAccount: boolean } & More> = ({ t, currency, showAccount, payees, sameDay }) => {
  const beside = sameDay?.get(t.txnDate)?.filter((x) => x.id !== t.id) ?? [];
  const amount = `${t.amountMinor > 0 ? "+" : ""}${money(t.amountMinor > 0 ? t.amountMinor : -t.amountMinor, currency)}`;
  return (
    <details class="tx" id={`p-${t.id}`}>
      <summary>
        <span class="who">
          <b>{payee(t)}</b>
          <small>{[t.note, showAccount ? t.accountLabel : null].filter(Boolean).join(" · ")}</small>
        </span>
        <Pill t={t} />
        <span class={`a${t.amountMinor > 0 ? " gain" : ""}`}>{amount}</span>
      </summary>
      <dl class="txmore">
        <dt>On</dt>
        <dd>{longDate(t.txnDate)}</dd>
        {t.accountLabel ? (
          <>
            <dt>{t.amountMinor < 0 ? "From" : "Into"}</dt>
            <dd>{t.accountLabel}</dd>
          </>
        ) : null}
        {t.note ? (
          <>
            <dt>Note</dt>
            <dd>{t.note}</dd>
          </>
        ) : null}
        {t.narration ? (
          <>
            <dt>Bank text</dt>
            <dd>{t.narration}</dd>
          </>
        ) : null}
        {t.countedMinor !== undefined && t.countedMinor !== Math.abs(t.amountMinor) ? (
          <>
            <dt>Counted as</dt>
            <dd class="fig">{inr(t.countedMinor)}</dd>
          </>
        ) : null}
        {sameDay ? (
          <>
            <dt>Same day</dt>
            <dd>
              {beside.length === 0 ? "Nothing else was spent" : beside.slice(0, SAME_DAY_SHOWN).map((x, i) => <>{i > 0 ? ", " : ""}{payee(x)} <span class="fig">{money(Math.abs(x.amountMinor), currency)}</span></>)}
              {beside.length > SAME_DAY_SHOWN ? ` and ${beside.length - SAME_DAY_SHOWN} more` : null}
            </dd>
          </>
        ) : null}
        {payees && t.flow !== "transfer" && !t.transferGroup ? (
          <>
            <dt>Payee</dt>
            <dd>
              <a class="link" href={`/cash/payee/${t.id}`}>Every payment<Ico name="right" /></a>
            </dd>
          </>
        ) : null}
      </dl>
    </details>
  );
};

export const TxnList: FC<{ rows: ListedTxn[]; today: string; currency?: string; showAccount?: boolean; empty?: string } & More> = ({ rows, today, currency = "INR", showAccount = true, empty = "No payments.", payees, sameDay }) => {
  if (rows.length === 0) return <p class="empty">{empty}</p>;
  const days: { date: string; rows: ListedTxn[] }[] = [];
  for (const t of rows) {
    const last = days[days.length - 1];
    if (last?.date === t.txnDate) last.rows.push(t);
    else days.push({ date: t.txnDate, rows: [t] });
  }
  return (
    <div class="txs">
      {days.map((day) => (
        <section class="txday" aria-label={dayLabel(day.date, today)}>
          <header>
            <span>{dayLabel(day.date, today)}</span>
            {day.rows.length > 1 && day.rows.every((t) => t.amountMinor > 0 === (day.rows[0] as ListedTxn).amountMinor > 0) ? <span class="fig">{money(Math.abs(day.rows.reduce((sum, t) => sum + t.amountMinor, 0)), currency)}</span> : null}
          </header>
          {day.rows.map((t) => (
            <Row t={t} currency={currency} showAccount={showAccount} payees={payees} sameDay={sameDay} />
          ))}
        </section>
      ))}
    </div>
  );
};

/** The tags as the page's script reads them. */
export const TagData: FC = () => {
  const list = TAGS.map((t) => ({ id: t.id, name: categoryLabel(t.name), dir: t.type, ...tagLook(t.name) }));
  return <script type="application/json" id="tags" dangerouslySetInnerHTML={{ __html: JSON.stringify(list).replaceAll("<", "\\u003c") }} />;
};
