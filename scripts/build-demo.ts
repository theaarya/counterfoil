// Works out every page of the view only demo (src/demo.ts) from the made up family and writes them to .demo/, once:
// a visitor costs no database reads and no working out. It runs the app itself against a database in memory, follows
// its links as a reader would, and takes out what only makes sense with a server behind it.
//
//   npm run demo     (or, as part of it, npx wrangler dev --env demo)

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app } from "../src/app";
import { CSS_PATH, SCRIPT_PATH } from "../src/dashboard/files";
import { EVERYONE } from "../src/dashboard/frame";
import { pageFile } from "../src/demo";
import { istDate } from "../src/lib/dates";
import { createTestDb } from "../test/helpers/d1";
import { SAMPLE_YEAR_DAYS, seedSampleData, seedSampleNights, seedSampleViews, seedSampleYear } from "./sample-data";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, ".demo");
/** Far more than there are: past it, some link is making new addresses without end. */
const MOST_PAGES = 5_000;

/** What needs typing, a sign-in, a model or a file, and so isn't in the demo. */
const CLOSED = /^\/(settings|ask|ai|cards|data|connections|mcp|authorize|oauth|quick-add|tax\/typed|wealth\/check|cash\/tag|cash\/payments\.csv)(\/|$)/;

const attr = (text: string) => text.replaceAll("&amp;", "&").replaceAll("&#39;", "'").replaceAll("&quot;", '"');
const isClosed = (href: string) => CLOSED.test(new URL(attr(href), "http://localhost").pathname) || href.endsWith("#add");
/** Words changed for the demo. */
const WORDS: [RegExp, string][] = [
  // Invented news and prices belong to invented companies, where anyone can read them; its links lead nowhere.
  [/Microsoft(?: Corporation)?/g, "Sample Software"],
  [/\bMSFT\b/g, "SAMPLE"],
  [/Apple Inc\./g, "Sample Devices"],
  [/UTI Nifty 50 Index Fund/gi, "Sample Nifty 50 Index Fund"],
  [/Each is a real fund(?:'|&#39;)s price \([^)]*\), in rupees/g, "Each stands in for a fund that follows it, with invented prices, in rupees"],
  [/SEBI tightens/g, "Regulator tightens"],
  [/ href="https:\/\/example\.test[^"]*"(?: target="_blank")?(?: rel="[^"]*")?/g, ""],
  [/<p class="note">Tap an entry typed here[^<]*<\/p>/g, ""],
  [/, 8 in the morning/g, ""],
  [/Fills after the nightly run \(8 am\)\./g, "Not filled in this demo."],
  [/(?:Rates come|The line is drawn|Worked out) (?:with|after|in) the next nightly run \(8 am\)\./g, "Not worked out in this demo."],
];

/** A page without its forms, and without links to what isn't here. */
export function viewOnly(html: string): string {
  return WORDS.reduce(
    (page, [said, instead]) => page.replace(said, instead),
    html
      // What opens only to be typed in goes; a row that opened into its own form stays as a plain row.
      .replace(/<details class="(?:add|panel mixset)">(?:(?!<\/details>)[\s\S])*<\/details>/g, "")
      .replace(/<details class="ownrow"><summary class="row">((?:(?!<\/summary>)[\s\S])*)<\/summary>(?:(?!<\/details>)[\s\S])*<\/details>/g, '<div class="row">$1</div>')
      .replace(/<form\b[\s\S]*?<\/form>/g, "")
      .replace(/<section\b[^>]*\bid="add"[^>]*>[\s\S]*?<\/section>/g, "")
      // A tag stays, but no longer opens the list to pick another from.
      .replace(/<a class="(pill[^"]*)" href="\/cash\/tag\/[^"]*"[^>]*?( style="[^"]*")[^>]*>([\s\S]*?)<\/a>/g, '<span class="$1"$2>$3</span>')
      .replace(/<li>\s*<a\b[^>]*\bhref="([^"]*)"[^>]*>(?:(?!<\/a>)[\s\S])*<\/a>\s*<\/li>/g, (all, href: string) => (href.startsWith("/") && isClosed(href) ? "" : all))
      .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>((?:(?!<\/a>)[\s\S])*)<\/a>/g, (all, href: string) => (href.startsWith("/") && isClosed(href) ? "" : all)),
  );
}

