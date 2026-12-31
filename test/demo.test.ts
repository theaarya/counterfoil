import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { demoPages } from "../scripts/build-demo";
import { app } from "../src/app";
import { handleDemo, type DemoEnv } from "../src/demo";

// The demo is for anyone to open, so what it can't do matters more than what it shows.

const TODAY = "2026-12-20";
let files: Map<string, string>;
let asked = 0;
const env: DemoEnv = {
  ASSETS: {
    async fetch(input) {
      asked++;
      const text = files.get(input.pathname);
      return new Response(text ?? null, { status: text === undefined ? 404 : 200 });
    },
  },
};
const send = (path: string, init?: RequestInit) => handleDemo(new Request(`https://demo.example${path}`, init), env);

beforeAll(async () => {
  // Working the pages out asks nobody outside for anything.
  vi.stubGlobal("fetch", () => {
    throw new Error("the demo went outside");
  });
  files = await demoPages(TODAY, 120);
  vi.unstubAllGlobals();
}, 60_000);

describe("the view only demo", () => {
  it("refuses every write the app knows, before looking at what was sent", async () => {
    const writes = app.routes.filter((r) => !["GET", "ALL"].includes(r.method)).map((r) => [r.method, r.path.replace(/:\w+(\{[^}]*\})?/g, "1")] as const);
    expect(writes.length).toBeGreaterThan(20);
    expect(writes.map(([, path]) => path)).toEqual(expect.arrayContaining(["/cards", "/ask", "/settings/connect/file", "/settings/connect/run", "/connections/1/connect", "/cash/tag/1"]));
    asked = 0;
    for (const [method, path] of [...writes, ["POST", "/mcp"], ["POST", "/"], ["POST", "/oauth/token"]] as const)
      for (const way of new Set([method, "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])) {
        const res = await send(path, { method: way, headers: { origin: "https://demo.example" }, body: way === "OPTIONS" ? undefined : "id=1&question=hello" });
        expect([way, path, res.status, res.headers.get("allow")]).toEqual([way, path, 405, "GET, HEAD"]);
      }
    expect(asked).toBe(0);
  });

  it("has nothing to write to: no database, storage, model, sign-in, schedule or address", () => {
    const text = readFileSync(join(import.meta.dirname, "../wrangler.jsonc"), "utf8");
    const { demo } = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")).env;
    expect(Object.keys(demo).sort()).toEqual(["assets", "build", "main", "name", "preview_urls", "workers_dev"]);
    expect([demo.main, demo.workers_dev, demo.preview_urls]).toEqual(["src/demo.ts", false, false]);
    // Nor any of the app's code.
    expect(readFileSync(join(import.meta.dirname, "../src/demo.ts"), "utf8")).not.toMatch(/^import|\bimport\(/m);
  });

  it("offers nothing to type, send or sign in to, and says on each page that it is invented", () => {
    const pages = [...files].filter(([name]) => name.startsWith("/pages/"));
    expect(pages.length).toBeGreaterThan(100);
    for (const [name, html] of pages) {
      expect(html, name).not.toMatch(/<form|<textarea|<select|type="(?:submit|file|password|text|number|date|search|checkbox)"|data-tag=|data-ask=/);
      expect(html, name).not.toMatch(/href="\/(?:settings|ask|connections|tax\/typed|wealth\/check|cash\/tag)\b/);
      expect(html, name).not.toMatch(/Microsoft|MSFT|Apple Inc|\bUTI\b|example\.test/i);
      if (html.includes("<body")) expect(html, name).toContain("The family, every figure and every headline here are invented");
    }
  });

  it("opens the pages, whoever's money is looked at, and keeps the choice", async () => {
    for (const path of ["/", "/cash", "/wealth", "/wealth/assets", "/markets", "/tax"]) expect([path, (await send(path)).status]).toEqual([path, 200]);
    const family = await (await send("/")).text();
    const mine = await send("/?person=me");
    expect(mine.headers.get("set-cookie")).toMatch(/^person=me; .*HttpOnly; Secure/);
    const text = await mine.text();
    expect(text).not.toBe(family);
    expect(await (await send("/", { headers: { cookie: "person=me" } })).text()).toBe(text);
    // Someone who isn't there, and a part of a page, which the page's script takes out of the whole.
    expect(await (await send("/?person=nobody")).text()).toBe(family);
    expect(await (await send("/cash?list=in&month=2026-12&part=spending")).text()).toContain('id="spending"');
    expect(await (await send("/wealth/1?part=row")).text()).toContain("data-part");
    for (const path of ["/settings", "/settings/connect", "/ask", "/mcp", "/cash/payments.csv", "/nowhere"]) expect([path, (await send(path)).status]).toEqual([path, 404]);
  });

  it("follows every link it shows", async () => {
    const broken = new Set<string>();
    for (const [name, html] of files) {
      if (!name.startsWith("/pages/")) continue;
      for (const [, href] of html.matchAll(/(?:href|data-load)="(\/[^"#]*)/g)) if (!/^\/(fonts|icons|manifest|s\/)/.test(href as string) && (await send((href as string).replaceAll("&amp;", "&"))).status !== 200) broken.add(href as string);
    }
    expect([...broken]).toEqual([]);
  });
});
