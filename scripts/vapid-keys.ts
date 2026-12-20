// Prints a new VAPID private key (a P-256 JWK) for phone notifications to stdout, for piping straight into
// `wrangler secret put VAPID_PRIVATE_KEY --env prod` (npm run push:keys). Nothing is written to disk or the terminal.
// A new key unsubscribes every phone: turn notifications on again on the Data page afterwards.

if (process.stdout.isTTY) {
  console.error("vapid-keys: pipe this into `wrangler secret put` (npm run push:keys); it won't print a key to the terminal");
  process.exit(1);
}
const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
const { kty, crv, d, x, y } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
process.stdout.write(JSON.stringify({ kty, crv, d, x, y }));

export {};
