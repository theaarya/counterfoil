const BANK_SHORT_NAMES: [RegExp, string][] = [
  [/state bank of india|^sbi\b/i, "SBI"],
  [/icici/i, "ICICI"],
  [/indusind/i, "IndusInd"],
  [/axis/i, "Axis"],
  [/hdfc/i, "HDFC"],
  [/kotak/i, "Kotak"],
  [/\bdcb\b/i, "DCB"],
];

/** A bank's short name, so one bank reads the same whatever a source calls it: "State Bank of India" → "SBI". */
export function bankPlatform(bankName: string): string {
  return BANK_SHORT_NAMES.find(([pattern]) => pattern.test(bankName))?.[1] ?? bankName.replace(/\s+bank( ltd\.?)?$/i, "").trim();
}
