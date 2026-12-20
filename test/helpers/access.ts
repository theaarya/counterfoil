import { sign } from "hono/jwt";
import { vi } from "vitest";

// A stand-in Cloudflare Access team: a key pair made for the run, its certs served from a stubbed fetch,
// and tokens signed the way Access signs them (RS256, kid in the header). All values are synthetic.

export const ACCESS_VARS = {
  AUTH_MODE: "access",
  ACCESS_TEAM_DOMAIN: "https://team.example.cloudflareaccess.com",
  ACCESS_AUD: "test-app-aud",
  ACCESS_EMAIL: "owner@example.com",
} as const;
const KID = "test-key";
const RSA = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" } as const;

async function keyPair(kid: string) {
  const pair = (await crypto.subtle.generateKey(RSA, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    privateJwk: { ...((await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey), alg: "RS256", kid },
    publicJwk: { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey), alg: "RS256", kid },
  };
}

const team = await keyPair(KID);
// Same kid, different key: a token signed by someone who is not the team.
const stranger = await keyPair(KID);

type Claims = Record<string, unknown>;
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** An Access JWT for this app and email, valid for an hour; `claims` overrides any field. */
export function accessJwt(claims: Claims = {}, signer: "team" | "stranger" = "team"): Promise<string> {
  const payload = { aud: [ACCESS_VARS.ACCESS_AUD], email: ACCESS_VARS.ACCESS_EMAIL, iss: ACCESS_VARS.ACCESS_TEAM_DOMAIN, iat: nowSeconds(), exp: nowSeconds() + 3600, sub: "test-user", type: "app", ...claims };
  return sign(payload, (signer === "team" ? team : stranger).privateJwk);
}

/** Global fetch answers the team's certs URL and refuses everything else, so nothing leaves the process. */
export function stubAccessCerts(): void {
  const certsUrl = `${ACCESS_VARS.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== certsUrl) throw new Error(`unexpected fetch ${url}`);
    return Response.json({ keys: [team.publicJwk], public_cert: { kid: KID, cert: "" }, public_certs: [] });
  });
}
