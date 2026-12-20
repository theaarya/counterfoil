# Counterfoil

See a whole household's money in one private place: net worth, spending, investments and tax, worked out again every night.

Counterfoil is for families in India whose money sits in several banks, brokers, deposits and drawers. It runs on your own computer or your own Cloudflare account. There is no Counterfoil server, so your figures stay with you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.jpg">
  <img src="docs/screenshots/home-light.jpg" alt="Home: net worth over a year, spending against a usual month, and a list of what needs attention">
</picture>

Every person, account and amount in the screenshots is made up. Nothing here is financial or tax advice.

## What you get

| Question | Where | What it shows |
|---|---|---|
| How much do we have, and what needs me today? | **Home** | Net worth for one person or the family, then a short list: idle cash, bills, renewals, tax lines, anything that stopped updating |
| Where does the money go? | **Spending** | This month against a usual one, every payment with its tag, and what is left over |
| Are my investments worth it? | **Wealth** | Your return beside the same money, on the same days, in a Nifty 50 fund. Five plain checks on each holding |
| What is the market doing? | **Markets** | Trend, mood, price against earnings, who is buying, and interest rates, one line each |
| How much tax will we owe? | **Tax** | Each person under both regimes, what is due and when, tax free gains left, and a sheet to print for your CA |
| Anything else | **Ask** | Type a question at the foot of any page. Amounts are answered by code, never by a model |

| Spending | Wealth |
|---|---|
| ![Spending: the month against a usual one, payments with tags, and where it went](docs/screenshots/spending.jpg) | ![Wealth: investments beside the same money in a Nifty 50 fund](docs/screenshots/wealth.jpg) |
| **Markets** | **Tax** |
| ![Markets: one line per question, indices and interest rates](docs/screenshots/markets.jpg) | ![Tax: each person under both regimes, with dates](docs/screenshots/tax.jpg) |

It works as well on a phone, in light or dark:

<p>
  <img src="docs/screenshots/phone-home.jpg" width="32%" alt="Home on a phone">
  <img src="docs/screenshots/phone-spending.jpg" width="32%" alt="Spending on a phone">
  <img src="docs/screenshots/phone-wealth.jpg" width="32%" alt="Wealth on a phone">
</p>

## Try it in a few minutes

