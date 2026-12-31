// The app's look: Paper in light, Night in dark.
// Text, marks and status colours were checked for contrast on both grounds; the kinds' hues with the dataviz validator.

const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
// latin-ext carries ₹ (U+20B9).
const LATIN_EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";
const FACES: [family: string, file: string, weights: number[]][] = [
  ["IBM Plex Sans", "ibm-plex-sans", [400, 500, 600]],
];
const FONT_CSS = FACES.flatMap(([family, file, weights]) =>
  weights.flatMap((w) =>
    [["latin", LATIN], ["latin-ext", LATIN_EXT]].map(
      ([subset, range]) => `@font-face{font-family:"${family}";font-style:normal;font-weight:${w};font-display:swap;src:url(/fonts/${file}-${subset}-${w}-normal.woff2) format("woff2");unicode-range:${range}}`,
    ),
  ),
).join("\n");

const PAPER = `color-scheme: light;
  --bg: #eeeae2; --rail: #e7e2d8; --surface: #f9f6f0; --raise: #ece7dd; --line: #ddd6c9; --text: #37322b; --text-2: #645c51; --faint: #918879;
  --accent: #3b5f7e; --on-accent: #f9f6f0; --soft: #dbe2e6; --gain: #3f6a47; --loss: #9b4a35; --warn: #7f5a17;
  --shadow: 0 14px 40px rgb(40 50 60 / 0.16); --tag: 13%; --tile: 26%;`;
const NIGHT = `color-scheme: dark;
  --bg: #0c1016; --rail: #0f151c; --surface: #161d27; --raise: #1f2834; --line: #2a3443; --text: #cbd4df; --text-2: #95a1b1; --faint: #6f7b8c;
  --accent: #8aacd0; --on-accent: #0c1016; --soft: #1d2c3e; --gain: #82b49b; --loss: #d4998a; --warn: #c9a970;
  --shadow: 0 14px 40px rgb(0 0 0 / 0.42); --tag: 17%; --tile: 30%;`;
/** The page ground of each look, for the phone's own bars. */
export const GROUND = { light: "#eeeae2", dark: "#0c1016" } as const;

