import type { Child, FC } from "hono/jsx";
import type { Check } from "../analysis/advice";
import type { CheckedHolding } from "../analysis/checks";
import type { MoneyView } from "../analysis/money";
import type { Group, Need } from "../analysis/needs";
import { plainName } from "../ai/questions";
import { MAIN_INDEX, type StoredPeriod } from "../db/periods";
import type { AccountView, NetWorthSnapshot } from "../db/queries";
import { addDays, addMonths } from "../lib/dates";
import { Ico, LineChart, PaceChart, type LinePoint } from "./charts";
import { changeTone, compactInr, dayMonth, inr, longDate, signedInr } from "./format";
import { AccountRows, classColour, classHref, Figs, RANGES, Section, Split, WhoHoldsWhat, type Person, type Range } from "./pages";
import { colourAt, Dots, EVEN_PAISE, More, SplitBar } from "./parts";

// Home: how much there is, what the month costs, everything that needs a look, how the investments do, and where it all sits.

/** A range counts as whole when its first figure is this close to its start. */
const FULL_WITHIN_DAYS = 7;
const RANGE_WORDS: Record<Range, string> = { "1m": "in a month", "6m": "in 6 months", "1y": "in a year", all: "since the start" };

/**
 * Net worth over time. A tap on a range swaps just this card (the layout's script). `markets` is what the investments
 * themselves made in the past year, known only for that range.
 */
