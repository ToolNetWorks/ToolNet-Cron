import { SESSION_COOKIE, SESSION_TTL_MS } from "../config";

interface SessionPayload {
  v: 1;
  iat: number;
  exp: number;
  nonce: string;
}

const encoder = new TextEncoder();
let cachedKey: { secret: string; key: Promise<CryptoKey> } | null = null;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array | null {
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
}

function getSessionKey(adminToken: string): Promise<CryptoKey> {
  if (cachedKey && cachedKey.secret === adminToken) {
    return cachedKey.key;
  }
  const key = crypto.subtle.importKey(
    "raw",
    encoder.encode(`toolnet-cron/session/v1/${adminToken}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  cachedKey = { secret: adminToken, key };
  return key;
}

export async function createSessionToken(
  adminToken: string,
  now: number = Date.now(),
  ttlMs: number = SESSION_TTL_MS,
): Promise<string> {
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const payload: SessionPayload = {
    v: 1,
    iat: now,
    exp: now + ttlMs,
    nonce: bytesToBase64Url(nonceBytes),
  };
  const encodedPayload = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await getSessionKey(adminToken);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(encodedPayload));
  return `${encodedPayload}.${bytesToBase64Url(new Uint8Array(signature))}`;
}

export async function verifySessionToken(
  token: string | null,
  adminToken: string,
  now: number = Date.now(),
): Promise<boolean> {
  if (!token || token.length > 2_048 || !token.includes(".")) {
    return false;
  }
  const [encodedPayload, encodedSignature, extra] = token.split(".");
  if (!encodedPayload || !encodedSignature || extra !== undefined) {
    return false;
  }
  const signature = base64UrlToBytes(encodedSignature);
  if (!signature) {
    return false;
  }
  try {
    const key = await getSessionKey(adminToken);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      signature,
      encoder.encode(encodedPayload),
    );
    if (!valid) {
      return false;
    }
    const payloadBytes = base64UrlToBytes(encodedPayload);
    if (!payloadBytes) {
      return false;
    }
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as Partial<SessionPayload>;
    if (payload.v !== 1 || typeof payload.exp !== "number" || typeof payload.iat !== "number") {
      return false;
    }
    if (payload.exp <= now || payload.iat > now + 60_000) {
      return false;
    }
    return typeof payload.nonce === "string" && payload.nonce.length > 0;
  } catch {
    return false;
  }
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return new Uint8Array(digest);
}

export async function constantTimeEqual(left: string, right: string): Promise<boolean> {
  const [leftHash, rightHash] = await Promise.all([sha256(left), sha256(right)]);
  let difference = 0;
  for (let index = 0; index < leftHash.length; index += 1) {
    difference |= (leftHash[index] ?? 0) ^ (rightHash[index] ?? 0);
  }
  return difference === 0;
}

export async function hashIdentifier(value: string): Promise<string> {
  const digest = await sha256(value);
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) {
    return null;
  }
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf("=");
    if (separator === -1) {
      continue;
    }
    if (trimmed.slice(0, separator) === name) {
      return trimmed.slice(separator + 1);
    }
  }
  return null;
}

export function buildSessionCookie(token: string, secure: boolean, maxAgeSeconds: number): string {
  const flags = [
    `${SESSION_COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) {
    flags.push("Secure");
  }
  return flags.join("; ");
}

export function buildLogoutCookie(secure: boolean): string {
  const flags = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
  ];
  if (secure) {
    flags.push("Secure");
  }
  return flags.join("; ");
}

export async function hasValidSession(request: Request, adminToken: string): Promise<boolean> {
  return verifySessionToken(getCookie(request, SESSION_COOKIE), adminToken);
}
