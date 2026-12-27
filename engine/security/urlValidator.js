import dns from "node:dns/promises";
import net from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata",
]);

/**
 * Check whether an IPv4 address belongs to a private, loopback, or reserved range.
 */
function isPrivateIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

/**
 * Check whether an IPv6 address belongs to a private, loopback, or link-local range.
 */
function isPrivateIpv6(ip) {
  const normalized = ip.toLowerCase();
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) {
    return isPrivateIpv4(normalized.slice("::ffff:".length));
  }
  if (normalized.startsWith("fe80:") || normalized.startsWith("fe90:") || normalized.startsWith("fea0:") || normalized.startsWith("feb0:")) {
    return true; // link-local fe80::/10
  }
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) {
    return true; // unique local fc00::/7
  }
  return false;
}

/**
 * Return true if an IP address is private or otherwise unsafe for SSRF.
 */
export function isPrivateIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version === 6) return isPrivateIpv6(ip);
  return true;
}

/**
 * Validate an external HTTP/HTTPS URL and verify its resolved IP is public.
 * Throws a descriptive error if the URL is invalid or resolves to a private network.
 */
export async function validatePublicUrl(rawUrl, { allowLocalhost = false } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Please provide a valid website URL.");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only HTTP and HTTPS websites are supported.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("URLs containing embedded credentials are not allowed.");
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (!allowLocalhost) {
    if (
      BLOCKED_HOSTNAMES.has(hostname) ||
      hostname.endsWith(".local") ||
      hostname.endsWith(".internal")
    ) {
      throw new Error(`Blocked internal hostname: ${hostname}`);
    }

    if (net.isIP(hostname)) {
      if (isPrivateIp(hostname)) {
        throw new Error(`Blocked private or reserved IP address: ${hostname}`);
      }
      return parsed;
    }

    let records;
    try {
      records = await dns.lookup(hostname, { all: true });
    } catch {
      throw new Error(`Could not resolve hostname: ${hostname}`);
    }

    if (!records || records.length === 0) {
      throw new Error(`No DNS records found for hostname: ${hostname}`);
    }

    for (const record of records) {
      if (isPrivateIp(record.address)) {
        throw new Error(
          `Blocked hostname ${hostname} resolving to private IP ${record.address}`
        );
      }
    }
  }

  return parsed;
}

/**
 * Fetch an external URL while validating every redirect hop against SSRF rules.
 */
export async function fetchWithSafeRedirects(
  rawUrl,
  { timeoutMs = 30000, maxRedirects = 4, headers = {} } = {}
) {
  let currentUrl = (await validatePublicUrl(rawUrl)).href;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const response = await fetch(currentUrl, {
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "manual",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        ...headers,
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Redirect response (${response.status}) missing Location header.`);
      }
      const nextUrl = new URL(location, currentUrl);
      currentUrl = (await validatePublicUrl(nextUrl.href)).href;
      continue;
    }

    return { response, finalUrl: currentUrl };
  }

  throw new Error(`Too many redirects (exceeded ${maxRedirects}).`);
}

/**
 * Sanitize a hostname or project slug into a safe single-segment directory name.
 */
export function safeSiteFolder(rawHost) {
  const cleaned = String(rawHost || "")
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, "_")
    .replace(/\.{2,}/g, ".");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error("Invalid site hostname.");
  }
  return cleaned;
}
