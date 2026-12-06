import { describe, expect, it } from "vitest";
import {
  buildRequestHeaders,
  HeaderValidationError,
  parseHeadersInput,
  parseStoredHeaders,
} from "../src/http/headers";

describe("custom headers", () => {
  it("parses valid headers and trims values", () => {
    const headers = parseHeadersInput({
      Authorization: "  Bearer abc  ",
      "X-Trace": "yes",
    });
    expect(headers).toEqual({ Authorization: "Bearer abc", "X-Trace": "yes" });
  });

  it("returns an empty object for nullish input", () => {
    expect(parseHeadersInput(undefined)).toEqual({});
    expect(parseHeadersInput(null)).toEqual({});
  });

  it("rejects arrays and non-objects", () => {
    expect(() => parseHeadersInput([])).toThrow(HeaderValidationError);
    expect(() => parseHeadersInput("a=b")).toThrow(HeaderValidationError);
  });

  it("rejects forbidden hop-by-hop and host headers", () => {
    expect(() => parseHeadersInput({ Host: "evil.test" })).toThrow(/bị chặn/i);
    expect(() => parseHeadersInput({ "Content-Length": "10" })).toThrow(/bị chặn/i);
    expect(() => parseHeadersInput({ Connection: "keep-alive" })).toThrow(/bị chặn/i);
  });

  it("rejects header injection and duplicate names", () => {
    expect(() => parseHeadersInput({ "X-Test": "ok\r\nX-Evil: 1" })).toThrow(/không hợp lệ/i);
    expect(() => parseHeadersInput({ "X-Test": "a", "x-test": "b" })).toThrow(/trùng/i);
  });

  it("enforces the header count limit", () => {
    const payload: Record<string, string> = {};
    for (let i = 0; i < 21; i += 1) {
      payload[`X-H-${i}`] = "v";
    }
    expect(() => parseHeadersInput(payload)).toThrow(/Tối đa/i);
  });

  it("builds a Headers object with a default user-agent", () => {
    const headers = buildRequestHeaders({ "X-Custom": "1" });
    expect(headers.get("x-custom")).toBe("1");
    expect(headers.get("user-agent")).toContain("ToolNet-Cron");
  });

  it("lets a custom user-agent win", () => {
    const headers = buildRequestHeaders({ "User-Agent": "my-agent/2" });
    expect(headers.get("user-agent")).toBe("my-agent/2");
  });

  it("treats corrupt stored JSON as empty instead of throwing", () => {
    expect(parseStoredHeaders("{bad")).toEqual({});
    expect(parseStoredHeaders('{"A":"b","C":2}')).toEqual({ A: "b" });
  });
});
