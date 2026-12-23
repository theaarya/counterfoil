import type { Child, FC } from "hono/jsx";
import type { ForwardingCheck, InboxFile } from "../db/inbox";
import { BANKS_KNOWN, BROKERS_KNOWN } from "../lib/banks";
import type { ConnectionsView } from "../sources/routes";
import { SOURCES } from "../sources/connection";
import { StatusIcon } from "./charts";
import { dayMonth } from "./format";
import { Section, type Person } from "./pages";

// Everything a family has, brought in one of three ways: a broker they sign in to, a file, or a statement forwarded by
// email. A file says what it is by what is in it, so there is one form for all of them.

const Way: FC<{ title: string; children?: Child }> = ({ title, children }) => (
  <details class="explain">
    <summary>{title}</summary>
    <div class="note">{children}</div>
  </details>
);

const WhoFields: FC<{ people: Person[]; personId: string | null }> = ({ people, personId }) =>
  people.length === 0 ? (
    <label>Your name<input name="newPerson" required maxlength={40} autocomplete="off" /></label>
  ) : (
    <div class="pair">
      <label>
        Whose
        <select name="personId">
          {people.map((p) => (
            <option value={p.id} selected={p.id === personId}>{p.displayName}</option>
          ))}
        </select>
      </label>
      <label>Or someone new<input name="newPerson" maxlength={40} placeholder="Their name" autocomplete="off" /></label>
    </div>
  );

const FileForm: FC<{ people: Person[]; personId: string | null; from: InboxFile | null }> = ({ people, personId, from }) => (
  <form class="quick" method="post" action="/settings/connect/file" enctype="multipart/form-data" data-file={from ? `/settings/connect/inbox/${from.id}` : ""} data-wait="Reading…">
    {from ? (
      <p>
        <input type="hidden" name="inboxId" value={String(from.id)} data-name={from.fileName} />
        <b>{from.fileName}</b> <span class="muted sm">from {from.sender}</span>
      </p>
    ) : (
      <label>File<input type="file" name="file" required accept=".pdf,.csv,.xlsx,.xls,.txt" /></label>
    )}
    <label>
      Password, if it's a locked PDF
      {/* No name, so it is never sent: the PDF is opened here in the browser. */}
      <input type="password" data-password autocomplete="off" />
    </label>
    <input type="hidden" name="pdf" />
    <WhoFields people={people} personId={personId} />
    <div class="pair">
      <label>Bank or broker<input name="platform" maxlength={60} list="places" placeholder="Skip for a CAS" autocomplete="off" /></label>
      <label>
        Prices in
        <select name="currency">
          <option value="INR">Rupees</option>
          <option value="USD">US dollars</option>
        </select>
      </label>
    </div>
    <datalist id="places">
      {[...BANKS_KNOWN, ...BROKERS_KNOWN].map((name) => (
        <option value={name} />
      ))}
    </datalist>
    <p class="loss" role="alert" data-said hidden />
    <div class="actions">
      <button type="submit">Add file</button>
    </div>
  </form>
);