export const WorthCard: FC<{ points: LinePoint[]; range: Range; who: string; markets: number | null }> = ({ points, range, who, markets }) => {
  const first = points[0];
  const last = points[points.length - 1];
  const change = first && last && first !== last ? last.valueInrPaise - first.valueInrPaise : null;
  // A range longer than the history says where the line starts instead.
  const months = RANGES.find((r) => r.id === range)?.months ?? null;
  const full = months === null || (first !== undefined && last !== undefined && first.date <= addDays(addMonths(last.date, -months), FULL_WITHIN_DAYS));
  return (
    <section class="sec c7" id="worth" aria-label="Net worth">
      <header>
        <h2>{who === "Family" ? "Net worth, family" : who === "Me" ? "Net worth" : `Net worth, ${who}`}</h2>
        <nav class="range" aria-label="Time range">
          {RANGES.map((r) => (
            <a href={`/?range=${r.id}`} data-swap="worth" aria-current={r.id === range ? "true" : undefined}>
              {r.label}
            </a>
          ))}
        </nav>
      </header>
      <p class="total">{inr(last?.valueInrPaise ?? 0)}</p>
      {change !== null && first ? (
        <p class="delta">
          <span class={`fig ${changeTone(change)}`}>{signedInr(change)}</span>
          <span class="muted">
            {full ? RANGE_WORDS[range] : `since ${dayMonth(first.date)}, when Counterfoil's history starts`}
            {markets !== null && range === "1y" ? (
              <>
                {" · "}your investments {markets < 0 ? "lost" : "made"} <span class="fig">{compactInr(Math.abs(markets))}</span> of it
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      <div class="chart">
        <LineChart points={points} label={`${who} net worth over time`} empty={points.length === 0 ? "Nothing recorded yet, so there is no line." : undefined} />
      </div>
    </section>
  );
};

export interface Pace {
  now: number[];
  usual: number[] | null;
}

const SpentCard: FC<{ money: MoneyView; pace: Pace; today: string }> = ({ money, pace, today }) => {
  const usual = money.usualByToday?.spent ?? null;
  const gap = usual === null ? null : money.now.spent - usual;
  return (
    <Section title="Spent this month" meta={<More href="/cash">Spending</More>} cls="c5">
      <p class="mid">{inr(money.now.spent)}</p>
      {gap !== null && usual !== null && usual > 0 ? (
        <p class="muted sm">
          {Math.abs(gap) < EVEN_PAISE ? (
            "As much as by this day in a usual month"
          ) : (
            <>
              <span class="fig">{inr(Math.abs(gap))}</span> {gap < 0 ? "less" : "more"} than by this day in a usual month
            </>
          )}
        </p>
      ) : null}
      <div class="chart">
        <PaceChart now={pace.now} usual={pace.usual} month={today} label="Spending this month against a usual month" />
      </div>
    </Section>
  );
};

const GROUPS: [Group, string, string][] = [
  ["investments", "Investments", "invest"],
  ["spending", "Spending", "spend"],
  ["bills", "Bills and dates", "clock"],
  ["upkeep", "Upkeep", "repeat"],
];
/** A section lists this many before the rest fold. */
const SHOWN = 4;

/** What can be said about an item: what is wrong with a source goes only when it is mended, so it can be put off but not be done. */
const actionsFor = (n: Need): [action: string, label: string][] => [
  ...(n.group === "upkeep" && n.kind === "conn" ? [] : ([["done", "Done"]] as [string, string][])),
  ["snooze", "Remind me in 30 days"],
  ...(n.more ? ([["dismiss", "Not for me"]] as [string, string][]) : []),
];

const NeedItem: FC<{ need: Need }> = ({ need: n }) => (
  <details class="need">
    <summary>
      <b>
        <i class={n.act ? "mk-act" : "mk-know"} aria-hidden="true" />
        <Figs text={n.title} />
      </b>
      <Ico name="down" cls="sm" />
      <span class="why">
        <Figs text={n.why} />
      </span>
      <a class="go" href={n.href}>
        {n.go}
      </a>
    </summary>
    <div class="more">
      {n.more ? (
        <dl>
          {n.more.map(([label, text]) => (
            <>
              <dt>{label}</dt>
              <dd>
                <Figs text={text} />
              </dd>
            </>
          ))}
        </dl>
      ) : null}
      <form method="post" action="/cards">
        <input type="hidden" name="id" value={n.key} />
        {actionsFor(n).map(([action, label]) => (
          <button name="action" value={action}>
            {label}
          </button>
        ))}
      </form>
    </div>
  </details>
);

const SAID: Record<string, string> = { done: "Marked done.", snooze: "Put off for 30 days.", dismiss: "Counterfoil won't show that one again." };

/** Everything off track, in four sections; what was looked at and is fine; and what was put aside. */
export const NeedsBoard: FC<{ open: readonly Need[]; aside: readonly Need[]; fine: readonly string[]; said?: string; saidId?: string }> = ({ open, aside, fine, said, saidId }) => (
  <Section
    id="needs"
    title="Needs you"
    cls="c12"
    meta={
      <span class="keyline">
        <span>
          <i class="mk-act" />
          act
        </span>
        <span>
          <i class="mk-know" />
          know
        </span>
      </span>
    }
  >
    {said && SAID[said] ? (
      <form method="post" action="/cards" class="flash todo-flash" role="status">
        <span>{SAID[said]}</span>
        {saidId ? (
          <>
            <input type="hidden" name="id" value={saidId} />
            <button class="ghost" name="action" value="undo">
              Undo
            </button>
          </>
        ) : null}
      </form>
    ) : null}
    <div class="board">
      {GROUPS.map(([group, label, icon]) => {
        const items = open.filter((n) => n.group === group);
        return (
          <div>
            <h3>
              <Ico name={icon} />
              {label}
              {items.length > 0 ? <em>{items.length}</em> : null}
            </h3>
            {items.length === 0 ? (
              <p class="fineword">
                <Ico name="check" />
                All fine
              </p>
            ) : (
              items.slice(0, SHOWN).map((n) => <NeedItem need={n} />)
            )}
            {items.length > SHOWN ? (
              <details class="fine rest">
                <summary>
                  {items.length - SHOWN} more
                  <Ico name="right" cls="sm chev" />
                </summary>
                <div class="restlist">
                  {items.slice(SHOWN).map((n) => (
                    <NeedItem need={n} />
                  ))}
                </div>
              </details>
            ) : null}
          </div>
        );
      })}
    </div>
    <div class="folds">
      {fine.length > 0 ? (
        <details class="fine">
          <summary>
            <Ico name="check" />
            {fine.length === 1 ? "1 other check is fine" : `${fine.length} other checks are fine`}
            <Ico name="right" cls="sm chev" />
          </summary>
          <ul class="ticks">
            {fine.map((f) => (
              <li>
                <Ico name="check" />
                <span>
                  <Figs text={f} />
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {aside.length > 0 ? (
        <details class="fine" id="aside">
          <summary>
            {aside.length} put aside
            <Ico name="right" cls="sm chev" />
          </summary>
          <ul class="asidelist">
            {aside.map((n) => (
              <li>
                <span>
                  <Figs text={n.title} />
                </span>
                <form method="post" action="/cards">
                  <input type="hidden" name="id" value={n.key} />
                  <button class="link" name="action" value="undo">
                    Bring back
                  </button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  </Section>
);

/** The same money, put in and taken out on the same days, in an index fund: the one yardstick. */
export const AgainstIndex: FC<{ result: StoredPeriod | undefined; children?: Child }> = ({ result, children }) => {
  const same = result?.index[MAIN_INDEX];
  if (!result || !same) return <p class="empty">Worked out in the next nightly run (8 am).</p>;
  const ahead = result.endPaise - same.endPaise;
  const path = result.path ?? [];
  return (
    <>
      <p class="mid">
        {inr(Math.abs(ahead))} <small>{ahead < 0 ? "behind" : "ahead"}</small>
      </p>
      <p class="muted sm">
        The same money in a {MAIN_INDEX} fund since {longDate(result.from)} would be <span class="fig">{inr(same.endPaise)}</span>. You have <span class="fig">{inr(result.endPaise)}</span>.
        {result.leftOut.length > 0 ? ` ${result.leftOut.length} holding${result.leftOut.length === 1 ? "" : "s"} without buy dates left out of both.` : ""}
      </p>
      {children}
      {path.length > 2 ? (
        <div class="chart">
          <LineChart points={path.map((p) => ({ date: p.date, valueInrPaise: p.paise }))} name="You" compare={{ label: `Same money in ${MAIN_INDEX}`, values: path.map((p) => p.indexPaise) }} label={`Your investments beside the same money in a ${MAIN_INDEX} fund`} />
        </div>
      ) : null}
    </>
  );
};

const STRONG_SHOWN = 4;
const StrongCard: FC<{ holdings: readonly CheckedHolding[] }> = ({ holdings }) => {
  const strong = holdings.filter((h) => h.checks.strong);
  return (
    <Section title="Strong on every check" meta="held" cls="c5">
      {strong.length === 0 ? (
        <p class="muted sm">Nothing you hold passes all its checks right now.</p>
      ) : (
        <ul class="lines plain">
          {strong.slice(0, STRONG_SHOWN).map((h) => (
            <li>
              <a href={`/wealth/${h.fact.instrumentId}`}>
                <b>{plainName(h.fact.name)}</b>
                <small class="muted">{h.checks.why}</small>
              </a>
              <Dots checks={h.checks.list} />
            </li>
          ))}
        </ul>
      )}
      {strong.length > STRONG_SHOWN ? <More href="/wealth#holdings">{`${strong.length - STRONG_SHOWN} more`}</More> : null}
      <p class="muted sm">Direction, price, index, cost and news all good. It's a reason to look, not a forecast.</p>
    </Section>
  );
};

const TILES: Record<string, [icon: string, label: string]> = {
  emergency: ["bank", "Emergency money"],
  cover: ["shield", "Cover"],
  fees: ["tag", "Fund costs"],
  spread: ["spread", "Spread"],
  idle: ["coins", "Idle in savings"],
  mix: ["spread", "Target mix"],
};

/** The checkup as tiles: life and health cover are one, and a target mix shows only once one is set. */
export const HealthTiles: FC<{ checks: readonly Check[] }> = ({ checks }) => {
  const of = (key: string) => checks.find((c) => c.key === key);
  const life = of("life");
  const health = of("health");
  const cover: Check | undefined =
    life && health
      ? { key: "cover", label: "Cover", pass: life.pass && health.pass, value: life.pass && health.pass ? "Life and health" : life.pass ? "Life only" : health.pass ? "Health only" : "None recorded", target: life.pass && health.pass ? "both in place" : "add what isn't here yet", href: "/wealth/insurance" }
      : undefined;
  const tiles = [of("emergency"), cover, of("fees"), of("spread"), of("idle"), of("mix")].filter((c): c is Check => c !== undefined && (c.key !== "mix" || c.pass !== null));
  const known = tiles.filter((c) => c.pass !== null);
  return (
    <Section id="checkup" title="Financial health" meta={`${known.filter((c) => c.pass).length} of ${known.length} good`} cls="c12">
      <ul class="health">
        {tiles.map((c) => (
          <li>
            <a class="k" href={c.href}>
              <Ico name={(TILES[c.key] as [string, string])[0]} />
              {(TILES[c.key] as [string, string])[1]}
            </a>
            <b>
              <Figs text={c.value.charAt(0).toUpperCase() + c.value.slice(1)} />
            </b>
            <span class="s">
              <Figs text={c.target} />
            </span>
            {c.pass === null ? (
              <span class="f muted">Not known yet</span>
            ) : (
              <span class={`f ${c.pass ? "gain" : "warn"}`}>
                <Ico name={c.pass ? "check" : "info"} />
                {c.pass ? "Good" : "Worth a look"}
              </span>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
};

/** What can't be spent or sold in a week, told apart from the money. */
const REAL_CLASSES = new Set(["real_estate", "vehicle"]);

const WhereItIs: FC<{
  snapshot: NetWorthSnapshot;
  people: Person[];
  personId: string | null;
  investments: { classes: string[]; platforms: string[] };
  accounts: AccountView[];
  held: Map<string, number>;
  claims: number;
  classReturn: (key: string) => string | undefined;
}> = ({ snapshot, people, personId, investments, accounts, held, claims, classReturn }) => {
  const mine = personId ? accounts.filter((a) => a.owners.some((o) => o.personId === personId)) : accounts;
  const bar = (rows: NetWorthSnapshot["byPerson"], colour: (key: string, i: number) => string, href: (key: string) => string, note?: (key: string) => string | undefined) => (
    <SplitBar parts={rows.map((r, i) => ({ label: r.label, minor: r.valueInrPaise, colour: colour(r.key, i), href: href(r.key), note: note?.(r.key) }))} />
  );
  const sum = (rows: NetWorthSnapshot["byAssetClass"]) => rows.reduce((s, r) => s + r.valueInrPaise, 0);
  const owned = snapshot.byAssetClass.filter((r) => r.valueInrPaise > 0);
  const real = sum(owned.filter((r) => REAL_CLASSES.has(r.key)));
  const owed = -sum(snapshot.byAssetClass.filter((r) => r.valueInrPaise < 0));
  const apart =
    real > 0 ? (
      <p class="note">
        Financial <span class="fig">{inr(sum(owned) - real)}</span> · Home and vehicles <span class="fig">{inr(real)}</span>
        {owed > 0 ? (
          <>
            {" · "}Owed <span class="fig">{inr(owed)}</span>
          </>
        ) : null}
      </p>
    ) : null;
  const tabs = [
    {
      key: "kind",
      label: "Kind",
      heading: "By kind",
      body: (
        <>
          {bar(snapshot.byAssetClass, classColour, (k) => classHref(k, personId, investments.classes), classReturn)}
          {apart}
        </>
      ),
    },
    ...(personId ? [] : [{ key: "person", label: "Person", heading: "By person", body: bar(snapshot.byPerson, (k) => colourAt(people.findIndex((p) => p.id === k)), (k) => `/?person=${encodeURIComponent(k)}`) }]),
    { key: "platform", label: "Platform", heading: "By platform", body: bar(snapshot.byPlatform, (_, i) => colourAt(i), (p) => (investments.platforms.includes(p) ? `/wealth?platform=${encodeURIComponent(p)}` : "#accounts")) },
  ];
  return (
    <div class="c7 stack">
      <Split id="split" title="Where it is" legend="Split by" tabs={tabs} />
      <section class="sec" id="accounts">
        <details class="fine first">
          <summary>
            {personId ? "Accounts" : "All accounts"}, {mine.length}
            <Ico name="right" cls="sm chev" />
          </summary>
          <AccountRows accounts={mine} personId={personId} held={held} />
          {claims > 0 ? <p class="note">{`${claims} claim${claims === 1 ? "" : "s"} on someone not counted (Wealth, Other assets). Joint accounts count at each holder's share.`}</p> : null}
        </details>
        {personId ? null : <WhoHoldsWhat snapshot={snapshot} people={people} />}
      </section>
    </div>
  );
};

export const HomePage: FC<{
  worth: Child;
  money: MoneyView;
  pace: Pace;
  today: string;
  needs: Child;
  versus: StoredPeriod | undefined;
  /** Null when Settings turned "passes every check" off. */
  holdings: readonly CheckedHolding[] | null;
  checks: readonly Check[];
  changed: Child;
  where: Parameters<typeof WhereItIs>[0];
}> = ({ worth, money, pace, today, needs, versus, holdings, checks, changed, where }) => (
  <div class="page full">
    <div class="grid12">
      {worth}
      <SpentCard money={money} pace={pace} today={today} />
      {needs}
      <Section title="Investments against the index" meta={<More href="/wealth">Wealth</More>} cls={holdings ? "c7" : "c12"}>
        <AgainstIndex result={versus} />
      </Section>
      {holdings ? <StrongCard holdings={holdings} /> : null}
      <HealthTiles checks={checks} />
      <WhereItIs {...where} />
      <div class="c5 stack">{changed}</div>
    </div>
  </div>
);
