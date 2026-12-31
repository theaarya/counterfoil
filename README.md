# Counterfoil

See a whole household's money in one private place: net worth, spending, investments and tax, worked out again every night.

Counterfoil is for families in India whose money sits in several banks, brokers, deposits and drawers. It runs on your own computer or your own Cloudflare account. There is no Counterfoil server, so your figures stay with you.

**[See what it does](https://counterfoil.aaryashah.dev)**: four screens, and a demo to click through. The family and every figure in it are invented.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.jpg">
  <img src="docs/screenshots/home-light.jpg" alt="Home: net worth over a year, spending against a usual month, and a list of what needs attention">
</picture>

Every person, account and amount in the screenshots is made up. Nothing here is financial or tax advice.

## What you get

| Question | Where | What it shows |
|---|---|---|
| How much do we have, and what needs me today? | **Home** | Net worth for one person or the family, then a short list: idle cash, bills, renewals, tax lines, anything that stopped updating |
| Where does the money go? | **Spending** | This month against a usual one, what was spent, what came in, every payment with its tag, and what is left over |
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

```sh
npm run mine       # then open http://localhost:8787/settings/connect
```

Your data goes into a separate local database and never mixes with the sample. **Add your money** takes it in three ways, and you can mix them:

| You have | Easiest way | What it gives |
|---|---|---|
| Mutual funds, anywhere | The CAS (consolidated account statement) PDF from CAMS or KFintech | Every fund with every buy and sale |
| Shares, ETFs and demat funds at any broker | The eCAS PDF that NSDL or CDSL emails each month | What you hold |
| Zerodha, Groww, Upstox, Fyers, Tickertape | Sign in on their own site | Holdings, read again every night |
| Angel One, Dhan, ICICI Direct, HDFC Securities, Kotak, Motilal Oswal, Sharekhan, 5paisa and others | The eCAS, or the broker's holdings file | What you hold |
| US shares | A holdings file from Vested or another app, or sign in to INDmoney from your own computer (⚠ on your own domain it may refuse, see [Connections](#connections)) | What you hold, in dollars |
| Any bank | The account statement as CSV, Excel or PDF. If it doesn't name the account, type the last 4 digits after the bank | Payments, and the balance where the file shows one |
| Deposits, gold, cash, EPF, property, loans, insurance | Typed in under **Wealth** | Value by the rate you enter |

![Add your money: a file, a sign-in, or by email](docs/screenshots/connect.jpg)

When you have added what you have, press **Work out the figures now**. On your own computer nothing runs by itself at night, so press it again whenever you want fresh prices.

- **PDFs are opened in your browser.** The password never leaves your device. Your name, PAN and email are dropped from a CAS there too.
- **Nothing is counted twice.** The same file can be added again, periods can overlap, and a fund that is in both a CAS and a broker sign-in counts once.
- **Rows that can't be proved are refused.** A statement whose balances don't add up is turned away with a reason.

### From files, by command

For many files at once, `npm run import` reads folders. Copy `imports.example.json` to `imports/accounts.json`, describe your people and accounts (keep one person with the id `me`), and put each account's unlocked files in `imports/<account id>/`. It takes `zerodha_tradebook` (CSV), `sbi_xlsx` and `dcb_pdf`; for every other format use the page. `imports/` is ignored by git.

## Connections

- **Sign-ins** use each company's official MCP server: [INDmoney](https://www.indmoney.com/mcp), Zerodha, Groww, Upstox, Fyers and Tickertape. Counterfoil calls only tools that read holdings. Some end the sign-in after a day (Fyers) or up to a week (Zerodha); what you hold then stays as last read until you sign in again. If a new sign-in fails, the one you had stays in use for as long as the company accepts it. Check each one's terms: INDmoney's [allow](https://www.indmoney.com/terms-of-services) personal, non commercial use.
- ⚠ **Not yet tried with real accounts:** the Zerodha, Groww, Upstox, Fyers and Tickertape sign-ins. A broker may also refuse an address it doesn't know. The files work either way. If one fails, please open an issue with the message shown, and no account details.
- ⚠ **INDmoney may refuse your own domain.** On 28 December 2026 its registration turned one away with "Unapproved redirect URI", and accepted a `localhost` address. A whole sign-in from `localhost` hasn't been tried since. If it refuses yours, use a holdings file for US shares, or ask INDmoney to approve your address; index returns and analyst views, which only INDmoney gives, stay empty.
- **Banks** have no sign-in. In India live bank data goes through account aggregators, which serve registered companies only. Use statements, or have them emailed to you.
- **Another broker with an MCP server** is an entry in [`src/sources/connection.ts`](src/sources/connection.ts), if its server registers apps by itself.

### Statements by email

Once Counterfoil runs on your domain (below), statements can come in by themselves:

1. In Cloudflare, open **Email Routing** for your domain and send an address that is hard to guess, such as `statements-7f3k@your-domain`, to the `counterfoil` Worker.
2. In Gmail, add that address under **Forwarding**. Gmail's code shows up on the **Add your money** page.
3. Make a Gmail filter for your banks' and CAS emails that forwards to it.

Each attachment waits on the page until you open it, since anyone who learns the address could write to it. Counterfoil never reads your mailbox. Files up to 1.9 MB are kept, 40 at a time, and deleted once added or dropped.

## How it works

```
 files and email     brokers (read only)    public market data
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

- It never moves money or places an order. Connections call only tools that read holdings ([`src/sources/brokers.ts`](src/sources/brokers.ts), [`src/indmoney/client.ts`](src/indmoney/client.ts)).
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

1. Create a D1 database and a KV namespace, and a Cloudflare Access application for your domain that lets in your email only. Let `/mcp`, `/oauth/*` and `/.well-known/*` skip Access, since they check access themselves.
2. Replace every `<placeholder>` in [`wrangler.jsonc`](wrangler.jsonc).
3. Create the tables and deploy:

   ```sh
   npx wrangler d1 migrations apply DB --remote --env prod
   npx wrangler deploy --env prod
   ```

4. Optional secret, set with `npx wrangler secret put <NAME> --env prod`:

   | Name | For |
   |---|---|
   | `GEMINI_API_KEY` | Sorting public headlines with a model. Without it, rules sort them |

Deploy `prod` only. `dev` and `mine` have no sign in and answer to your own computer only. `demo` is for showing the app to others: a front page and plain files of an invented family's pages, with no code or database behind them. To put it on an address of yours: `npx wrangler deploy --env demo --domain <your-demo-domain>`.

## Commands

| Command | What it does |
|---|---|
| `npm run sample`, `npm run dev` | Fill and open the app with made up data |
| `npm run import`, `npm run mine` | Fill and open the app with your own data |
| `npm run demo` | Build and open the view only demo: invented family, no database |
| `npm test` | All tests |
| `npm run typecheck` | Types |
| `npm run eval` | The checks on AI notes alone |
| `npm run lab` | Run the rule lab again and rewrite its reports |

## Limits

- Tax covers people resident in India for 2026-27. Places marked ⚠ in the code need a chartered accountant.
- The backtests cover one 19 year period and two countries. The fund test uses only funds that still exist.
- AI notes appear only on Cloudflare, since the model runs there. The checks catch wrong numbers, bad citations and listed advice words. They can't catch every misleading sentence.
- Some market sources are unofficial or for personal use only. Read their terms before any other use. They are listed in [`src/markets/sources.ts`](src/markets/sources.ts).
- Broker sign-ins are stored in your database as issued, so keep access to that database tight.
- The CAS reader is tested on made up statements only. MF Central statements, and PDFs saved again or printed to PDF, are not read. An old `.xls` file has to be saved as `.xlsx` first.
- A holdings file or sign-in gives value and gain. A yearly return and the tax on a sale need trades: a CAS from CAMS or KFintech, or a tradebook.
- Interest rates are shown as the bank states them, not as the slightly higher yield that compounding gives.

## Who built it

Built by Aarya Shah.

## Licence

[AGPL-3.0](LICENSE). You can use, change and share it. If you run a changed version as a service for others, you share your changes too.

The fonts keep their own licence ([`public/fonts/OFL.txt`](public/fonts/OFL.txt)). Fund holdings come from Capital Friends' open data (CC BY 4.0), credited in the app. CAS statements are read with [casparser-js](https://www.npmjs.com/package/@chikatina/casparser-js) (MIT).