export const ConnectPage: FC<{
  people: Person[];
  personId: string | null;
  view: ConnectionsView;
  waiting: InboxFile[];
  from: InboxFile | null;
  check: ForwardingCheck | null;
  said: string[] | null;
  flash?: { ok: boolean; text: string };
}> = ({ people, personId, view, waiting, from, check, said, flash }) => (
  <div class="page full">
    {flash ? <p class={flash.ok ? "flash" : "flash error"} role={flash.ok ? "status" : "alert"}>{flash.text}</p> : null}
    {said ? (
      <div class="flash" role="status">
        {said.map((line) => (
          <p>{line}</p>
        ))}
        <form method="post" action="/settings/connect/run">
          <button type="submit" class="ghost">Work out the figures now</button>
        </form>
      </div>
    ) : null}
    <div class="grid12">
      <div class="c6 stack">
        <Section id="file" title="Add a file" meta="statement, holdings or trades">
          <FileForm people={people} personId={personId} from={from} />
          <p class="note">Add the same file twice, or two that overlap, and nothing is counted twice.</p>
        </Section>
        {waiting.length > 0 ? (
          <Section id="inbox" title="From your email" meta={`${waiting.length} waiting`}>
            <ul>
              {waiting.map((f) => (
                <li class="srow">
                  <span>
                    {f.fileName}
                    <small>{`${f.sender}, ${dayMonth(f.receivedAt.slice(0, 10))}`}</small>
                  </span>
                  <span class="acts">
                    <a class="btn-line" href={`/settings/connect?file=${f.id}#file`}>Open</a>
                    <form method="post" action="/settings/connect/drop">
                      <input type="hidden" name="id" value={String(f.id)} />
                      <button type="submit" class="ghost">Drop</button>
                    </form>
                  </span>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
        <Section id="signin" title="Sign in instead" meta="read again every night">
          <ul>
            {view.connections.map(({ source, connectedAt, ended: off }) => {
              const run = view.runs.find((r) => r.source === source);
              const ended = off || run?.status === "skipped" || run?.status === "failing";
              return (
                <li class="srow">
                  <span class="with">
                    <StatusIcon level={!connectedAt && !off ? "info" : ended ? "warn" : "ok"} />
                    <span>
                      {SOURCES[source].label}
                      <small>{!connectedAt && !off ? SOURCES[source].brings : run ? (ended ? (run.detail ?? "Sign in again") : `Read ${dayMonth(run.runDate)}${run.detail ? `: ${run.detail}` : ""}`) : "Connected, read tonight"}</small>
                    </span>
                  </span>
                  <form method="post" action={`/connections/${source}/connect`}>
                    <button type="submit" class="ghost">{connectedAt ? "Sign in again" : "Sign in"}</button>
                  </form>
                </li>
              );
            })}
          </ul>
          <p class="note">You sign in on their own site, and only holdings are read. Some brokers end the sign-in after a day or a week; what you hold stays as last read until you sign in again.</p>
        </Section>
      </div>
      <div class="c6 stack">
        <Section id="which" title="What to add">
          <ul>
            <li class="srow">
              <span>
                Mutual funds, and shares at any broker
                <small>One PDF, your CAS, lists them all</small>
                <Way title="How to get it">
                  <p>For funds with every buy and sale: on camsonline.com or mfs.kfintech.com ask for a consolidated statement (CAS), Detailed, from the day you first invested. It comes by email with the password you choose there.</p>
                  <p>For shares, and funds held in demat: the monthly eCAS that NSDL or CDSL emails you. Its password is usually your PAN in capitals.</p>
                  <p>Add the PDF as it came. One saved again or printed to PDF can't be read.</p>
                </Way>
              </span>
            </li>
            <li class="srow">
              <span>
                Bank accounts
                <small>The statement, from any bank</small>
                <Way title="How to get it">
                  <p>In net banking, download the account statement as CSV or Excel. A PDF with a running balance works too, locked or not.</p>
                  <p>An old .xls file (ICICI gives one) has to be opened and saved as .xlsx or CSV first.</p>
                </Way>
              </span>
            </li>
            <li class="srow">
              <span>
                One broker or app
                <small>Its holdings or tradebook file</small>
                <Way title="Which file">
                  <p>Zerodha: the tradebook or holdings from Console. Groww: the stock holdings or order history from Reports. Others: any CSV or Excel file with the ISIN and the quantity.</p>
                  <p>Trades give a yearly return and tax on sale. Holdings give value and gain.</p>
                </Way>
              </span>
            </li>
            <li class="srow">
              <span>
                US shares
                <small>Sign in to INDmoney, or a holdings file from Vested or another app</small>
                <Way title="What the file needs">
                  <p>Headings for the ticker, the shares and, if you have them, the average cost and price. Choose US dollars.</p>
                </Way>
              </span>
            </li>
            <li class="srow">
              <span>
                FDs, PPF, EPF, gold, property, loans
                <small>Typed in once</small>
              </span>
              <a class="btn-line" href="/wealth/assets#add">Add</a>
            </li>
          </ul>
        </Section>
        <Section id="email" title="By email">
          {check ? (
            <p class="flash" role="status">
              Gmail asked to forward here.{check.code ? ` Its code is ${check.code}.` : ""} {check.link ? <a href={check.link} rel="noreferrer">Confirm it</a> : null}
            </p>
          ) : null}
          <p class="note">Forward statements to an address of your own and they wait on this page until you open them.</p>
          <Way title="Set it up once">
            <p>In Cloudflare, under your domain's Email Routing, send an address that is hard to guess, such as statements-7f3k@your-domain, to this Worker.</p>
            <p>In Gmail, add it under Forwarding and confirm with the code that shows here. Then make a filter for your banks' statement emails that forwards to it.</p>
          </Way>
        </Section>
      </div>
    </div>
  </div>
);
