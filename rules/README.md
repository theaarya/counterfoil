# Rulebook

Every rule counterfoil uses to suggest an action is listed here with its evidence. A rule reaches the app only when its
row says **Use**. The numbers come from `npm run lab` (reports in `reports/`, on public data from 2007-07 to
2026-10, a notional ₹20,000 monthly SIP, today's tax rules). The reports are regenerated, not edited.

These are rules of thumb tested on past data. They describe; they are not personal advice.

## Verdicts

| Rule | Verdict | Evidence (after tax, against a fixed mix with new money only) | Report |
|---|---|---|---|
| Keep a fixed mix and steer each month's new money to the sleeves below target | **Use** | The base the others are measured against. Never sells, pays no tax along the way | [allocation](reports/allocation.md) |
| Sell back to target once a year if a sleeve is 5+ points off | **Use, as a safety net only** | +1.7% over the whole period, 3 sales in 19 years; −0.9% median on shuffled history. New money does almost all the work | [allocation](reports/allocation.md) |
| Tilt new equity money toward whichever of India and the US rose more (± 10 or ± 20 points) | **Don't use** | Looks like +4.5% / +9.6%, but against a fixed mix holding the same average US share it is −2.0% / −2.5%. The gain was just "more US", not timing | [allocation](reports/allocation.md) |
| Skip a sleeve's new money while it is below its 10-month average | **Don't use** | −10.3%; behind in all three periods; ahead on 4% of shuffled paths | [allocation](reports/allocation.md) |
| Put all equity in the 12-month leader, selling to switch | **Don't use** | −10.3% with ₹14.8L tax paid; −25% to +8% depending on lookback and a month's delay | [allocation](reports/allocation.md) |
| Sell a sleeve to debt below its 10-month average (Faber) | **Don't use** | Worst fall −14% instead of −37%, but −20.5% wealth and 94 months with a sale. You hold through market-wide falls, so the cost buys nothing you want | [allocation](reports/allocation.md) |
| Hold half the SIP back and add it when the Nifty is near or below its 200-day EMA | **Show as information, not an action** | Median difference −0.19% to +0.49% over 5–10 years; ahead in 41–72% of windows. Too small to act on | [ema-topup](reports/ema-topup.md) |
| Each March, book long-term equity gains up to the ₹1.25L exemption and buy back | **Use** | +1.4% to +1.6% (₹2.1L at this SIP). The exemption is per person per year, so it grows with the portfolio and with each family member who holds equity | [harvest](reports/harvest.md) |
| Review a fund that trailed its index in 9+ of its last 12 rolling 3-year windows | **Don't use as a reason to switch** | Flagged large-cap funds trailed over the next 3 years 47% of the time, others 52%: no persistence. Survivorship makes even this look kinder than it was ⚠ | [fund-review](reports/fund-review.md) |

## What the app does with this

- **Mix.** Shows the family's mix against a target and where the next SIP should go. It sells only when a sleeve is 5+ points off at the April check.
- **US share.** Fixed, not timed. Over 2007–2026 more US meant more wealth and smaller falls (rupee terms). That is one period, so the share is a choice you make, not something the app forecasts. See the grid in the allocation report.
- **Gold.** Each 5 points of gold cut the worst fall by about 3 points, and in this period also added a little wealth.
- **200-day EMA.** Shown on Markets with what it means. No "add more" card.
- **Mood.** Fear, calm and news tone are shown as background, never as a signal. VIX against its own past year, US from 1990, price only: a year after the most fearful tenth of days the S&P 500's median was +16.7% against +11.9% for any day, but it was up 75% of the time against 81%; the calmest tenth was close to any day. India from 2008: +12.8% against +10.3%, from only 11 separate periods (tested 2026-12-20, outside the lab).
- **Harvesting.** A card each February and March with the rupees of tax it saves, per person.
- **Funds.** A fund trailing its index is shown, not turned into a "switch" card. Switch cards come from costs, which are certain: a regular plan where a direct plan exists, or a much higher expense than other funds on the same index. An index fund is judged on how closely and how cheaply it follows its index.

## Sources

- Vanguard, [How to invest your next dollar](https://corporate.vanguard.com/content/corporatesite/us/en/corp/vemo/how-to-invest-your-next-dollar.html): steer new money to the underweight sleeve before selling.
- Ibbotson & Kaplan (2000), [Does asset allocation policy explain 40, 90, or 100 percent of performance?](https://rpc.cfainstitute.org/research/financial-analysts-journal/2000/does-asset-allocation-policy-explain-40-90-or-100-percent-of-performance)
- AQR, [A century of evidence on trend-following investing](https://www.aqr.com/Insights/Research/Journal-Article/A-Century-of-Evidence-on-Trend-Following-Investing), and [Market timing: sin a little](https://www.aqr.com/-/media/AQR/Documents/Insights/White-Papers/Market-Timing-Sin-a-Little.pdf): trend rules help most on futures with low costs and no tax; on taxed SIPs here they cost more than they saved.
- Morningstar, [Mind the Gap 2026](https://www.morningstar.com/content/cs-assets/v3/assets/blt9415ea4cc4157833/blt852a4301adc2f5db/6a7373d51f7b5ae2da78e1e8/US_Mind_the_Gap_2026.pdf): investors who move money around earn less than the funds they hold.

## Limits ⚠

- One country pair, one 19-year period. India-vs-US leadership switched only a few times, so no test here can prove a timing rule works; it can only show when one did harm.
- Today's tax rules are applied to every year. Before 2018 Indian equity gains held over a year were tax free; before 2024 rates were different.
- The US series is the whole US market from Ken French's data in rupees, less 0.6% a year for fees and dividend withholding and 0.25% each way for conversion. It is not a specific fund.
- Fund review uses only funds alive today.
