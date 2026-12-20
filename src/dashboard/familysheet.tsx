import type { Child, FC } from "hono/jsx";
import { ASSET_CLASS_LABELS, type AccountView, type AssetsView, type HoldingRow } from "../db/queries";
import { depositValueMinor, type DepositTerms } from "../valuation/deposits";
import { OWN_KINDS, ownBalanceMinor } from "../valuation/own";
import { categoryLabel, compactInr, inr, longDate, money } from "./format";
import { Section, type Person } from "./pages";
import { PRINT, Table } from "./taxsheet";

// What the family has and where it is, on paper: for the day someone else has to find it. Account and policy numbers
// carry their last four digits only, as everywhere in Counterfoil.

type Line = [what: Child, where: string, value: Child];

const Value: FC<{ minor: number }> = ({ minor }) => <span class="money">{inr(minor)}</span>;
const where = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");

/** One person's lines by heading, and what they add up to (cover is not money held, so it stays out). */
function linesFor(id: string, accounts: AccountView[], holdings: HoldingRow[], assets: AssetsView, asOf: string, goldPerGram: number | null): { groups: [string, Line[]][]; total: number } {
  let total = 0;
  const worth = (minor: number) => {
    total += minor;
    return <Value minor={minor} />;
  };
  const shareOf = (accountId: string) => accounts.find((a) => a.id === accountId)?.owners.find((o) => o.personId === id)?.share ?? 0;
  const part = (share: number) => (share < 1 ? `${Math.round(share * 100)}% share` : null);

  const bank = accounts.flatMap((a): Line[] => {
    const share = shareOf(a.id);
    return a.kind === "bank" && share > 0 ? [[a.label, where(a.platform, a.maskedNumber, part(share)), worth(Math.round((a.balanceInrPaise ?? 0) * share))]] : [];
  });
  const perAccount = new Map<string, { count: number; minor: number }>();
  for (const h of holdings) {
    const share = shareOf(h.accountId);
    if (share === 0) continue;
    const row = perAccount.get(h.accountId) ?? { count: 0, minor: 0 };
    perAccount.set(h.accountId, { count: row.count + 1, minor: row.minor + Math.round(h.valueInrPaise * share) });
  }
  const investments = [...perAccount].map(([accountId, v]): Line => {
    const a = accounts.find((x) => x.id === accountId);
    return [a?.label ?? accountId, where(a?.platform, a?.maskedNumber, `${v.count} holding${v.count === 1 ? "" : "s"}`, part(shareOf(accountId))), worth(v.minor)];
  });
  const mine = <T extends { personId: string }>(rows: T[]) => rows.filter((r) => r.personId === id);
  const deposits = mine(assets.deposits)
    .filter((d) => d.status === "active")
    .map((d): Line => [`${d.kind}, ${d.institution}`, where(d.maskedNumber, `${d.ratePct}%`, `${d.autoRenews ? "renews" : "matures"} ${longDate(d.maturityDate)}`), worth(depositValueMinor(d as DepositTerms, asOf))]);
  const other: Line[] = [
    ...mine(assets.manual).flatMap((m): Line[] =>
      m.kind === "cash"
        ? [[m.label, "cash", m.currency === "INR" ? worth(m.amountMinor ?? 0) : money(m.amountMinor ?? 0, m.currency)]]
        : m.kind === "gold_item"
          ? [[m.label, `gold, ${m.weightG} g`, worth(goldPerGram !== null && m.weightG !== null && m.purity !== null ? Math.round(m.weightG * m.purity * goldPerGram * 100) : (m.goldValueMinor ?? 0))]]
          : m.kind === "claim"
            ? [[m.label, "claim, not counted", money(m.amountMinor ?? 0, m.currency)]]
            : [],
    ),
    ...mine(assets.reported).map((r): Line => [r.label, where(ASSET_CLASS_LABELS[r.assetClass] ?? r.assetClass, "from a linked source"), worth(r.valueMinor)]),
    ...mine(assets.own).map((b): Line => [b.label, OWN_KINDS[b.kind].label, worth(ownBalanceMinor(b, asOf))]),
  ];
  const loans = mine(assets.ious)
    .filter((l) => l.status === "open")
    .map((l): Line => [
      l.counterparty,
      where(l.direction === "lent" ? "owes us" : "we owe", l.dueDate ? `due ${longDate(l.dueDate)}` : null),
      l.currency === "INR" ? worth(l.direction === "lent" ? l.outstandingMinor : -l.outstandingMinor) : money(l.outstandingMinor, l.currency),
    ]);
  const policies = assets.policies
    .filter((p) => (p.insured ?? "").split(",").includes(id))
    .map((p): Line => [
      `${p.insurer}${p.planName ? `, ${p.planName}` : ""}`,
      where(categoryLabel(p.kind), p.maskedNumber, p.renewalDate ? `next premium ${longDate(p.renewalDate)}` : null),
      p.coverMinor === null ? "cover not given" : `${compactInr(p.coverMinor)} cover`,
    ]);
  const groups: [string, Line[]][] = [
    ["Bank", bank],
    ["Investments", investments],
    ["FDs and RDs", deposits],
    ["Gold, cash and the rest", other],
    ["Loans", loans],
    ["Insurance", policies],
  ];
  return { groups: groups.filter(([, lines]) => lines.length > 0), total };
}

export const FamilySheetPage: FC<{ people: Person[]; accounts: AccountView[]; holdings: HoldingRow[]; assets: AssetsView; asOf: string; goldPerGram: number | null }> = ({ people, accounts, holdings, assets, asOf, goldPerGram }) => {
  const sheets = people.map((p) => ({ name: p.displayName, ...linesFor(p.id, accounts, holdings, assets, asOf, goldPerGram) })).filter((s) => s.groups.length > 0);
  return (
    <div class="page taxsheet">
      <div class="noprint sheet-act">
        <a class="btn-line" href="/wealth">
          Back to Wealth
        </a>
        <button type="button" class="btn" data-print>
          Print or save as PDF
        </button>
      </div>
      <section class="hero">
        <h2 class="sheet-h">Family sheet</h2>
        <p class="muted">{`What the family has and where it is · ${longDate(asOf)} · numbers show their last four digits`}</p>
      </section>
      {sheets.map((s) => (
        <Section title={s.name} meta={<span class="money">{inr(s.total)}</span>}>
          {s.groups.map(([heading, lines]) => (
            <div class="panel" style="margin-bottom:10px">
              <Table
                head={[heading, ""]}
                rows={lines.map(([what, place, value]) => [
                  <>
                    {what}
                    <small>{place}</small>
                  </>,
                  value,
                ])}
              />
            </div>
          ))}
        </Section>
      ))}
      <Section title="Write in by hand">
        <div class="panel">
          <Table head={["Nominees, locker, will, CA, who to call"]} rows={["", "", "", "", ""].map((): Child[] => [<>&nbsp;</>])} />
        </div>
      </Section>
      <p class="note">Keep it somewhere safe: it lists everything. Passwords and PINs don't belong on it.</p>
      <script dangerouslySetInnerHTML={{ __html: PRINT }} />
    </div>
  );
};
