import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { requireAccess } from "../auth/guard";
import { ConnectError, finishConnect, isSourceId, listConnections, SOURCES, startConnect, type SourceConnection } from "./connection";
import { safeErrorText } from "./pull";

// The owner connects INDmoney once from Settings (sign-in and consent on their site); the
// nightly collector then pulls on its own. /connections/<source>/callback is the return address each
// source has registered, so these paths stay. Behind the login like every dashboard page.

interface LastRun {
  source: string;
  status: string;
  runDate: string;
  detail: string | null;
}

export interface ConnectionsView {
  connections: SourceConnection[];
  runs: LastRun[];
}

/** Each source's connection and its latest pull, for Settings. */
export async function connectionsView(db: D1Database): Promise<ConnectionsView> {
  const [list, runs] = await Promise.all([
    listConnections(db),
    db
      .prepare(
        // The latest run straight from the (source, id) index.
        `SELECT source, status, run_date AS runDate, detail FROM source_runs
         WHERE id = (SELECT MAX(id) FROM source_runs WHERE source = 'indmoney')`,
      )
      .all<LastRun>(),
  ]);
  return { connections: list, runs: runs.results };
}

/** The flash after a connect attempt, from the redirect's query. */
export function connectFlash(connected: string | undefined, error: string | undefined): { ok: boolean; text: string } | undefined {
  if (error) return { ok: false, text: error };
  return connected && isSourceId(connected) ? { ok: true, text: `${SOURCES[connected].label} connected. It is pulled in the next collector run.` } : undefined;
}

export const connections = new Hono<{ Bindings: Env }>();
connections.use("*", requireAccess);

const backWithError = (text: string) => `/settings?error=${encodeURIComponent(text)}#connections`;

connections.post("/:source/connect", csrf(), async (c) => {
  const source = c.req.param("source");
  if (!isSourceId(source)) return c.notFound();
  const redirectUrl = `${new URL(c.req.url).origin}/connections/${source}/callback`;
  try {
    const authorizationUrl = await startConnect(c.env.DB, source, redirectUrl);
    return c.redirect(authorizationUrl.href, 303);
  } catch (error) {
    return c.redirect(backWithError(error instanceof ConnectError ? error.message : `Could not start connecting: ${safeErrorText(error)}`), 303);
  }
});

connections.get("/:source/callback", async (c) => {
  const source = c.req.param("source");
  if (!isSourceId(source)) return c.notFound();
  const { code, state, iss, error } = c.req.query();
  try {
    await finishConnect(c.env.DB, source, { code, state, iss, error });
    return c.redirect(`/settings?connected=${source}#connections`, 303);
  } catch (failure) {
    return c.redirect(backWithError(failure instanceof ConnectError ? failure.message : `Could not finish connecting: ${safeErrorText(failure)}`), 303);
  }
});
