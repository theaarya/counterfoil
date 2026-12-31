import { beforeAll, describe, expect, it } from "vitest";
import { seedSampleData, seedSampleViews } from "../scripts/sample-data";
import { newsTone, toneCount, toneWord } from "../src/analysis/news";
import { dailySince, moodBefore, threeViews } from "../src/analysis/reading";
import { app } from "../src/app";
import { weekTones } from "../src/db/markets";
import { addDays, istDate } from "../src/lib/dates";
import { parseMmiPast } from "../src/markets/sources";
import { createTestDb } from "./helpers/d1";

const today = istDate(new Date());
const none = { good: 0, bad: 0, neither: 0, unread: 0 };
const said = (tone: number | null, day = "2026-12-18", matters = 0.9) => ({ tone, matters, publishedAt: `${day}T06:00:00Z` });

describe("good and bad news", () => {
  it("counts this week's stories that matter, and leaves out what wasn't read", () => {
    const items = [said(0.9), said(-0.7), said(0.2), said(null), said(0.9, "2026-12-12"), said(-0.9, "2026-12-18", 0.2)];
    expect(newsTone(items, "2026-12-20")).toEqual({ good: 1, bad: 1, neither: 1, unread: 1 });
    expect(toneCount({ good: 1, bad: 1, neither: 1, unread: 1 })).toBe("1 good, 1 bad, 1 neither way");
    expect([toneWord(null), toneWord(0.49), toneWord(-0.5), toneCount(none)]).toEqual([null, null, "bad", null]);
  });
});

describe("a holding three ways", () => {
  it("says so where there is nothing to read, and never to buy or sell", () => {
    const bare = threeViews({ record: null, analysts: null, signal: null, tone: none, kind: "crypto", hasNews: false });
    expect(bare.map((l) => l.href)).toEqual([undefined, undefined, undefined]);
    expect(bare.map((l) => [l.topic, l.dir, l.text])).toEqual([
      ["Fundamental", "flat", "No earnings or record to judge it by"],
      ["Technical", "flat", "Too little price history"],
      ["Sentiment", "flat", "No news this week that matters"],
    ]);
    expect(threeViews({ record: null, analysts: null, signal: null, tone: { ...none, unread: 2 }, kind: "mf", hasNews: true })[2]).toMatchObject({ dir: "flat", href: "#news", text: "This week's news isn't read for good or bad yet" });
    const share = threeViews({ record: null, analysts: { analysts: 30, buyShare: 0.8, targetUpside: -0.12 }, signal: null, tone: { good: 1, bad: 3, neither: 0, unread: 0 }, kind: "stock", hasNews: true });
    expect(share[0]).toMatchObject({ dir: "down", text: "Analysts' average target is 12.0% below the price; targets tend to run high" });
    expect(share[2]).toMatchObject({ dir: "down", text: "This week's news: 1 good, 3 bad; 80% of 30 analysts rate it a buy" });
  });
});

describe("the mood index over time", () => {
  const points = [{ date: "2025-12-11", value: 36.3 }, { date: "2026-11-17", value: 76.6 }, { date: "2026-12-11", value: 61.2 }, { date: "2026-12-17", value: 51.8 }, { date: "2026-12-18", value: 55.7 }];
  it("gives a month and a year ago, and draws only the days read one after another", () => {
    expect(moodBefore(points)).toBe("77 a month ago, 36 a year ago");
    expect(moodBefore(points.slice(2))).toBeNull();
    expect(dailySince(points).map((p) => p.date)).toEqual(["2026-12-11", "2026-12-17", "2026-12-18"]);
    expect([moodBefore([]), dailySince([])]).toEqual([null, []]);
  });
  it("reads the earlier values its source names, and skips one without a figure", () => {
    expect(parseMmiPast({ data: { lastDay: { date: "2026-12-17T00:00:00.000Z", indicator: 51.84 }, lastMonth: { date: "2026-11-17T00:00:00.000Z", indicator: 76.59 }, lastYear: { date: "2025-12-11T00:00:00.000Z" } } })).toEqual([
      { date: "2026-12-17", value: 51.84 },
      { date: "2026-11-17", value: 76.59 },
    ]);
    expect(parseMmiPast({})).toEqual([]);
  });
});