You need [Node](https://nodejs.org) 22.13 or newer and git. You don't need any account.

```sh
git clone https://github.com/theaarya/counterfoil.git
cd counterfoil
npm ci
npm run sample     # fills a local database with a made up family, about a minute
npm run dev        # then open http://localhost:8787
```

Markets fills after a nightly run. To start one now, leave `npm run dev` running and, in a second terminal:

```sh
curl http://localhost:8787/cdn-cgi/handler/scheduled
```

It reads public market sources for about a minute. Reload the page when it is done.

To start over, stop the app, delete the `.wrangler` folder and run `npm run sample` again.

## Use your own data, on your computer

Your data goes into a separate local database and never mixes with the sample.

1. Describe your people and accounts:

   ```sh
   mkdir -p imports
   cp imports.example.json imports/accounts.json
   ```

   Edit `imports/accounts.json`. Keep one person with the id `me`. `imports/` is ignored by git.

2. Put each account's files in a folder named after its id, such as `imports/broker/`. Unlock any file that has a password first.

   | `format` | File |
   |---|---|
   | `zerodha_tradebook` | Tradebook CSV from Zerodha Console, shares or funds |
   | `sbi_xlsx` | SBI account statement, `.xlsx` |
   | `dcb_pdf` | DCB Bank account statement, `.pdf` |

3. Import, start the app and start a nightly run:

   ```sh
   npm run import     # safe to run again: rows already there are left out
   npm run mine       # then open http://localhost:8787
   curl http://localhost:8787/cdn-cgi/handler/scheduled     # in a second terminal
   ```

Deposits, gold, cash, EPF, property, loans and insurance are typed in under **Wealth**. On your own computer nothing runs by itself at night, so use the `curl` line whenever you want fresh prices.

Another bank needs one small parser in [`src/importers`](src/importers) that returns the same rows as [`sbi.ts`](src/importers/sbi.ts).

## Live connections

- **INDmoney** is built in through its official [MCP server](https://www.indmoney.com/mcp). You sign in on their site, and Counterfoil asks for read access only. Connect it under Settings. Their [terms](https://www.indmoney.com/terms-of-services) allow personal, non commercial use.
- **Banks** have no live connection here. If you have a source of your own that you are allowed to use, the database already has a place for it: store accounts and rows with `source = 'linked'` and add the connection beside INDmoney in [`src/sources`](src/sources).

## How it works

```
 your statements    INDmoney (read only)    public market data
        \                  |                  /
         v                 v                 v
      nightly run: one small step per source, each with its own retry
                           |
                           v
      one SQLite database (Cloudflare D1): units, prices, net worth, tax
            |                    |                        |
            v                    v                        v
     rules and tax        fact sheet, a model,      MCP server, so your own
     worked out in code   then checks in code       AI assistant can read it
            \                    |
             v                   v
        web app: server rendered, works without scripts
```

It is one Cloudflare Worker in TypeScript, made to fit the Workers Free plan. Money is kept as whole paise. Tests run the real database migration.

## What it decides, and what it refuses to do

- It never moves money or places an order. Connections use an allowlist of read tools ([`src/indmoney/client.ts`](src/indmoney/client.ts)).
- It does not forecast prices.
- It suggests a step only when a rule passed a backtest, or when the gain is plain arithmetic such as idle cash, fees or tax saved. Each suggestion shows its rule, its cost and what would change it.
- A model may write short notes from a sheet of percentages and headlines. The sheet has no rupee amounts, names or account numbers. Code then drops any line whose number is not in the facts it cites, that cites nothing, or that uses advice words ([`src/ai/check.ts`](src/ai/check.ts)). An answer to a typed question may keep one kind of line without a citation: a plain one with no figure in it.

### The rule lab

`npm run lab` tests common investing rules on public data from July 2007 to October 2026, after tax, against a fixed mix funded with new money only.

| Rule | Verdict | Result |
|---|---|---|
| Keep a fixed mix, send new money to what is below target | Kept | The base the others are measured against |
| Sell back to target once a year if 5 or more points off | Kept as a safety net | +1.7% over the period, 3 sales in 19 years |
| Book equity gains up to the ₹1.25L exemption each March | Kept | +1.4% to +1.6% |
| Hold money back and add it when the Nifty dips | Information only | Median difference of -0.19% to +0.49% |
| Tilt new money to whichever of India and the US rose more | Dropped | Trailed a fixed mix with the same US share by 2.0% to 2.5% |
| Skip new money while below the 10 month average | Dropped | -10.3% |
| Put all equity in the 12 month leader | Dropped | -10.3%, after ₹14.8L of tax |
| Sell to debt below the 10 month average | Dropped | Smaller falls, but 20.5% less wealth |
| Switch out of a fund because it trailed its index | Dropped | Flagged funds trailed later 47% of the time, the others 52% |

The evidence is in [`rules/README.md`](rules/README.md) and the full reports in [`rules/reports`](rules/reports).

## Run it every night on Cloudflare

This puts Counterfoil on your own domain, behind your own sign in, with a run at 8 am India time. ⚠ These steps have not been tested from a fresh copy of this repository.

1. Create a D1 database and a KV namespace, and a Cloudflare Access application for your domain that lets in your email only. Let `/mcp`, `/oauth/*`, `/.well-known/*` and `/ingest/invoice` skip Access, since they check access themselves.
2. Replace every `<placeholder>` in [`wrangler.jsonc`](wrangler.jsonc).
3. Create the tables and deploy:

   ```sh
   npx wrangler d1 migrations apply DB --remote --env prod
   npx wrangler deploy --env prod
   ```

4. Optional secrets, each set with `npx wrangler secret put <NAME> --env prod`:

   | Name | For |
   |---|---|
   | `INGEST_TOKEN` | Posting invoices to `/ingest/invoice` |
   | `GEMINI_API_KEY` | Sorting public headlines with a model. Without it, rules sort them |
   | `VAPID_PRIVATE_KEY` | Phone notifications. `npm run push:keys` makes and sets it |

Only deploy `prod`. The other two environments have no sign in and answer to your own computer only.

## Commands

| Command | What it does |
|---|---|
| `npm run sample`, `npm run dev` | Fill and open the app with made up data |
| `npm run import`, `npm run mine` | Fill and open the app with your own data |
| `npm test` | All tests |
| `npm run typecheck` | Types |
| `npm run eval` | The checks on AI notes alone |
| `npm run lab` | Run the rule lab again and rewrite its reports |

## Limits

- Tax covers people resident in India for 2026-27. Places marked ⚠ in the code need a chartered accountant.
- The backtests cover one 19 year period and two countries. The fund test uses only funds that still exist.
- AI notes appear only on Cloudflare, since the model runs there. The checks catch wrong numbers, bad citations and listed advice words. They can't catch every misleading sentence.
- Some market sources are unofficial or for personal use only. Read their terms before any other use. They are listed in [`src/markets/sources.ts`](src/markets/sources.ts).
- The INDmoney sign in is stored in your database as issued, so keep access to that database tight.
- Statements are imported with a command. There is no upload page.

## Who built it

Built by Aarya Shah.

## Licence

[AGPL-3.0](LICENSE). You can use, change and share it. If you run a changed version as a service for others, you share your changes too.

The fonts keep their own licence ([`public/fonts/OFL.txt`](public/fonts/OFL.txt)). Fund holdings come from Capital Friends' open data (CC BY 4.0), credited in the app.
