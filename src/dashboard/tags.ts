// A tag's colour and picture. The colour says the group, the picture and the word say which tag: food green, home and
// bills amber, getting around blue, shopping and fun rose, health, cover and debts orange, everything else slate.

const FOOD = "var(--c3)", HOME = "var(--c4)", MOVE = "var(--c1)", FUN = "var(--c5)", CARE = "var(--c2)", REST = "var(--c0)";

const LOOKS: Record<string, [colour: string, icon: string]> = {
  groceries: [FOOD, "basket"], "food & drinks": [FOOD, "cup"],
  home: [HOME, "home"], rent: [HOME, "home"], bill: [HOME, "bolt"], utilities: [HOME, "bolt"], subscription: [HOME, "repeat"], "top-up": [HOME, "bolt"], services: [HOME, "repeat"],
  transport: [MOVE, "car"], travel: [MOVE, "plane"],
  shopping: [FUN, "bag"], entertainment: [FUN, "play"], gift: [FUN, "gift"], events: [FUN, "gift"], personal: [FUN, "user"], "pet care": [FUN, "heart"],
  medical: [CARE, "heart"], health: [CARE, "heart"], fitness: [CARE, "heart"], insurance: [CARE, "shield"], emi: [CARE, "bank"], "credit bill": [CARE, "bank"], tax: [CARE, "tax"], "hidden charges": [CARE, "bank"],
  investment: [REST, "invest"], savings: [REST, "bank"], redemption: [REST, "invest"], dividends: [REST, "invest"], interest: [REST, "bank"],
  earnings: [REST, "coins"], salary: [REST, "coins"], business: [REST, "coins"], cashback: [REST, "coins"], "cash withdrawal": [REST, "coins"], "cash deposit": [REST, "coins"], "pocket money": [REST, "coins"],
  lent: [REST, "user"], borrowed: [REST, "user"], return: [REST, "repeat"], refund: [REST, "repeat"], donation: [REST, "heart"], children: [REST, "user"], support: [REST, "user"],
  "to family": [REST, "user"], "from family": [REST, "user"], uncategorised: [REST, "tag"],
};

export const tagLook = (category: string): { colour: string; icon: string } => {
  const [colour, icon] = LOOKS[category.trim().toLowerCase()] ?? [REST, "dots"];
  return { colour, icon };
};
