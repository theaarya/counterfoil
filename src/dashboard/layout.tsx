import { raw } from "hono/html";
import type { Child, FC } from "hono/jsx";
import { Ico } from "./charts";
import { CSS_PATH, SCRIPT_PATH } from "./files";
import { HIDE_EARLY } from "./scripts";
import { GROUND } from "./styles";

// Icons (24px grid, 1.6 stroke), drawn for this app.
const ICONS: Record<string, string> = {
  home: '<path d="M4 10.4 12 4l8 6.4V19a1 1 0 0 1-1 1h-4.4v-5.6H9.4V20H5a1 1 0 0 1-1-1z"/>',
  invest: '<path d="M4 19.5h16"/><path d="m5 15.5 4.5-4.5 3.5 3 6-6.5"/><path d="M15 7.5h4v4"/>',
  spend: '<path d="M6 3.5h12v17l-2.4-1.5-2.4 1.5-2.4-1.5-2.4 1.5L6 20.5z"/><path d="M9 8.5h6M9 12h6M9 15.5h3.5"/>',
  health: '<path d="M3.5 12h4l2-5 4 10 2-5h5"/>',
  markets: '<path d="M7 3.5v17M17 3.5v17"/><rect x="5" y="7.5" width="4" height="8" rx="1"/><rect x="15" y="5.5" width="4" height="7" rx="1"/>',
  tax: '<rect x="5" y="3.5" width="14" height="17" rx="2"/><path d="m9 15 6-6"/><circle cx="9.5" cy="9.5" r="1"/><circle cx="14.5" cy="14.5" r="1"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  chev: '<path d="m9.5 6 6 6-6 6"/>',
  down: '<path d="m6 9.5 6 6 6-6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<circle cx="12" cy="12" r="8.5"/><path d="m9.3 9.3 5.4 5.4M14.7 9.3l-5.4 5.4"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  warn: '<path d="M10.7 4.8a1.5 1.5 0 0 1 2.6 0l7.2 12.7a1.5 1.5 0 0 1-1.3 2.2H4.8a1.5 1.5 0 0 1-1.3-2.2z"/><path d="M12 9.5v4"/><path d="M12 16.6v.1"/>',
  ok: '<circle cx="12" cy="12" r="8.5"/><path d="m8.4 12.2 2.4 2.4 4.8-5"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 8v.1"/>',
  mark: '<path d="M8.5 5.5H5A1.5 1.5 0 0 0 3.5 7v10A1.5 1.5 0 0 0 5 18.5h3.5z" fill="currentColor"/><path d="M12 5.5h7A1.5 1.5 0 0 1 20.5 7v10a1.5 1.5 0 0 1-1.5 1.5h-7M12.5 12H17" style="stroke:var(--text)"/>',
  ask: '<path d="M5 5h14a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5h-6.5L8 20v-3.5H5A1.5 1.5 0 0 1 3.5 15V6.5A1.5 1.5 0 0 1 5 5z"/><path d="M10 9.2a2 2 0 1 1 2.6 1.9c-.4.15-.6.4-.6.9"/><path d="M12 13.7v.1"/>',
  basket: '<path d="M4 9h16l-2 10H6zM8 9l3-5M16 9l-3-5"/>',
  cup: '<path d="M5 8h11v6a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h2a2 2 0 0 1 0 5h-2"/>',
  car: '<path d="M4 15l2-6h12l2 6v3H4zM7 18v1.5M17 18v1.5M7.5 15h.01M16.5 15h.01"/>',
  bag: '<path d="M5 8h14l-1 12H6zM9 8a3 3 0 0 1 6 0"/>',
  bolt: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
  plane: '<path d="M3 12l18-8-6 17-3-7z"/>',
  shield: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/>',
  repeat: '<path d="M4 10a7 7 0 0 1 12-4l3 3M19 5v4h-4M20 14a7 7 0 0 1-12 4l-3-3M5 19v-4h4"/>',
  play: '<path d="M7 5l11 7-11 7z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  gift: '<path d="M4 10h16v4H4zM6 14v6h12v-6M12 10v10M12 10c-5 0-5-5-2-5 2 0 2 5 2 5s0-5 2-5c3 0 3 5-2 5"/>',
  dots: '<path d="M6 12h.01M12 12h.01M18 12h.01" style="stroke-width:2.6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  tag: '<path d="M4 4h8l8 8-8 8-8-8zM8 8h.01"/>',
  user: '<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20a7 7 0 0 1 14 0"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  bank: '<path d="M4 9l8-5 8 5zM6 9v8M10 9v8M14 9v8M18 9v8M4 20h16"/>',
  coins: '<path d="M12 5c4 0 7 1 7 2.5S16 10 12 10 5 9 5 7.5 8 5 12 5zM5 7.5v9C5 18 8 19 12 19s7-1 7-2.5v-9M5 12c0 1.5 3 2.5 7 2.5s7-1 7-2.5"/>',
  spread: '<path d="M12 4v8l6 5M12 12l-7 4M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  "eye-off": '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><path d="M4 4l16 16"/>',
  logout: '<path d="M14 4.5h4a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5h-4"/><path d="M10 16l-4-4 4-4M6 12h9"/>',
};
const SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${Object.entries(ICONS)
  .map(([id, body]) => `<symbol id="i-${id}" viewBox="0 0 24 24">${body}</symbol>`)
  .join("")}</svg>`;

/** How this device shows the app: what Settings chose, or null to follow the device. */
export type Look = "light" | "dark" | null;

/** What every page's frame needs, read once per request (routes.tsx). */
export interface Shell {
  look: Look;
  /** Whose money the page shows: Me, Family and anyone being looked at through a link. */
  who: { label: string; href: string; on: boolean }[];
  /** Something under Settings needs a look. */
  trouble: boolean;
  /** Things on Home waiting for an answer, as this device last saw them. */
  needs: number;
  /** When the figures were last worked out ("19 Dec"), for the rail's foot. */
  updated: string | null;
}

interface NavItem {
  href: string;
  label: string;
  title: string;
  icon: string;
}

// Five places; Settings is behind the picture.
export const NAV: NavItem[] = [
  { href: "/", label: "Home", title: "Home", icon: "home" },
  { href: "/cash", label: "Spending", title: "Spending", icon: "spend" },
  { href: "/wealth", label: "Wealth", title: "Wealth", icon: "invest" },
  { href: "/markets", label: "Markets", title: "Markets", icon: "markets" },
  { href: "/tax", label: "Tax", title: "Tax", icon: "tax" },
];
const OTHER_TITLES: Record<string, string> = { "/settings": "Settings", "/ask": "Ask Counterfoil" };
export const titleFor = (path: string) => NAV.find((n) => n.href === path)?.title ?? OTHER_TITLES[path] ?? "Counterfoil";

const Head: FC<{ title: string; look: Look }> = ({ title, look }) => (
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    {look ? (
      <meta name="theme-color" content={GROUND[look]} />
    ) : (
      <>
        <meta name="theme-color" content={GROUND.light} media="(prefers-color-scheme: light)" />
        <meta name="theme-color" content={GROUND.dark} media="(prefers-color-scheme: dark)" />
      </>
    )}
    <meta name="robots" content="noindex, nofollow" />
    <title>{`${title} · Counterfoil`}</title>
    {/* Install on the phone. Access guards the manifest too, and browsers fetch it without cookies unless told to. */}
    <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />
    <link rel="icon" href="/icons/icon.svg" type="image/svg+xml" />
    <link rel="preload" href="/fonts/ibm-plex-sans-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin="anonymous" />
    <link rel="stylesheet" href={CSS_PATH} />
    <script dangerouslySetInnerHTML={{ __html: HIDE_EARLY }} />
  </head>
);

// Access serves its own sign-out on this host; it ends the Access session for this app.
export const LogoutLink: FC = () => (
  <a href="/cdn-cgi/access/logout" class="btn-line">
    <Ico name="logout" cls="sm" />
    Log out
  </a>
);

const Rail: FC<{ active: string; shell: Shell }> = ({ active, shell }) => (
  <nav class="rail" aria-label="Sections">
    <a class="brand" href="/">
      <Ico name="mark" />
      Counterfoil
    </a>
    {NAV.map((n) => (
      <a class="nav" href={n.href} aria-current={n.href === active ? "page" : undefined}>
        <Ico name={n.icon} />
        {n.label}
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: a fix changes what a screen reader says. */}
        {n.href === "/" && shell.needs > 0 ? <em aria-label={`${shell.needs} need you`}>{shell.needs}</em> : null}
      </a>
    ))}
    <small>{shell.updated ? `Figures from ${shell.updated}, 8 in the morning` : "Nothing valued yet"}</small>
  </nav>
);

const Tabs: FC<{ active: string }> = ({ active }) => (
  <nav class="tabs" aria-label="Main">
    {NAV.map((n) => (
      <a href={n.href} aria-current={n.href === active ? "page" : undefined}>
        <Ico name={n.icon} />
        <span>{n.label}</span>
      </a>
    ))}
  </nav>
);

/** Without it a browser falls back to the sizes and margins of the 1990s. */
const DOCTYPE = raw("<!DOCTYPE html>");

/** Questions to tap inside the question box; the page's script asks them in place, and without it they open an answer's page. */
export const AskMore: FC<{ questions: readonly string[] }> = ({ questions }) =>
  questions.length === 0 ? null : (
    <form class="fchips" method="post" action="/ask">
      {questions.map((q) => (
        <button type="submit" class="fchip" name="question" value={q} data-ask={q}>
          {q}
        </button>
      ))}
    </form>
  );

const AskBox: FC<{ questions: readonly string[] }> = ({ questions }) => (
  <section class="askbox" aria-label="Ask Counterfoil">
    <div class="thread">
      <div class="th-top">
        <span>Answers come from your own figures: Counterfoil does the sums, AI writes the words.</span>
        <button type="button" data-shut aria-label="Close">
          <Ico name="close" cls="sm" />
        </button>
      </div>
      <div data-talk style="display:contents">
        <AskMore questions={questions} />
      </div>
    </div>
    <form class="q" method="post" action="/ask">
      <Ico name="ask" />
      {/* As long as the server takes (db/ai.ts QUESTION_MAX). */}
      <input name="question" required minlength={3} maxlength={300} placeholder="Ask Counterfoil about your money" aria-label="Ask Counterfoil about your money" autocomplete="off" enterkeyhint="send" />
      <button type="submit" aria-label="Ask">
        <Ico name="right" />
      </button>
    </form>
  </section>
);

export const Layout: FC<{ title: string; active: string; environment: string; shell: Shell; sub?: string | null; back?: { href: string; label: string }; questions?: readonly string[] | null; tags?: Child; children?: Child }> = ({ title, active, environment, shell, sub, back, questions: ask, tags, children }) => {
  // The view only demo has nothing to ask, change or set.
  const demo = environment === "demo";
  const questions = demo ? null : ask;
  return (
  <>
  {DOCTYPE}
  <html lang="en-IN" data-theme={shell.look ?? undefined}>
    <Head title={title} look={shell.look} />
    <body>
      <div dangerouslySetInnerHTML={{ __html: SPRITE }} />
      <a class="skip" href="#main">Skip to content</a>
      <div class="shell">
        <Rail active={active} shell={shell} />
        <div class="app">
          <main id="main" class={questions ? undefined : "quiet"}>
            {demo ? <p class="demo">Demo, view only. The family, every figure and every headline here are invented, market prices too.</p> : null}
            {back ? (
              <p class="backbar">
                <a class="link" href={back.href}>
                  <Ico name="right" />
                  {back.label}
                </a>
              </p>
            ) : null}
            <header class="top">
              <div>
                <h1>{title}</h1>
                {sub ? <p class="asof">{sub}</p> : null}
              </div>
              <div class="top-act">
                {environment === "dev" ? <span class="env">sample data</span> : null}
                <button type="button" class="iconbtn" data-hide-toggle aria-pressed="false" aria-label="Hide amounts">
                  <Ico name="eye" cls="on" />
                  <Ico name="eye-off" cls="off" />
                </button>
                {shell.who.length > 0 ? (
                  <nav class="range who" aria-label="Whose money">
                    {shell.who.map((w) => (
                      <a href={w.href} aria-current={w.on ? "true" : undefined}>{w.label}</a>
                    ))}
                  </nav>
                ) : null}
                {demo ? null : (
                  <a class="avatar" href="/settings" aria-label={shell.trouble ? "Settings, something needs a look" : "Settings"} aria-current={active === "/settings" ? "page" : undefined}>
                    <Ico name="user" />
                    {shell.trouble ? <i /> : null}
                  </a>
                )}
              </div>
            </header>
            {children}
          </main>
          {questions ? <AskBox questions={questions} /> : null}
          <Tabs active={active} />
        </div>
      </div>
      {demo ? null : tags}
      <script src={SCRIPT_PATH} defer />
    </body>
  </html>
  </>
  );
};

/** Login and consent pages: the same look, without navigation. */
export const Bare: FC<{ title: string; children?: Child }> = ({ title, children }) => (
  <>
  {DOCTYPE}
  <html lang="en-IN">
    <Head title={title} look={null} />
    <body class="bare">
      <div dangerouslySetInnerHTML={{ __html: SPRITE }} />
      <main>
        <div class="brand">
          <Ico name="mark" />
          Counterfoil
        </div>
        {children}
      </main>
    </body>
  </html>
  </>
);
