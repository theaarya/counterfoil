import { describe, expect, it } from "vitest";
import { groupStories, headlineLabel, type Headline } from "../src/analysis/news";

const h = (title: string, publisher: string, hoursAgo: number, url = `https://example.com/${encodeURIComponent(title)}`): Headline => ({
  kind: "news",
  title,
  url,
  publisher,
  publishedAt: new Date(Date.parse("2026-12-12T12:00:00Z") - hoursAgo * 3_600_000).toISOString(),
});

describe("headline labels", () => {
  it.each([
    ["Acme Financial Q3 net profit rises 5% on lending growth", "Results"],
    ["Jefferies upgrades A&B Global to buy, sees 18% upside", "Rating"],
    ["Globex discloses SEC subpoena in delayed 10-Q", "Results"],
    ["Example Mutual Fund raises stake in Sample Remedies", "Deal"],
    ["Is Globex a must-buy heading into 2027?", "View"],
    ["Acme Financial shares jump 4% after AcmeFund launch", "Price"],
    ["Bitcoin rebounds towards $47,400 as inflation fears weigh", null],
    ["OpenAI and Anthropic speed up encryption upgrades amid AI fears", null],
  ])("%s → %s", (title, label) => {
    expect(headlineLabel({ kind: "news", title, url: "https://example.com/a" })).toBe(label);
  });

  it("calls Seeking Alpha articles analysis and names filings by what was filed", () => {
    expect(headlineLabel({ kind: "news", title: "Globex: the dark days are over", url: "https://seekingalpha.com/article/1-x" })).toBe("Analysis");
    expect(headlineLabel({ kind: "filing", title: "Outcome of Board Meeting: financial results for the quarter", url: "https://nse" })).toBe("Results");
    expect(headlineLabel({ kind: "filing", title: "Trading window closure", url: "https://nse" })).toBe("Filing");
  });
});

describe("stories", () => {
  it("folds one story run by several publishers under a top publisher, newest story first", () => {
    const got = groupStories(
      [
        h("Smith takes $1 pay cut as Globex board trims CEO salary", "Yahoo Finance", 2),
        h("Globex CEO Smith's pay cut to $1, board says", "Reuters", 5),
        h("Globex board cuts Smith pay to $1 for 2027", "24/7 Wall St.", 9),
        h("Globex stock falls 3% on China export worries", "CoinCentral", 1),
      ],
      "Globex",
    );
    expect(got.map((s) => [s.lead.publisher, s.more])).toEqual([
      ["CoinCentral", 0],
      ["Reuters", 2],
    ]);
  });

  it("keeps the holding's name from making two stories one", () => {
    const got = groupStories([h("Globex stock falls", "A", 1), h("Globex stock rises", "B", 2)], "Globex");
    expect(got).toHaveLength(2);
  });

  it("never folds filings, nor stories days apart", () => {
    const filing = { ...h("Board meeting intimation", "NSE", 1), kind: "filing" as const };
    const got = groupStories([filing, { ...filing, url: "https://nse/2" }, h("Smith pay cut to $1", "Reuters", 1), h("Smith pay cut to $1", "Mint", 100)]);
    expect(got).toHaveLength(4);
  });
});
