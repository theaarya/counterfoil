// Works out every page of the view only demo from the made up family and writes them to .demo/ as plain files, each with
// an address of its own, behind a front page that says what the app does (front-page.ts). No Worker runs behind them, so there is nothing to write to, nothing to run, and a visitor costs
// no database reads. It runs the app itself against a database in memory, follows its links as a reader would, and takes
// out what only makes sense with a server behind it.
//
//   npm run demo     (or, as part of it, npx wrangler dev --env demo)

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";
import { app } from "../src/app";
import { CSS_PATH, SCRIPT_PATH } from "../src/dashboard/files";
import { EVERYONE } from "../src/dashboard/frame";
import { addDays, istDate } from "../src/lib/dates";
import { createTestDb } from "../test/helpers/d1";
import { DEMO_HOME, frontPage, MAKER_SITE, PICTURES } from "./front-page";
import { SAMPLE_YEAR_DAYS, seedSampleData, seedSampleNights, seedSampleViews, seedSampleYear } from "./sample-data";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, ".demo");
/** Far more than there are: past it, some link is making new addresses without end. */
const MOST_PAGES = 5_000;

/** For every file: a page can't send a form anywhere or be put inside another site. */
const HEADERS = `/*
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
/s/*
  Cache-Control: public, max-age=31536000, immutable
`;
/** After a part is swapped, the app keeps "whose money" on it by ?person=; here each person has addresses of their own. */
const WHO_AFTER_SWAP = /document\.querySelectorAll\("\.who a"\)\.forEach\(w=>\{.*?\}\);/;

/** The front page is listed in the sitemap of its maker's own site. */
const ROBOTS = `Sitemap: ${MAKER_SITE}/sitemap.xml\n`;

/** What needs typing, a sign-in, a model or a file, and so isn't in the demo. */
const CLOSED = /^\/(settings|ask|ai|cards|data|connections|mcp|authorize|oauth|quick-add|tax\/typed|wealth\/check|cash\/tag|cash\/payments\.csv)(\/|$)/;

