import { beforeAll, describe, expect, it } from "vitest";
import { seedSampleData, seedSampleViews } from "../scripts/sample-data";
import { app } from "../src/app";
import { readPrefs } from "../src/db/prefs";
import { readWatching } from "../src/db/watching";
import { istDate } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

// How the app looks and opens on a device, what it speaks up about, and that every old address still leads somewhere.

const today = istDate(new Date());
const db = createTestDb();
const env = { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" };
const get = (path: string, cookie = "") => app.request(`http://localhost${path}`, { headers: { host: "localhost", ...(cookie ? { cookie } : {}) } }, env);
const post = (path: string, form: Record<string, string> | [string, string][], headers: Record<string, string> = {}) =>
  app.request(`http://localhost${path}`, { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(form) }, env);

beforeAll(async () => {
  await seedSampleData(db, today);
  await seedSampleViews(db, today);
});

describe("the look", () => {
  it("is Paper or Night from the first paint, and the device's own until Settings says otherwise", async () => {
    const html = async (cookie: string) => (await get("/", cookie)).text();
    const plain = await html("");
    expect(plain).toMatch(/^<!DOCTYPE html><html lang="en-IN">/);
    expect(plain).toContain('media="(prefers-color-scheme: dark)"');
    expect(await html("theme=dark")).toMatch(/<html lang="en-IN" data-theme="dark">/);
    expect(await html("theme=light")).toMatch(/<html lang="en-IN" data-theme="light">/);
    expect(await html("theme=neon")).toMatch(/<html lang="en-IN">/);
  });

  it("is kept on the device, and only one of three", async () => {
    const saved = async (theme: string) => (await post("/settings/look", { theme })).headers.get("set-cookie") ?? "";
    expect(await saved("dark")).toMatch(/^theme=dark;.*HttpOnly; Secure/);
    expect(await saved("system")).toMatch(/^theme=system;/);
    expect(await saved("<script>")).toMatch(/^theme=system;/);
    const open = await post("/settings/open", { open: "all" });
    expect(open.headers.get("set-cookie")).toContain("open=all;");
    // The view looked at a moment ago gives way to the new choice.
    expect(open.headers.get("set-cookie")).toMatch(/person=;/);
  });
});

describe("what Counterfoil speaks up about", () => {
  it("keeps the switches and limits, and refuses a limit out of its range", async () => {
    await post("/settings/kinds", [["on", "bill"], ["on", "conn"], ["on", "made-up"]]);
    const { off } = await readPrefs(db);
    expect(off).toHaveLength(10);
    expect(off).not.toContain("bill");
    expect((await post("/settings/limits", { over: "40", share: "12", idle: "4", days: "14" })).headers.get("location")).toBe("/settings?saved=limits#limits");
    expect((await post("/settings/limits", { over: "40", share: "12", idle: "400", days: "14" })).headers.get("location")).toContain("error=");
    expect((await post("/settings/limits", { over: "40" })).headers.get("location")).toContain("error=");
    expect(await readPrefs(db)).toEqual({ off, limits: { over: 40, share: 12, idle: 4, days: 14 } });
    expect(await (await get("/settings")).text()).toMatch(/name="days"[^>]*value="14"|value="14"[^>]*name="days"/);
    await db.prepare("DELETE FROM settings WHERE key = 'prefs'").run();
  });

  it("falls back to the usual ones when what is stored can't be read", async () => {
    await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('prefs', '{\"limits\":{\"over\":9999},\"off\":[\"nope\"]}', 'x')").run();
    expect(await readPrefs(db)).toEqual({ off: [], limits: { over: 25, share: 10, idle: 6, days: 30 } });
    await db.prepare("DELETE FROM settings WHERE key = 'prefs'").run();
  });
});

describe("Needs you", () => {
  it("takes a thing off when it is done, snoozed or not for me, and brings it back", async () => {
    const keys = (html: string) => [...html.matchAll(/name="id" value="([^"]+)"/g)].map((m) => m[1]);
    const before = keys(await (await get("/?person=all")).text());
    expect(before.length).toBeGreaterThan(1);
    const id = before[0]!;
    for (const action of ["done", "snooze", "dismiss"]) {
      const went = await post("/cards", { id, action, back: "/?person=all" });
      expect(went.status).toBe(303);
      const after = await (await get(`/?person=all&card=${action}&id=${encodeURIComponent(id)}`)).text();
      // Only the ways back still name it: the notice, and the list of what was put away.
      const forms = (after.match(/<form[\s\S]*?<\/form>/g) ?? []).filter((f) => f.includes(`value="${id}"`));
      expect(forms.length).toBeGreaterThan(0);
      for (const f of forms) expect(f).toContain('value="undo"');
      await post("/cards", { id, action: "undo", back: "/" });
      expect(keys(await (await get("/?person=all")).text())).toContain(id);
    }
  });
});

describe("old addresses", () => {
  it.each([
    ["/data", "/settings"],
    ["/data?error=x", "/settings?error=x"],
    ["/data/compare", "/settings/data/compare"],
    ["/cash/out?category=groceries&month=2026-11", "/cash?category=groceries&month=2026-11#payments"],
    ["/wealth?added=deposit", "/wealth/assets?added=deposit#saved"],
  ])("%s leads to its new place", async (from, to) => {
    const res = await get(from);
    expect([res.status, res.headers.get("location")]).toEqual([302, to]);
    expect((await get(to.split("#")[0]!)).status).toBe(200);
  });

  it.each(["/wealth/returns", "/wealth/check", "/wealth/decisions", "/wealth/sheet", "/wealth/trades", "/cash/in", "/cash/out", "/markets", "/tax", "/ask"])("%s still opens", async (path) => {
    expect((await get(path)).status).toBe(200);
  });
});

describe("an answer in place", () => {
  it("gives the box its answer alone, and a browser without scripts the answer's own page", async () => {
    const question = "Where does my money go?";
    const part = await post("/ask", { question }, { "x-part": "answer" });
    expect(part.status).toBe(200);
    const html = await part.text();
    expect(html).not.toContain("<html");
    expect(html).toContain("The figures nearest your question");
    expect(html).toContain("Usual month");
    const whole = await post("/ask", { question });
    expect(whole.status).toBe(303);
    expect(whole.headers.get("location")).toMatch(/^\/ask\/\d+$/);
    expect(await (await get(whole.headers.get("location")!)).text()).toContain(question);
    const short = await post("/ask", { question: "x" }, { "x-part": "answer" });
    expect(await short.text()).toContain("3 to 300 characters");
    for (const path of ["/", "/cash", "/wealth", "/markets", "/tax", "/settings", "/wealth/mix"]) expect(await (await get(path)).text(), path).toContain('action="/ask"');
  });
});

describe("a tag changed in its row", () => {
  it("answers the page's script with the new tag and who else it could take, and a plain form with its page", async () => {
    const id = await db.prepare("SELECT id FROM bank_txns WHERE category = 'groceries' AND transfer_group IS NULL ORDER BY txn_date DESC LIMIT 1").first<number>("id");
    const json = { accept: "application/json" };
    const saved = await (await post(`/cash/tag/${id}`, { categoryId: "shopping" }, json)).json<{ rows: { id: number; name: string }[]; others: number; was: string; payee: string }>();
    expect(saved).toMatchObject({ rows: [{ id, name: "Shopping" }], was: "groceries", payee: "Sample Grocer" });
    expect(saved.others).toBeGreaterThan(0);
    // Then the others, still found by the tag they had. One undo puts back both steps.
    const all = await (await post(`/cash/tag/${id}`, { categoryId: "shopping", all: "1", was: saved.was }, json)).json<{ rows: unknown[] }>();
    expect(all.rows.length).toBeGreaterThanOrEqual(saved.others);
    expect(await (await post("/cash/tag/undo", { id: String(id) }, json)).json()).toMatchObject({ undone: all.rows.length + 1 });
    expect(await db.prepare("SELECT category FROM bank_txns WHERE id = ?").bind(id).first<string>("category")).toBe("groceries");
    expect(await (await post(`/cash/tag/${id}`, { categoryId: "nope" }, json)).json()).toEqual({ error: expect.stringContaining("Choose a tag") });
  });
});

describe("the watch list", () => {
  it("keeps what can be looked up, once each, and takes it off", async () => {
    await post("/wealth/watching", { subject: "mf:122639", name: "X Flexi Cap" });
    await post("/wealth/watching", { subject: "mf:122639", name: "X Flexi Cap Fund" });
    await post("/wealth/watching", { subject: "javascript:alert(1)", name: "bad" });
    await post("/wealth/watching", { subject: "mf:1", name: " " });
    expect(await readWatching(db)).toEqual([{ subject: "mf:122639", name: "X Flexi Cap Fund" }]);
    expect(await (await get("/wealth/check")).text()).toContain("X Flexi Cap Fund");
    await post("/wealth/watching", { subject: "mf:122639", off: "1" });
    expect(await readWatching(db)).toEqual([]);
  });
});
