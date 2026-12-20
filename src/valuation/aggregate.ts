// Net worth by person, asset class and platform from valued items (all INR paise).

export interface Owner {
  personId: string;
  share: number;
}

export interface ValuedItem {
  valueInrPaise: number;
  assetClass: string;
  platform: string;
  owners: Owner[];
}

export interface NetWorthRow {
  /** person_asset_class and person_platform are keyed `<person id>:<class or platform>`. */
  dimension: "total" | "person" | "asset_class" | "platform" | "person_asset_class" | "person_platform";
  key: string;
  valueInrPaise: number;
}

export const TOTAL_KEY = "family";

/** Key of a per-person row: `me:gold`, `parent1:Example`. */
export const personKey = (personId: string, key: string) => `${personId}:${key}`;

export function aggregateNetWorth(items: ValuedItem[]): NetWorthRow[] {
  const sums = new Map<string, NetWorthRow>();
  const add = (dimension: NetWorthRow["dimension"], key: string, value: number) => {
    const id = `${dimension}\u0000${key}`;
    const row = sums.get(id) ?? { dimension, key, valueInrPaise: 0 };
    row.valueInrPaise += value;
    sums.set(id, row);
  };
  for (const item of items) {
    add("total", TOTAL_KEY, item.valueInrPaise);
    add("asset_class", item.assetClass, item.valueInrPaise);
    add("platform", item.platform, item.valueInrPaise);
    for (const owner of item.owners) {
      add("person", owner.personId, item.valueInrPaise * owner.share);
      add("person_asset_class", personKey(owner.personId, item.assetClass), item.valueInrPaise * owner.share);
      add("person_platform", personKey(owner.personId, item.platform), item.valueInrPaise * owner.share);
    }
  }
  return [...sums.values()].map((row) => ({ ...row, valueInrPaise: Math.round(row.valueInrPaise) }));
}
