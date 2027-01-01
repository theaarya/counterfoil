import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { demoFiles, lastMonthEnd } from "../scripts/build-demo";
import { DEMO_HOME, MAKER_SITE, PICTURES } from "../scripts/front-page";
import { app } from "../src/app";

// The demo is for anyone to open, so what it can't do matters more than what it shows.

const ROOT = join(import.meta.dirname, "..");
let files: Map<string, string>;
const pages = () => [...files].filter(([name]) => name.endsWith(".html"));

beforeAll(async () => {
  // Working the pages out asks nobody outside for anything.
  vi.stubGlobal("fetch", () => {
    throw new Error("the demo went outside");
  });
  files = await demoFiles("2026-12-20", 120);
  vi.unstubAllGlobals();
}, 60_000);

describe("the view only demo", () => {
  it("is files alone: no code, database, storage, model, sign-in, schedule or address", () => {
    const config = JSON.parse(readFileSync(join(ROOT, "wrangler.jsonc"), "utf8").replace(/^\s*\/\/.*$/gm, ""));
    const { demo } = config.env;
    expect(Object.keys(demo).sort()).toEqual(["assets", "build", "name", "preview_urls", "workers_dev"]);
    expect([demo.workers_dev, demo.preview_urls, demo.assets.binding]).toEqual([false, false, undefined]);
    // An environment without its own takes these from the top.
    for (const key of ["main", "routes", "route", "triggers", "assets.binding"]) expect(config[key], key).toBeUndefined();
  });

  it("offers nothing to type, send or sign in to, and says on each page that it is invented", () => {
    expect(pages().length).toBeGreaterThan(100);
    for (const [name, html] of pages()) {
      expect(html, name).not.toMatch(/<form|<textarea|<select|type="(?:submit|file|password|text|number|date|search|checkbox)"|data-tag=|data-ask=/);
      expect(html, name).not.toMatch(/Microsoft|MSFT|Apple Inc|\bUTI\b|example\.test|localhost/i);
      if (html.includes("<body")) expect(html, name).toContain(name === "/index.html" ? "The family and every figure in these screens are invented" : "The family, every figure and every headline here are invented");
    }
  });

  it("stands at the end of a whole month, whatever day it is made on", () => {
    expect(["2027-01-01", "2027-01-30", "2027-01-31", "2028-03-01"].map(lastMonthEnd)).toEqual(["2026-12-31", "2026-12-31", "2027-01-31", "2028-02-29"]);
    expect(files.get(`${DEMO_HOME}.html`)).toContain("Sun 20 Dec 2026");
    expect(files.get("/cash.html")).not.toContain("Nothing spent in");
  });

  it("leads only to files it has, each person's pages to their own", () => {
    const broken = new Set<string>();
    for (const [name, html] of pages())
      for (const [, href] of html.matchAll(/(?:<a\b[^>]* href|data-load)="(\/[^"#]*)/g)) if (!files.has(href === "/" ? "/index.html" : `${href}.html`)) broken.add(`${name} ${href}`);
    expect([...broken].slice(0, 5)).toEqual([]);
    expect(files.get("/me.html")).toContain('href="/me/cash"');
    expect(files.get("/me.html")).not.toBe(files.get(`${DEMO_HOME}.html`));
    expect(files.get("/cash/q-list-in-month-2026-12.html")).toContain('id="spending"');
    expect(files.get("/wealth/1/q-part-row.html")).toContain("data-part");
    // The slider's links: this month's days, by the address it adds the day to.
    const days = /data-days="([^"]*)"/.exec(files.get("/cash.html") ?? "")?.[1];
    expect([...files.keys()].filter((f) => f.startsWith(`${days}`)).length).toBeGreaterThan(3);
  });
});

