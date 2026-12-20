import { z } from "zod";
import { cards, verdictFor } from "../analysis/advice";
import { pickAlerts, unusualMove, type Alert, type Move, type PricePoint } from "../alerts/rules";
import { b64url, isGone, loadVapid, sendPush, vapidPublicKey, type PushMessage, type PushTarget } from "../alerts/webpush";
import type { StepOutcome } from "../collector/steps";
import { mergeDues, sourceLabel, taxDues, upcomingDues } from "../dashboard/attention";
import { addDays, nowIso } from "../lib/dates";
import type { Fetcher } from "../prices/sources";
import type { PhoneNeed } from "../analysis/needs";
import { familyAdvice } from "./advice";
import { saveMovesStatement } from "./needs";

// Phone notifications: the browsers that turned them on, and the nightly send. Endpoints are capability URLs (anyone
// holding one can push to that phone), so they are never logged or shown.

/** Price history read for the unusual-move check: a year of trading days and some slack. */
const PRICE_LOOKBACK_DAYS = 400;
/** Sent keys older than this are forgotten; every key names a dated occurrence, so none can come back. */
const SENT_KEEP_DAYS = 180;
/** Rows per multi-row upsert: 3 bound values each, under D1's 100. */
const UPSERT_ROWS = 30;

const SOURCE = "alerts";
/** The sources every other figure rests on. A news site or an index that failed once is not worth a phone buzz. */
const CORE_SOURCES = new Set(["indmoney", "valuation"]);

export interface PushConfig {
  VAPID_PRIVATE_KEY?: string;
  APP_ORIGIN?: string;
}

/** The key browsers subscribe with, or null until the VAPID secret and the app's origin are set. */
export function pushPublicKey(env: PushConfig): string | null {
  return env.VAPID_PRIVATE_KEY && env.APP_ORIGIN ? vapidPublicKey(env.VAPID_PRIVATE_KEY) : null;
}

const decodedLength = (s: string) => {
  try {
    return b64url.decode(s).length;
  } catch {
    return -1;
  }
};
const key = (bytes: number) => z.string().max(128).refine((s) => /^[A-Za-z0-9_-]+$/.test(s) && decodedLength(s) === bytes);

/** What `PushSubscription.toJSON()` posts. */
export const subscriptionInput = z.object({
  endpoint: z.string().max(2048).url().refine((u) => u.startsWith("https://")),
  keys: z.object({ p256dh: key(65), auth: key(16) }),
});

export async function savePushSubscription(db: D1Database, input: z.infer<typeof subscriptionInput>): Promise<void> {
  await db
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth, status) VALUES (?1, ?2, ?3, 'active')
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, status = 'active'`,
    )
    .bind(input.endpoint, input.keys.p256dh, input.keys.auth)
    .run();
}

/** Turned off on that browser: kept, marked off. */
export async function turnOffPush(db: D1Database, endpoint: string): Promise<boolean> {
  return (await db.prepare("UPDATE push_subscriptions SET status = 'off' WHERE endpoint = ? AND status = 'active' RETURNING endpoint").bind(endpoint).first()) !== null;
}

export async function activeDevices(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE status = 'active'").first<number>("n")) ?? 0;
}

interface Delivery {
  sent: number;
  failed: number;
  /** Alerts at least one phone took. */
  delivered: Set<string>;
  statements: D1PreparedStatement[];
}

/** Sends each message to every active browser; marks gone browsers and when each last took one. */
async function deliver(db: D1Database, env: PushConfig, fetcher: Fetcher, messages: readonly { key: string; message: PushMessage }[]): Promise<Delivery> {
  const result: Delivery = { sent: 0, failed: 0, delivered: new Set(), statements: [] };
  if (!env.VAPID_PRIVATE_KEY || !env.APP_ORIGIN || messages.length === 0) return result;
  const targets = (await db.prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE status = 'active'").all<PushTarget>()).results;
  if (targets.length === 0) return result;
  const vapid = await loadVapid(env.VAPID_PRIVATE_KEY, env.APP_ORIGIN);
  const now = Date.now();
  const gone = new Set<string>();
  const took = new Set<string>();
  // One push per phone per message, all at once: each is an outside call, inside the part's 50.
  await Promise.all(
    messages.flatMap(({ key, message }) =>
      targets.map(async (t) => {
        const status = await sendPush(fetcher, t, message, vapid, now).catch(() => 0);
        if (status >= 200 && status < 300) {
          result.sent++;
          result.delivered.add(key);
          took.add(t.endpoint);
        } else {
          result.failed++;
          if (isGone(status)) gone.add(t.endpoint);
        }
      }),
    ),
  );
  const stamp = nowIso();
  for (const endpoint of took) result.statements.push(db.prepare("UPDATE push_subscriptions SET last_sent_at = ? WHERE endpoint = ?").bind(stamp, endpoint));
  for (const endpoint of gone) result.statements.push(db.prepare("UPDATE push_subscriptions SET status = 'gone' WHERE endpoint = ?").bind(endpoint));
  return result;
}

function upserts(db: D1Database, rows: readonly [key: string, value: string][], stamp: string): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += UPSERT_ROWS) {
    const chunk = rows.slice(i, i + UPSERT_ROWS);
    out.push(
      db
        .prepare(
          `INSERT INTO alert_state (key, value, updated_at) VALUES ${chunk.map(() => "(?, ?, ?)").join(", ")}
           ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(...chunk.flatMap(([k, v]) => [k, v, stamp])),
    );
  }
  return out;
}

