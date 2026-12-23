import type { FC } from "hono/jsx";

// What every figure on the analysis pages means, how to read it, and how it is worked out: every
// figure needs a line saying how to read it. One place, so each page says the same thing. Ranges are the common rules
// of thumb; they describe, they don't forecast.

export interface Term {
  name: string;
  what: string;
  read: string;
  how: string;
}

export const TERMS = {
  // Trend (indices and holdings)
  ema200: {
    name: "200-day average",
    what: "Price against its 200-day exponential moving average, the line most investors use for the long-term trend.",
    read: "Above 0: long-term uptrend. Below 0: downtrend. Within ±2%: sitting on the line, where long-term buyers often add.",
    how: "Price ÷ 200-day EMA − 1. The EMA weights recent days more than a plain average.",
  },
  rsi: {
    name: "RSI",
    what: "Momentum: how hard the price moved over the last 14 days, on a 0 to 100 scale.",
    read: "Under 30: oversold, fell fast and often bounces. 30 to 70: normal. Over 70: overbought, rose fast and often cools.",
    how: "Average gain ÷ average loss over 14 days, scaled to 0–100.",
  },
  high: {
    name: "High",
    what: "How far the price is below its highest close of the past 52 weeks (one year).",
    read: "0 to −5%: near the top. −10%: a correction. −20% or worse: a bear market for it.",
    how: "Price ÷ highest close in 52 weeks − 1.",
  },
  direction: {
    name: "Direction",
    what: "The trend the code reads from five standard checks: price vs its 200-day average, 50-day vs 200-day average, price vs 50-day, 3-month change and RSI.",
    read: "Each ✓ counts +1, each ✗ −1. Nearly all ✓: strong uptrend. Mostly ✓: uptrend. Mixed: sideways. Mostly ✗: downtrend. The dots show the five checks in that order.",
    how: "Net count ÷ checks with data: 0.7 and over strong, 0.3 and over a trend, in between sideways.",
  },
  cross: {
    name: "50-day vs 200-day",
    what: "The 50-day average price against the 200-day average.",
    read: "50-day above: the medium-term trend is up (a 'golden cross' when it crosses over). Below: down (a 'death cross').",
    how: "50-day simple average ÷ 200-day simple average − 1.",
  },
  sma50: {
    name: "50-day",
    what: "Price against its 50-day average, the medium-term trend line.",
    read: "Above: recent buying is holding. Below: the last two months turned weak, even if the long trend is up.",
    how: "Price ÷ 50-day simple average − 1.",
  },
  ret3m: {
    name: "3 months",
    what: "Price change over the last 3 months.",
    read: "Positive: momentum up. Trends over 3 to 12 months tend to carry on more often than they reverse.",
    how: "Price ÷ price 3 months ago − 1.",
  },
  ret1y: {
    name: "1Y",
    what: "Price change over the last year.",
    read: "Compare with the Nifty's: higher means it led the market.",
    how: "Price ÷ price a year ago − 1.",
  },
  // Mood
  newsTone: {
    name: "Good or bad news",
    what: "Whether what a headline reports helps or hurts the business or fund it names.",
    read: "Background only: in a large US study one day's news moved prices for a day or two. It says nothing about the price already paid.",
    how: "Google's decision model reads each headline once. Good or bad only when it is clearly more likely than the other; a story several papers ran counts once.",
  },
  mmi: {
    name: "Mood index",
    what: "Tickertape's fear and greed gauge for Indian shares, 0 to 100.",
    read: "Under 30: extreme fear, when prices are often cheap. 30–50 fear. 50–70 greed. Over 70: extreme greed, a time for caution.",
    how: "Tickertape blends foreign flows, volatility, momentum, breadth, price strength and gold demand.",
  },
  vix: {
    name: "India VIX",
    what: "How much the Nifty is expected to swing over the next year, in %, from option prices.",
    read: "Under 12 calm, 12–20 normal, 20–30 nervous, over 30 fearful. A rising VIX usually comes with falling prices.",
    how: "NSE, from Nifty option prices. The bar is where today sits among the past year's readings.",
  },
  breadth: {
    name: "Breadth",
    what: "Share of NSE stocks that rose on the day.",
    read: "Over 50%: most stocks rose. Under 50% while the Nifty rises: a narrow rally carried by a few big names.",
    how: "Stocks up ÷ (up + down).",
  },
  fpi: {
    name: "FPI flow",
    what: "Foreign investors' net buying of Indian shares, ₹ crore.",
    read: "Positive: buying, negative: selling. One day means little; the 5 and 20 day sums show the trend.",
    how: "NSDL's daily report (exchange and new issues).",
  },
  mf: {
    name: "MF flow",
    what: "Indian mutual funds' net buying of shares on the exchanges, ₹ crore.",
    read: "Steady buying (SIP money) often absorbs foreign selling; read it against the FPI flow.",
    how: "SEBI's daily figures, about 3 days behind.",
  },
  fiiLong: {
    name: "FII futures",
    what: "Share of foreign investors' index futures that bet on a rise.",
    read: "Under 30%: heavily short, bearish. 30–60%: neutral. Over 60%: bullish. Extremes often turn.",
    how: "NSE participant open interest: long ÷ (long + short).",
  },
  usVix: {
    name: "US VIX",
    what: "How much the S&P 500 is expected to swing over the next year, in %, from option prices.",
    read: "Under 15 calm, 15–20 normal, 20–30 nervous, over 30 fearful. Its long-run average is near 19.",
    how: "CBOE, via Yahoo. The bar is where today sits among the past year's readings.",
  },
  spx125: {
    name: "S&P 500",
    what: "The S&P 500 against its average of the last 125 trading days (about 6 months).",
    read: "Above 0: momentum up, the greed side. Below 0: momentum down, the fear side.",
    how: "Close ÷ 125-day average − 1, the momentum part of CNN's Fear & Greed index.",
  },
  pe: {
    name: "P/E rank",
    what: "The index's price to earnings ratio, and where it ranks against every day since the date shown.",
    read: "Under the 20th percentile: cheap for its own history. 20–80: normal. Over 80: expensive; later returns have tended to be lower.",
    how: "NSE's P/E. Rank = share of past days with a lower P/E.",
  },
  // Fund scorecard
  return3y: {
    name: "Return / yr",
    what: "Yearly return over the last 3 years, after the fund's costs.",
    read: "Above its index's total return (dividends in) means the fund earned its fee.",
    how: "(NAV now ÷ NAV 3 years ago) to the power ⅓, − 1.",
  },
  return1y: {
    name: "1Y return",
    what: "Return over the last year, after the fund's costs.",
    read: "Above its index's total return (dividends in) means the fund earned its fee this year. One year proves little.",
    how: "NAV now ÷ NAV a year ago − 1.",
  },
  return5y: {
    name: "5Y return / yr",
    what: "Yearly return over the last 5 years, after the fund's costs.",
    read: "Above its index's total return (dividends in) means the fund earned its fee.",
    how: "(NAV now ÷ NAV 5 years ago) to the power ⅕, − 1.",
  },
  beat: {
    name: "Beat index",
    what: "Share of all 3-year periods in the fund's history in which it beat its index.",
    read: "Over 60%: consistently better. 40–60%: a coin toss. Under 40%: an index fund would likely have done better.",
    how: "Each day's 3-year return of fund and index, compared and counted.",
  },
  sharpe: {
    name: "Sharpe",
    what: "Return above a safe rate for each unit of ups and downs.",
    read: "Higher is better. Above the index's means better reward for the risk taken; over 1 is good for equity.",
    how: "(Return − liquid fund return) ÷ volatility, over 3 years.",
  },
  downCapture: {
    name: "Down capture",
    what: "How much of the index's falls the fund took.",
    read: "100% falls with the market; under 90% (the aim here) means it held up better.",
    how: "Fund return ÷ index return, over the months the index fell.",
  },
  upDown: {
    name: "Up / down",
    what: "Share of the index's rises the fund took, against the share of its falls.",
    read: "Over 1: gains more in rises than it loses in falls, the shape you want.",
    how: "Up capture ÷ down capture, over 3 years.",
  },
  category: {
    name: "In category",
    what: "Rank by 3-year return among funds of the same type, and the category average.",
    read: "Top quarter is strong. A fund under the category average is losing to its own peers.",
    how: "INDmoney's ranking.",
  },
  rolling: {
    name: "Rolling 3Y median",
    what: "The middle 3-year return across every 3-year period in the fund's history.",
    read: "Less luck-dependent than a single 3-year figure.",
    how: "3-year returns from each start day, sorted, middle one.",
  },
  volatility: {
    name: "Volatility",
    what: "How much returns swing over a year.",
    read: "Below the index's: a smoother ride. Equity funds usually run 12–18%.",
    how: "Standard deviation of daily returns × √252, over 3 years.",
  },
  sortino: {
    name: "Sortino",
    what: "Like Sharpe, but only falls count as risk.",
    read: "Higher is better; over 1 is good.",
    how: "(Return − safe rate) ÷ downside deviation.",
  },
  beta: {
    name: "Beta",
    what: "How much the fund moves when its index moves 1%.",
    read: "1: moves with the index. Under 1: calmer. Over 1: swings more.",
    how: "Daily fund returns against index returns, over 3 years.",
  },
  worstFall: {
    name: "Worst fall",
    what: "The biggest drop from a peak in 3 years.",
    read: "Smaller than the index's: held up better in bad times.",
    how: "Lowest NAV ÷ the high before it − 1.",
  },
  expense: {
    name: "Expense",
    what: "The yearly cost taken out of the fund.",
    read: "Direct active equity funds: under 1% is fine. Index funds and ETFs: under 0.3%.",
    how: "INDmoney, % a year.",
  },
  tracking: {
    name: "Tracking",
    what: "How far an index fund's return falls short of its index.",
    read: "A little behind is normal: its fee comes out every year. More behind than its fee plus 0.5% a year means it tracks poorly.",
    how: "Fund return − the index's total return (INDmoney), over 1 year and per year over 3 years.",
  },
  plan: {
    name: "Plan",
    what: "Direct or regular plan of the same fund.",
    read: "Direct is cheaper: regular pays a distributor about 0.5–1% a year more.",
    how: "From the scheme's name.",
  },
  // Holding page
  analysts: {
    name: "Analysts",
    what: "Share of analysts covering the stock who say buy.",
    read: "Most stocks carry many buys; treat it as one view, not a forecast.",
    how: "INDmoney's consensus.",
  },
  target: {
    name: "Target",
    what: "Analysts' average price target against today's price.",
    read: "Positive: they expect a rise. Targets tend to run high.",
    how: "INDmoney: mean target ÷ price − 1.",
  },
  xirr: {
    name: "XIRR",
    what: "The yearly return on your money, counting when each rupee went in or came out.",
    read: "Compare with the Nifty's yearly return or an FD rate over the same years. It can be above 0 while what you hold is below cost, since booked gains count.",
    how: "The yearly rate that makes every buy, every sale and today's value add up.",
  },
  // Overlap
  overlap: {
    name: "Overlap",
    what: "Share of two funds' portfolios made of the same stocks.",
    read: "Under 25%: different funds. 25–50%: partly alike. Over 50%: largely the same; one of them may be enough.",
    how: "Sum, over stocks both hold, of the smaller weight.",
  },
  lookThrough: {
    name: "Look-through",
    what: "Each stock's share of everything held in Indian funds, ETFs and shares together.",
    read: "One stock over 5–10% means a lot rides on it; the top 10 over half means little real spread.",
    how: "Each fund's value × the stock's weight in it, plus shares held directly.",
  },
  // Fixed income
  repo: {
    name: "Repo rate",
    what: "The rate at which RBI lends to banks.",
    read: "Deposit and loan rates follow it: when the repo rises, FD rates tend to rise.",
    how: "RBI's current rates.",
  },
  // Money on Home
  prices: {
    name: "Prices",
    what: "How much the investments you already held went up or down because their prices moved.",
    read: "Nothing you did: no money came in or went out for this.",
    how: "Units held then × the change in price, and in the rupee rate for US stocks.",
  },
  settling: {
    name: "Buys and sales on their way",
    what: "Money that left the bank for units that aren't here yet, or units that came for money that left earlier.",
    read: "Below zero while a buy is on its way, above it the day the units arrive. Over a week the two nearly cancel out.",
    how: "What units that came or went are worth, with a broker's wallet and a new deposit − the money paid for them + the money back from sales.",
  },
  loansBack: {
    name: "Loans and refunds",
    what: "Money lent, borrowed, paid back or refunded. It is neither earned nor spent.",
    read: "Paying back a loan lowers what is in the bank. Counterfoil counts the loan itself only if it is under Wealth, Other assets.",
    how: "What came in − what went out, tagged Lent, Borrowed, Return or Refund, and the part of a payment its source says was refunded or split.",
  },
  ownElsewhere: {
    name: "Own money outside Counterfoil",
    what: "Money moved to or from an account of yours that Counterfoil doesn't have, such as the bank's own sweep deposit.",
    read: "Nothing was gained or lost: only the part Counterfoil can see changed.",
    how: "Moves between own accounts that came in − those that went out. A move between two accounts Counterfoil has comes to nothing.",
  },
  otherChange: {
    name: "Everything else",
    what: "What none of the lines above explains: gold at home, deposit interest, old bank rows that arrived late, or an account added or corrected.",
    read: "Usually nothing. A large figure is almost always an account that was just linked.",
    how: "Net worth's change − every other line.",
  },
  usualMonth: {
    name: "Usual month",
    what: "What a normal month looks like, to hold this month against.",
    read: "This month is only part way through, so its figures should sit below these until the end.",
    how: "The middle one of the last 6 full months, so a month with a big trip or a yearly premium doesn't change it.",
  },
  leftOver: {
    name: "Left over",
    what: "What came in and was neither spent nor invested: it stays in the bank.",
    read: "Positive: the bank balance grows. Negative: more went out than came in.",
    how: "Came in − spent − invested. Moves between your own accounts, loans and refunds are left out.",
  },
  rates: {
    name: "Rates",
    what: "Yearly interest each option pays today.",
    read: "Check lock-in, who can open it and tax before comparing; PPF and Sukanya Samriddhi are tax-free.",
    how: "RBI (repo, bank range, T-bills, G-sec) and the National Savings Institute (small savings), each night.",
  },
  afterTax: {
    name: "After tax",
    what: "What each person keeps of the next rupee of interest, at the highest taxable rate open to all today (Markets → Rates).",
    read: "Interest is taxed in the name the money is in; the name with room keeps all of it.",
    how: "This year's income per person (Tax page) and the slab rates.",
  },
} satisfies Record<string, Term>;

export type TermKey = keyof typeof TERMS;

let tipSeq = 0;

/** A figure's name that opens what it means, how to read it and how it is worked out. Tap on a phone, click on a desktop. */
export const Term: FC<{ k: TermKey; label?: string }> = ({ k, label }) => {
  const t: Term = TERMS[k];
  const id = `tip-${k}-${++tipSeq}`;
  return (
    <>
      <button type="button" class="term" popovertarget={id}>
        {label ?? t.name}
      </button>
      <div id={id} popover="auto" class="tip" role="dialog" aria-label={t.name}>
        <p class="tip-h">{t.name}</p>
        <p>{t.what}</p>
        <p>
          <b>Read</b> {t.read}
        </p>
        <p class="faint">
          <b>How</b> {t.how}
        </p>
      </div>
    </>
  );
};