describe("on the pages", () => {
  const db = createTestDb();
  let share = 0;
  const open = async (path: string) => (await app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" } as unknown as Env)).text();
  beforeAll(async () => {
    await seedSampleData(db, today);
    await seedSampleViews(db, today);
    share = (await db.prepare("SELECT id FROM instruments WHERE symbol = 'SAMPLE'").first<number>("id"))!;
  });

  it("the sample's invented headlines are all about invented holdings", async () => {
    const { results } = await db.prepare("SELECT DISTINCT i.name, i.symbol FROM news_items n JOIN instruments i ON n.subject = 'ins:' || i.id").all<{ name: string | null; symbol: string }>();
    expect(results.length).toBe(2);
    for (const { name, symbol } of results) expect(name ?? symbol).toMatch(/^sample /i);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM news_items WHERE title GLOB '*SEBI*' OR title GLOB '*RBI*'").first<number>("n")).toBe(0);
  });

  it("a holding has its three lines, its headlines their word, and one not read yet has none", async () => {
    const html = await open(`/wealth/${share}?person=me`);
    const views = html.slice(html.indexOf('id="views"'), html.indexOf('id="checks"'));
    expect([...views.matchAll(/<b>([^<]*)<\/b>/g)].map((m) => m[1])).toEqual(["Fundamental", "Technical", "Sentiment"]);
    expect(views).toContain("This week&#39;s news: 2 good, 1 bad, 1 neither way; 80% of 30 analysts rate it a buy");
    expect(html).toMatch(/said loss">Bad<\/b>[\s\S]*?Sample Daily 3/);
    const unread = html.indexOf("New finance chief named");
    expect(html.slice(unread, html.indexOf("</li>", unread))).not.toContain("said ");
  });

  it("Mood counts the news on what the person in view holds, and says when there is none", async () => {
    const mine = await open("/markets/mood?person=me");
    expect(mine.slice(mine.indexOf('id="tone"'))).toMatch(/Sample Software[\s\S]*?2 good, 1 bad, 1 neither way[\s\S]*?Mostly good/);
    expect(await open("/markets/mood?person=parent2")).toContain("No news this week that changes anything on what you hold.");
    expect(mine).toContain("71 a month ago, 35 a year ago");
    expect(mine).toMatch(/aria-label="India VIX, daily closes over the past year: lowest [\d.]+ on \d+ \w+, highest [\d.]+ on \d+ \w+"/);
    expect((await weekTones(db, today)).find((t) => t.instrumentId === share)!.tone).toEqual({ good: 2, bad: 1, neither: 1, unread: 1 });
    expect(await weekTones(db, addDays(today, 30))).toEqual([]);
    expect(await open("/markets?person=me")).toMatch(/said gain">Good<\/b>/);
    expect(await open("/markets/news?person=me")).toMatch(/said gain">Good<\/b>/);
  });

  it("every line of every holding leads to a part of its page, or nowhere", async () => {
    const { results } = await db.prepare("SELECT DISTINCT instrument_id AS id FROM holdings_daily").all<{ id: number }>();
    expect(results.length).toBeGreaterThan(3);
    for (const { id } of results) {
      const html = await open(`/wealth/${id}?person=all`);
      const views = html.slice(html.indexOf('id="views"'), html.indexOf('id="checks"'));
      for (const [, to] of views.matchAll(/href="#([^"]*)"/g)) expect(html).toContain(`id="${to}"`);
    }
  });

  it("a busy week's count is what the page lists, a repeat not read yet keeps its story's word, and a sold share is left out", async () => {
    const add = (subject: string, title: string, hours: number, tone: number | null) =>
      db.prepare("INSERT INTO news_items (subject, kind, title, url, publisher, published_at, fetched_at, matters, tone) VALUES (?, 'news', ?, ?, 'Daily', ?, ?, 0.9, ?)").bind(subject, title, `https://example.test/${title}`, new Date(Date.parse(`${today}T00:00:00Z`) - hours * 3_600_000).toISOString(), today, tone);
    const places = ["Pune", "Oslo", "Lima", "Cairo", "Quito", "Seoul", "Perth", "Turin", "Dakar", "Hanoi", "Leeds", "Osaka"];
    await db.batch([
      ...places.map((p, i) => add(`ins:${share}`, `${p} factory${i} opens${i} early${i}`, 20 + i, i % 4 === 0 ? -0.9 : 0.9)),
      add(`ins:${share}`, "Factory0 opens0 early0: Pune", 2, null),
      db.prepare("INSERT INTO instruments (id, symbol, name, kind, asset_class, currency) VALUES (9001, 'SOLDCO', 'Sold Co', 'stock', 'equity', 'INR')"),
      add("ins:9001", "Sold Co profit doubles", 5, 0.9),
    ]);
    const html = await open(`/wealth/${share}?person=all`);
    const news = html.slice(html.indexOf('id="news"'));
    const words = [news.match(/said gain">Good/g)!.length, news.match(/said loss">Bad/g)!.length];
    expect(words).toEqual([11, 4]);
    expect(html).toContain("This week&#39;s news: 11 good, 4 bad, 1 neither way");
    const mood = await open("/markets/mood?person=all");
    expect(mood).toContain("11 good, 4 bad, 1 neither way");
    expect(mood).not.toContain("Sold Co");
    for (const path of ["/markets", "/markets/news"]) expect(await open(`${path}?person=all`)).not.toContain("Sold Co");
  });

  it("page and Mood agree however much news there is, and old or idle headlines change neither", async () => {
    const at = (days: number, time = "06:00:00") => `${addDays(today, -days)}T${time}Z`;
    const add = (subject: string, title: string, when: string, matters: number, tone: number) =>
      db.prepare("INSERT INTO news_items (subject, kind, title, url, publisher, published_at, fetched_at, matters, tone) VALUES (?, 'news', ?, ?, 'Daily', ?, ?, ?, ?)").bind(subject, title, `https://example.test/${title}`, when, today, matters, tone);
    await db.prepare("DELETE FROM news_items WHERE subject = ?").bind(`ins:${share}`).run();
    const many = (n: number, word: string, f: (i: number) => [string, number, number], subject = `ins:${share}`) => Array.from({ length: n }, (_, i) => add(subject, `${word}a${i} ${word}b${i} ${word}c${i}`, ...f(i)));
    await db.batch([
      ...many(90, "big", (i) => [at(1 + (i % 5)), 0.9, i % 3 === 0 ? -0.9 : 0.9]),
      ...many(150, "idle", () => [at(0, "01:00:00"), 0.1, 0.9]),
      ...many(1600, "old", (i) => [at(15 + (i % 40)), 0.9, 0.9], "ins:1"),
      // Half past midnight in India seven days ago is still the evening before in UTC.
      add(`ins:${share}`, "Edge case settled today", at(8, "19:00:00"), 0.9, 0.9),
    ]);
    const html = await open(`/wealth/${share}?person=all`);
    const news = html.slice(html.indexOf('id="news"'));
    expect([news.match(/said gain">Good/g)!.length, news.match(/said loss">Bad/g)!.length]).toEqual([61, 30]);
    expect(html).toContain("This week&#39;s news: 61 good, 30 bad;");
    expect(await open("/markets/mood?person=all")).toContain("61 good, 30 bad<");
  });
});
