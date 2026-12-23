declare module "@chikatina/casparser-js" {
  export class CASParseError extends Error {}
  export class IncorrectPasswordError extends CASParseError {}
  export function createPdfjsBackend(pdfjs: unknown): unknown;
  export function setIsinProvider(provider: { directIsinLookup(isin: string): { isin: string }[] }): void;
  export function readCasPdf(source: Uint8Array, password: string, options: { output: "json"; backend: unknown }): Promise<string>;
}
