import { describe, expect, it } from "vitest";
import { readLimitedBody, sanitizeBody, sanitizeHeaders } from "../src/http/inspector";

describe("response inspector", () => {
  it("redacts sensitive response headers", () => {
    const headers = sanitizeHeaders(new Headers({
      "content-type": "application/json",
      "set-cookie": "session=abc",
      authorization: "Bearer secret",
    }));
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["set-cookie"]).toBe("[REDACTED]");
    expect(headers.authorization).toBe("[REDACTED]");
  });

  it("redacts sensitive JSON fields and bearer tokens", () => {
    expect(sanitizeBody('{"token":"abc","name":"x"}', "application/json"))
      .toBe('{"token":"[REDACTED]","name":"x"}');
    expect(sanitizeBody("Authorization: Bearer abcdef123456", null))
      .toContain("[REDACTED]");
  });

  it("caps the response body and marks truncation", async () => {
    const response = new Response("0123456789", {
      headers: { "content-type": "text/plain" },
    });
    const read = await readLimitedBody(response, 4);
    expect(read.body).toBe("0123");
    expect(read.truncated).toBe(true);
  });

  it("returns no body when the limit is zero", async () => {
    const read = await readLimitedBody(new Response("data"), 0);
    expect(read.body).toBeNull();
    expect(read.truncated).toBe(false);
  });
});
