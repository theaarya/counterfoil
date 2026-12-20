import { describe, expect, it } from "vitest";
import { pickAlerts, unusualMove, type AlertFacts, type PricePoint } from "../src/alerts/rules";
import { b64url, encryptPayload, loadVapid, vapidAuthorization, vapidPublicKey } from "../src/alerts/webpush";
import { app } from "../src/app";
import { addPolicy } from "../src/db/assets";
import { activeDevices, sendAlerts, subscriptionInput } from "../src/db/alerts";
import { addDays } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

const enc = new TextEncoder();

describe("web push encryption", () => {
  it("matches RFC 8291's worked example byte for byte", async () => {
    const senderPublic = b64url.decode("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
    const jwk = { kty: "EC", crv: "P-256", d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", x: b64url.encode(senderPublic.slice(1, 33)), y: b64url.encode(senderPublic.slice(33)) };
    const sender = {
      privateKey: await crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
      publicKey: await crypto.subtle.importKey("raw", senderPublic, { name: "ECDH", namedCurve: "P-256" }, true, []),
    };
    const body = await encryptPayload(
      enc.encode("When I grow up, I want to be a watermelon"),
      { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
      { salt: b64url.decode("DGv6ra1nlYgDCS1FRnbzlw"), sender },
    );
    expect(b64url.encode(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("signs a VAPID token the push service can check with the public key", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const jwk = JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
    const vapid = await loadVapid(jwk, "https://app.test");
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/abc", vapid, Date.UTC(2026, 11, 13));
    const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header) ?? [];
    expect(k).toBe(vapidPublicKey(jwk));
    const [h, c, sig] = (token ?? "").split(".");
    expect(JSON.parse(new TextDecoder().decode(b64url.decode(c ?? "")))).toEqual({ aud: "https://fcm.googleapis.com", exp: Date.UTC(2026, 11, 13) / 1000 + 12 * 3600, sub: "https://app.test" });
    const publicKey = await crypto.subtle.importKey("raw", b64url.decode(k ?? ""), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, b64url.decode(sig ?? ""), enc.encode(`${h}.${c}`))).toBe(true);
  });
});

/** Daily prices that wiggle ±1% around a level, then one last day. */
const series = (days: number, last: number, from = "2026-01-01"): PricePoint[] => {
  const points = Array.from({ length: days }, (_, i) => ({ date: addDays(from, i), price: 100 * (1 + (i % 2 === 0 ? 0.01 : -0.01)) }));
  return [...points, { date: addDays(from, days), price: last }];
};

describe("unusual moves", () => {
  const today = addDays("2026-01-01", 300);
  it("flags a day beyond three times the holding's usual daily move, and only past 2%", () => {
    const m = unusualMove(7, "Fund A", series(300, 92), today);
    expect(m).toMatchObject({ instrumentId: 7, date: today });
    expect(m!.move).toBeCloseTo(92 / 99 - 1, 6);
    expect(unusualMove(7, "Fund A", series(300, 101), today)).toBeNull();
  });

  it("ignores stale prices, short histories and splits", () => {
    expect(unusualMove(7, "Fund A", series(300, 92), addDays(today, 10))).toBeNull();
    expect(unusualMove(7, "Fund A", series(60, 92), addDays("2026-01-01", 60))).toBeNull();
    expect(unusualMove(7, "Stock", series(300, 49.5), today)).toBeNull();
  });

  it("leaves an earlier split out of the usual move, so it can't mute alerts for a year", () => {
    // A 1:2 split 100 days ago stays in stored prices as a −50% day; today's −7% is still 7× the usual move.
    const points = series(300, 92).map((p, i) => (i < 200 ? p : { ...p, price: p.price / 2 }));
    expect(unusualMove(7, "Stock", points, today)).toMatchObject({ date: today });
  });
});

describe("which notifications go out", () => {
  const base: AlertFacts = { today: "2026-12-13", dues: [], words: [], moves: [], week: null, failed: [], state: new Map(), off: [], dueDays: 30, needs: null };
  const due = { id: "pol-1", date: "2026-12-16", days: 3, kind: "policy" as const, title: "Health premium", short: "Premium", detail: "Insurer · Family", amount: "₹24,000", personIds: ["parent1", "parent2"] };

  it("announces a bill once, within a week", () => {
    const { alerts } = pickAlerts({ ...base, dueDays: 7, dues: [due, { ...due, id: "pol-2", days: 9 }] });
    expect(alerts.map((a) => a.message)).toEqual([{ title: "Health premium due in 3 days", body: "₹24,000 · Insurer · Family", url: "/cash/coming#pol-1", tag: "due-pol-1" }]);
    expect(pickAlerts({ ...base, dues: [due], state: new Map([[`sent:${alerts[0]!.key}`, "2026-12-12"]]) }).alerts).toEqual([]);
  });

  it("remembers a holding's first word, then tells when it changes, and ignores words with no data", () => {
    const word = { instrumentId: 5, name: "Large Cap Fund B", word: "review" as const, reason: "regular plan: a distributor fee every year" };
    expect(pickAlerts({ ...base, words: [word] })).toEqual({ alerts: [], words: [["word:5", "review"]], known: [] });
    const changed = pickAlerts({ ...base, words: [word], state: new Map([["word:5", "continue"]]) });
    expect(changed.alerts[0]!.message).toMatchObject({ title: "Large Cap Fund B moved to Review", body: "Regular plan: a distributor fee every year", url: "/wealth/5" });
    expect(pickAlerts({ ...base, words: [{ ...word, word: "none" }], state: new Map([["word:5", "continue"]]) })).toEqual({ alerts: [], words: [], known: [] });
  });

  it("says a bill is coming once from the day Settings asks for, and again in its last week", () => {
    const later = { ...due, days: 24, date: "2027-01-06" };
    const early = pickAlerts({ ...base, dues: [later] }).alerts;
    expect(early.map((a) => [a.key, a.message.title])).toEqual([["due:early:pol-1:2027-01-06", "Health premium due in 24 days"]]);
    const told = new Map([[`sent:${early[0]!.key}`, "2026-12-13"]]);
    expect(pickAlerts({ ...base, dues: [{ ...later, days: 20 }], state: told }).alerts).toEqual([]);
    expect(pickAlerts({ ...base, dues: [{ ...later, days: 6 }], state: told }).alerts.map((a) => a.key)).toEqual(["due:pol-1:2027-01-06"]);
    expect(pickAlerts({ ...base, dueDays: 15, dues: [later] }).alerts).toEqual([]);
  });

  it("sends nothing of a kind switched off in Settings", () => {
    const failed = [{ source: "indmoney", label: "INDmoney", detail: "reconnect" }];
    const moves = [{ instrumentId: 1, name: "X", date: "2026-12-12", move: -0.07, usual: 0.01 }];
    const all = { ...base, dues: [due, { ...due, id: "adv-me", kind: "tax" as const }], failed, moves, words: [{ instrumentId: 5, name: "B", word: "watch" as const, reason: "r" }], state: new Map([["word:5", "continue"]]) };
    expect(pickAlerts(all).alerts).toHaveLength(5);
    expect(pickAlerts({ ...all, off: ["bill", "tax", "conn", "move", "fund"] }).alerts).toEqual([]);
    // Switched off, a holding's new word is still remembered, so turning it on later doesn't replay old news.
    expect(pickAlerts({ ...all, off: ["fund"] }).words).toEqual([["word:5", "watch"]]);
  });

  it("only takes note of what needs a look on the first night, and speaks from the second", () => {
    const need = { key: "over:me:2026-12:food", title: "Food runs high", why: "40% over a usual month", href: "/cash" };
    const later = { ...due, days: 24, date: "2027-01-06" };
    const first = pickAlerts({ ...base, needs: [need], dues: [due, later] });
    // What is due within the week is still said: it was before this too.
    expect(first.alerts.map((a) => a.key)).toEqual([`due:pol-1:${due.date}`]);
    expect(first.known.map(([k]) => k)).toEqual(["sent:due:early:pol-1:2027-01-06", `sent:${need.key}`, "knows:needs"]);
    const state = new Map(first.known);
    expect(pickAlerts({ ...base, needs: [need], state }).alerts).toEqual([]);
    const fresh = { ...need, key: "over:me:2026-12:travel", title: "Travel runs high" };
    expect(pickAlerts({ ...base, needs: [need, fresh], state }).alerts.map((a) => a.message)).toEqual([{ title: "Travel runs high", body: need.why, url: "/cash", tag: "over-me-2026-12-travel" }]);
    // A night the needs couldn't be read says nothing about them and remembers nothing.
    expect(pickAlerts({ ...base, needs: null })).toEqual({ alerts: [], words: [], known: [] });
  });

  it("sends the Sunday summary with the largest To do", () => {
    const card = { id: "c", kind: "Cash" as const, personIds: [], impact: 8400, impactLabel: "+₹8,400 a year", title: "", because: "", rule: "", cost: "", changes: "", evidence: "", data: "", href: null };
    const { alerts } = pickAlerts({ ...base, week: { change: 12_300, todo: [card, card, card] } });
    expect(alerts[0]!.message).toMatchObject({ title: "This week: net worth +₹12,300", body: "3 things to do, largest +₹8,400 a year" });
  });
});

describe("nightly send", () => {
  const pushKeys = async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    return { p256dh: b64url.encode(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer)), auth: b64url.encode(crypto.getRandomValues(new Uint8Array(16))) };
  };

  it("pushes a bill due to every phone once, and marks a phone the service says is gone", async () => {
    const db = createTestDb();
    const vapid = JSON.stringify(await crypto.subtle.exportKey("jwk", ((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair).privateKey));
    const env = { VAPID_PRIVATE_KEY: vapid, APP_ORIGIN: "https://app.test" };
    await db.prepare("INSERT INTO people (id, display_name) VALUES ('parent1', 'Parent 1')").run();
    await addPolicy(db, { insurer: "Insurer", kind: "health", planName: "Floater", policyNumber: "P-1", cover: 500_000, premium: 24_000, premiumFrequency: "yearly", renewalDate: "2026-12-17", insured: ["parent1"] });
    for (const endpoint of ["https://push.test/live", "https://push.test/gone"]) {
      await db.prepare("INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)").bind(endpoint, ...Object.values(await pushKeys())).run();
    }
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetcher = async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers as Record<string, string> });
      return new Response(null, { status: url.endsWith("gone") ? 410 : 201 });
    };
    // A Monday, so no Sunday summary joins in.
    const first = await sendAlerts(db, env, fetcher, "2026-12-14");
    expect(first).toMatchObject({ source: "alerts", rows: 1, ok: false });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers).toMatchObject({ "Content-Encoding": "aes128gcm", TTL: "86400" });
    expect(calls[0]!.headers.Authorization).toMatch(/^vapid t=.+, k=.+$/);
    expect(await activeDevices(db)).toBe(1);
    calls.length = 0;
    expect(await sendAlerts(db, env, fetcher, "2026-12-15")).toMatchObject({ ok: true, rows: 0 });
    expect(calls).toHaveLength(0);
  });

  it("does nothing until the key is set, and checks what a browser posts", async () => {
    expect(await sendAlerts(createTestDb(), {}, async () => new Response(null, { status: 201 }), "2026-12-13")).toMatchObject({ ok: true, rows: 0, detail: "phone notifications not set up" });
    expect(subscriptionInput.safeParse({ endpoint: "https://push.test/x", keys: await pushKeys() }).success).toBe(true);
    expect(subscriptionInput.safeParse({ endpoint: "http://push.test/x", keys: await pushKeys() }).success).toBe(false);
    expect(subscriptionInput.safeParse({ endpoint: "https://push.test/x", keys: { p256dh: "AAAA", auth: "BBBB" } }).success).toBe(false);
  });

  it("saves and turns off a browser from the Data page", async () => {
    const db = createTestDb();
    const keys = await pushKeys();
    const post = (path: string, body: unknown) =>
      app.request(`http://localhost${path}`, { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" });
    expect((await post("/push/subscribe", { endpoint: "https://push.test/a", keys })).status).toBe(204);
    expect((await post("/push/subscribe", { endpoint: "https://push.test/a", keys: { p256dh: "x", auth: "y" } })).status).toBe(400);
    expect(await activeDevices(db)).toBe(1);
    expect((await post("/push/unsubscribe", { endpoint: "https://push.test/a" })).status).toBe(204);
    expect(await activeDevices(db)).toBe(0);
    expect(await (await post("/push/test", {})).json()).toEqual({ sent: 0, failed: 0, error: "phone notifications not set up" });
  });
});
