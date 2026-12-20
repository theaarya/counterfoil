// Web Push from the Worker with WebCrypto only: a VAPID token (RFC 8292) and an aes128gcm-encrypted body (RFC 8291,
// RFC 8188), so the push service (Google's, for Chrome on Android) carries the message without being able to read it.

import type { Fetcher } from "../prices/sources";

const enc = new TextEncoder();

/** The VAPID token lasts this long; push services refuse more than 24 hours. */
const VAPID_TTL_SECONDS = 12 * 60 * 60;
/** A message waits this long for a phone that is off, then is dropped. */
const PUSH_TTL_SECONDS = 24 * 60 * 60;
/** One record holds the whole message (RFC 8188): the body is capped well below it. */
const RECORD_SIZE = 4096;
export const MAX_PAYLOAD_BYTES = 3000;

export const b64url = {
  encode(bytes: Uint8Array): string {
    let s = "";
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  },
  decode(text: string): Uint8Array {
    const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), (c) => c.charCodeAt(0));
  },
};

const concat = (parts: readonly Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

export interface Vapid {
  privateKey: CryptoKey;
  /** The uncompressed public point, base64url: what browsers subscribe with. */
  publicKey: string;
  /** Who runs the sender, as push services ask (the app's own origin). */
  subject: string;
}

interface PrivateJwk {
  kty: string;
  crv: string;
  d: string;
  x: string;
  y: string;
}

function parseJwk(text: string): PrivateJwk {
  const jwk = JSON.parse(text) as Partial<PrivateJwk>;
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d || !jwk.x || !jwk.y) throw new Error("VAPID_PRIVATE_KEY is not a P-256 private key in JWK form");
  return jwk as PrivateJwk;
}

/** The public key browsers subscribe with, from the private JWK (which carries its public point). */
export function vapidPublicKey(privateJwk: string): string {
  const { x, y } = parseJwk(privateJwk);
  return b64url.encode(concat([new Uint8Array([4]), b64url.decode(x), b64url.decode(y)]));
}

export async function loadVapid(privateJwk: string, subject: string): Promise<Vapid> {
  const { kty, crv, d, x, y } = parseJwk(privateJwk);
  const privateKey = await crypto.subtle.importKey("jwk", { kty, crv, d, x, y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return { privateKey, publicKey: vapidPublicKey(privateJwk), subject };
}

/** The Authorization header for one push service (the token's audience is the endpoint's origin). */
export async function vapidAuthorization(endpoint: string, vapid: Vapid, now: number): Promise<string> {
  const part = (value: object) => b64url.encode(enc.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + VAPID_TTL_SECONDS, sub: vapid.subject })}`;
  // WebCrypto's ECDSA signature is already r || s, the form JWS wants.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, vapid.privateKey, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${b64url.encode(signature)}, k=${vapid.publicKey}`;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

export interface SubscriptionKeys {
  /** The browser's public key, base64url (65 bytes uncompressed). */
  p256dh: string;
  /** The browser's authentication secret, base64url (16 bytes). */
  auth: string;
}

/** RFC 8291 section 3.4: one aes128gcm record. `fixed` replays the RFC's own example in tests. */
export async function encryptPayload(payload: Uint8Array, keys: SubscriptionKeys, fixed?: { salt: Uint8Array; sender: CryptoKeyPair }): Promise<Uint8Array> {
  const uaPublic = b64url.decode(keys.p256dh);
  const authSecret = b64url.decode(keys.auth);
  const sender = fixed?.sender ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", sender.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // workers-types names the field `$public`; the runtime reads the standard `public`.
  const ecdh = { name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdh, sender.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdhSecret, concat([enc.encode("WebPush: info\0"), uaPublic, asPublic]), 32);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const [cek, nonce] = await Promise.all([hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12)]);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 0x02 marks the last (and only) record.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat([payload, new Uint8Array([2])])));
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat([header, ciphertext]);
}

export interface PushMessage {
  title: string;
  body: string;
  /** The page a tap opens. */
  url: string;
  /** A newer message with the same tag replaces the older one on the phone. */
  tag: string;
}

export interface PushTarget extends SubscriptionKeys {
  endpoint: string;
}

/** Sends one message to one browser; the push service's status (201 sent, 404 or 410 gone). */
export async function sendPush(fetcher: Fetcher, target: PushTarget, message: PushMessage, vapid: Vapid, now: number): Promise<number> {
  const payload = enc.encode(JSON.stringify(message));
  if (payload.length > MAX_PAYLOAD_BYTES) throw new Error(`push message is ${payload.length} bytes, over ${MAX_PAYLOAD_BYTES}`);
  const [body, authorization] = await Promise.all([encryptPayload(payload, target), vapidAuthorization(target.endpoint, vapid, now)]);
  const response = await fetcher(target.endpoint, {
    method: "POST",
    headers: { Authorization: authorization, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: String(PUSH_TTL_SECONDS), Urgency: "normal" },
    body,
  });
  return response.status;
}

/** A push service answering this means the browser unsubscribed or the subscription expired. */
export const isGone = (status: number) => status === 404 || status === 410;
