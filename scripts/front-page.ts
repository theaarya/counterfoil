// The page at the demo site's main address: what Counterfoil does, on four of its own screens. scripts/build-demo.ts
// writes it beside the demo, which starts at DEMO_HOME. Its pictures are in docs/screenshots/front, taken from the demo.

import { CSS_PATH } from "../src/dashboard/files";
import { GROUND } from "../src/dashboard/styles";

/** Where the demo's Home is, now that the main address has this page. */
export const DEMO_HOME = "/demo";
/** Where the pictures are served from. */
export const PICTURES = "/front";
const REPO = "https://github.com/theaarya/counterfoil";
/** A shared link's picture needs a whole address. */
const SITE = "https://counterfoil.aaryashah.dev";
/** Who made it, and where the rest of his work is. */
const MAKER = "Aarya Shah";
export const MAKER_SITE = "https://aaryashah.dev";
const TITLE = "Counterfoil: a whole household's money in one private place";
const SAYS = "Net worth, spending, investments and tax, for families in India whose money sits in several banks, brokers, deposits and drawers.";

/** Each screen: its name, its line, where it is in the demo, and its picture's height on a laptop (1995 wide) and a phone (724 wide). */
const SCREENS: [name: string, line: string, href: string, wide: number, phone: number][] = [
  ["Home", "What you have together, and how the month is going.", DEMO_HOME, 883, 729],
  ["Spending", "This month against a usual one, and where it went.", "/cash", 920, 1052],
  ["Wealth", "Your investments beside the same money in a Nifty 50 fund.", "/wealth", 866, 915],
  ["Tax", "Each person under both regimes, and what is due when.", "/tax", 911, 1048],
];

const CSS = `
.front { max-width: 1066px; margin: 0 auto; padding: 28px clamp(16px, 2.6vw, 36px) 64px; }
.front .brand { font-size: 19px; }
.front .hero { padding: clamp(44px, 8vw, 88px) 0 clamp(48px, 7vw, 76px); }
.front h1 { max-width: 20ch; font-size: clamp(32px, 5.4vw, 52px); font-weight: 600; line-height: 1.1; letter-spacing: -0.025em; text-wrap: balance; }
.front .says { margin-top: 16px; max-width: 54ch; font-size: 18px; color: var(--text-2); text-wrap: pretty; }
.front .go { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 28px; }
.front .go a { min-height: 48px; padding: 0 22px; font-size: 16px; justify-content: center; }
.front .go .second { background: var(--soft); color: var(--text); }
.front .own { margin-top: 24px; font-weight: 500; }
.front .screen { display: block; }
.front .screen + .screen { margin-top: 56px; }
.front h2 { font-size: 22px; font-weight: 600; letter-spacing: -0.015em; line-height: 1.3; }
.front .screen p { margin-bottom: 16px; color: var(--text-2); font-size: 16px; }
.front img { display: block; width: 100%; height: auto; }
.front .made { margin-bottom: 28px; }
.front footer { margin-top: 56px; font-size: 14px; color: var(--text-2); }
.front footer a { display: inline-block; padding: 12px 0; color: inherit; text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 3px; }
@media (max-width: 639px) { .front .go a { flex: 1 1 100%; } }
`;

const MARK =
  '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.5H5A1.5 1.5 0 0 0 3.5 7v10A1.5 1.5 0 0 0 5 18.5h3.5z" fill="currentColor"/><path d="M12 5.5h7A1.5 1.5 0 0 1 20.5 7v10a1.5 1.5 0 0 1-1.5 1.5h-7M12.5 12H17" style="stroke:var(--text)"/></svg>';

const picture = (name: string, line: string, wide: number, phone: number) => {
  const file = (rest: string) => `${PICTURES}/${name.toLowerCase()}${rest}.webp`;
  return `<picture>
<source media="(max-width: 639px) and (prefers-color-scheme: dark)" srcset="${file("-phone-dark")}" width="724" height="${phone}">
<source media="(max-width: 639px)" srcset="${file("-phone-light")}" width="724" height="${phone}">
<source media="(prefers-color-scheme: dark)" srcset="${file("-dark")}" width="1995" height="${wide}">
<img src="${file("-light")}" width="1995" height="${wide}" alt="${name} screen, with invented figures. ${line}"${name === "Home" ? "" : ' loading="lazy"'}>
</picture>`;
};

/** What search engines read: only what the page itself says. */
const ABOUT = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: "Counterfoil",
  description: SAYS,
  url: `${SITE}/`,
  author: { "@type": "Person", "@id": `${MAKER_SITE}/#person`, name: MAKER },
});

export const frontPage = () => `<!DOCTYPE html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${GROUND.light}" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="${GROUND.dark}" media="(prefers-color-scheme: dark)">
<title>${TITLE}</title>
<meta name="description" content="${SAYS}">
<meta name="author" content="${MAKER}">
<link rel="author" href="${MAKER_SITE}/">
<link rel="canonical" href="${SITE}/">
<meta property="og:type" content="website">
<meta property="og:url" content="${SITE}/">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${SAYS}">
<meta property="og:image" content="${SITE}${PICTURES}/share.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Counterfoil's Home screen, with invented figures">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/icons/icon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/ibm-plex-sans-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin="anonymous">
<link rel="stylesheet" href="${CSS_PATH}">
<style>${CSS}</style>
<script type="application/ld+json">${ABOUT}</script>
</head>
<body>
<main class="front">
<div class="brand">${MARK}Counterfoil</div>
<header class="hero">
<h1>See a whole household's money in one private place</h1>
<p class="says">${SAYS}</p>
<div class="go"><a class="btn" href="${REPO}">Get it on GitHub</a><a class="btn second" href="${DEMO_HOME}">Click through the demo</a></div>
<p class="own">Run it on your own computer, and your figures stay on your computer.</p>
</header>
<p class="demo made">The family and every figure in these screens are invented.</p>
${SCREENS.map(([name, line, href, wide, phone]) => `<a class="screen" href="${href}"><h2>${name}</h2><p>${line}</p>${picture(name, line, wide, phone)}</a>`).join("\n")}
<footer><a href="${MAKER_SITE}/?utm_source=counterfoil&amp;utm_medium=product">Made by ${MAKER}</a></footer>
</main>
</body>
</html>
`;
