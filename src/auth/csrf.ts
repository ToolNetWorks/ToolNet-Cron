import { CSRF_HEADER, CSRF_VALUE } from "../config";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * State-changing requests must carry a custom header. Cross-origin pages
 * cannot set it without a successful CORS preflight, and this Worker never
 * grants CORS. An Origin header, when present, must also match exactly.
 */
export function validateCsrf(request: Request): string | null {
  if (SAFE_METHODS.has(request.method.toUpperCase())) {
    return null;
  }
  if (request.headers.get(CSRF_HEADER) !== CSRF_VALUE) {
    return "Thiếu header chống CSRF.";
  }
  const origin = request.headers.get("origin");
  if (origin) {
    const expected = new URL(request.url).origin;
    if (origin !== expected) {
      return "Origin không hợp lệ.";
    }
  }
  return null;
}
