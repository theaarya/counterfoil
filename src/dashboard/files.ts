import { PAGE_SCRIPT } from "./scripts";
import { CSS } from "./styles";

// The look and the script every page shares, each at an address named after its contents: a device asks for one once and
// keeps it, and a change to either has a new address.

/** FNV-1a: short, quick and the same every time; it only has to change when the text does. */
function mark(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

export const CSS_PATH = `/s/${mark(CSS)}.css`;
export const SCRIPT_PATH = `/s/${mark(PAGE_SCRIPT)}.js`;

/** One of the two files. A page kept from before a change asks for the old name: it gets today's, not kept. */
export function sharedFile(name: string): Response | null {
  const css = name.endsWith(".css");
  if (!css && !name.endsWith(".js")) return null;
  const current = `/s/${name}` === (css ? CSS_PATH : SCRIPT_PATH);
  return new Response(css ? CSS : PAGE_SCRIPT, {
    headers: { "content-type": `text/${css ? "css" : "javascript"}; charset=utf-8`, "cache-control": current ? "private, max-age=31536000, immutable" : "no-store" },
  });
}
