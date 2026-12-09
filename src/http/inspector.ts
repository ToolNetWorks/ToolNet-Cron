import {
  MAX_RESPONSE_BODY_BYTES,
  MAX_RESPONSE_HEADERS,
  MAX_RESPONSE_HEADERS_BYTES,
} from "../config";
import { isSensitiveHeader } from "../auth/requestSecrets";

const REDACTED = "[REDACTED]";

export function sanitizeHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {};
  let totalBytes = 0;
  let count = 0;
  headers.forEach((value, name) => {
    if (count >= MAX_RESPONSE_HEADERS) return;
    const cleanName = name.trim().toLowerCase();
    const cleanValue = isSensitiveHeader(cleanName) ? REDACTED : value.slice(0, 1_024);
    const bytes = new TextEncoder().encode(`${cleanName}:${cleanValue}`).byteLength;
    if (totalBytes + bytes > MAX_RESPONSE_HEADERS_BYTES) return;
    totalBytes += bytes;
    count += 1;
    result[cleanName] = cleanValue;
  });
  return result;
}

export function sanitizeBody(value: string, contentType: string | null): string {
  if (!value) return value;
  const trimmed = value.trim();
  if (
    contentType?.includes("application/json") ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[")
  ) {
    try {
      return JSON.stringify(redactJson(JSON.parse(trimmed)));
    } catch {
      // Fall through to textual redaction for malformed JSON.
    }
  }
  return value
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [REDACTED]")
    .replace(
      /(["']?(?:authorization|token|access[_-]?token|refresh[_-]?token|password|secret|api[_-]?key|cookie|set-cookie|credential)["']?\s*[:=]\s*)(["']?)[^\s"',;}]{3,}\2/gi,
      `$1$2${REDACTED}$2`,
    );
}

function redactJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactJson);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    result[key] = isSensitiveHeader(key) ? REDACTED : redactJson(child);
  }
  return result;
}

export async function readLimitedBody(
  response: Response,
  limit: number,
): Promise<{ body: string | null; truncated: boolean }> {
  const max = Math.max(0, Math.min(limit, MAX_RESPONSE_BODY_BYTES));
  if (max === 0 || !response.body) {
    if (response.body) void response.body.cancel().catch(() => {});
    return { body: null, truncated: false };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = max - bytes;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const chunk = value.byteLength > remaining ? value.slice(0, remaining) : value;
      text += decoder.decode(chunk, { stream: true });
      bytes += chunk.byteLength;
      if (value.byteLength > remaining) {
        truncated = true;
        break;
      }
    }
    text += decoder.decode();
  } finally {
    if (truncated) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return { body: sanitizeBody(text, response.headers.get("content-type")), truncated };
}