export const CSS = `
${FONT_CSS}
/* Paper in light, Night in dark. The device decides unless this device's Settings chose a look. */
:root { ${PAPER} }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${NIGHT} } }
:root[data-theme="dark"] { ${NIGHT} }
:root {
  /* What the parts are called by their job. */
  --hover: var(--raise); --raised: var(--raise); --track: var(--raise); --grid: var(--line); --axis: var(--faint); --edge: var(--faint);
  --blue: var(--accent); --action: var(--accent); --on-action: var(--on-accent); --crit: var(--loss);
  --mark: var(--accent); --mark-gain: var(--gain); --mark-muted: color-mix(in oklab, var(--accent) 40%, var(--raise));
  /* Kinds and tags, in this fixed order: calm hues that stay apart for colour-blind eyes on both looks. */
  --c1: #4f83c4; --c2: #c06a3a; --c3: #35997c; --c4: #b99034; --c5: #b95c7c; --c0: #7b8894;
  --sans: "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: var(--sans);
  --radius: 16px; --pad: 16px;
}
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--bg); -webkit-text-size-adjust: 100%; scrollbar-color: var(--edge) var(--bg); }
body { margin: 0; font: 400 15px/1.5 var(--sans); color: var(--text); background: var(--bg); font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
::selection { background: color-mix(in oklab, var(--accent) 30%, transparent); color: var(--text); }
h1, h2, h3, p, ol, ul, dl, dd, figure, fieldset { margin: 0; padding: 0; }
ol, ul { list-style: none; }
fieldset { border: 0; min-width: 0; }
a { color: inherit; text-decoration: none; }
p a, .meta a, .foot a, .empty a, .note a { color: var(--blue); text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 3px; }
code { font: 12.5px ui-monospace, Menlo, monospace; color: var(--text); background: var(--hover); border-radius: 4px; padding: 1px 5px; }
svg { flex: none; }
:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; border-radius: 6px; }
.fig { font-family: var(--mono); letter-spacing: 0; }
.muted { color: var(--text-2); }
.gain { color: var(--gain); } .loss { color: var(--loss); } .warn { color: var(--warn); } .crit { color: var(--crit); } .ok { color: var(--text-2); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.skip { position: absolute; left: 8px; top: -60px; z-index: 50; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; }
.skip:focus-visible { top: 8px; }
.ico { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.ico.sm { width: 16px; height: 16px; }

/* shell: the rail on a laptop, five tabs on a phone, the question box at the foot of both */
.shell { display: grid; grid-template-columns: 220px minmax(0, 1fr); min-height: 100vh; }
.rail { position: sticky; top: 0; height: 100vh; overflow-y: auto; background: var(--rail); border-right: 1px solid var(--line); padding: 22px 12px; display: flex; flex-direction: column; gap: 4px; }
.rail .brand { padding: 2px 10px 18px; font-size: 19px; }
.rail .nav { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 0 12px; border-radius: 12px; color: var(--text-2); font-weight: 500; transition: background-color 150ms ease-out; }
.rail .nav:hover { color: var(--text); background: var(--raise); }
.rail .nav[aria-current="page"] { background: var(--soft); color: var(--text); font-weight: 600; }
.rail .nav[aria-current="page"] .ico { color: var(--accent); }
.rail .nav em { margin-left: auto; font-style: normal; font-size: 12px; font-weight: 600; background: var(--surface); color: var(--text); border-radius: 99px; padding: 2px 9px; }
.rail small { margin-top: auto; padding: 12px; color: var(--text-2); font-size: 13px; }
.app { min-width: 0; }
main { width: 100%; max-width: 1280px; padding: 22px clamp(16px, 2.6vw, 36px) 116px; }
main.quiet { padding-bottom: 48px; }
.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 18px; }
.top h1 { font-size: 24px; font-weight: 600; line-height: 1.2; letter-spacing: -0.015em; text-wrap: balance; }
.asof { font-size: 14px; color: var(--text-2); }
.top-act { flex: none; display: flex; align-items: center; gap: 10px; }
.demo { border: 1px dashed var(--faint); border-radius: 10px; padding: 8px 12px; margin-bottom: 14px; font-size: 13.5px; color: var(--text-2); }
.env { font-size: 12px; color: var(--text-2); border: 1px dashed var(--faint); border-radius: 6px; padding: 2px 7px; white-space: nowrap; }
.iconbtn { width: 42px; height: 42px; display: inline-grid; place-items: center; border: 0; background: none; color: var(--text-2); border-radius: 50%; cursor: pointer; padding: 0; }
.iconbtn:hover { color: var(--text); background: var(--raise); }
.iconbtn .off { display: none; }
[data-hide] .iconbtn .on { display: none; }
[data-hide] .iconbtn .off { display: block; }
.avatar { width: 42px; height: 42px; border-radius: 50%; background: var(--soft); color: var(--accent); display: grid; place-items: center; position: relative; flex: none; }
.avatar[aria-current] { box-shadow: 0 0 0 2px var(--accent); }
.avatar i { position: absolute; top: 0; right: 0; width: 12px; height: 12px; border-radius: 50%; background: var(--warn); border: 2px solid var(--bg); }
.tabs { display: none; }
.page { display: flex; flex-direction: column; gap: 16px; }
.page:not(.full) { max-width: 880px; }
.grid12 { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 16px; align-items: start; }
.grid12 > .c12 { grid-column: span 12; } .grid12 > .c8 { grid-column: span 8; } .grid12 > .c7 { grid-column: span 7; } .grid12 > .c6 { grid-column: span 6; } .grid12 > .c5 { grid-column: span 5; } .grid12 > .c4 { grid-column: span 4; }
.grid12 > .sec:is(.c7, .c5, .c6) { align-self: stretch; }
.stack { display: flex; flex-direction: column; gap: 16px; }
.sticky { position: sticky; top: 16px; }

/* sections, panels, rows */
.sec, .card, :not(.sec *).panel { background: var(--surface); border-radius: var(--radius); box-shadow: 0 0 0 1px var(--line); }
.sec, .card { padding: 18px 20px; min-width: 0; }
/* Inside a card a list has no box of its own: its rows reach a little past the text, so what is pressed has room around it. */
.sec .panel { margin-inline: -14px; border-radius: 12px; }
:not(.sec *).panel { overflow: clip; }
.sec .sec { padding: 0; background: none; box-shadow: none; border-radius: 0; }
.sec > header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; min-height: 28px; margin-bottom: 8px; }
.sec h2 { font-size: 15px; font-weight: 600; line-height: 1.3; }
.meta { font-size: 13.5px; color: var(--text-2); }
.link { color: var(--accent); font-weight: 500; font-size: 14px; min-height: 28px; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; background: none; border: 0; padding: 0; cursor: pointer; }
.link:hover { text-decoration: underline; text-underline-offset: 3px; }
.link .ico { width: 16px; height: 16px; }
.backbar { margin-bottom: 12px; }
.backbar .ico { rotate: 180deg; }
.card h2 { font-size: 15px; font-weight: 600; margin-bottom: 10px; }
.card p + p, .card p + form, .card form + p { margin-top: 10px; }
.rows > li + li { border-top: 1px solid var(--line); }
.row { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 12px; align-items: center; min-height: 52px; padding: 8px 14px; }
a.row, a.mrow { transition: background-color 150ms ease-out; }
a.row:hover, a.mrow:hover { background: var(--hover); }
a.row, a.mrow { border-radius: 10px; }
a.row:focus-visible, .row:focus-visible, a.mrow:focus-visible { outline-offset: -2px; }
.t { display: block; font-size: 15px; line-height: 1.35; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s { display: block; font-size: 13.5px; line-height: 1.35; color: var(--text-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.s.wrap, .t.wrap { white-space: normal; }
.r { text-align: right; white-space: nowrap; }
.r .v { display: block; font-weight: 600; font-size: 14.5px; line-height: 1.35; }
.r .w { display: block; font-size: 13.5px; line-height: 1.35; }
/* Market figures (index levels, ratios, gauges): never hidden with the amounts. */
.r .p { display: block; font-weight: 600; font-size: 14px; line-height: 1.35; }
.mline .mk { font-family: var(--mono); font-size: 13.5px; white-space: nowrap; }
table.data .num { text-align: right; font-family: var(--mono); white-space: nowrap; }
table.data :is(th, td) small { display: block; font-family: var(--mono); font-size: 11.5px; color: var(--text-2); font-weight: 400; }
table.data tbody th a { color: var(--text); text-decoration: none; }
table.data .mark { width: 22px; text-align: center; }
table.data.room td small { font-family: var(--sans); }
details.explain { margin-top: 4px; }
.srow > form { flex: none; }
:is(.srow, .sec) details.explain > summary { font-size: 13.5px; font-weight: 400; color: var(--accent); cursor: pointer; }
.page + .page { margin-top: 16px; }
details.explain .note p + p { margin-top: 8px; }
.chev { color: var(--faint); }
.att { grid-template-columns: 20px minmax(0, 1fr) auto 14px; min-height: 56px; }
.att.noarrow { grid-template-columns: 20px minmax(0, 1fr) auto; }
.att > .chev { width: 14px; height: 14px; }
.empty { padding: 14px; color: var(--text-2); font-size: 13.5px; }
.note { font-size: 13.5px; color: var(--text-2); }

/* hero */
.total { font-size: 44px; font-weight: 500; letter-spacing: -0.025em; line-height: 1.08; }
.mid { font-size: 28px; font-weight: 500; letter-spacing: -0.02em; line-height: 1.15; }
.delta { margin-top: 8px; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; font-size: 14.5px; }
.lede { margin-top: 6px; font-size: 14.5px; color: var(--text-2); max-width: 60ch; text-wrap: pretty; }

/* range links and the segmented switch */
.chart-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 2px; }
.chart-head .lbl { font-size: 12.5px; color: var(--text-2); }
.range, .seg { display: inline-flex; gap: 2px; background: var(--raise); border-radius: 99px; padding: 3px; max-width: 100%; }
.range { flex: none; }
.range a, .seg label { min-width: 42px; min-height: 32px; padding: 0 11px; display: inline-flex; align-items: center; justify-content: center; border-radius: 99px; font-size: 13px; font-weight: 500; color: var(--text-2); white-space: nowrap; cursor: pointer; }
:is(.range a, .seg label):hover { color: var(--text); }
.range a[aria-current], .seg input:checked + label { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: 0 0 0 1px var(--line); }
.seg { position: relative; margin-bottom: 10px; }
.seg input { position: absolute; opacity: 0; pointer-events: none; }
.seg input:focus-visible + label { outline: 2px solid var(--blue); outline-offset: 1px; }
.seg.flowsw { margin-bottom: 0; }
.seg.flowsw a { min-height: 34px; padding: 0 14px; display: inline-flex; align-items: center; border-radius: 99px; font-size: 13.5px; font-weight: 500; color: var(--text-2); }
.seg.flowsw a[aria-current] { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: 0 0 0 1px var(--line); }
.split .list { display: none; }
.views { margin-top: 14px; }
.views > .chart { display: none; }
.views:has(> .seg input:nth-of-type(1):checked) > .chart:nth-child(2), .views:has(> .seg input:nth-of-type(2):checked) > .chart:nth-child(3), .views:has(> .seg input:nth-of-type(3):checked) > .chart:nth-child(4) { display: block; }
.find { margin-bottom: 12px; }
.split:has(.seg input:nth-of-type(1):checked) .list:nth-child(1),
.split:has(.seg input:nth-of-type(2):checked) .list:nth-child(2),
.split:has(.seg input:nth-of-type(3):checked) .list:nth-child(3) { display: block; }
.dlabel { display: none; }

/* share meters */
:is(.sec, .sec > .tview) > .meters { margin-inline: -14px; }
.meters > li + li { border-top: 1px solid var(--line); }
.mrow { display: block; padding: 9px 14px 10px; }
.mrow[aria-current] { background: var(--hover); box-shadow: inset 2px 0 0 var(--accent); }
.mline { display: grid; grid-template-columns: minmax(0, 1fr) auto 50px; column-gap: 10px; align-items: baseline; }
.mline .name { font-size: 15px; line-height: 1.35; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mline .name small { display: block; font-size: 12.5px; color: var(--text-2); white-space: normal; }
.mline .val { font-weight: 600; font-size: 14.5px; }
.mline .pct { font-family: var(--mono); font-size: 12.5px; color: var(--text-2); text-align: right; }
.meter { display: block; height: 6px; margin-top: 7px; border-radius: 6px; background: var(--track); overflow: hidden; }
.meter > span { display: block; height: 100%; border-radius: 6px; background: var(--mark); }
.meter > span.neg { background: var(--loss); }
.foot { padding: 10px 14px 12px; border-top: 1px solid var(--line); font-size: 12.5px; color: var(--text-2); }

/* money this month */
table.flow { margin: 8px 0 0; }
table.flow tbody tr:last-child :is(th, td) { border-bottom: 0; }
table.flow tbody th { font-size: 14px; }
table.flow tbody th a { display: inline-block; padding: 5px 0; margin: -5px 0; text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 3px; }
table.flow td { font-size: 13.5px; }
.cats { display: flex; flex-wrap: wrap; gap: 2px 14px; }
.cats a { color: var(--text); text-decoration: none; min-height: 28px; display: inline-flex; align-items: center; gap: 6px; }
.cats a:hover { color: var(--accent); }
.cats > span { min-height: 28px; display: inline-flex; align-items: center; }

/* a person's tax sheet */
.page.taxsheet { max-width: 820px; }
.sheet-act { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.sheet-h { font-size: 22px; font-weight: 600; line-height: 1.25; margin-bottom: 4px; }
.taxsheet .hero p { font-size: 13px; }
.sheet-id { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-top: 28px; }
.sheet-id span { padding-top: 5px; border-top: 1px solid var(--edge); font-size: 12px; color: var(--text-2); }
.recon.sheet { margin-top: 0; border-top: 0; }
table.data tr.sum :is(th, td) { font-weight: 600; border-bottom: 0; }
.taxsheet table.data { margin: 4px 0 0; }
.sheet-q { list-style: none; }
.sheet-q li { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; align-items: start; padding: 11px 14px; font-size: 14px; line-height: 1.45; }
.sheet-q li::before { content: ""; width: 14px; height: 14px; margin-top: 3px; border: 1px solid var(--edge); border-radius: 3px; }
.sheet-q li + li { border-top: 1px solid var(--line); }
@media (max-width: 639px) { .taxsheet .panel table.data :is(th, td) { padding-inline: 6px; } .taxsheet .panel table.data :is(th, td):first-child { padding-left: 14px; } .taxsheet .panel table.data :is(th, td):last-child { padding-right: 14px; } }

.sec > .empty { padding: 4px 0; }
.sec > .chart > .empty { padding: 10px 0; }
/* charts */
.chart svg { display: block; width: 100%; height: auto; overflow: visible; }
/* Charts are drawn at two widths; the card shows the one that fits it. */
.chart, .sec { container-type: inline-size; }
.vb-w { display: none; }
.chart .grid { stroke: var(--grid); stroke-width: 1; shape-rendering: crispEdges; }
.chart .axis { stroke: var(--axis); stroke-width: 1; shape-rendering: crispEdges; }
.chart .tick { fill: var(--text-2); font: 400 11.5px var(--mono); }
.chart .tick.cur { fill: var(--text); }
.chart .line { fill: none; stroke: var(--mark); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.chart .end { fill: var(--mark); stroke: var(--surface); stroke-width: 2; }
.chart .endlabel { fill: var(--text); font: 500 12px var(--mono); }
.chart circle.bought { fill: var(--text); stroke: var(--surface); stroke-width: 1.5; }
.chart .line.second { stroke: var(--text-2); stroke-width: 1.5; }
.chart .bar { fill: var(--mark-muted); transition: fill 120ms ease-out; }
.chart .bar.cur { fill: var(--mark); }
.chart .pt { outline: none; cursor: default; }
.chart .pt .hit { fill: transparent; }
.chart .pt .xh, .chart .pt .pd, .chart .pt .tip { opacity: 0; pointer-events: none; transition: opacity 120ms ease-out; }
.chart .pt:hover :is(.xh, .pd, .tip), .chart .pt:focus-visible :is(.xh, .pd, .tip) { opacity: 1; }
.chart .pt:focus-visible .hit { stroke: var(--blue); stroke-width: 1.5; }
.chart .xh { stroke: var(--faint); stroke-width: 1; }
.chart .pd { fill: var(--mark); stroke: var(--surface); stroke-width: 2; }
.chart .tip rect { fill: var(--text); }
.chart .tip .tv { fill: var(--surface); font: 600 12px var(--sans); }
.chart .tip .tl { fill: var(--surface); font: 400 11.5px var(--sans); }
.chart .dot { fill: var(--mark); stroke: var(--surface); stroke-width: 2; }
.chart .dot-warn { fill: var(--warn); stroke: var(--surface); stroke-width: 2; }
.chart .dot-crit { fill: var(--crit); stroke: var(--surface); stroke-width: 2; }
.chart .now { fill: var(--text); }
.chart .flow { fill: var(--c); opacity: 0.2; }
.chart .flowall { fill: var(--faint); }
.chart text:has(> .fl) { paint-order: stroke; stroke: var(--surface); stroke-width: 3.5px; stroke-linejoin: round; }
.chart .fl { fill: var(--text); font: 500 12.5px var(--sans); }
.chart .fa { fill: var(--text-2); font: 400 11.5px var(--mono); }
.chart a:is(:hover, :focus-visible) .fl { text-decoration: underline; }
.chart .lab { fill: var(--text); font: 400 12px var(--sans); }
.chart .lab2 { fill: var(--text-2); font: 400 11.5px var(--mono); }
details.tview { margin-top: 2px; }
details.tview > summary { list-style: none; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; min-height: 44px; font-size: 12.5px; color: var(--text-2); border-radius: 6px; }
details.tview > summary::-webkit-details-marker { display: none; }
details.tview > summary:hover { color: var(--text); }
details.tview > summary .ico, details.grp > summary .ico, details.add > summary .ico { transition: transform 150ms ease-out; }
details.tview[open] > summary .ico { transform: rotate(180deg); }
table.data { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 6px; }
table.data th { text-align: left; font-weight: 500; font-size: 12px; color: var(--text-2); padding: 6px 0; border-bottom: 1px solid var(--line); }
table.data tbody th { font-weight: 400; color: var(--text); font-size: 13px; border-bottom: 1px solid var(--grid); }
table.data td { padding: 7px 0; border-bottom: 1px solid var(--grid); }
table.data .n { text-align: right; font-family: var(--mono); }
.panel table.data th, .panel table.data td { padding-inline: 14px; }

/* invest */
.segbar { display: flex; gap: 2px; height: 8px; margin: 14px 14px 0; }
.panel:has(> .segbar:first-child) { padding-top: 14px; }
.panel > .segbar:first-child { margin-top: 0; }
.segbar span { display: block; height: 100%; min-width: 2px; }
.segbar span:first-child { border-radius: 4px 1px 1px 4px; }
.segbar span:last-child { border-radius: 1px 4px 4px 1px; }
.segbar span:only-child { border-radius: 4px; }
.recon { margin-top: 10px; border-top: 1px solid var(--line); }
.recon > div { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: baseline; column-gap: 12px; padding: 10px 14px; }
.recon > div + div { border-top: 1px solid var(--line); }
.recon dt { font-size: 14px; }
.recon dt small { display: block; font-size: 12.5px; color: var(--text-2); }
.recon dd { font-family: var(--mono); font-size: 14px; text-align: right; }
.recon dd small { display: inline-block; min-width: 46px; font-size: 12.5px; margin-left: 8px; }
.sw { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 8px; vertical-align: 1px; }
details.grp + details.grp { border-top: 1px solid var(--line); }
details.grp > summary, details.add > summary { list-style: none; cursor: pointer; display: block; transition: background-color 150ms ease-out; }
details.grp > summary { padding: 10px 14px 11px; }
details.grp > summary::-webkit-details-marker, details.add > summary::-webkit-details-marker { display: none; }
details.grp > summary:hover, details.add > summary:hover { background: var(--hover); }
details.grp > summary:focus-visible, details.add > summary:focus-visible { outline-offset: -2px; border-radius: 0; }
.gline { display: grid; grid-template-columns: 16px minmax(0, 1fr) var(--hp) var(--hv); column-gap: 12px; align-items: center; }
.gline .ico { width: 16px; height: 16px; color: var(--text-2); transform: rotate(-90deg); }
details.grp[open] > summary .gline .ico { transform: none; }
/* A month of orders: one column grid for every month, so figures line up down the page. */
details.ordm > summary { display: flex; align-items: center; gap: 8px; margin-inline: -14px; border-radius: 10px; font-size: 14px; }
details.ordm > summary .ico { color: var(--text-2); transform: rotate(-90deg); }
details.ordm[open] > summary .ico { transform: none; }
details.ordm > summary .muted { margin-left: auto; font-size: 12.5px; }
details.ordm table.data { table-layout: fixed; }
details.ordm tbody tr:last-child > * { border-bottom: 0; }
details.ordm th:nth-child(1) { width: 40%; }
details.ordm th:nth-child(2) { width: 16%; }
.gline .name { font-size: 14px; font-weight: 500; min-width: 0; overflow-wrap: anywhere; }
.gline .name small { font-weight: 400; color: var(--text-2); font-size: 12.5px; margin-left: 6px; }
details.grp .meter { margin-left: 24px; }
/* Holdings: the name and its units on the left; P&L over net change, then invested over current value, at the right edge. */
:root { --hp: 84px; --hv: 96px; }
/* Rows start where their group's name does: the summary's padding, the chevron and the gap. */
.hl { display: grid; grid-template-columns: minmax(0, 1fr) var(--hp) var(--hv); column-gap: 12px; align-items: center; padding: 10px 14px 10px 42px; }
a.hl { transition: background-color 150ms ease-out; }
a.hl:hover { background: var(--hover); }
.hl .h-name { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
/* On a phone the name and its units wrap to two lines rather than lose their ends. */
.hl .h-name .t { font-size: 14px; line-height: 1.35; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; white-space: normal; overflow-wrap: anywhere; }
.hl .h-name .s .fig { white-space: nowrap; }
.hl .h-name .s { font-size: 12px; line-height: 1.4; color: var(--text-2); white-space: normal; overflow-wrap: anywhere; }
:is(.hl, .gline) :is(.h-pnl, .h-val) { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; font-family: var(--mono); white-space: nowrap; }
:is(.hl, .gline) .h-pnl { font-size: 12px; }
:is(.hl, .gline) .h-pnl.gain { color: var(--gain); } :is(.hl, .gline) .h-pnl.loss { color: var(--loss); }
:is(.hl, .gline) .h-val .inv { font-size: 12px; color: var(--text-2); }
:is(.hl, .gline) .h-val .cur { font-size: 13.5px; color: var(--text); }
.gline .h-val .cur { font-weight: 500; }
.hcols.hl { padding-top: 8px; padding-bottom: 8px; border-bottom: 1px solid var(--line); font-size: 11.5px; line-height: 1.35; color: var(--text-2); }
.hcols.hl > :is(.h-pnl, .h-val) { display: block; text-align: right; font-family: var(--sans); font-size: 11.5px; }
.subnav { display: flex; overflow-x: auto; scrollbar-width: none; margin-bottom: 16px; }
.subnav .range { background: var(--surface); box-shadow: inset 0 0 0 1px var(--line); }
.subnav .range a { min-height: 38px; padding: 0 15px; font-size: 14px; }
.subnav .range a[aria-current] { background: var(--soft); box-shadow: none; }
.panel + .note, .panel + .chart { margin-top: 10px; }
.note + .panel { margin-top: 8px; }
table.data.cmpt { margin-bottom: 0; }
table.data.cmpt tbody tr:last-child :is(th, td) { border-bottom: 0; }
/* The same money in each fund: a row draws its line, and the one drawn is marked. */
table.same { margin-top: 10px; }
table.same th a { display: block; margin: -8px 0; padding: 8px 0; color: inherit; text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 4px; }
table.same th a:is(:hover, [aria-current]) { text-decoration-color: var(--accent); }
table.same tr:has([aria-current]) :is(th, td) { font-weight: 600; background: var(--raise); }
#same > .fchips { margin: 14px 0 6px; }
.mid + .sm + table.cmpt { margin-top: 12px; }
.foot.lead { border-top: 0; border-bottom: 1px solid var(--line); font-size: 13.5px; line-height: 1.5; color: var(--text); }
.xscroll { overflow-x: auto; }
.xscroll table.data :is(th, td) + :is(th, td) { padding-left: 14px; }
.xscroll table.data thead th { white-space: normal; vertical-align: bottom; }
.xscroll table.data td { white-space: nowrap; }
@media (max-width: 639px) { .panel table.data.tight :is(th, td) { padding-inline: 5px; } .panel table.data.tight :is(th, td):first-child { padding-left: 14px; } .panel table.data.tight :is(th, td):last-child { padding-right: 14px; } }
.linkish { background: none; border: 0; padding: 0 4px; min-height: 32px; color: var(--blue); font: inherit; text-decoration: underline; cursor: pointer; }
form.quick.pad { padding: 14px; }
form.quick textarea { width: 100%; resize: vertical; }
label.tick { display: flex; align-items: center; gap: 8px; flex-direction: row; min-height: 44px; }
label.tick input { width: 18px; min-height: 18px; height: 18px; }
.meter.tall { position: relative; height: 8px; overflow: visible; }
.meter.tall i { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; background: var(--text); }
.mixbars small { color: var(--text-2); }
.mixbars .mline { grid-template-columns: minmax(0, 1fr) auto auto; }
.mixbars .pct { white-space: nowrap; }
.bullets { list-style: none; padding: 4px 14px; font-size: 13.5px; line-height: 1.5; }
.bullets li { padding: 9px 0; }
.bullets li + li { border-top: 1px solid var(--line); }
.declog { list-style: none; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.declog > li { padding: 12px 14px 0; }
.declog > li + li { border-top: 1px solid var(--line); border-radius: 0; }
.declog .why { margin: 8px 0; font-size: 14px; line-height: 1.5; }
.declog :is(.t, .s) { white-space: normal; }
.declog .s { line-height: 1.5; }
.declog .foot { margin: 6px -14px 0; border-top: 0; display: flex; align-items: center; justify-content: space-between; padding-block: 4px; }
.lookback { border-top: 1px solid var(--line); margin-top: 10px; padding: 10px 0; display: grid; gap: 8px; }
details.ownrow > summary { list-style: none; cursor: pointer; }
details.ownrow > summary::-webkit-details-marker { display: none; }
details.ownrow > summary:hover { background: var(--hover); }
details.ownrow form.quick { padding: 4px 14px 16px; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 8px 0 6px; font-size: 12.5px; color: var(--text-2); }
.legend .sw { margin-right: 6px; }
.fchips { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; font-size: 13px; }
.fchip { display: inline-flex; align-items: center; gap: 6px; min-height: 34px; padding: 0 13px; border: 0; border-radius: 99px; color: var(--text-2); background: var(--raise); font-size: 13.5px; font-weight: 500; white-space: nowrap; }
.fchip:hover { color: var(--text); }
.fchip[aria-current] { background: var(--accent); color: var(--on-accent); }
.fchip[aria-current] .muted { color: inherit; }
.fchip .sw { margin-right: 0; }
h3.sub { font-size: 12.5px; font-weight: 500; color: var(--text-2); letter-spacing: 0.02em; margin: 14px 2px 8px; }
h3.sub:first-of-type { margin-top: 2px; }
a.row.total-row { background: var(--raised); }
.hname { font-size: 15px; font-weight: 500; color: var(--text-2); margin-bottom: 4px; }
.stmt .d small { display: block; font-size: 11px; }
.rows.wrap .s { white-space: normal; overflow-wrap: anywhere; }
/* A wrapping line never splits a figure: a break is allowed between "+" and "₹". */
.s .fig { white-space: nowrap; }
a.row[aria-current] { background: var(--hover); }

/* statement lines */
.stmt > li { display: grid; grid-template-columns: 46px minmax(0, 1fr) auto; column-gap: 10px; align-items: center; min-height: 52px; padding: 8px 14px; }
.stmt > li + li { border-top: 1px solid var(--line); }
.stmt .d { font-family: var(--mono); font-size: 12.5px; color: var(--text-2); }
.stmt .a { font-family: var(--mono); font-size: 13.5px; text-align: right; }
.filterline { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 8px 6px 14px; border-bottom: 1px solid var(--line); font-size: 12.5px; color: var(--text-2); }
.filterline a { min-height: 36px; display: inline-flex; align-items: center; padding: 0 10px; border-radius: 8px; color: var(--blue); }
.filterline a:hover { background: var(--hover); }
.more-link { display: flex; align-items: center; justify-content: space-between; min-height: 48px; padding: 0 14px; border-top: 1px solid var(--line); font-size: 13.5px; color: var(--text-2); }
.more-link:hover { color: var(--text); background: var(--hover); }
.more-link:focus-visible { outline-offset: -2px; border-radius: 0; }

/* dues */
.month { padding: 8px 14px 6px; font-size: 13px; font-weight: 600; color: var(--text-2); border-top: 1px solid var(--line); }
.month:first-child { border-top: 0; }
.due { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; column-gap: 12px; align-items: center; min-height: 58px; padding: 8px 14px; border-top: 1px solid var(--line); scroll-margin-top: 80px; }
.month + li > .due, .month + .due { border-top: 0; }
.due:target { background: var(--hover); box-shadow: inset 2px 0 0 var(--accent); }
.due .day { text-align: center; line-height: 1.1; }
.due .day b { display: block; font-family: var(--mono); font-weight: 500; font-size: 17px; }
.due .day span { font-size: 11.5px; color: var(--text-2); }
.due .w { display: inline-flex; gap: 4px; align-items: center; justify-content: flex-end; }
.due .w .ico { width: 14px; height: 14px; }

/* data sources strip */
[id^="src-"], #statements, #review, #prices { scroll-margin-top: 80px; }

/* forms */
details.add > summary { display: flex; align-items: center; gap: 10px; min-height: 52px; padding: 0 14px; font-size: 14px; }
details.add > summary .ico { color: var(--text-2); }
details.add[open] > summary .ico { transform: rotate(45deg); }
details.add + details.add, .rows + details.add { border-top: 1px solid var(--line); }
form.quick { display: grid; gap: 12px; }
details.add form.quick { padding: 4px 14px 16px; }
form.quick .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
form.quick .actions { display: flex; gap: 8px; flex-wrap: wrap; }
.airead { padding: 4px 0; }
ol.ailines { list-style: none; margin: 0; padding: 0; }
ol.ailines li { padding: 10px 14px; font-size: 14px; line-height: 1.5; }
ol.ailines li + li { border-top: 1px solid var(--line); }
a.cite { display: inline-block; margin-left: 4px; padding: 0 5px; border-radius: 6px; background: var(--hover); color: var(--text-2); font: 11px var(--mono); text-decoration: none; vertical-align: 1px; }
dl.aifacts { margin: 0 0 8px; display: grid; gap: 6px; }
dl.aifacts div { display: grid; grid-template-columns: 30px 1fr; gap: 8px; font-size: 12.5px; scroll-margin-top: 80px; }
dl.aifacts dt { font-family: var(--mono); color: var(--text-2); }
dl.aifacts dd { margin: 0; color: var(--text-2); }
.aiq { padding: 14px; font-size: 15px; }
.abpair { display: grid; gap: 10px; }
@media (min-width: 900px) { .abpair { grid-template-columns: 1fr 1fr; } }
.abl { padding: 10px 14px 0; font: 600 12px var(--mono); color: var(--text-2); }
form.abvote { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
form.abvote button:not(.ghost) { min-height: 36px; padding: 0 16px; border: 0; border-radius: 999px; background: var(--action); color: var(--on-action); font-weight: 500; font-size: 13.5px; cursor: pointer; }
form.askform { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
form.askform button.btn { min-height: 44px; padding: 0 20px; }
form.chips { display: flex; flex-wrap: wrap; gap: 8px; }
form.chips button { min-height: 36px; padding: 7px 14px; border: 0; border-radius: 18px; background: var(--raise); color: var(--text); font-size: 13px; line-height: 1.35; text-align: left; cursor: pointer; transition: background-color 150ms ease-out; }
form.chips button:hover { background: var(--soft); }
form[aria-busy] { opacity: 0.65; cursor: progress; }
form[aria-busy] button { pointer-events: none; }
/* Beside other sections the questions keep to one line that slides. */
.page:not(.ask) form.chips { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; }
.page:not(.ask) form.chips button { flex: none; max-width: 100%; }
.page.ask { max-width: 720px; gap: 24px; }
.ask form.chips { margin-top: 12px; }
.ask .note { margin-top: 12px; }
.ask .aiq { padding: 0; font-size: 18px; line-height: 1.35; margin-bottom: 12px; text-wrap: pretty; }
label.check { display: flex; align-items: center; gap: 10px; font-size: 14px; color: var(--text); }
label.check input { width: 18px; height: 18px; min-height: 18px; padding: 0; accent-color: var(--action); }
.row .r form button.ghost { min-height: 32px; padding: 0; font-size: 12.5px; }
label { display: grid; gap: 6px; font-size: 12.5px; color: var(--text-2); }
input, select, textarea { width: 100%; min-height: 44px; background: var(--bg); color: var(--text); border: 1px solid var(--line); border-radius: 10px; padding: 9px 12px; font: 400 15px var(--sans); }
select[multiple] { padding: 6px; }
input:focus-visible, select:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; border-color: transparent; }
button { font: inherit; }
::placeholder { color: var(--text-2); opacity: 1; }
a.btn { display: inline-flex; align-items: center; }
:is(a, button).btn, .card button:not(.ghost), form.quick button:not(.ghost) { min-height: 36px; padding: 0 16px; border: 0; border-radius: 999px; background: var(--action); color: var(--on-action); font-weight: 500; font-size: 13.5px; cursor: pointer; transition: filter 150ms ease-out; }
button:disabled { opacity: 0.5; cursor: default !important; }
:is(a, button).btn:hover, .card button:not(.ghost):hover, form.quick button:not(.ghost):hover { filter: brightness(1.08); }
button.ghost, .btn-line { min-height: 36px; padding: 0 10px; border-radius: 999px; border: 0; background: transparent; color: var(--accent); font-weight: 500; font-size: 13.5px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; transition: background-color 150ms ease-out; }
button.ghost:hover, .btn-line:hover { background: var(--hover); }
.flash { border: 1px solid color-mix(in oklab, var(--gain) 45%, transparent); color: var(--gain); border-radius: 12px; padding: 10px 12px; font-size: 13.5px; }
.flash.error { border-color: color-mix(in oklab, var(--loss) 45%, transparent); color: var(--loss); }
.faint { font-size: 12.5px; color: var(--text-2); }
.term { all: unset; cursor: help; text-decoration: underline dotted var(--faint); text-underline-offset: 3px; text-decoration-thickness: 1px; }
.term:hover { color: var(--text); }
.term:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 3px; }
.tip[popover] { position: fixed; inset: auto 12px 12px; margin: 0 auto; max-width: 480px; box-sizing: border-box; padding: 14px 16px; background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow); font: 400 13.5px/1.5 var(--sans); white-space: normal; text-align: left; letter-spacing: normal; text-transform: none; }
.tip[popover]::backdrop { background: rgb(10 14 18 / 0.45); }
.tip p { margin: 0; } .tip p + p { margin-top: 8px; }
.tip .tip-h { font-weight: 600; color: var(--accent); }
.tip b { font-weight: 500; color: var(--blue); margin-right: 4px; }
.reading .row { grid-template-columns: 12px minmax(0, 1fr); align-items: baseline; min-height: 0; padding-block: 9px; }
.rmark { font-size: 11px; width: 12px; flex: none; text-align: center; }
.rtext { font-size: 13.5px; line-height: 1.45; }
.rtext b { font-weight: 500; color: var(--text-2); margin-right: 4px; }
.dirs { list-style: none; margin: 0; padding: 0; }
.dirs > li + li { border-top: 1px solid var(--line); }
details.dir > summary { list-style: none; cursor: pointer; }
details.dir > summary::-webkit-details-marker { display: none; }
details.dir > summary:hover { background: var(--hover); }
details.dir[open] > summary { background: var(--raised); }
.dirword { font-size: 13px; white-space: nowrap; }
.hl .dirtag { display: block; font-size: 12px; line-height: 1.3; margin-top: 1px; }
.pips { display: inline-flex; gap: 3px; vertical-align: middle; }
.pips i { width: 6px; height: 6px; border-radius: 50%; background: var(--axis); }
.pips i.g { background: var(--gain); } .pips i.r { background: var(--loss); }
.dbody { padding: 2px 0 10px; }
.dbody .note, .dbody .verdict { padding-inline: 14px; margin: 6px 0 0; }
.verdict { display: flex; gap: 10px; align-items: baseline; margin: 0 0 8px; font-size: 13.5px; }
.chip { display: inline-block; font-size: 12px; color: var(--text-2); }
.topic { font-weight: 500; color: var(--blue); margin-right: 6px; }
.levelline { margin: 0 0 18px; }
.levelline svg { display: block; width: 100%; height: 64px; border-bottom: 1px solid var(--line); }
.levelline path { fill: none; stroke: var(--mark); stroke-width: 1.6; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.levelline figcaption { display: flex; justify-content: space-between; gap: 12px; margin-top: 6px; font-size: 12.5px; color: var(--text-2); }
.levelline figcaption span:nth-child(2) { text-align: center; color: var(--text); }
.levelline figcaption span:last-child { text-align: right; }
@media (max-width: 639px) { .levelline figcaption { flex-wrap: wrap; row-gap: 2px; } .levelline figcaption span:nth-child(2) { order: 1; flex-basis: 100%; text-align: left; } }
.said { font-weight: 600; margin-right: 6px; }
.chip.ok { color: var(--gain); } .chip.warn { color: var(--warn); } .chip.bad { color: var(--crit); }

/* suggestions: To do, What changed, Checkup, holding words, target mix */
.side { display: flex; flex-direction: column; gap: 28px; }
.todo { padding: 12px 14px 8px; }
.todo + .todo { border-top: 1px solid var(--line); }
.todo-top { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; color: var(--text-2); }
.todo-top .imp { font-family: var(--mono); color: var(--gain); white-space: nowrap; }
.todo-top .imp.muted { font-family: var(--sans); color: var(--text-2); }
.todo-title { font-size: 14.5px; font-weight: 500; line-height: 1.4; margin-top: 4px; text-wrap: pretty; }
.todo-title a { color: inherit; text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 3px; }
.todo-why { font-size: 13px; color: var(--text-2); margin-top: 3px; text-wrap: pretty; }
details.todo-more > summary { list-style: none; cursor: pointer; display: inline-flex; align-items: center; min-height: 32px; font-size: 12.5px; color: var(--accent); }
details.todo-more > summary::-webkit-details-marker { display: none; }
details.todo-more dl { display: grid; grid-template-columns: 78px minmax(0, 1fr); gap: 5px 10px; font-size: 12.5px; line-height: 1.45; margin: 2px 0 6px; }
details.todo-more dt { color: var(--text-2); }
.todo-act { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; margin-top: 4px; }
.todo-flash { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; padding-block: 4px; }
.wk { padding: 12px 14px; }
.wk-head { display: flex; justify-content: space-between; align-items: baseline; font-size: 13.5px; }
.wk-head .fig { font-size: 18px; font-weight: 500; }
.wk-grid { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 12px; margin-top: 10px; font-size: 13.5px; }
.wk-grid dt { color: var(--text-2); }
.wk-grid dd { text-align: right; font-family: var(--mono); }
.wk-moves, .wk-note { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--line); font-size: 13px; }
.wk-note + .wk-note { margin-top: 6px; padding-top: 0; border-top: 0; }
.wk-note + .wk-moves { margin-top: 4px; padding-top: 0; border-top: 0; }
.wk-grid a { display: inline-block; padding: 4px 0; margin: -4px 0; color: inherit; text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 3px; }
.wk-head span > .muted { margin-left: 6px; font-size: 12.5px; }
.fig-p { font-family: var(--mono); }
.wk .wk-changes { margin: 10px -14px 0; border-top: 1px solid var(--line); }
.wk .wk-changes + details { margin-bottom: -6px; }
.chk { grid-template-columns: 16px minmax(0, 1fr) auto; }
.word { font-size: 12px; font-weight: 500; white-space: nowrap; }
.r .word { display: block; text-align: right; margin-top: 1px; }
dl.words { display: grid; grid-template-columns: 84px minmax(0, 1fr); gap: 8px 12px; padding: 12px 14px; font-size: 13px; }
dl.words dd { color: var(--text-2); }
.mixset { margin-top: 10px; }
.mixset > summary { min-height: 44px; display: flex; align-items: center; gap: 10px; padding: 0 14px; cursor: pointer; list-style: none; }
.mixset > summary::-webkit-details-marker { display: none; }
.mixf { padding: 4px 14px 14px; }
.mixf .note { margin: 8px 0 10px; }
input.mixin { width: 72px; min-height: 36px; padding: 6px 8px; text-align: right; font-family: var(--mono); font-size: 14px; }
.verdictsec .verdict { margin: 0; flex-wrap: wrap; }

/* hide amounts */
/* Hidden amounts: the digits are not drawn at all (a blur of drawn digits can still be read), only a soft bar the
   width of the figure, so nothing behind it is left to guess. */
[data-hide] :is(.total, .mid, .fig, .r .v, .val, .stmt .a, .tx .a, .recon dd, table.data .n, .money),
[data-hide] :is(.total, .mid, .fig, .r .v, .val, .stmt .a, .tx .a, .recon dd, table.data .n, .money) * { color: transparent !important; -webkit-text-fill-color: transparent; text-shadow: none; }
[data-hide] :is(.total.level, .recon dd.plain) { color: var(--text) !important; -webkit-text-fill-color: var(--text); }
[data-hide] :is(.total, .mid, .fig, .r .v, .val, .stmt .a, .tx .a, .recon dd, table.data .n, .money) { background: linear-gradient(90deg, var(--raise), var(--line) 50%, var(--raise)); border-radius: 6px; filter: blur(2px); user-select: none; }
[data-hide] .total { width: fit-content; }
[data-hide] :is(.total, .mid, .fig, .r .v, .val, .stmt .a, .tx .a, .recon dd, table.data .n, .money) :is(.fig, .v) { background: none; filter: none; }
[data-hide] .chart :is(.tick.y, .endlabel, .tv, .fa) { visibility: hidden; }

/* bare pages (login, consent) */
.bare main { max-width: 400px; margin: 0 auto; padding: max(48px, 12vh) var(--pad) 48px; display: grid; gap: 16px; }
.brand { display: flex; align-items: center; gap: 10px; font-size: 15px; font-weight: 600; }
.brand .ico { width: 22px; height: 22px; color: var(--accent); }

/* ── Page parts ─────────────────────────────────── */
b, .b { font-weight: 600; }
.sm { font-size: 13.5px; }
.faintc { color: var(--faint); }
.tile { width: 32px; height: 32px; border-radius: 10px; display: grid; place-items: center; flex: none; background: color-mix(in oklab, var(--c) var(--tag), var(--surface)); color: var(--c); }
.tile .ico { width: 17px; height: 17px; }

/* Needs you: four columns, each thing a small card; square amber asks for something, a round mark is to know */
.board { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px; }
.board > div { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.board h3 { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; color: var(--text-2); }
.board h3 .ico { width: 17px; height: 17px; }
.board h3 em { font-style: normal; font-size: 12.5px; background: var(--raise); color: var(--text); border-radius: 99px; padding: 0 8px; }
.mk-act, .mk-know { display: inline-block; width: 8px; height: 8px; margin-right: 8px; vertical-align: 1px; border-radius: 50%; background: var(--accent); flex: none; }
.mk-act { background: var(--warn); border-radius: 2px; }
.keyline { display: flex; gap: 16px; color: var(--text-2); font-size: 13.5px; }
details.need, a.need { display: block; background: var(--raise); border-radius: 12px; }
a.need { padding: 12px 14px; }
details.need > summary { list-style: none; cursor: pointer; padding: 12px 14px; border-radius: 12px; position: relative; }
details.need > summary b { padding-right: 22px; }
details.need > summary .ico { position: absolute; top: 14px; right: 12px; color: var(--faint); transition: transform 150ms ease-out; }
details.need[open] > summary .ico { transform: rotate(180deg); }
details.need > summary::-webkit-details-marker { display: none; }
:is(a.need, details.need > summary):hover .go { text-decoration: underline; text-underline-offset: 3px; }
.need b { display: block; font-size: 14.5px; line-height: 1.35; text-wrap: pretty; }
.need .why { display: block; font-size: 13.5px; line-height: 1.45; color: var(--text-2); margin-top: 2px; text-wrap: pretty; }
.need .go { display: inline-flex; align-items: center; min-height: 32px; margin-bottom: -6px; color: var(--accent); font-weight: 600; font-size: 13.5px; }
.need .more { padding: 0 14px 12px; font-size: 13.5px; line-height: 1.5; }
.need .more dl { display: grid; gap: 6px; margin-bottom: 8px; }
.need .more dt { color: var(--text-2); }
.need .more dd + dt { margin-top: 2px; }
.need form { display: flex; flex-wrap: wrap; gap: 4px 6px; margin-inline: -8px; }
.need form button { min-height: 32px; padding: 0 9px; border: 0; border-radius: 99px; background: none; color: var(--accent); font-weight: 600; font-size: 13.5px; cursor: pointer; }
.need form button:hover { background: var(--surface); }
details.fine { margin-top: 12px; }
details.fine.first { margin-top: 0; }
.folds { display: flex; flex-wrap: wrap; gap: 0 28px; }
.folds > details[open] { flex-basis: 100%; }
details.fine.rest { margin-top: 0; }
.restlist { display: flex; flex-direction: column; gap: 8px; padding-top: 4px; }
.asidelist li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 2px 14px; padding: 6px 0; font-size: 14px; }
.asidelist li + li { border-top: 1px solid var(--line); }
.asidelist button { min-height: 32px; border: 0; background: none; color: var(--accent); font-weight: 600; font-size: 13.5px; cursor: pointer; }
details.fine > summary { list-style: none; cursor: pointer; display: inline-flex; align-items: center; gap: 8px; min-height: 36px; color: var(--text-2); font-weight: 500; font-size: 14.5px; }
details.fine > summary::-webkit-details-marker { display: none; }
details.fine > summary > .ico { width: 17px; height: 17px; color: var(--gain); }
details.fine > summary > .chev { color: var(--faint); transition: rotate 150ms ease-out; }
details.fine[open] > summary > .chev { rotate: 90deg; }
.ticks { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 7px 20px; padding-top: 8px; font-size: 14px; }
.ticks li { display: flex; gap: 8px; align-items: baseline; }
.ticks .ico { width: 15px; height: 15px; color: var(--gain); position: relative; top: 2px; }
.fineword { display: flex; align-items: center; gap: 8px; color: var(--gain); font-weight: 600; font-size: 14px; min-height: 40px; }
.fineword .ico { width: 17px; height: 17px; }

/* figures in a row, the split bar and its key */
.figs { display: flex; flex-wrap: wrap; gap: 14px 36px; }
.figs > div { display: flex; flex-direction: column; }
.figs span { color: var(--text-2); font-size: 13.5px; }
.figs b { font-size: 21px; line-height: 1.3; letter-spacing: -0.01em; }
.figs.small b { font-size: 16px; }
.figs + .muted { margin-top: 10px; }
.figs ~ h3.sub { margin-top: 16px; }
.splitbar { display: flex; gap: 2px; height: 14px; }
.splitbar i { border-radius: 4px; min-width: 4px; background: var(--c); }
ul.key { display: flex; flex-wrap: wrap; gap: 8px 22px; margin-top: 12px; }
ul.key.flat { margin-top: 0; gap: 4px 18px; }
.key > li, .key > li > a { display: flex; gap: 8px; align-items: baseline; font-size: 14px; }
.key a:hover .kn { text-decoration: underline; text-underline-offset: 3px; }
.key i { width: 10px; height: 10px; border-radius: 3px; align-self: center; background: var(--c); flex: none; }
.key small { color: var(--text-2); font-size: 13px; }
.health { display: grid; grid-template-columns: repeat(auto-fit, minmax(178px, 1fr)); gap: 10px; }
.health > li { background: var(--raise); border-radius: 12px; padding: 12px 14px; display: flex; flex-direction: column; gap: 4px; }
.health .k { display: flex; align-items: center; gap: 6px; font-size: 13.5px; color: var(--text-2); }
.health .k .ico { width: 16px; height: 16px; }
.health b { font-size: 18px; line-height: 1.25; }
.health .s { white-space: normal; font-size: 13px; }
.health .f { font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 5px; margin-top: auto; padding-top: 2px; }
.health .f .ico { width: 15px; height: 15px; }

/* Where it went: a bar each, with a mark where a usual month stands */
.cat { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; gap: 3px 12px; align-items: center; padding: 8px; margin-inline: -8px; border-radius: 12px; }
.cat:hover, .cat[aria-current] { background: var(--raise); }
.cat .tile { grid-row: span 2; }
.cat .n { font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cat .v { font-weight: 600; text-align: right; white-space: nowrap; }
.cat .v small { font-weight: 400; color: var(--text-2); font-size: 12.5px; margin-left: 6px; }
.cbar { grid-column: 2 / 4; position: relative; height: 6px; border-radius: 6px; background: var(--raise); }
.cat:is(:hover, [aria-current]) .cbar { background: var(--line); }
.cbar i { position: absolute; inset: 0 auto 0 0; border-radius: 6px; background: var(--c); }
.cbar u { position: absolute; top: -3px; bottom: -3px; width: 2px; background: var(--text); border-radius: 2px; opacity: 0.75; }

/* The month day by day: a bar each, with a slider lying unseen over them; the chosen day carries the knob */
.dhead { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.dbars { position: relative; display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); align-items: end; height: 112px; margin-top: 16px; border-bottom: 1px solid var(--line); container-type: inline-size; }
.dbars i { height: calc(var(--h) + 2px); margin-inline: 14%; border-radius: 4px 4px 0 0; background: color-mix(in oklab, var(--mark) 55%, var(--surface)); }
.dbars i.later { background: var(--line); }
.dbars i.on { position: relative; background: var(--mark); }
.dbars i.on::after { content: ""; position: absolute; left: 50%; bottom: -8px; width: 15px; height: 15px; border: 3px solid var(--surface); border-radius: 50%; background: var(--mark); transform: translateX(-50%); }
.dbars input { position: absolute; left: 0; top: 0; width: calc(100% * var(--last) / var(--n)); height: calc(100% + 14px); margin: 0; opacity: 0; cursor: pointer; appearance: none; touch-action: pan-y; }
.dbars input::-webkit-slider-thumb { appearance: none; width: calc(100cqw / var(--n)); height: 126px; }
.dbars:has(input:focus-visible) { outline: 2px solid var(--blue); outline-offset: 8px; border-radius: 4px; }
.dmarks { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); margin-top: 9px; font-size: 12.5px; color: var(--text-2); }
.dmarks span { grid-row: 1; justify-self: center; }
.dday { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; margin-top: 10px; font-size: 14px; min-height: 28px; }
.dday .link[hidden] { display: none; }
.dcats { margin: 10px 0 14px; display: grid; gap: 9px; }
.dcats li { display: grid; grid-template-columns: minmax(92px, 28%) minmax(0, 1fr) 92px; gap: 12px; align-items: center; font-size: 14px; }
.dcats .n { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dcats .v { text-align: right; }
.dcats .cbar { grid-column: auto; }
.dcats .cbar i { transition: width 180ms ease-out; }
@media (scripting: none) { .dbars input, [data-play] { display: none; } }

/* payments: who, the tag at the side, the amount; tapped, a row opens under itself */
.txday > header { display: flex; justify-content: space-between; align-items: baseline; padding: 14px 14px 4px; font-size: 13px; font-weight: 600; color: var(--text-2); }
details.tx { margin-inline: 4px; border-radius: 12px; }
details.tx[open] { background: var(--raise); }
details.tx > summary { list-style: none; cursor: pointer; display: grid; grid-template-columns: minmax(0, 1fr) 168px 104px; gap: 14px; align-items: center; min-height: 50px; padding: 5px 10px; border-radius: 12px; }
details.tx > summary::-webkit-details-marker { display: none; }
details.tx > summary:hover { background: var(--raise); }
.tx .who { display: flex; gap: 9px; align-items: center; min-height: 40px; min-width: 0; }
.tx .who b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tx .who small { color: var(--text-2); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tx .a { font-weight: 600; text-align: right; white-space: nowrap; }
.tx .pill { justify-self: start; }
.txmore { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 5px 14px; padding: 4px 14px 14px 10px; font-size: 14px; }
.txmore dt { color: var(--text-2); }
.txmore dd { overflow-wrap: anywhere; }
.pill { display: inline-flex; align-items: center; gap: 7px; min-height: 32px; max-width: 100%; padding: 0 12px 0 9px; border: 0; border-radius: 99px; font-size: 13.5px; font-weight: 500; white-space: nowrap; background: color-mix(in oklab, var(--c) var(--tag), var(--surface)); color: var(--text); cursor: pointer; }
.pill span { overflow: hidden; text-overflow: ellipsis; }
.pill .ico { width: 15px; height: 15px; color: var(--c); }
a.pill:hover, button.pill:hover { box-shadow: inset 0 0 0 1.5px color-mix(in oklab, var(--c) 60%, transparent); }
.pill.none { background: none; box-shadow: inset 0 0 0 1.5px var(--faint); }
.pill.none .ico { color: inherit; }
a.pill.none:hover { box-shadow: inset 0 0 0 1.5px var(--accent); color: var(--accent); }
.pill[aria-busy] { opacity: 0.55; cursor: progress; }
.offer { display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: center; margin: 2px 14px 8px; padding: 9px 14px; border-radius: 12px; background: var(--soft); font-size: 14px; }
.offer p { flex: 1 1 220px; }
.offer button { min-height: 32px; border: 0; padding: 0; background: none; color: var(--accent); font-weight: 600; cursor: pointer; }
.offer.bad { background: color-mix(in oklab, var(--loss) 13%, var(--surface)); }
.pop { position: absolute; z-index: 40; width: 300px; background: var(--surface); border-radius: 16px; box-shadow: var(--shadow), 0 0 0 1px var(--line); padding: 8px; }
.pop input { min-height: 42px; border: 0; background: var(--raise); font-size: 16px; margin-bottom: 6px; }
.pop ul { max-height: 300px; overflow: auto; overscroll-behavior: contain; }
.pop li button { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 42px; padding: 0 8px; border: 0; border-radius: 10px; background: none; color: var(--text); font-weight: 500; text-align: left; cursor: pointer; }
.pop li button:is(:hover, .hi) { background: var(--raise); }
.pop .tile { width: 28px; height: 28px; border-radius: 9px; }
.pop .tile .ico { width: 15px; height: 15px; }
.pop li small { margin-left: auto; color: var(--text-2); }
.scrim { display: none; }

/* holdings: name, its past year, the gain, the money, five marks; tapped, a row opens under itself */
.hrow { display: grid; grid-template-columns: minmax(0, 1.6fr) 104px 112px 124px 118px; gap: 14px; align-items: center; padding: 10px 14px; border-radius: 12px; }
.hhead { color: var(--text-2); font-size: 13px; padding-block: 0 4px; }
.hrow > .num { text-align: right; min-width: 0; }
.hrow .nm { min-width: 0; }
.hrow .nm b { display: block; line-height: 1.35; overflow-wrap: anywhere; }
.hrow small { display: block; color: var(--text-2); font-size: 13px; line-height: 1.4; font-weight: 400; }
.hrow .num b { display: block; }
details.hold1 { border-radius: 12px; scroll-margin-top: 16px; }
details.hold1 > summary { list-style: none; cursor: pointer; border-radius: 12px; }
details.hold1 > summary::-webkit-details-marker { display: none; }
details.hold1 > summary:hover, details.hold1[open] { background: var(--raise); }
.wants { font-size: 13.5px; text-align: right; color: var(--text-2); }
.wants.look { color: var(--warn); font-weight: 600; }
.wants.read { color: var(--blue); font-weight: 600; }
/* The five questions: what is asked, the answer, and where to go or what to set. */
.ask5 { list-style: none; margin: 0; padding: 0; }
.ask5 li { display: grid; grid-template-columns: minmax(0, 1fr) auto 92px; gap: 4px 14px; align-items: center; padding: 11px 0; border-top: 1px solid var(--line); }
.ask5 li:first-child { border-top: 0; }
.ask5 small, table.means small { display: block; color: var(--text-2); font-size: 13px; line-height: 1.45; font-weight: 400; }
.ask5 .ans { font-weight: 600; text-align: right; }
.ask5 .look .ans { color: var(--warn); }
.ask5 .read .ans { color: var(--blue); }
.ask5 .none :is(b, .ans) { color: var(--text-2); font-weight: 500; }
.ask5 > li > a, .ask5 summary { justify-self: end; padding: 10px 0; font-size: 14px; color: var(--blue); text-decoration: underline; text-decoration-color: var(--faint); text-underline-offset: 3px; cursor: pointer; list-style: none; text-align: right; }
.ask5 summary::-webkit-details-marker { display: none; }
.ask5 details[open] { grid-column: 1 / -1; }
.ask5 .mixf { padding: 0 0 6px; max-width: 560px; }
table.means :is(th, td) { text-align: left; vertical-align: top; white-space: normal; }
.dots { display: inline-flex; gap: 4px; justify-self: end; align-items: center; }
.dots i { width: 9px; height: 9px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--faint); }
.dots i.y { background: var(--gain); box-shadow: none; }
.dots i.n { background: var(--warn); box-shadow: none; border-radius: 2px; }
.drop { padding: 14px; border-top: 1px solid var(--line); display: flex; flex-direction: column; gap: 14px; }
.drop .two { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 26px; }
.drop .two > div { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.facts { display: flex; flex-wrap: wrap; gap: 10px 32px; font-size: 14.5px; }
.facts > div { max-width: 260px; }
.facts b { display: block; }
.facts > div > span { display: block; color: var(--text-2); font-size: 13px; }
.lines li { display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; gap: 10px; padding: 8px 0; align-items: start; font-size: 14.5px; line-height: 1.45; }
.lines li + li { border-top: 1px solid var(--line); }
.lines .ico { width: 18px; height: 18px; margin-top: 2px; }
.lines.plain li { grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
.lines.plain b, .lines.plain small { display: block; }
.lines.plain + p { margin-top: 8px; }
.spark { display: block; width: 100%; height: 30px; overflow: visible; }
.spark path { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.map { display: flex; gap: 3px; height: 190px; }
.map > div { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.map a { border-radius: 10px; padding: 9px 11px; display: flex; flex-direction: column; justify-content: space-between; background: color-mix(in oklab, var(--c) var(--tile), var(--surface)); overflow: hidden; min-height: 0; }
.map a:hover { background: color-mix(in oklab, var(--c) 40%, var(--surface)); }
.map b { font-size: 13.5px; line-height: 1.2; overflow: hidden; }
.map span { font-size: 13px; white-space: nowrap; }

/* a market row, bars to compare, news */
.mkrow { display: grid; grid-template-columns: minmax(0, 1fr) 130px 84px; gap: 16px; align-items: center; padding: 11px 0; }
.mkrow + .mkrow { border-top: 1px solid var(--line); }
.mkrow small { display: block; color: var(--text-2); font-size: 13.5px; }
.mkrow .num { text-align: right; }
.cmp { display: grid; grid-template-columns: minmax(0, 150px) minmax(0, 1fr) auto; gap: 7px 12px; align-items: center; font-size: 14px; }
.cmp i { display: block; height: 12px; border-radius: 0 4px 4px 0; background: var(--faint); min-width: 2px; }
.cmp i.a { background: var(--accent); }
.cmp b { text-align: right; min-width: 50px; }
.cmp h3 { grid-column: 1 / -1; font-size: 14px; font-weight: 600; margin-top: 8px; }
.cmp h3:first-child { margin-top: 0; }
ul.news li { padding: 11px 0; display: grid; gap: 2px; }
ul.news li + li { border-top: 1px solid var(--line); }
ul.news a { font-weight: 500; line-height: 1.4; }
ul.news a:hover { text-decoration: underline; text-underline-offset: 3px; }
ul.news small { color: var(--text-2); font-size: 13.5px; }
.sum li { display: flex; justify-content: space-between; gap: 18px; padding: 10px 0; }
.sum li + li { border-top: 1px solid var(--line); }
.sum small { display: block; color: var(--text-2); font-size: 13.5px; }
.sum b { text-align: right; white-space: nowrap; }
.sum .t { display: flex; font-size: inherit; overflow: visible; font-weight: 600; white-space: normal; }
.gauge { height: 14px; border-radius: 99px; background: var(--raise); position: relative; margin: 12px 0 4px; }
.gauge i { position: absolute; inset: 0 auto 0 0; background: var(--accent); border-radius: 99px; }
.gauge u { position: absolute; top: -5px; bottom: -5px; width: 2px; background: var(--text); }
.scale { position: relative; height: 22px; font-size: 13px; color: var(--text-2); }
.scale span { position: absolute; white-space: nowrap; }
.scale b { color: var(--text); }
.scale .edge { translate: -50% 0; }
.leftout { border-top: 1px solid var(--line); margin-top: 8px; padding-top: 10px; font-size: 14px; line-height: 1.5; }
.leftout.flat { border-top: 0; margin-top: 0; padding-top: 0; }
.leftout b { color: var(--text); font-weight: 600; }
.leftout h3 { font-size: 14px; font-weight: 600; margin-bottom: 4px; }
.leftout li { color: var(--text-2); padding: 3px 0 3px 14px; position: relative; }
.leftout li::before { content: ""; position: absolute; left: 2px; top: 13px; width: 5px; height: 5px; border-radius: 50%; background: var(--faint); }
.ticklist { margin: 8px 0 14px; }
.ticklist li + li { border-top: 1px solid var(--line); }
.ticklist label.check { min-height: 52px; padding: 6px 0; }
.ticklist small { display: block; font-size: 12.5px; color: var(--text-2); }
.ticklist .fig { margin-left: auto; }
.flash details { margin-top: 6px; font-size: 13.5px; }
.flash summary { cursor: pointer; }
.flash details p { margin-top: 4px; overflow-wrap: anywhere; }
dl.rules { font-size: 14.5px; line-height: 1.55; }
dl.rules dt { font-weight: 600; }
dl.rules dd { color: var(--text-2); margin-bottom: 14px; max-width: 68ch; text-wrap: pretty; }

/* the pages behind a page: what each holds, in a word */
.morelist { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 2px 24px; }
.morelist a { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; padding: 10px; margin-inline: -10px; border-radius: 12px; }
.morelist a:hover { background: var(--raise); }
.morelist b { display: block; }
.morelist small { color: var(--text-2); font-size: 13.5px; line-height: 1.4; display: block; }
.morelist .ico { width: 17px; height: 17px; color: var(--faint); }

/* settings */
.srow { display: flex; align-items: center; gap: 14px; justify-content: space-between; padding: 10px 0; }
.srow + .srow { border-top: 1px solid var(--line); }
.srow > span:first-child { min-width: 0; font-weight: 500; }
.srow .with { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 0 10px; align-items: start; }
.srow .with > .ico { width: 18px; height: 18px; margin-top: 2px; }
.srow .unit { display: flex; align-items: center; gap: 8px; flex: none; }
.srow .unit > .muted { min-width: 48px; }
.srow > .muted.sm { white-space: nowrap; flex: none; }
.srow .acts { display: flex; gap: 6px; flex: none; }
.srow small { display: block; color: var(--text-2); font-size: 13.5px; font-weight: 400; }
label.srow { cursor: pointer; font-size: 15px; color: var(--text); }
input.sw1 { appearance: none; flex: none; width: 46px; min-height: 28px; height: 28px; padding: 0; border: 0; border-radius: 99px; background: var(--faint); position: relative; cursor: pointer; transition: background-color 150ms ease-out; }
input.sw1::after { content: ""; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: #fff; transition: translate 150ms ease-out; }
input.sw1:checked { background: var(--accent); }
input.sw1:checked::after { translate: 18px 0; }
input.lim { width: 84px; text-align: right; }

/* the question box: typed at the foot of every page, answered right above it */
.askbox { position: fixed; z-index: 18; left: calc(50% + 110px); translate: -50% 0; bottom: 18px; width: min(620px, calc(100vw - 32px)); background: var(--surface); border-radius: 26px; box-shadow: var(--shadow), 0 0 0 1px var(--line); transition: transform 200ms ease-out; }
.askbox.open { box-shadow: var(--shadow), 0 0 0 1.5px var(--accent); }
.askbox > form.q { display: flex; align-items: center; gap: 10px; padding: 6px 7px 6px 18px; }
.askbox > form.q > .ico { color: var(--accent); }
.askbox input[name="question"] { flex: 1; min-height: 40px; border: 0; background: none; outline: 0; padding: 0; font-size: 16px; }
.askbox input::placeholder { color: var(--text-2); opacity: 1; }
.askbox > form.q button { width: 40px; height: 40px; border: 0; border-radius: 50%; display: grid; place-items: center; background: var(--raise); color: var(--text-2); cursor: pointer; }
.askbox > form.q button .ico { rotate: -90deg; }
.askbox > form.q:has(input:not(:placeholder-shown)) button { background: var(--accent); color: var(--on-accent); }
.thread { display: none; max-height: min(58dvh, 520px); overflow: auto; overscroll-behavior: contain; padding: 14px 18px 12px; border-bottom: 1px solid var(--line); }
.askbox.open .thread { display: flex; flex-direction: column; gap: 12px; }
.thread .th-top { display: flex; justify-content: space-between; align-items: center; color: var(--text-2); font-size: 13.5px; }
.thread .th-top button { width: 34px; height: 34px; display: grid; place-items: center; border: 0; background: none; color: inherit; border-radius: 10px; cursor: pointer; }
.thread .th-top button:hover { background: var(--raise); }
.bubq { align-self: flex-end; background: var(--soft); border-radius: 16px 16px 4px 16px; padding: 9px 14px; max-width: 85%; overflow-wrap: anywhere; }
.buba { align-self: flex-start; max-width: 94%; background: var(--raise); border-radius: 16px 16px 16px 4px; padding: 11px 15px; display: grid; gap: 6px; font-size: 15px; line-height: 1.5; }
.buba .cite { display: none; }
.buba a.link { justify-self: start; }
.wait { display: flex; gap: 5px; padding: 4px 0; }
.wait i { width: 7px; height: 7px; border-radius: 50%; background: var(--text-2); animation: waiting 0.6s infinite alternate; }
.wait i:nth-child(2) { animation-delay: 0.2s; } .wait i:nth-child(3) { animation-delay: 0.4s; }
@keyframes waiting { to { opacity: 0.15; } }

@container (min-width: 560px) { .vb-n { display: none; } .vb-w { display: block; } }
/* The drawing scales with its card, so its words are set smaller or larger to read the same at any width. */
@container (min-width: 400px) and (max-width: 559px) { .chart .tick { font-size: 10px; } .chart .endlabel { font-size: 10.5px; } }
@container (min-width: 560px) and (max-width: 700px) { .chart .tick { font-size: 13px; } .chart .endlabel { font-size: 14px; } }
@container (min-width: 900px) { .chart .tick { font-size: 10px; } .chart .endlabel { font-size: 10.5px; } }
:root { --hp: 120px; --hv: 130px; }
@media (max-width: 1100px) {
  .grid12 > :is(.c8, .c7, .c6, .c5, .c4) { grid-column: span 12; }
  .sticky { position: static; }
  .board { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .hrow { grid-template-columns: minmax(0, 1fr) 112px 112px; }
  .hrow > .x { display: none; }
  /* Under its row, and only when it asks for something. */
  .hrow > .wants { grid-column: 1 / -1; text-align: left; margin-top: -8px; }
  .hrow > .wants.none, .hhead > .wants { display: none; }
}
@media (max-width: 860px) {
  :root { --hp: 84px; --hv: 96px; }
  .shell { display: block; }
  .rail { display: none; }
  main { padding: max(14px, env(safe-area-inset-top)) 16px 168px; }
  main.quiet { padding-bottom: 96px; }
  .tabs { position: fixed; z-index: 20; inset: auto 0 0; display: grid; grid-template-columns: repeat(5, 1fr); background: var(--surface); box-shadow: 0 -1px 0 var(--line); padding-bottom: env(safe-area-inset-bottom); }
  .tabs a { min-height: 60px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; font-size: 12.5px; font-weight: 500; color: var(--text-2); }
  .tabs a[aria-current="page"] { color: var(--accent); font-weight: 600; }
  .tabs a:focus-visible { outline-offset: -4px; }
  .top { align-items: flex-start; gap: 10px; }
  .top h1 { font-size: 21px; }
  .top-act { gap: 4px; }
  .env { display: none; }
  .total { font-size: 36px; }
  .grid12, .stack, .page { gap: 12px; }
  .sec, .card { padding: 16px; }
  .subnav { margin-inline: -16px; padding-inline: 16px; }
  .board { grid-template-columns: minmax(0, 1fr); }
  .health { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .health > li:last-child:nth-child(odd) { grid-column: span 2; }
  .morelist { grid-template-columns: minmax(0, 1fr); }
  .figs { gap: 10px 26px; }
  details.tx > summary { grid-template-columns: minmax(0, 1fr) auto; gap: 2px 12px; padding-block: 8px; }
  .tx .who { grid-row: span 2; flex-direction: column; align-items: flex-start; justify-content: center; gap: 0; }
  .tx .who :is(b, small) { max-width: 100%; }
  .tx .a { grid-column: 2; grid-row: 1; }
  .tx .pill { grid-column: 2; grid-row: 2; justify-self: end; min-height: 30px; font-size: 13px; }
  .pop { position: fixed; inset: auto 0 0 !important; width: auto; border-radius: 20px 20px 0 0; padding: 14px 14px calc(14px + env(safe-area-inset-bottom)); }
  .pop ul { max-height: 48dvh; }
  .pop li button { min-height: 48px; }
  .scrim { display: block; position: fixed; inset: 0; z-index: 30; background: rgb(10 14 18 / 0.45); }
  .hrow { gap: 10px; grid-template-columns: minmax(0, 1fr) 78px 96px; }
  .ask5 li { grid-template-columns: minmax(0, 1fr) auto; }
  .ask5 > li > a, .ask5 details { grid-column: 1 / -1; justify-self: start; }
  .ask5 > li > a, .ask5 summary { padding: 6px 0; text-align: left; justify-self: start; }
  .ask5 details[open] { justify-self: stretch; }
  table.means thead { display: none; }
  table.means tr { display: block; padding: 10px 0; border-bottom: 1px solid var(--line); }
  table.means tr:last-child { border-bottom: 0; }
  table.data.means :is(th, td) { display: block; border: 0; padding: 2px 0; }
  table.data.means th { font-weight: 600; }
  table.means td:nth-child(3) { color: var(--text-2); }
  .drop .two { grid-template-columns: minmax(0, 1fr); gap: 14px; }
  .map { height: auto; flex-direction: column; }
  .map > div { flex-direction: row; width: 100% !important; height: max(46px, calc(var(--of) * 400px)); }
  .map a { height: auto !important; padding: 8px 9px; min-width: 0; flex: var(--part) 1 0; }
  .map b { font-size: 13px; }
  .mkrow { grid-template-columns: minmax(0, 1fr) 84px 66px; gap: 10px; }
  .cmp { grid-template-columns: minmax(0, 112px) minmax(0, 1fr) auto; }
  .askbox { left: 12px; right: 12px; width: auto; translate: none; bottom: calc(68px + env(safe-area-inset-bottom)); }
  .askbox.away:not(.open) { transform: translateY(150px); }
  .thread { max-height: 56dvh; }
}
.chart { transition: opacity 120ms ease-out; }
.chart[aria-busy] { opacity: 0.5; }
/* On paper or as a PDF: the sheet alone, black on white, with its figures even when amounts are hidden on screen. */
@media print {
  :root, :root[data-theme="dark"], :root:not([data-theme="light"]) { color-scheme: light; --bg: #fff; --rail: #fff; --surface: #fff; --raise: #fff; --line: #bbb; --faint: #999; --soft: #fff; --text: #000; --text-2: #444; --accent: #000; --gain: #000; --loss: #000; --warn: #000; }
  .rail, .top, .tabs, .skip, .askbox, .subnav, .backbar, .noprint { display: none !important; }
  .shell { display: block !important; }
  main { max-width: none; padding: 0; }
  .page, .page:not(.full) { max-width: none; gap: 14px; }
  .sec, .card, .panel { box-shadow: none !important; padding-inline: 0; }
  .sec, table.data tr { break-inside: avoid; }
  .panel { border-radius: 0; overflow: visible; }
  .panel, .meters, details.ordm > summary, .wk .wk-changes { margin-inline: 0 !important; }
  /* What is filled on screen is outlined by its words alone on paper, whether or not backgrounds are printed. */
  :is(button, .btn, .btn-line, .fchip, .range a, .pill, .flash) { background: none !important; color: #000 !important; }
  .page.taxsheet { gap: 9px; }
  .sheet-id { margin-top: 22px; }
  .taxsheet .recon > div, .taxsheet .sheet-q li { padding-block: 4px; }
  .taxsheet .panel table.data :is(th, td) { padding-block: 3px; }
  .taxsheet :is(.recon dt, .recon dd, .sheet-q li) { font-size: 12.5px; }
  .taxsheet :is(.recon dt small, table.data small) { font-size: 11px; }
  [data-hide] :is(.total, .fig, .r .v, .val, .recon dd, table.data .n, .money) { color: #000 !important; -webkit-text-fill-color: #000; background: none; filter: none; }
}
@page { margin: 14mm; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; } }
`;
