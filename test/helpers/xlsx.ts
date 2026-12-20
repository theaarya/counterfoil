// Builds a small synthetic .xlsx (zip) for reader tests: stored entries plus one deflated worksheet.

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function zip(entries: { name: string; data: Uint8Array; method: 0 | 8; size: number }[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, entry.method, true);
    local.setUint32(18, entry.data.length, true);
    local.setUint32(22, entry.size, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, entry.data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(10, entry.method, true);
    dir.setUint32(20, entry.data.length, true);
    dir.setUint32(24, entry.size, true);
    dir.setUint16(28, name.length, true);
    dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + entry.data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of all) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export async function buildXlsx(grid: string[][]): Promise<Uint8Array> {
  const strings: string[] = [];
  const rows = grid
    .map((row, r) => {
      const cells = row
        .map((value, c) => {
          if (value === "") return "";
          strings.push(value);
          return `<c r="${columnName(c)}${r + 1}" t="s"><v>${strings.length - 1}</v></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const encoder = new TextEncoder();
  const sheet = encoder.encode(`<?xml version="1.0"?><worksheet><sheetData>${rows}</sheetData></worksheet>`);
  // Rich-text runs in the first string check that runs are joined.
  const sst = strings
    .map((s, i) => (i === 0 ? `<si><r><t>${escapeXml(s.slice(0, 1))}</t></r><r><t xml:space="preserve">${escapeXml(s.slice(1))}</t></r></si>` : `<si><t>${escapeXml(s)}</t></si>`))
    .join("");
  const stored = (name: string, xml: string) => {
    const data = encoder.encode(xml);
    return { name, data, method: 0 as const, size: data.length };
  };
  return zip([
    stored("xl/workbook.xml", `<workbook><sheets><sheet name="sheet" r:id="rId3" sheetId="1"/></sheets></workbook>`),
    stored("xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId3" Target="worksheets/sheet1.xml"/></Relationships>`),
    stored("xl/sharedStrings.xml", `<sst>${sst}</sst>`),
    { name: "xl/worksheets/sheet1.xml", data: await deflateRaw(sheet), method: 8, size: sheet.length },
  ]);
}
