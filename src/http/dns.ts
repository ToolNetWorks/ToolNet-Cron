import { DNS_ENDPOINT, DNS_TIMEOUT_MS } from "../config";

interface DnsAnswer {
  type?: number;
  data?: string;
}

interface DnsResponse {
  Status?: number;
  Answer?: DnsAnswer[];
}

export class DnsLookupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DnsLookupError";
  }
}

async function queryDns(hostname: string, type: "A" | "AAAA"): Promise<string[]> {
  const url = `${DNS_ENDPOINT}?name=${encodeURIComponent(hostname)}&type=${type}`;
  const response = await fetch(url, {
    method: "GET",
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(DNS_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new DnsLookupError(`DNS query failed with HTTP ${response.status}`);
  }
  const payload = (await response.json()) as DnsResponse;
  if (payload.Status !== 0) {
    throw new DnsLookupError(`DNS lookup failed with status ${payload.Status ?? "unknown"}`);
  }
  const expectedType = type === "A" ? 1 : 28;
  return (payload.Answer ?? [])
    .filter((answer) => answer.type === expectedType && typeof answer.data === "string")
    .map((answer) => answer.data as string);
}

/**
 * Resolves public A/AAAA records through DNS-over-HTTPS. The lookup fails
 * closed: a temporary resolver failure blocks saving the URL until retried.
 */
export async function resolvePublicHost(hostname: string): Promise<string[]> {
  const [ipv4, ipv6] = await Promise.all([
    queryDns(hostname, "A"),
    queryDns(hostname, "AAAA"),
  ]);
  return [...new Set([...ipv4, ...ipv6])];
}
