import { BlockList, isIP } from "node:net";

// URL validation and the socket's DNS lookup must use the same address policy.
// BlockList also recognizes IPv4-mapped IPv6 addresses against IPv4 rules.
const blockedAddresses = new BlockList();
const ipv4Subnets: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];
const ipv6Subnets: Array<[string, number]> = [
  ["::", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
];
for (const [address, prefix] of ipv4Subnets) blockedAddresses.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of ipv6Subnets) blockedAddresses.addSubnet(address, prefix, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return !blockedAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "0.0.0.0",
  "metadata.google.internal",
  "169.254.169.254",  // AWS/Azure/GCP IMDS
  "fd00::ec2",        // AWS IPv6 IMDS
]);

export function isBlockedUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true; // Unparseable = blocked
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;

  if (parsed.username || parsed.password) return true;
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost")) return true;
  return isIP(hostname) !== 0 && !isPublicAddress(hostname);
}

export function validateExternalUrl(url: string | undefined, label: string): string | null {
  if (!url) return `${label} not configured`;
  if (isBlockedUrl(url)) {
    return `${label} targets a private, loopback, or reserved address — only external URLs are allowed`;
  }
  return null;
}
