const BANK_SHORT_NAMES: [RegExp, string][] = [
  [/state bank of india|^sbi\b/i, "SBI"],
  [/icici/i, "ICICI"],
  [/indusind/i, "IndusInd"],
  [/axis/i, "Axis"],
  [/hdfc/i, "HDFC"],
  [/kotak/i, "Kotak"],
  [/\bdcb\b/i, "DCB"],
  [/baroda|^bob\b/i, "Bank of Baroda"],
  [/punjab national|^pnb\b/i, "PNB"],
  [/idfc/i, "IDFC First"],
  [/canara/i, "Canara"],
  [/union bank/i, "Union"],
  [/yes bank/i, "Yes"],
  [/federal/i, "Federal"],
  [/idbi/i, "IDBI"],
];
/** Offered as a bank's name is typed; any other can be typed as it is. */
export const BANKS_KNOWN = ["SBI", "HDFC Bank", "ICICI Bank", "Axis Bank", "Kotak Bank", "Bank of Baroda", "PNB", "IDFC First Bank", "Canara Bank", "Union Bank", "IndusInd Bank", "Yes Bank", "Federal Bank", "IDBI Bank"] as const;

/** A bank's short name, so one bank reads the same whatever a source calls it: "State Bank of India" → "SBI". */
export function bankPlatform(bankName: string): string {
  return BANK_SHORT_NAMES.find(([pattern]) => pattern.test(bankName))?.[1] ?? bankName.replace(/\s+bank( ltd\.?)?$/i, "").trim();
}
/** The names a broker is kept under here. */
export const BROKERS_KNOWN = ["Zerodha", "Groww", "Upstox", "Angel One", "Dhan", "Fyers", "INDmoney", "ICICI Direct", "HDFC Securities", "Kotak Securities", "SBI Securities", "Axis Direct", "Motilal Oswal", "Sharekhan", "5paisa", "Paytm Money", "Nuvama", "IIFL", "Vested", "Interactive Brokers"] as const;
