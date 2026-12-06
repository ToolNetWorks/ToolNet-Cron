import { describe, expect, it } from "vitest";
import {
  buildLogoutCookie,
  buildSessionCookie,
  constantTimeEqual,
  createSessionToken,
  getCookie,
  hashIdentifier,
  verifySessionToken,
} from "../src/auth/session";

const SECRET = "test-admin-token-value";

function requestWithCookie(value: string): Request {
  return new Request("https://example.com/", {
    headers: { cookie: `other=1; tnc_admin=${value}; another=2` },
  });
}

describe("admin sessions", () => {
  it("creates and verifies a signed session", async () => {
    const now = 1_800_000_000_000;
    const token = await createSessionToken(SECRET, now, 60_000);
    await expect(verifySessionToken(token, SECRET, now + 1_000)).resolves.toBe(true);
  });

  it("rejects a different admin secret", async () => {
    const now = 1_800_000_000_000;
    const token = await createSessionToken(SECRET, now, 60_000);
    await expect(verifySessionToken(token, "other-secret", now + 1_000)).resolves.toBe(false);
  });

  it("rejects expired, tampered and malformed tokens", async () => {
    const now = 1_800_000_000_000;
    const token = await createSessionToken(SECRET, now, 1_000);
    await expect(verifySessionToken(token, SECRET, now + 2_000)).resolves.toBe(false);
    const tampered = `${token.slice(0, -2)}aa`;
    await expect(verifySessionToken(tampered, SECRET, now + 500)).resolves.toBe(false);
    await expect(verifySessionToken("abc", SECRET, now)).resolves.toBe(false);
    await expect(verifySessionToken(null, SECRET, now)).resolves.toBe(false);
    await expect(verifySessionToken("a.b.c", SECRET, now)).resolves.toBe(false);
  });

  it("compares secrets without early length leaks", async () => {
    await expect(constantTimeEqual("hello", "hello")).resolves.toBe(true);
    await expect(constantTimeEqual("hello", "hellO")).resolves.toBe(false);
    await expect(constantTimeEqual("short", "a much longer value")).resolves.toBe(false);
  });

  it("hashes identifiers deterministically", async () => {
    const first = await hashIdentifier("203.0.113.7");
    const second = await hashIdentifier("203.0.113.7");
    expect(first).toBe(second);
    expect(first).toHaveLength(64);
    expect(first).not.toContain("203.0.113.7");
  });

  it("reads the named cookie without decoding other cookies", () => {
    expect(getCookie(requestWithCookie("token-value"), "tnc_admin")).toBe("token-value");
    expect(getCookie(requestWithCookie("token-value"), "missing")).toBeNull();
  });

  it("sets hardened cookie flags and clears on logout", () => {
    const cookie = buildSessionCookie("abc", true, 3600);
    expect(cookie).toContain("tnc_admin=abc");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Max-Age=3600");
    expect(buildLogoutCookie(true)).toContain("Max-Age=0");
  });
});
