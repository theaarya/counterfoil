import PostalMime from "postal-mime";
import { type ForwardingCheck, keepFiles, keepForwardingCheck, MOST_FILE_BYTES, type NewInboxFile } from "./db/inbox";

// Mail sent to the address Cloudflare Email Routing hands to this Worker. Only its statement files are kept, waiting in
// Settings; the mail's own text is read for one thing, Gmail's question whether it may forward here.

const STATEMENT_FILE = /\.(pdf|csv|xlsx|xls|txt)$/i;
/** Bigger mail isn't read at all: reading it would cost more than a free Worker has. */
const MOST_MAIL_BYTES = 6_000_000;

const GMAIL_FORWARDING = /^forwarding-noreply@google\.com$/i;
const GMAIL_LINK = /https:\/\/mail(?:-settings)?\.google\.com\/mail\/\S+/;

export function forwardingCheckIn(sender: string, subject: string, text: string): ForwardingCheck | null {
  if (!GMAIL_FORWARDING.test(sender)) return null;
  return { code: /\b(\d{6,12})\b/.exec(`${subject}\n${text}`)?.[1] ?? null, link: GMAIL_LINK.exec(text)?.[0] ?? null };
}

export async function handleEmail(message: Pick<ForwardableEmailMessage, "raw" | "rawSize" | "from" | "setReject">, db: D1Database): Promise<void> {
  if (message.rawSize > MOST_MAIL_BYTES) return message.setReject("Too large: send the statement alone");
  const mail = await PostalMime.parse(message.raw);
  const sender = mail.from?.address ?? message.from;
  const subject = mail.subject ?? "";
  const check = forwardingCheckIn(sender, subject, mail.text ?? "");
  if (check) await keepForwardingCheck(db, check);
  const files = mail.attachments.flatMap((a): NewInboxFile[] => {
    const content = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content);
    return a.filename && STATEMENT_FILE.test(a.filename) && content.length <= MOST_FILE_BYTES ? [{ sender, subject, fileName: a.filename, content }] : [];
  });
  const kept = await keepFiles(db, files);
  // Counts only: a subject or a sender says which bank.
  console.log(JSON.stringify({ event: "mail_read", files: files.length, kept }));
}