/**
 * The night's notifications, from what the run just stored. `needs` is nightNeeds' list, worked out in its own step; null
 * when that failed. Never throws after the first push, so a retry can't resend.
 */
export async function sendAlerts(db: D1Database, env: PushConfig, fetcher: Fetcher, asOf: string, night: readonly StepOutcome[] = [], needs: readonly PhoneNeed[] | null = null): Promise<StepOutcome> {
  const [{ advice, assets, people, tax, prefs }, prices, stateRows] = await Promise.all([
    familyAdvice(db, asOf, asOf),
    db
      .prepare(
        `SELECT p.instrument_id AS id, COALESCE(i.name, i.symbol) AS name, p.price_date AS date, p.price
         FROM prices_daily p JOIN instruments i ON i.id = p.instrument_id
         WHERE p.instrument_id IN (SELECT instrument_id FROM holdings_daily WHERE as_of = ?1 AND value_inr_paise > 0) AND p.price_date >= ?2
         ORDER BY p.instrument_id, p.price_date`,
      )
      .bind(asOf, addDays(asOf, -PRICE_LOOKBACK_DAYS))
      .all<{ id: number; name: string } & PricePoint>(),
    db.prepare("SELECT key, value FROM alert_state").all<{ key: string; value: string }>(),
  ]);

  const series = new Map<number, { name: string; points: PricePoint[] }>();
  for (const r of prices.results) {
    const s = series.get(r.id) ?? { name: r.name, points: [] };
    s.points.push({ date: r.date, price: r.price });
    series.set(r.id, s);
  }
  const moves = [...series].map(([id, s]) => unusualMove(id, s.name, s.points, asOf)).filter((m): m is Move => m !== null);
  const { facts, week, hidden } = advice;
  const investments = facts.holdings.reduce((s, h) => s + Math.max(0, h.value), 0);
  const isSunday = new Date(`${asOf}T00:00:00Z`).getUTCDay() === 0;
  const nameOf = (id: string) => people.find((p) => p.id === id)?.displayName ?? id;
  const ahead = prefs.limits.days;

  const { alerts, words, known } = pickAlerts({
    today: asOf,
    off: prefs.off,
    dueDays: ahead,
    needs,
    dues: mergeDues(upcomingDues(assets, nameOf, asOf, ahead), taxDues(tax, asOf, ahead)),
    failed: [...new Map(night.filter((o) => !o.ok && CORE_SOURCES.has(o.source)).map((o) => [o.source, { source: o.source, label: sourceLabel(o.source), detail: o.detail ?? null }])).values()],
    words: facts.holdings.map((h) => ({ instrumentId: h.instrumentId, name: h.name, ...verdictFor(h, investments) })),
    moves,
    week: isSunday
      ? {
          change: week.netWorth === null || week.netWorthBefore === null ? null : week.netWorth - week.netWorthBefore,
          todo: cards(facts).filter((c) => !hidden.has(c.id)),
        }
      : null,
    state: new Map(stateRows.results.map((r) => [r.key, r.value])),
  });

  const delivery = await deliver(db, env, fetcher, alerts);
  const stamp = nowIso();
  const sentRows = alerts.filter((a: Alert) => delivery.delivered.has(a.key)).map((a): [string, string] => [`sent:${a.key}`, asOf]);
  await db.batch([
    ...upserts(db, [...words, ...known, ...sentRows], stamp),
    // Home lists the same moves until the next night.
    saveMovesStatement(db, moves),
    ...delivery.statements,
    db.prepare("DELETE FROM alert_state WHERE key LIKE 'sent:%' AND value < ?").bind(addDays(asOf, -SENT_KEEP_DAYS)),
  ]);
  const setUp = pushPublicKey(env) !== null;
  return {
    source: SOURCE,
    ok: delivery.failed === 0,
    rows: delivery.sent,
    ...((!setUp || alerts.length > 0) && {
      detail: !setUp ? "phone notifications not set up" : `${alerts.length} to send, ${delivery.sent} delivered${delivery.failed > 0 ? `, ${delivery.failed} failed` : ""}`,
    }),
  };
}

/** The night stopped part way: one message, so old figures are never taken for today's. */
export async function sendStopped(db: D1Database, env: PushConfig, fetcher: Fetcher, asOf: string): Promise<void> {
  const { statements } = await deliver(db, env, fetcher, [
    { key: "stopped", message: { title: "Last night's update stopped part way", body: "Figures may be a day old. It runs again at 8 am tomorrow", url: "/settings#data", tag: `stopped-${asOf}` } },
  ]);
  if (statements.length > 0) await db.batch(statements);
}

/** The Settings page's test button: one message to every phone that turned notifications on. */
export async function sendTestPush(db: D1Database, env: PushConfig, fetcher: Fetcher): Promise<{ sent: number; failed: number }> {
  const { sent, failed, statements } = await deliver(db, env, fetcher, [
    { key: "test", message: { title: "Counterfoil notifications are on", body: "What you switched on under Tell me when, and the Sunday summary, will come here.", url: "/settings#alerts", tag: "test" } },
  ]);
  if (statements.length > 0) await db.batch(statements);
  return { sent, failed };
}
