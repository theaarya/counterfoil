import { AuthorizationError, CimdFetchError, type ConsentDescription, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { type Context, Hono } from "hono";
import type { FC } from "hono/jsx";
import { csrf } from "hono/csrf";
import { Bare } from "../dashboard/layout";
import { requireAccess } from "./guard";

// /authorize: the consent page MCP clients such as claude.ai send the owner to. Cloudflare Access signs them in
// first; requireAccess checks its JWT here too.

// Access lets one person in, so every OAuth grant belongs to one user.
export const OWNER = "family";
export const MCP_SCOPE = "finance";

type Ctx = Context<{ Bindings: Env }>;

// Everything in `details` comes from the client; JSX escapes it.
const ConsentPage: FC<{ details: ConsentDescription; handle: string }> = ({ details, handle }) => (
  <Bare title="Allow access">
    <div class="card">
      <h2>Allow access</h2>
      <p>
        <strong>{details.clientName}</strong> wants to use the family finance tools.
      </p>
      <p class="muted">
        {details.clientDomain ? <>Published by <strong>{details.clientDomain}</strong>. </> : "It registered itself, so that name is not verified. "}
        Access goes to <strong>{details.redirectHost}</strong>.
      </p>
      {details.redirectIsLoopback ? <p class="flash error">This sends access to an app on a computer. Continue only if you just started connecting it.</p> : null}
      <p class="faint">It can read net worth, holdings and transactions (no account numbers or narrations) and add entries with the quick-add tools. It can't move money.</p>
      <form method="post" class="quick">
        <input type="hidden" name="handle" value={handle} />
        <div class="actions">
          <button type="submit" class="btn" name="decision" value="approve">Allow</button>
          <button type="submit" class="ghost" name="decision" value="deny">Deny</button>
        </div>
      </form>
    </div>
  </Bare>
);

/** Errors the library raises for a bad request: back to the client only once it validated the redirect, else shown here. */
async function oauthPage(c: Ctx, run: (oauth: OAuthHelpers) => Promise<Response>): Promise<Response> {
  try {
    return await run(c.env.OAUTH_PROVIDER);
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return c.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
      return c.html(
        <Bare title="Can't connect">
          <p class="flash error">{message}</p>
          <p class="faint">Start connecting again from the app.</p>
        </Bare>,
        400,
      );
    }
    throw error;
  }
}

export const login = new Hono<{ Bindings: Env }>();

login.use("/authorize", requireAccess);

login.get("/authorize", (c) => {
  return oauthPage(c, async (oauth) => {
    const request = await oauth.parseAuthRequest(c.req.raw);
    const details = await oauth.describeConsent(request); // first: a failed lookup leaves nothing in KV
    const consent = await oauth.beginConsent(request); // binds the form to this browser and forbids framing
    const res = await c.html(<ConsentPage details={details} handle={consent.handle} />);
    consent.headers.forEach((value, name) => {
      if (name !== "set-cookie") res.headers.set(name, value);
    });
    for (const cookie of consent.headers.getSetCookie()) res.headers.append("Set-Cookie", cookie);
    return res;
  });
});

login.post("/authorize", csrf(), (c) => {
  return oauthPage(c, async (oauth) => {
    const form = await c.req.parseBody();
    const handle = typeof form.handle === "string" ? form.handle : "";
    if (form.decision !== "approve") {
      const denied = await oauth.denyConsent(c.req.raw, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(c.req.raw, handle, { scope: [MCP_SCOPE] });
    const { redirectTo } = await oauth.completeAuthorization({ request: approved.request, userId: OWNER, metadata: {}, scope: approved.request.scope, props: {} });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  });
});