const attr = (text: string) => text.replaceAll("&amp;", "&").replaceAll("&#39;", "'").replaceAll("&quot;", '"');
const isClosed = (href: string) => CLOSED.test(new URL(attr(href), "http://localhost").pathname) || href.endsWith("#add");
/** Words changed for the demo. */
const WORDS: [RegExp, string][] = [
  // Invented prices belong to invented companies, where anyone can read them; links in the invented news lead nowhere.
  [/Apple Inc\./g, "Sample Devices"],
  [/Each is a real fund(?:'|&#39;)s price \([^)]*\), in rupees/g, "Each stands in for a fund that follows it, with invented prices, in rupees"],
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

/** A page's own address: whose money it is, the page, then what was asked of it. The day comes last, as the slider adds it. */
export function addressOf(person: string, path: string, query: URLSearchParams): string {
  const asked = [...query].filter(([key]) => key !== "person").sort(([a], [b]) => Number(a === "day") - Number(b === "day") || (a < b ? -1 : 1));
  const words = asked.map(([key, value]) => `${key}-${encodeURIComponent(value).replace(/%20/g, "-").replace(/[^A-Za-z0-9-]/g, "_")}`.toLowerCase());
  // The main address is the front page's, so the family's Home has one of its own.
  const page = `${person === EVERYONE ? "" : `/${person}`}${path === "/" ? "" : path}` || DEMO_HOME;
  return words.length > 0 ? `${page}/q-${words.join("-")}` : page;
}

/** The last day of the last month that is over, or today if it ends one: a month just begun has nothing in it to show. */
export const lastMonthEnd = (today: string) => addDays(`${addDays(today, 1).slice(0, 7)}-01`, -1);

/** Every file of the demo by its name, for as many links as there are from Home. */
export async function demoFiles(today = lastMonthEnd(istDate(new Date())), days = SAMPLE_YEAR_DAYS): Promise<Map<string, string>> {
  // The app asks the clock what day it is, so that stands at noon in India on the demo's day until its pages are made.
  mock.timers.enable({ apis: ["Date"], now: new Date(`${today}T12:00:00+05:30`) });
  try {
    return await filesOn(today, days);
  } finally {
    mock.timers.reset();
  }
}

async function filesOn(today: string, days: number): Promise<Map<string, string>> {
  const db = createTestDb();
  await seedSampleData(db, today, days);
  await seedSampleViews(db, today);
  await seedSampleYear(db, today);
  await seedSampleNights(db, today);
  const env = { DB: db, ENVIRONMENT: "demo", AUTH_MODE: "local-stub" } as unknown as Env;
  const open = (path: string) => app.request(`http://localhost${path}`, { headers: { host: "localhost" } }, env);

  interface Place { person: string; url: URL; address: string }
  const placeOf = (href: string, from: Pick<Place, "person" | "url">): Place | null => {
    const url = new URL(attr(href), from.url);
    if (url.origin !== from.url.origin || CLOSED.test(url.pathname) || /\.\w+$/.test(url.pathname) || url.pathname.startsWith("/s/")) return null;
    const person = url.searchParams.get("person") ?? from.person;
    url.searchParams.delete("person");
    url.searchParams.sort();
    return { person, url, address: addressOf(person, url.pathname, url.searchParams) };
  };
  const pages = new Map<string, { html: string; place: Place }>();
  const seen = new Map<string, string>();
  const waiting: Place[] = [];
  const add = (href: string, from: Pick<Place, "person" | "url">) => {
    const place = placeOf(href, from);
    if (!place) return;
    const wanted = `${place.person} ${place.url.pathname}${place.url.search}`;
    const known = seen.get(place.address);
    if (known !== undefined && known !== wanted) throw new Error(`${place.address} would be two pages: ${known} and ${wanted}`);
    if (known !== undefined) return;
    seen.set(place.address, wanted);
    waiting.push(place);
  };
  add("/", { person: EVERYONE, url: new URL("http://localhost/") });
  for (let place = waiting.shift(); place; place = waiting.shift()) {
    const asked = new URL(place.url);
    asked.searchParams.set("person", place.person);
    let res = await open(asked.pathname + asked.search);
    // An old address leads on to today's; the demo keeps what is there under both.
    const to = res.headers.get("location");
    if (to && res.status >= 300 && res.status < 400) {
      const on = new URL(to, asked);
      if (CLOSED.test(on.pathname)) continue;
      on.searchParams.set("person", place.person);
      res = await open(on.pathname + on.search);
    }
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`${asked.pathname}${asked.search} answered ${res.status}`);
    const html = viewOnly(await res.text());
    pages.set(place.address, { html, place });
    if (pages.size > MOST_PAGES) throw new Error(`more than ${MOST_PAGES} pages: the last was ${place.address}`);
    for (const [, href] of html.matchAll(/(?:<a\b[^>]*\bhref|\bdata-load)="([^"]*)"/g)) add(href as string, place);
    // The slider over a month's days makes its links in the browser: one for each day with payments.
    const month = /"days":(\[\[[\s\S]*?\]\])\}/.exec(html);
    const link = /data-days="([^"]*)"/.exec(html);
    if (month && link)
      for (const [i, day] of (JSON.parse(month[1] as string) as number[][]).entries()) if ((day[1] ?? 0) > 0) add(`${link[1]}${i + 1}`, place);
  }

  /** The same page with every link leading to a file, and none to what the app doesn't have. */
  const linked = (html: string, from: Pick<Place, "person" | "url">) =>
    html
      .replace(/(<a\b[^>]*?) href="([^"]*)"/g, (all, before: string, href: string) => {
        if (/^(#|https?:)/.test(href)) return all;
        const place = placeOf(href, from);
        return place && pages.has(place.address) ? `${before} href="${place.address}${place.url.hash}"` : before;
      })
      .replace(/ data-load="([^"]*)"/g, (_, href: string) => ` data-load="${placeOf(href, from)?.address}"`)
      .replace(/ data-days="([^"]*)"/g, (_, href: string) => ` data-days="${placeOf(href, from)?.address}"`);
  const files = new Map<string, string>();
  for (const [address, { html, place }] of pages) files.set(`${address}.html`, linked(html, place));
  files.set("/index.html", frontPage());
  files.set("/robots.txt", ROBOTS);
  const home = { person: EVERYONE, url: new URL("http://localhost/") };
  files.set("/404.html", linked(viewOnly(await (await open("/nowhere")).text()), home));
  files.set(CSS_PATH, await (await open(CSS_PATH)).text());
  const script = await (await open(SCRIPT_PATH)).text();
  if (!WHO_AFTER_SWAP.test(script)) throw new Error("the page script changed: look at WHO_AFTER_SWAP again");
  files.set(SCRIPT_PATH, script.replace(WHO_AFTER_SWAP, ""));
  files.set("/_headers", `${readFileSync(join(ROOT, "public/_headers"), "utf8").trimEnd()}\n${HEADERS}`);
  return files;
}

async function main() {
  const files = await demoFiles();
  // Emptied, not removed: wrangler watches the folder itself.
  mkdirSync(OUT, { recursive: true });
  for (const old of readdirSync(OUT)) rmSync(join(OUT, old), { recursive: true });
  for (const kept of ["fonts", "icons", "manifest.webmanifest"]) cpSync(join(ROOT, "public", kept), join(OUT, kept), { recursive: true });
  cpSync(join(ROOT, "docs/screenshots/front"), join(OUT, PICTURES), { recursive: true });
  let bytes = 0;
  for (const [file, text] of files) {
    mkdirSync(dirname(join(OUT, file)), { recursive: true });
    writeFileSync(join(OUT, file), text);
    bytes += text.length;
  }
  console.log(`Demo: ${files.size} files, ${(bytes / 1e6).toFixed(0)} MB, in .demo/`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