describe("the front page", () => {
  it("opens the demo, and has every picture it shows", () => {
    const html = files.get("/index.html") ?? "";
    expect(html).toContain(`href="${DEMO_HOME}">Click through the demo`);
    const pictures = [...html.matchAll(/(?:src|srcset|content)="(?:https:\/\/[^/"]+)?(\/[^"]+\.(?:webp|jpg))"/g)].map(([, at]) => at as string);
    expect(pictures.length).toBe(17);
    for (const at of pictures) expect([at, existsSync(join(ROOT, "docs/screenshots/front", at.slice(PICTURES.length)))]).toEqual([at, true]);
  });

  it("says who made it, to readers and to search engines, and the demo's pages don't", () => {
    const html = files.get("/index.html") ?? "";
    expect(html).toContain(`<a href="${MAKER_SITE}/?utm_source=counterfoil&amp;utm_medium=product">Made by Aarya Shah</a>`);
    expect(html).toContain(`<link rel="author" href="${MAKER_SITE}/">`);
    const about = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)?.[1] ?? "");
    expect(Object.keys(about)).toEqual(["@context", "@type", "name", "description", "url", "author"]);
    expect(about.author["@id"]).toBe(`${MAKER_SITE}/#person`);
    for (const [name, page] of pages()) if (name !== "/index.html") expect(page, name).not.toContain(MAKER_SITE);
  });

  it("is not where the demo's own Home links lead", () => {
    for (const [name, html] of pages()) expect(html, name).not.toMatch(/<a\b[^>]* href="\/(?:[?#][^"]*)?"/);
    expect(files.get("/cash.html")).toContain(`<a class="brand" href="${DEMO_HOME}">`);
  });
});

describe("the demo as Cloudflare's own server hands it out", () => {
  let server: ChildProcess;
  let origin = "";
  beforeAll(async () => {
    const port = await new Promise<number>((done) => {
      const free = createServer().listen(0, "127.0.0.1", () => {
        const { port } = free.address() as { port: number };
        free.close(() => done(port));
      });
    });
    origin = `http://127.0.0.1:${port}`;
    mkdirSync(join(ROOT, ".demo"), { recursive: true });
    server = spawn(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "dev", "--env", "demo", "--local", "--ip", "127.0.0.1", "--port", String(port), "--inspector-port", "0"], { cwd: ROOT, stdio: "ignore" });
    for (let i = 0; i < 150; i++) {
      if (await fetch(origin).then((r) => r.ok, () => false)) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error("the demo didn't start");
  }, 40_000);
  afterAll(() => {
    server?.kill();
  });

  it("refuses every write the app knows, and changes nothing", async () => {
    const before = await (await fetch(`${origin}/cash`)).text();
    const writes = app.routes.filter((r) => !["GET", "ALL"].includes(r.method)).map((r) => r.path.replace(/:\w+(\{[^}]*\})?/g, "1"));
    expect(writes).toEqual(expect.arrayContaining(["/cards", "/ask", "/settings/connect/file", "/settings/connect/run", "/connections/1/connect", "/cash/tag/1"]));
    for (const path of new Set([...writes, "/", "/cash", "/me/cash", "/mcp", "/oauth/token"]))
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const res = await fetch(origin + path, { method, headers: { origin }, body: "id=1&question=hello" });
        expect([method, path, [404, 405].includes(res.status)]).toEqual([method, path, true]);
      }
    expect((await fetch(`${origin}/cash`, { method: "POST" })).status).toBe(405);
    expect(await (await fetch(`${origin}/cash`)).text()).toBe(before);
  });

  it("opens the pages with their headers, and has none of the closed ones", async () => {
    for (const path of ["/", DEMO_HOME, "/me", "/cash", "/wealth/assets", "/markets", "/tax"]) {
      const res = await fetch(origin + path);
      expect([path, res.status, res.headers.get("x-content-type-options")]).toEqual([path, 200, "nosniff"]);
      expect(res.headers.get("content-security-policy")).toContain("form-action 'none'; frame-ancestors 'none'");
    }
    expect(await (await fetch(`${origin}/robots.txt`)).text()).toBe(`Sitemap: ${MAKER_SITE}/sitemap.xml\n`);
    for (const path of ["/settings", "/settings/connect", "/ask", "/mcp", "/cash/payments.csv", "/nowhere"]) expect([path, (await fetch(origin + path)).status]).toEqual([path, 404]);
  });
});