/** Every page by its file, for as many links as there are from Home. */
export async function demoPages(today = istDate(new Date()), days = SAMPLE_YEAR_DAYS): Promise<Map<string, string>> {
  const db = createTestDb();
  await seedSampleData(db, today, days);
  await seedSampleViews(db, today);
  await seedSampleYear(db, today);
  await seedSampleNights(db, today);
  const env = { DB: db, ENVIRONMENT: "demo", AUTH_MODE: "local-stub" } as unknown as Env;
  const open = (path: string) => app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, env);

  const files = new Map<string, string>();
  const seen = new Set<string>();
  const waiting: { person: string; url: URL }[] = [];
  const add = (href: string, from: { person: string; url: URL }) => {
    const url = new URL(attr(href), from.url);
    if (url.origin !== from.url.origin || CLOSED.test(url.pathname) || /\.\w+$/.test(url.pathname)) return;
    const person = url.searchParams.get("person") ?? from.person;
    url.searchParams.delete("person");
    url.hash = "";
    url.searchParams.sort();
    const key = `${person} ${url.pathname}${url.search}`;
    if (seen.has(key)) return;
    seen.add(key);
    waiting.push({ person, url });
  };
  add("/", { person: EVERYONE, url: new URL("http://localhost/") });
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const { person, url } = next;
    const asked = new URL(url);
    asked.searchParams.set("person", person);
    let res = await open(asked.pathname + asked.search);
    // An old address leads on to today's; the demo keeps what is there under both.
    const to = res.headers.get("location");
    if (to && res.status >= 300 && res.status < 400) {
      const on = new URL(to, asked);
      if (CLOSED.test(on.pathname)) continue;
      on.searchParams.set("person", person);
      res = await open(on.pathname + on.search);
    }
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`${url.pathname}${url.search} answered ${res.status}`);
    const html = viewOnly(await res.text());
    files.set(await pageFile(person, url.pathname, url.searchParams), html);
    if (files.size > MOST_PAGES) throw new Error(`more than ${MOST_PAGES} pages: the last was ${url.pathname}${url.search}`);
    for (const [, href] of html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)) add(href as string, next);
    for (const [, href] of html.matchAll(/\bdata-load="([^"]*)"/g)) add(href as string, next);
    // The slider over a month's days makes its links in the browser: one for each day with payments.
    const month = /"days":(\[\[[\s\S]*?\]\])\}/.exec(html);
    const link = /href="(\/cash\?month=[\d-]+)&amp;day=\d+"/.exec(html);
    if (month && link)
      for (const [i, day] of (JSON.parse(month[1] as string) as number[][]).entries()) if ((day[1] ?? 0) > 0) add(`${link[1]}&day=${i + 1}`, next);
  }
  files.set("/pages/missing.html", viewOnly(await (await open("/nowhere")).text()));
  for (const path of [CSS_PATH, SCRIPT_PATH]) files.set(path, await (await open(path)).text());
  return files;
}

async function main() {
  const files = await demoPages();
  rmSync(OUT, { recursive: true, force: true });
  for (const dir of ["pages", "s"]) mkdirSync(join(OUT, dir), { recursive: true });
  for (const kept of ["fonts", "icons", "manifest.webmanifest"]) cpSync(join(ROOT, "public", kept), join(OUT, kept), { recursive: true });
  writeFileSync(join(OUT, "_headers"), `${readFileSync(join(ROOT, "public/_headers"), "utf8").trimEnd()}\n/s/*\n  Cache-Control: public, max-age=31536000, immutable\n`);
  let bytes = 0;
  for (const [file, text] of files) {
    writeFileSync(join(OUT, file), text);
    bytes += text.length;
  }
  console.log(`Demo: ${files.size} files, ${(bytes / 1e6).toFixed(0)} MB, in .demo/`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
