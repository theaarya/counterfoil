import type { Child, FC } from "hono/jsx";
import type { DataHealth } from "../db/queries";
import { KINDS, LIMITS, type Kind, type Prefs } from "../db/prefs";
import { SOURCES } from "../sources/connection";
import type { ConnectionsView } from "../sources/routes";
import { daysBetween } from "../lib/dates";
import { STATEMENT_STALE_DAYS } from "./attention";
import { StatusIcon, type Level } from "./charts";
import { dayMonth } from "./format";
import { EVERYONE } from "./frame";
import { LogoutLink, type Look } from "./layout";
import { PUSH_SCRIPT } from "./pages";
import { More } from "./parts";

// Settings, behind the picture: how Counterfoil looks on this device, what it is connected to, how fresh its figures are, and
// what it speaks up about. Every switch saves as it is changed; without scripts the same forms have a Save button.

const Choice: FC<{ name: string; label: string; says: string; options: readonly (readonly [value: string, label: string])[]; value: string }> = ({ name, label, says, options, value }) => (
  <div class="srow">
    <span>
      {label}
      <small>{says}</small>
    </span>
    <span class="seg" role="radiogroup" aria-label={label}>
      {options.map(([id, text]) => (
        <>
          <input type="radio" name={name} id={`${name}-${id}`} value={id} checked={id === value} />
          <label for={`${name}-${id}`}>{text}</label>
        </>
      ))}
    </span>
  </div>
);

const NoScriptSave: FC = () => (
  <noscript>
    <button class="btn">Save</button>
  </noscript>
);

const Link: FC<{ id?: string; title: string; says: Child; level: Level; go: Child }> = ({ id, title, says, level, go }) => (
  <li class="srow" id={id}>
    <span class="with">
      <StatusIcon level={level} />
      <span>
        {title}
        <small>{says}</small>
      </span>
    </span>
    {go}
  </li>
);

