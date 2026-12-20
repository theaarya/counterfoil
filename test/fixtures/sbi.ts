// Synthetic SBI statement grid in the layout of SBI's .xlsx export. No real data.
export function sbiGrid(rows: string[][], summary: string[]): string[][] {
  return [
    [],
    ["Sample Branch\nsample@example.invalid", "Sample Holder"],
    ["Address line", "Second sample holder"],
    ["Date of Statement  :  01-05-2026", "Branch Code  :  00000"],
    ["Clear Balance  :  1,000.00CR", "Branch Name  :  SAMPLE"],
    ["Uncleared Amount  :  0.00", "CIF Number  :  00000000000"],
    ["Limit  :  0.00", "Account Number  :  00000012345678"],
    ["Account Open Date  :  01/01/2020", "Currency  :  INR"],
    ["Statement From  :  01-04-2026  to  30-04-2026"],
    ["Date", "Details", "Ref No/Cheque No", "Debit", "Credit", "Balance"],
    ...rows,
    [],
    ["Statement Summary  :  01-04-2026  to  30-04-2026"],
    ["Brought Forward (₹)", "Dr Count", "Cr Count", "Total Debits (₹)", "Total Credits (₹)", "Closing Balance (₹)"],
    summary,
    [],
    ["Footer note about this computer generated statement."],
  ];
}

export const SBI_ROWS: string[][] = [
  ["02/04/2026", " BY TRANSFER   \n UPI/CR/000000000001/SAMPLE", "", "", "500.00", "1500.00"],
  ["03/04/2026", " TO TRANSFER   IMPS/000000000002\n TO OWN ACCOUNT", "", "1000.00", "", "500.00"],
  ["03/04/2026", " BY TRANSFER   \n UPI/CR/000000000003/SAMPLE", "", "", "500.00", "1000.00"],
  ["10/04/2026", " CHQ PAID\n  SAMPLE", "000123", "250.50", "", "749.50"],
];

export const SBI_SUMMARY = ["1,000.00CR", "2", "2", "1,250.50", "1,000.00", "749.50CR"];
