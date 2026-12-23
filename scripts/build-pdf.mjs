// Bundles the PDF reader pages load (src/browser/pdf.ts) into public/pdf.js. Wrangler runs this before dev and deploy.
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const notices = ["unpdf", "@chikatina/casparser-js"].map((name) => `${name}\n${readFileSync(`node_modules/${name}/LICENSE`, "utf8")}`).join("\n");

await build({
  entryPoints: ["src/browser/pdf.ts"],
  outfile: "public/pdf.js",
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  external: ["node:*", "module", "fs", "path", "url"],
  banner: { js: `/*!\n${notices.replaceAll("*/", "* /")}\n*/` },
  legalComments: "eof",
  logLevel: "warning",
});
