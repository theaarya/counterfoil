import { beforeEach, describe, expect, it } from "vitest";
import { seedSampleData } from "../scripts/sample-data";
import { app } from "../src/app";
import { changeTag, MAX_TAGGED, TAGS, tagChoice, undoTag } from "../src/db/tags";
import { istDate } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

let db: D1Database;
const payee = (r: { merchant: string | null; narration: string | null }) => r.merchant ?? r.narration ?? "";
const tags = async () => (await db.prepare("SELECT category, COUNT(*) AS n FROM bank_txns GROUP BY category ORDER BY category").all<{ category: string | null; n: number }>()).results.map((r) => [r.category, r.n]);
const add = async (key: string, over: { category?: string | null; merchant?: string; amount?: number; group?: string } = {}) => {
  await db
    .prepare("INSERT INTO bank_txns (account_id, txn_date, amount_minor, narration, merchant, category, source, dedupe_key, transfer_group) VALUES ('b', '2026-11-30', ?, 'n', ?, ?, 'sbi_xlsx', ?, ?)")
    .bind(over.amount ?? -10_000, over.merchant ?? "Broker", over.category === undefined ? "Tax" : over.category, key, over.group ?? null)
    .run();
  return (await db.prepare("SELECT id FROM bank_txns WHERE dedupe_key = ?").bind(key).first<number>("id"))!;
};
const pick = async (id: number, to: string, all = false, was?: string) => changeTag(db, (await tagChoice(db, id, payee, was))!, to, all);

beforeEach(async () => {
  db = createTestDb();
  await db.prepare("INSERT INTO accounts (id, kind, platform, label, currency, source) VALUES ('b', 'bank', 'Bank', 'Bank', 'INR', 'statement')").run();
});

describe("a tag changed on a page", () => {
  it("changes, offers only tags for its direction, and goes back", async () => {
    const id = await add("t1");
    const offered = (await tagChoice(db, id, payee))!.categories.map((c) => c.name);
    expect(offered).toContain("Groceries");
    expect(offered).toContain("Return");
    expect(offered).not.toContain("Salary");
    expect(await pick(id, "investment")).toEqual([{ id, category: "Investment" }]);
    expect(await tags()).toEqual([["Investment", 1]]);
    expect(await undoTag(db, id)).toEqual([{ id, category: "Tax" }]);
    expect(await tags()).toEqual([["Tax", 1]]);
    expect(await undoTag(db, id)).toEqual([]);
  });

  it("gives every tag an id of its own", () => {
    expect(new Set(TAGS.map((t) => t.id)).size).toBe(TAGS.length);
    for (const t of TAGS) expect(t.id).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it("puts a tag on a payment that had none, and takes it off again", async () => {
    const id = await add("s1", { category: null });
    expect(await pick(id, "food-drinks")).toEqual([{ id, category: "Food & Drinks" }]);
    expect(await undoTag(db, id)).toEqual([{ id, category: null }]);
    expect(await tags()).toEqual([[null, 1]]);
  });

  it("takes along only the same payee's payments with the same tag and direction", async () => {
    const id = await add("t0");
    for (let i = 1; i < 60; i++) await add(`t${i}`);
    await add("other-payee", { merchant: "Shop" });
    await add("other-tag", { category: "Food & Drinks" });
    await add("came-in", { amount: 10_000 });
    await add("own", { group: "g" });
    expect((await tagChoice(db, id, payee))!.others).toHaveLength(59);
    expect(59).toBeLessThan(MAX_TAGGED);
    expect(await pick(id, "investment", true)).toHaveLength(60);
    expect(await tags()).toEqual([["Food & Drinks", 1], ["Investment", 60], ["Tax", 3]]);
    expect(await undoTag(db, id)).toHaveLength(60);
    expect(await tags()).toEqual([["Food & Drinks", 1], ["Tax", 63]]);
  });

  it("changes nothing for a tag not offered or an own transfer", async () => {
    const id = await add("t1");
    for (const bad of ["salary", "self-transfer", "", "nope"]) await expect(pick(id, bad)).rejects.toThrow("Choose a tag");
    await expect(pick(await add("own", { group: "g" }), "investment")).rejects.toThrow("own accounts");
    expect(await tags()).toEqual([["Tax", 2]]);
  });

  it("undoes only the change made on that payment, and leaves what was changed again since", async () => {
    const [a, b, c] = [await add("t1"), await add("t2"), await add("s3", { merchant: "Cafe" })];
    await pick(a, "investment");
    await pick(a, "investment", true, "Tax");
    await pick(c, "food-drinks");
    expect(await undoTag(db, a)).toEqual([{ id: a, category: "Tax" }, { id: b, category: "Tax" }]);
    expect(await tags()).toEqual([["Food & Drinks", 1], ["Tax", 2]]);
    expect(await undoTag(db, c)).toEqual([{ id: c, category: "Tax" }]);
    // One of the two is given another tag before the first change is undone: it keeps that one.
    await pick(a, "investment", true);
    await pick(b, "food-drinks");
    expect(await undoTag(db, a)).toEqual([{ id: a, category: "Tax" }]);
    expect(await tags()).toEqual([["Food & Drinks", 1], ["Tax", 2]]);
    expect(await undoTag(db, b)).toEqual([{ id: b, category: "Investment" }]);
  });
});

describe("the tag page", () => {
  it("opens from a payment, saves, undoes, and refuses another site's form", async () => {
    const sample = createTestDb();
    await seedSampleData(sample, istDate(new Date()));
    const env = { DB: sample, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" };
    const id = await sample.prepare("SELECT id FROM bank_txns WHERE category = 'groceries' AND transfer_group IS NULL ORDER BY txn_date DESC LIMIT 1").first<number>("id");
    const get = async (path: string) => (await app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, env)).text();
    const post = (path: string, form: Record<string, string>, origin = "http://localhost") =>
      app.request(`http://localhost${path}`, { method: "POST", headers: { host: "localhost", origin, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) }, env);
    expect(await get("/cash?person=all")).toContain(`href="/cash/tag/${id}"`);
    expect(await get(`/cash/tag/${id}`)).toContain("Also the other");
    expect((await post(`/cash/tag/${id}`, { categoryId: "shopping" }, "https://evil.example")).status).toBe(403);
    expect((await post(`/cash/tag/${id}`, { categoryId: "shopping" })).headers.get("location")).toBe(`/cash/tag/${id}?saved=1`);
    expect(await get(`/cash/tag/${id}?saved=1`)).toContain("1 payment changed. ");
    expect((await post("/cash/tag/undo", { id: String(id) })).headers.get("location")).toBe(`/cash/tag/${id}?undone=1`);
    expect(decodeURIComponent((await post(`/cash/tag/${id}`, {})).headers.get("location")!)).toContain("Choose a tag");
    expect(await sample.prepare("SELECT category FROM bank_txns WHERE id = ?").bind(id).first<string>("category")).toBe("groceries");
  });
});
