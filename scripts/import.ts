// Reads your own statements and tradebooks into the LOCAL D1 of the "mine" environment (.wrangler/state, git-ignored).
// Never touches a remote database. Prints counts and date ranges only: no names, narrations or balances.
// Safe to run again: rows already imported are left out.
//
//   cp imports.example.json imports/accounts.json    your people and accounts
//   imports/<account id>/                            that account's files, already unlocked
//   npm run import

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { getPlatformProxy } from "wrangler";
import { z } from "zod";
import { ensureAccount, ensurePeople, importBankStatement, importTradebook, linkOwnTransfers, type ImportSummary } from "../src/db/ingest";
import { parseDcbStatementText } from "../src/importers/dcb";
import { parseSbiStatementGrid } from "../src/importers/sbi";
import { parseZerodhaTradebook } from "../src/importers/zerodha";
import { readFirstSheet } from "../src/lib/xlsx";

const ROOT = join(import.meta.dirname, "../imports");
const SETUP = join(ROOT, "accounts.json");

const owner = z.object({ personId: z.string(), share: z.number().positive().max(1) });
const common = { id: z.string().regex(/^[a-z0-9-]{1,64}$/), platform: z.string().min(1), label: z.string().min(1), owners: z.array(owner).min(1) };
const setup = z.object({
  people: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), displayName: z.string().min(1) })).min(1),
  accounts: z.array(
    z.discriminatedUnion("format", [
      z.object({ ...common, format: z.literal("zerodha_tradebook") }),
      z.object({ ...common, format: z.literal("sbi_xlsx") }),
      z.object({ ...common, format: z.literal("dcb_pdf") }),
    ]),
  ),
});
const EXTENSION = { zerodha_tradebook: ".csv", sbi_xlsx: ".xlsx", dcb_pdf: ".pdf" } as const;

async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: false });
  return text.flatMap((page) => page.split("\n"));
}

function report(file: string, s: ImportSummary): void {
  const range = s.periodFrom ? `${s.periodFrom} to ${s.periodTo}` : "no rows";
  console.log(`  ${file}: ${s.parsed} rows read, ${s.inserted} new, ${s.duplicates} already there, ${range}`);
  for (const warning of s.warnings) console.log(`    ⚠ ${warning}`);
}

if (!existsSync(SETUP)) {
  console.error("No imports/accounts.json yet. Start from the example:\n  mkdir -p imports && cp imports.example.json imports/accounts.json");
  process.exit(1);
}
const { people, accounts } = setup.parse(JSON.parse(readFileSync(SETUP, "utf8")));

const { env, dispose } = await getPlatformProxy<Env>({ environment: "mine", persist: true, remoteBindings: false });
try {
  const db = env.DB;
  await ensurePeople(db, people);
  for (const { format, ...account } of accounts) {
    const trades = format === "zerodha_tradebook";
    await ensureAccount(db, { ...account, kind: trades ? "demat" : "bank", source: trades ? "tradebook" : "statement" });
    const folder = join(ROOT, account.id);
    const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.toLowerCase().endsWith(EXTENSION[format])).sort() : [];
    console.log(`${account.label}: ${files.length === 0 ? `no ${EXTENSION[format]} files in imports/${account.id}` : `${files.length} file${files.length === 1 ? "" : "s"}`}`);
    for (const file of files) {
      const bytes = new Uint8Array(readFileSync(join(folder, file)));
      const at = { accountId: account.id, fileSha256: createHash("sha256").update(bytes).digest("hex") };
      if (format === "zerodha_tradebook") report(file, await importTradebook(db, { ...at, trades: parseZerodhaTradebook(new TextDecoder().decode(bytes)) }));
      else {
        const statement = format === "sbi_xlsx" ? parseSbiStatementGrid(await readFirstSheet(bytes)) : parseDcbStatementText(await pdfLines(bytes));
        report(file, await importBankStatement(db, { ...at, kind: format, statement }));
      }
    }
  }
  const links = await linkOwnTransfers(db);
  console.log(`Moves between your own accounts paired: ${links.bankPairs}`);
} finally {
  await dispose();
}
