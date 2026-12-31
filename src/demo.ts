// The view only demo: a made up family's pages, worked out once by scripts/build-demo.ts and handed out as files.
// This Worker has no database, storage, model, secret or schedule, and none of the app's code: there is nothing here to
// write to or to run, whatever is sent to it.

export interface DemoEnv {
  /** The files scripts/build-demo.ts wrote. */
  ASSETS: { fetch(input: URL): Promise<Response> };
}

/** Whose money a visitor looks at, kept for one sitting as the app does. */
const PERSON_COOKIE = "person";
const SITTING_SECONDS = 2 * 3600;
/** The whole family. Not exported: a Worker may only export what handles requests. */
const EVERYONE = "all";

const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "private, max-age=300",
  // The person looked at is a cookie, so a copy made before it changed is not used.
  vary: "Cookie",
  "content-security-policy": "form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** The file one person's view of an address is kept in. The order of what is asked for makes no difference. */
export async function pageFile(person: string, path: string, query: URLSearchParams): Promise<string> {
  const asked = [...query].filter(([key]) => key !== "person").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([person, path, asked])));
  return `/pages/${[...new Uint8Array(digest).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}.html`;
}

const personIn = (cookies: string | null) => new RegExp(`(?:^|;\\s*)${PERSON_COOKIE}=([a-z0-9]{1,20})(?:;|$)`).exec(cookies ?? "")?.[1];

export async function handleDemo(request: Request, env: DemoEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("This demo is view only: nothing can be changed or sent.", { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const wanted = url.searchParams.get("person");
  const people = [...new Set([wanted, personIn(request.headers.get("cookie")), EVERYONE])].filter((p) => p !== null && p !== undefined);
  const whole = new URLSearchParams(url.searchParams);
  // A page's script takes the part it wants out of the whole page.
  whole.delete("part");
  for (const query of url.searchParams.has("part") ? [url.searchParams, whole] : [whole])
    for (const person of people) {
      const file = await env.ASSETS.fetch(new URL(await pageFile(person, url.pathname, query), url));
      if (!file.ok) continue;
      const headers = new Headers(HEADERS);
      if (person === wanted) headers.set("set-cookie", `${PERSON_COOKIE}=${person}; Path=/; Max-Age=${SITTING_SECONDS}; HttpOnly; Secure; SameSite=Lax`);
      return new Response(request.method === "HEAD" ? null : file.body, { headers });
    }
  const missing = await env.ASSETS.fetch(new URL("/pages/missing.html", url));
  return new Response(request.method === "HEAD" ? null : missing.body, { status: 404, headers: HEADERS });
}

export default { fetch: handleDemo };
