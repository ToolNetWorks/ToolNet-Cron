import { MAX_URL_LENGTH, MIN_PORT } from "../config";

export type HostResolver = (hostname: string) => Promise<string[]>;

export interface UrlGuardOptions {
  /** When provided, DNS answers are resolved and every answer must be public. */
  resolve?: HostResolver;
}

const BLOCKED_HOSTS = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
  "kubernetes.default",
  "kubernetes.default.svc",
  "kubernetes.default.svc.cluster.local",
]);

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".intranet",
  ".lan",
  ".corp",
  ".home.arpa",
  ".svc",
  ".cluster.local",
  ".ec2.internal",
  ".test",
  ".invalid",
  ".example",
];

const BLOCKED_IPV4 = new Set(["168.63.129.16"]);

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

export function normalizeHostname(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  while (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host;
}

export function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const value = Number(part);
    if (value < 0 || value > 255) {
      return null;
    }
    octets.push(value);
  }
  return octets;
}

function parseIpv6Groups(side: string): number[] {
  if (side === "") {
    return [];
  }
  const groups: number[] = [];
  for (const part of side.split(":")) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) {
      throw new Error("invalid ipv6 group");
    }
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

export function parseIpv6(address: string): number[] | null {
  let input = address.trim().toLowerCase();
  if (input.length === 0 || input.includes("%") || !input.includes(":")) {
    return null;
  }

  const lastColon = input.lastIndexOf(":");
  const tail = input.slice(lastColon + 1);
  if (tail.includes(".")) {
    const ipv4 = parseIpv4(tail);
    if (!ipv4) {
      return null;
    }
    const high = ((ipv4[0] ?? 0) << 8) | (ipv4[1] ?? 0);
    const low = ((ipv4[2] ?? 0) << 8) | (ipv4[3] ?? 0);
    input = `${input.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }
  if (input.includes(".")) {
    return null;
  }

  const halves = input.split("::");
  if (halves.length > 2) {
    return null;
  }

  let groups: number[];
  try {
    if (halves.length === 1) {
      groups = parseIpv6Groups(halves[0] ?? "");
      if (groups.length !== 8) {
        return null;
      }
    } else {
      const left = parseIpv6Groups(halves[0] ?? "");
      const right = parseIpv6Groups(halves[1] ?? "");
      const zeros = 8 - left.length - right.length;
      if (zeros < 1) {
        return null;
      }
      groups = [...left, ...new Array<number>(zeros).fill(0), ...right];
    }
  } catch {
    return null;
  }

  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes;
}

export function isPublicIpv4(octets: number[]): boolean {
  const [a = 0, b = 0, c = 0] = octets;
  const key = octets.join(".");
  if (BLOCKED_IPV4.has(key)) {
    return false;
  }
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

export function isIpv4Literal(hostname: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
}

export function isIpv6Literal(hostname: string): boolean {
  return hostname.includes(":");
}

export function isIpLiteral(hostname: string): boolean {
  return isIpv4Literal(hostname) || isIpv6Literal(hostname);
}

export function isPublicIpAddress(address: string): boolean {
  const normalized = normalizeHostname(address);
  if (isIpv4Literal(normalized)) {
    const octets = parseIpv4(normalized);
    return octets ? isPublicIpv4(octets) : false;
  }
  if (isIpv6Literal(normalized)) {
    return isPublicIpv6(normalized);
  }
  return false;
}

function isPublicIpv6(address: string): boolean {
  const bytes = parseIpv6(address);
  if (!bytes || bytes.length !== 16) {
    return false;
  }

  const allZeroPrefix = bytes.slice(0, 12).every((value) => value === 0);
  if (allZeroPrefix) {
    const v4 = bytes.slice(12, 16);
    return isPublicIpv4(v4);
  }

  const mapped = bytes.slice(0, 10).every((value) => value === 0) &&
    bytes[10] === 0xff && bytes[11] === 0xff;
  if (mapped) {
    return isPublicIpv4(bytes.slice(12, 16));
  }

  const b0 = bytes[0] ?? 0;
  const b1 = bytes[1] ?? 0;
  if ((b0 & 0xfe) === 0xfc) return false; // unique local fc00::/7
  if (b0 === 0xfe && (b1 & 0xc0) === 0x80) return false; // link-local fe80::/10
  if (b0 === 0xff) return false; // multicast
  if (b0 === 0x20 && b1 === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return false; // 2001:db8::/32
  if (b0 === 0x20 && b1 === 0x02) return false; // 6to4
  if (b0 === 0x20 && b1 === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return false; // Teredo
  if (b0 === 0x00 && b1 === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) return false; // NAT64
  if (b0 === 0x3f && b1 === 0xff) return false; // 3fff::/20 documentation
  return true;
}

export function isSafeHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (host.length === 0 || host.length > 253) {
    return false;
  }
  if (BLOCKED_HOSTS.has(host)) {
    return false;
  }
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return false;
  }
  if (isIpLiteral(host)) {
    return isPublicIpAddress(host);
  }
  const labels = host.split(".");
  if (labels.length < 2) {
    return false;
  }
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) {
      return false;
    }
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) {
      return false;
    }
  }
  return true;
}

function validatePort(url: URL): void {
  if (url.port === "") {
    return;
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new UnsafeUrlError("Cổng URL không hợp lệ.");
  }
  if (port < MIN_PORT && port !== 80 && port !== 443) {
    throw new UnsafeUrlError("Chỉ cho phép cổng 80, 443 hoặc cổng từ 1024 trở lên.");
  }
}

/**
 * Rejects private/reserved destinations, credentials in URLs, non-HTTP
 * protocols and (optionally) hostnames that resolve to private addresses.
 */
export async function assertPublicHttpUrl(
  rawUrl: string,
  options: UrlGuardOptions = {},
): Promise<URL> {
  if (typeof rawUrl !== "string") {
    throw new UnsafeUrlError("URL phải là chuỗi.");
  }
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) {
    throw new UnsafeUrlError("URL chứa ký tự điều khiển không hợp lệ.");
  }
  const raw = rawUrl.trim();
  if (raw.length === 0) {
    throw new UnsafeUrlError("URL không được để trống.");
  }
  if (raw.length > MAX_URL_LENGTH) {
    throw new UnsafeUrlError(`URL quá dài (tối đa ${MAX_URL_LENGTH} ký tự).`);
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("URL không hợp lệ.");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UnsafeUrlError("Chỉ hỗ trợ URL http:// hoặc https://.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new UnsafeUrlError("URL không được chứa thông tin đăng nhập.");
  }

  const host = normalizeHostname(url.hostname);
  if (!isSafeHostname(host)) {
    throw new UnsafeUrlError("Tên miền hoặc địa chỉ IP này không được phép (chống SSRF).");
  }
  validatePort(url);

  if (options.resolve && !isIpLiteral(host)) {
    let addresses: string[];
    try {
      addresses = await options.resolve(host);
    } catch {
      throw new UnsafeUrlError("Không thể phân giải tên miền. Vui lòng kiểm tra URL và thử lại.");
    }
    if (addresses.length === 0) {
      throw new UnsafeUrlError("Tên miền không có bản ghi A/AAAA công khai.");
    }
    for (const address of addresses) {
      if (!isPublicIpAddress(address)) {
        throw new UnsafeUrlError("Tên miền trỏ tới địa chỉ nội bộ hoặc không công khai (chống SSRF).");
      }
    }
  }

  url.hash = "";
  return url;
}
