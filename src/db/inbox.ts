import { nowIso } from "../lib/dates";

// Statements that came by email wait here until their owner adds or drops them: a PDF needs its password, and an email
// address can be written to by anyone, so nothing from it is counted on its own.

/** D1 holds at most 2 MB in one value. */
export const MOST_FILE_BYTES = 1_900_000;
/** So a stranger who learns the address can't fill the database. */
export const MOST_WAITING = 40;

export interface InboxFile {
  id: number;
  receivedAt: string;
  sender: string;
  subject: string;
  fileName: string;
}
export interface NewInboxFile {
  sender: string;
  subject: string;
  fileName: string;
  content: Uint8Array;
}

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
export const sha256 = async (bytes: Uint8Array) => hex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));

/** Keeps the files not seen before; returns how many. */
export async function keepFiles(db: D1Database, files: NewInboxFile[]): Promise<number> {
  const kept = await Promise.all(files.map(async (f) => ({ ...f, sha: await sha256(f.content) })));
  if (kept.length === 0) return 0;
  const done = await db.batch(
    kept.map((f) =>
      db
        .prepare(
          `INSERT INTO inbox_files (sender, subject, file_name, sha256, content) SELECT ?, ?, ?, ?, ?
           WHERE (SELECT COUNT(*) FROM inbox_files WHERE status = 'waiting') < ${MOST_WAITING} ON CONFLICT (sha256) DO NOTHING`,
        )
        .bind(f.sender.slice(0, 200), f.subject.slice(0, 200), f.fileName.slice(0, 200), f.sha, f.content),
    ),
  );
  return done.reduce((n, r) => n + (r.meta.changes ?? 0), 0);
}

export async function waitingFiles(db: D1Database): Promise<InboxFile[]> {
  return (await db.prepare("SELECT id, received_at AS receivedAt, sender, subject, file_name AS fileName FROM inbox_files WHERE status = 'waiting' ORDER BY id").all<InboxFile>()).results;
}

export async function inboxFile(db: D1Database, id: number): Promise<{ fileName: string; content: Uint8Array<ArrayBuffer> } | null> {
  const row = await db.prepare("SELECT file_name AS fileName, content FROM inbox_files WHERE id = ? AND status = 'waiting'").bind(id).first<{ fileName: string; content: ArrayLike<number> | null }>();
  return row?.content ? { fileName: row.fileName, content: Uint8Array.from(row.content) } : null;
}

/** The file itself goes; that it came stays, so another copy of the same mail isn't offered again. */
export async function settleFile(db: D1Database, id: number, status: "added" | "dropped"): Promise<void> {
  await db.prepare("UPDATE inbox_files SET status = ?, content = NULL WHERE id = ? AND status = 'waiting'").bind(status, id).run();
}

const CODE_KEY = "inbox_confirm";
export interface ForwardingCheck {
  code: string | null;
  link: string | null;
}
/** Gmail asks the new address to confirm before it forwards; the answer is shown in Settings for a day. */
export async function keepForwardingCheck(db: D1Database, check: ForwardingCheck): Promise<void> {
  await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(CODE_KEY, JSON.stringify(check), nowIso()).run();
}
export async function forwardingCheck(db: D1Database): Promise<ForwardingCheck | null> {
  const value = await db.prepare("SELECT value FROM settings WHERE key = ? AND updated_at > ?").bind(CODE_KEY, new Date(Date.now() - 86_400_000).toISOString()).first<string>("value");
  return value ? (JSON.parse(value) as ForwardingCheck) : null;
}
