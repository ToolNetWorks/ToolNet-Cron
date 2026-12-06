import { describe, expect, it } from "vitest";
import {
  assertPublicHttpUrl,
  isPublicIpAddress,
  isSafeHostname,
  normalizeHostname,
  UnsafeUrlError,
} from "../src/http/ssrf";

describe("SSRF URL guard", () => {
  it("accepts a normal public HTTPS URL", async () => {
    const url = await assertPublicHttpUrl("https://example.com/api/health?x=1#fragment");
    expect(url.toString()).toBe("https://example.com/api/health?x=1");
  });

  it("normalizes hostname case, brackets and trailing dots", () => {
    expect(normalizeHostname("[::1]")).toBe("::1");
    expect(normalizeHostname("Example.COM.")).toBe("example.com");
  });

  it.each([
    "http://localhost/",
    "http://localhost.localdomain/",
    "http://foo.localhost/",
    "http://service.local/",
    "http://metadata.google.internal/",
    "http://127.0.0.1/",
    "http://127.10.20.30/",
    "http://10.0.0.1/",
    "http://172.20.1.1/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://100.64.0.1/",
    "http://0.0.0.0/",
    "http://224.0.0.1/",
    "http://[::1]/",
    "http://[::]/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[2001:db8::1]/",
  ])("rejects private or reserved destination %s", async (target) => {
    await expect(assertPublicHttpUrl(target)).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("rejects non-HTTP protocols and embedded credentials", async () => {
    await expect(assertPublicHttpUrl("ftp://example.com/file")).rejects.toThrow();
    await expect(assertPublicHttpUrl("file:///etc/passwd")).rejects.toThrow();
    await expect(assertPublicHttpUrl("http://user:pass@example.com/")).rejects.toThrow();
  });

  it("rejects privileged service ports but allows common web ports", async () => {
    await expect(assertPublicHttpUrl("http://example.com:22/")).rejects.toThrow();
    await expect(assertPublicHttpUrl("https://example.com:8443/")).resolves.toBeInstanceOf(URL);
    await expect(assertPublicHttpUrl("http://example.com:3000/")).resolves.toBeInstanceOf(URL);
  });

  it("rejects decimal and hex IPv4 aliases after URL normalization", async () => {
    await expect(assertPublicHttpUrl("http://2130706433/")).rejects.toThrow();
    await expect(assertPublicHttpUrl("http://0x7f000001/")).rejects.toThrow();
  });

  it("checks DNS answers and rejects a private A/AAAA record", async () => {
    await expect(
      assertPublicHttpUrl("https://rebind.example.com/", {
        resolve: async () => ["93.184.216.34", "10.0.0.4"],
      }),
    ).rejects.toThrow(/nội bộ/i);
  });

  it("accepts a domain whose DNS answers are all public", async () => {
    const url = await assertPublicHttpUrl("https://public.example.org/health", {
      resolve: async () => ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"],
    });
    expect(url.hostname).toBe("public.example.org");
  });

  it("fails closed when DNS resolution fails or is empty", async () => {
    await expect(
      assertPublicHttpUrl("https://broken.example.org/", {
        resolve: async () => {
          throw new Error("dns down");
        },
      }),
    ).rejects.toThrow(/phân giải/i);
    await expect(
      assertPublicHttpUrl("https://empty.example.org/", { resolve: async () => [] }),
    ).rejects.toThrow(/A\/AAAA/i);
  });

  it("does not perform DNS checks for literal IPs", async () => {
    let called = false;
    await assertPublicHttpUrl("https://8.8.8.8/", {
      resolve: async () => {
        called = true;
        return ["10.0.0.1"];
      },
    });
    expect(called).toBe(false);
  });

  it("classifies addresses correctly", () => {
    expect(isPublicIpAddress("8.8.8.8")).toBe(true);
    expect(isPublicIpAddress("127.0.0.1")).toBe(false);
    expect(isPublicIpAddress("192.168.0.1")).toBe(false);
    expect(isPublicIpAddress("2606:4700:4700::1111")).toBe(true);
    expect(isPublicIpAddress("::ffff:10.0.0.1")).toBe(false);
    expect(isPublicIpAddress("not-an-ip")).toBe(false);
  });

  it("requires a valid multi-label public hostname", () => {
    expect(isSafeHostname("example.com")).toBe(true);
    expect(isSafeHostname("api.example.co.uk")).toBe(true);
    expect(isSafeHostname("localhost")).toBe(false);
    expect(isSafeHostname("internal")).toBe(false);
    expect(isSafeHostname("-bad.example.com")).toBe(false);
  });

  it("rejects control characters and overlong URLs", async () => {
    await expect(assertPublicHttpUrl("https://example.com/\n")).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(assertPublicHttpUrl(`https://example.com/${"a".repeat(2100)}`)).rejects.toThrow(/dài/i);
  });
});
