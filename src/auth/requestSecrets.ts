import type { Env, JobRow, StoredRequest } from "../types";
import { parseStoredHeaders } from "../http/headers";

const encoder = new TextEncoder();
const AAD = encoder.encode("toolnet-cron:request:v1");

export function isSensitiveHeader(name: string): boolean {
  return /(^|[-_])(authorization|proxy-authorization|cookie|token|secret|password|credential|api[-_]?key|access[-_]?key|private[-_]?key|admin[-_]?token)([-_]|$)/i.test(name.trim());
}

function encode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function decode(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function encryptionKey(env: Pick<Env, "JOB_ENCRYPTION_KEY">): Promise<CryptoKey> {
  try {
    const bytes = decode(env.JOB_ENCRYPTION_KEY ?? "");
    if (bytes.length !== 32) throw new Error();
    return await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  } catch {
    throw new Error("Request encryption key is unavailable.");
  }
}

export async function encryptRequest(env: Pick<Env, "JOB_ENCRYPTION_KEY">, request: StoredRequest): Promise<string> {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: AAD }, key, encoder.encode(JSON.stringify(request)),
  );
  return `v1.${encode(iv)}.${encode(new Uint8Array(ciphertext))}`;
}

export async function readStoredRequest(env: Pick<Env, "JOB_ENCRYPTION_KEY">, row: JobRow): Promise<StoredRequest> {
  if (!row.request_encrypted) {
    return { headers: parseStoredHeaders(row.headers), body: row.body, basicAuth: null };
  }
  const key = await encryptionKey(env);
  try {
    const [version, iv, ciphertext] = row.request_encrypted.split(".");
    if (version !== "v1" || !iv || !ciphertext) throw new Error();
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: decode(iv), additionalData: AAD }, key, decode(ciphertext),
    );
    return JSON.parse(new TextDecoder().decode(plaintext)) as StoredRequest;
  } catch {
    throw new Error("Cannot decrypt request configuration.");
  }
}

export function requestHeaders(request: StoredRequest): Record<string, string> {
  const headers = { ...request.headers };
  if (request.basicAuth) {
    const credentials = encoder.encode(`${request.basicAuth.username}:${request.basicAuth.password}`);
    headers.Authorization = `Basic ${encode(credentials)}`;
  }
  return headers;
}