export const SettingsPage: FC<{
  look: Look;
  family: boolean;
  view: ConnectionsView;
  health: DataHealth;
  prefs: Prefs;
  pushKey: string | null;
  devices: number;
  compare: number;
  today: string;
  environment: string;
  said?: { ok: boolean; text: string };
}> = ({ look, family, view, health, prefs, pushKey, devices, compare, today, environment, said }) => {
  const fine = health.sources.filter((s) => s.status === "ok").length;
  const wrong = health.sources.filter((s) => s.status === "failing" || s.status === "partial").length;
  const old = health.statementAccounts.filter((a) => a.lastTxnDate === null || daysBetween(a.lastTxnDate, today) > STATEMENT_STALE_DAYS);
  return (
    <div class="page full">
      {said ? <p class={said.ok ? "flash" : "flash error"} role={said.ok ? "status" : "alert"}>{said.text}</p> : null}
      <div class="grid12">
        <div class="c6 stack">
          <section class="sec" id="look">
            <header>
              <h2>Look</h2>
              <span class="muted sm">on this device</span>
            </header>
            <form method="post" action="/settings/look" data-save>
              <Choice name="theme" label="Theme" says="System follows your phone or Mac" value={look ?? "system"} options={[["system", "System"], ["light", "Light"], ["dark", "Dark"]]} />
              <NoScriptSave />
            </form>
            <form method="post" action="/settings/open" data-save>
              <Choice name="open" label="Open with" says="You can switch on any page" value={family ? EVERYONE : "me"} options={[["me", "Me"], [EVERYONE, "Family"]]} />
              <NoScriptSave />
            </form>
          </section>

          <section class="sec" id="connections">
            <header>
              <h2>Connections</h2>
              <span class="muted sm">nothing here can move money</span>
            </header>
            <ul>
              {view.connections.map(({ source, connectedAt }) => {
                const run = view.runs.find((r) => r.source === source);
                const bad = !connectedAt || run?.status === "failing";
                return (
                  <Link
                    title={SOURCES[source].label}
                    level={bad ? "crit" : run && run.status !== "ok" ? "warn" : "ok"}
                    says={!connectedAt ? "Not connected: its figures stay as they were" : run ? `Read ${dayMonth(run.runDate)}${run.status === "ok" ? "" : `, ${run.status}${run.detail ? `: ${run.detail}` : ""}`}` : "Connected, read in the next nightly run"}
                    go={
                      <form method="post" action={`/connections/${source}/connect`}>
                        <button class={bad ? "btn" : "ghost"}>{connectedAt ? "Sign in again" : "Connect"}</button>
                      </form>
                    }
                  />
                );
              })}
              <Link
                id="statements"
                title="Bank statements"
                level={old.length > 0 ? "warn" : "ok"}
                says={health.statementAccounts.length === 0 ? "No account is read from statements" : old.length > 0 ? `${old.map((a) => a.label).join(", ")}: needs a newer file` : "All recent"}
                go={<More href="/settings/data#statements">Open</More>}
              />
              <Link title="Claude" level="info" says="Ask the Claude app about your figures: it reads them through Counterfoil's own connection" go={<span class="muted sm">read only</span>} />
            </ul>
            <p class="note">You sign in on their own site; Counterfoil reads each one every night. It never writes to them.</p>
          </section>

          <section class="sec" id="data">
            <header>
              <h2>Data</h2>
              <span class={wrong > 0 ? "warn sm" : "muted sm"}>{`${fine} of ${health.sources.length} sources fine`}</span>
            </header>
            <ul>
              <Link title="Sources" level={wrong > 0 ? "warn" : "ok"} says={wrong > 0 ? `${wrong} didn't finish last night` : health.latestValuation ? `Figures from ${dayMonth(health.latestValuation)}` : "Nothing read yet"} go={<More href="/settings/data">Open</More>} />
              <Link id="review" title="To review" level={health.openReviewItems.length > 0 ? "warn" : "ok"} says={health.openReviewItems.length > 0 ? `${health.openReviewItems.length} row${health.openReviewItems.length === 1 ? "" : "s"} Counterfoil couldn't place` : "Nothing waiting"} go={<More href="/settings/data#review">Open</More>} />
              <Link title="Added by hand" level="info" says="Gold, cash, deposits, loans, property" go={<More href="/wealth/assets#add">Open</More>} />
              <Link title="Family sheet and backup" level="info" says="Everything and where it is, on paper." go={<More href="/wealth/sheet">Open</More>} />
              <Link title="Compare AI answers" level="info" says={compare > 0 ? `${compare} waiting for your pick` : "None waiting"} go={<More href="/settings/data/compare">Open</More>} />
            </ul>
          </section>
        </div>

        <div class="c6 stack">
          <section class="sec" id="alerts">
            <header>
              <h2>Tell me when</h2>
              <span class="muted sm">on Home and the phone</span>
            </header>
            <div class="srow" id="push">
              {pushKey === null ? (
                <span>
                  This device
                  <small>Phone notifications aren't set up: run npm run push:keys once</small>
                </span>
              ) : (
                <div class="pushbox" id="pushbox" data-key={pushKey}>
                  <span>
                    <span data-status>Checking this device…</span>
                    <small>{devices > 0 ? `${devices} ${devices === 1 ? "device gets" : "devices get"} them` : "No device gets them yet"}</small>
                  </span>
                  <span class="acts">
                    <button type="button" class="ghost" data-test hidden>Send a test</button>
                    <button type="button" class="ghost" data-off hidden>Turn off</button>
                    <button type="button" class="btn" data-on hidden>Turn on</button>
                  </span>
                </div>
              )}
            </div>
            <form method="post" action="/settings/kinds" data-save>
              {(Object.keys(KINDS) as Kind[]).map((k) => (
                <label class="srow">
                  <span>
                    {KINDS[k].label}
                    <small>{KINDS[k].says(prefs.limits)}</small>
                  </span>
                  <input class="sw1" type="checkbox" role="switch" name="on" value={k} checked={!prefs.off.includes(k)} />
                </label>
              ))}
              <NoScriptSave />
            </form>
          </section>

          <section class="sec" id="limits">
            <header>
              <h2>Your limits</h2>
              <span class="muted sm">used by the alerts</span>
            </header>
            <form method="post" action="/settings/limits">
              {(Object.keys(LIMITS) as (keyof typeof LIMITS)[]).map((k) => (
                <label class="srow">
                  <span>{LIMITS[k].label}</span>
                  <span class="unit">
                    <input class="lim" type="number" name={k} required min={LIMITS[k].min} max={LIMITS[k].max} step="1" inputmode="numeric" value={String(prefs.limits[k])} />
                    <span class="muted sm">{LIMITS[k].unit}</span>
                  </span>
                </label>
              ))}
              <p>
                <button class="btn">Save limits</button>
              </p>
            </form>
          </section>
        </div>
      </div>
      {environment === "prod" ? <LogoutLink /> : null}
      {pushKey === null ? null : <script dangerouslySetInnerHTML={{ __html: PUSH_SCRIPT }} />}
    </div>
  );
};
