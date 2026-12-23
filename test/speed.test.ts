import { beforeAll, describe, expect, it } from "vitest";
import { seedSampleData, seedSampleNights, seedSampleViews } from "../scripts/sample-data";
import { app } from "../src/app";
import { gather } from "../src/db/gather";
import { istDate } from "../src/lib/dates";
import { createTestDb } from "./helpers/d1";

// What keeps pages quick: few trips to the database, small pages, and the look and script sent once.

/** A page may go to the database this often: once for who and when, once for its figures, once more where those decide what to read. */
const MOST_TRIPS = 3;
const MOST_KB: Record<string, number> = { "/": 125, "/cash": 64, "/wealth/3": 70 };
const MOST_KB_ELSEWHERE = 55;
const PAGES = [
  "/", "/cash", "/cash/bank", "/cash/coming", "/cash/months", "/cash/payees", "/cash/people", "/cash/payee/1", "/wealth", "/wealth/assets", "/wealth/insurance", "/wealth/sips", "/wealth/inside", "/wealth/funds", "/wealth/returns",
  "/wealth/mix", "/wealth/check", "/wealth/decisions", "/wealth/trades", "/wealth/3", "/markets", "/markets/mood", "/markets/value", "/markets/signals", "/markets/news", "/tax", "/tax/typed",
  "/tax/sheet/me", "/settings", "/settings/data", "/ask",
];

/** The test database, counting each call that would leave the Worker. */
function counting(db: D1Database) {
  const trips = { count: 0 };
  const inner = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    const counted = new Proxy(statement, {
      get(target, key) {
        if (key === "bind") return (...values: unknown[]) => wrap(target.bind(...values));
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (key === "all" || key === "first" || key === "run" || key === "raw") trips.count++;
          return value.apply(target, args);
        };
      },
    });
    inner.set(counted, statement);
    return counted;
  };
  const counted = new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => wrap(target.prepare(sql));
      if (key === "batch")
        return (list: D1PreparedStatement[]) => {
          trips.count++;
          return target.batch(list.map((s) => inner.get(s) ?? s));
        };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db: counted, trips };
}

describe("every page", () => {
  const { db, trips } = counting(createTestDb());
  const open = (path: string, headers: Record<string, string> = {}) =>
    app.request(`http://localhost${path}`, { headers: { host: "localhost", ...headers } }, { DB: db, ENVIRONMENT: "dev", AUTH_MODE: "local-stub" } as unknown as Env);

  beforeAll(async () => {
    const today = istDate(new Date());
    await seedSampleData(db, today);
    await seedSampleNights(db, today);
    await seedSampleViews(db, today);
  });

  it.each(PAGES)("%s goes to the database a few times at most and stays small", async (path) => {
    trips.count = 0;
    const res = await open(path);
    expect(res.status).toBe(200);
    const kb = (await res.text()).length / 1024;
    expect(trips.count).toBeLessThanOrEqual(MOST_TRIPS);
    expect(kb).toBeLessThanOrEqual(MOST_KB[path] ?? MOST_KB_ELSEWHERE);
  });

  it("names its look and script after their contents, to be kept for good", async () => {
    const page = await (await open("/")).text();
    const files = [...page.matchAll(/(?:href|src)="(\/s\/[^"]+)"/g)].map((m) => m[1] as string);
    expect(files.map((f) => f.split(".").pop()).sort()).toEqual(["css", "js"]);
    for (const file of files) {
      const res = await open(file);
      expect(res.headers.get("cache-control")).toContain("immutable");
      expect((await res.text()).length).toBeGreaterThan(5_000);
    }
    // A page kept open from before a change still gets a look, but today's isn't kept under the old name.
    const old = await open("/s/older.css");
    expect(old.status).toBe(200);
    expect(old.headers.get("cache-control")).toBe("no-store");
    expect((await open("/s/anything.txt")).status).toBe(404);
  });

  it("draws each chart once for a phone and at both widths elsewhere", async () => {
    const svgs = async (headers?: Record<string, string>) => (await (await open("/", headers)).text()).split('class="vb-w"').length - 1;
    expect(await svgs()).toBeGreaterThan(0);
    expect(await svgs({ "sec-ch-ua-mobile": "?1" })).toBe(0);
  });
});

describe("reads asked for together", () => {
  const start = async () => {
    const { db, trips } = counting(createTestDb());
    await db.batch([db.prepare("CREATE TABLE t (id INTEGER PRIMARY KEY, word TEXT)"), db.prepare("INSERT INTO t VALUES (1, 'one'), (2, 'two')")]);
    trips.count = 0;
    return { db: gather(db), trips };
  };

  it("travel as one, and each gets its own rows", async () => {
    const { db, trips } = await start();
    const later = async () => {
      await Promise.resolve();
      return db.prepare("SELECT word FROM t WHERE id = ?").bind(2).first<string>("word");
    };
    const [all, one, none, word, pair] = await Promise.all([
      db.prepare("SELECT id FROM t ORDER BY id").all(),
      db.prepare("SELECT id, word FROM t WHERE id = ?").bind(1).first(),
      db.prepare("SELECT id FROM t WHERE id = 9").first(),
      later(),
      db.batch([db.prepare("SELECT COUNT(*) AS n FROM t"), db.prepare("SELECT MAX(id) AS m FROM t")]),
    ]);
    expect(all.results).toEqual([{ id: 1 }, { id: 2 }]);
    expect(one).toEqual({ id: 1, word: "one" });
    expect(none).toBeNull();
    expect(word).toBe("two");
    expect(pair.map((r) => r.results)).toEqual([[{ n: 2 }], [{ m: 2 }]]);
    expect(trips.count).toBe(1);
  });

  it("fail alone: one bad read leaves the others their rows", async () => {
    const { db } = await start();
    const [good, bad] = await Promise.allSettled([db.prepare("SELECT id FROM t").all(), db.prepare("SELECT nothing FROM nowhere").all()]);
    expect(good.status).toBe("fulfilled");
    expect(bad.status).toBe("rejected");
  });

  it("never hold back or repeat a write", async () => {
    const { db, trips } = await start();
    await db.prepare("INSERT INTO t VALUES (3, 'three')").run();
    await db.batch([db.prepare("INSERT INTO t VALUES (4, 'four')"), db.prepare("SELECT COUNT(*) AS n FROM t")]);
    expect(trips.count).toBe(2);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM t").first("n")).toBe(4);
  });
});
