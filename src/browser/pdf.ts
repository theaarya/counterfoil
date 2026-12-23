import { CASParseError, createPdfjsBackend, IncorrectPasswordError, readCasPdf, setIsinProvider } from "@chikatina/casparser-js";
import * as pdfjs from "unpdf/pdfjs";
import { keepOfCas, type PdfRead } from "../importers/cas-shape";

// Opens a PDF on the device it was chosen on, so its password goes nowhere and the Worker, which has a few milliseconds a
// request, never has to. Built into public/pdf.js by scripts/build-pdf.mjs and loaded only when a PDF is chosen.

// The reader keeps an ISIN only when a 50 MB list of schemes confirms it. The one the statement prints is all that is needed.
setIsinProvider({ directIsinLookup: (isin) => [{ isin }] });

/** The issuer's own marks on the first two pages of a consolidated account statement. */
const IS_CAS = /CAMSCASWS|KFINCASWS|Consolidated\s+Account\s+(Statement|Summary)|About\s+(NSDL|CDSL)/i;

/** A page's text in rows: pieces on the same line, left to right. */
async function linesOf(doc: pdfjs.PDFDocumentProxy, page: number): Promise<string[]> {
  const { items } = await (await doc.getPage(page)).getTextContent();
  const rows: { y: number; parts: { x: number; text: string }[] }[] = [];
  for (const item of items) {
    if (!("str" in item) || item.str.trim() === "") continue;
    const [x, y, tall] = [item.transform[4] as number, item.transform[5] as number, Math.max(item.height, 4)];
    const row = rows.find((r) => Math.abs(r.y - y) < tall * 0.45);
    if (row) row.parts.push({ x, text: item.str });
    else rows.push({ y, parts: [{ x, text: item.str }] });
  }
  return rows.sort((a, b) => b.y - a.y).map((r) => r.parts.sort((a, b) => a.x - b.x).map((p) => p.text).join(" ").replace(/\s+/g, " ").trim());
}

const wrongPassword = (error: unknown) => error instanceof IncorrectPasswordError || (error instanceof Error && error.name === "PasswordException");

/** Throws an Error whose message can be shown as it is. */
export async function readPdf(bytes: Uint8Array, password: string): Promise<PdfRead> {
  let lines: string[] = [];
  try {
    // pdf.js empties the array it is given, so each reading gets its own copy.
    const task = pdfjs.getDocument({ data: bytes.slice(), password, useSystemFonts: true });
    const doc = await task.promise;
    for (let page = 1; page <= doc.numPages; page++) lines = lines.concat(await linesOf(doc, page));
    const cas = IS_CAS.test(lines.slice(0, 400).join("\n"));
    await task.destroy();
    if (!cas) return { kind: "lines", lines };
    return keepOfCas(JSON.parse(await readCasPdf(bytes.slice(), password, { output: "json", backend: createPdfjsBackend(pdfjs) })));
  } catch (error) {
    if (wrongPassword(error)) throw new Error(password === "" ? "This PDF has a password. Type it and try again." : "That password doesn't open this PDF.");
    if (error instanceof CASParseError) throw new Error("This consolidated statement couldn't be read. Use the PDF exactly as it came by email, not one saved again or printed to PDF.");
    throw new Error("This PDF couldn't be opened.");
  }
}
