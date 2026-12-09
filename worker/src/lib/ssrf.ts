import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";
import type { LookupFunction } from "node:net";

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

/**
 * Returns true only for IP addresses classified as globally
 * routable unicast addresses by ipaddr.js.
 */
export function isPublicIp(address: string): boolean {
  try {
    const parsed = ipaddr.parse(address);

    if (
      parsed instanceof ipaddr.IPv6 &&
      parsed.isIPv4MappedAddress()
    ) {
      return parsed.toIPv4Address().range() === "unicast";
    }

    return parsed.range() === "unicast";
  } catch {
    return false;
  }
}

/**
 * Validates URL syntax and rejects unsafe URL formats
 * and non-public IP literals.
 */
export function validateUrlFormat(input: string): URL {
  let url: URL;

  try {
    url = new URL(input);
  } catch {
    throw new SsrfError("Invalid URL");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError("Only HTTP and HTTPS URLs are allowed");
  }

  if (url.username || url.password) {
    throw new SsrfError("URLs containing credentials are not allowed");
  }

  if (!url.hostname) {
    throw new SsrfError("URL hostname is required");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "");

  if (ipaddr.isValid(hostname) && !isPublicIp(hostname)) {
    throw new SsrfError("Non-public IP addresses are not allowed");
  }

  return url;
}

/**
 * Resolves a URL's hostname and rejects it if any DNS
 * result is not a globally routable unicast address.
 *
 * Returns validated addresses for later connection pinning.
 */
export async function resolvePublicAddresses(
  input: string,
): Promise<{
  url: URL;
  addresses: Array<{
    address: string;
    family: number;
  }>;
}> {
  const url = validateUrlFormat(input);
  const hostname = url.hostname.replace(/^\[|\]$/g, "");

  // IP literals do not require DNS resolution.
  if (ipaddr.isValid(hostname)) {
    const parsed = ipaddr.parse(hostname);

    return {
      url,
      addresses: [
        {
          address: hostname,
          family: parsed.kind() === "ipv4" ? 4 : 6,
        },
      ],
    };
  }

  let addresses: Array<{
    address: string;
    family: number;
  }>;

  try {
    addresses = await lookup(hostname, {
      all: true,
      verbatim: true,
    });
  } catch {
    throw new SsrfError("Hostname DNS resolution failed");
  }

  if (addresses.length === 0) {
    throw new SsrfError("Hostname resolved to no IP addresses");
  }

  for (const result of addresses) {
    if (!isPublicIp(result.address)) {
      throw new SsrfError(
        "Hostname resolves to a non-public IP address",
      );
    }
  }

  return {
    url,
    addresses,
  };
}

/**
 * Creates an Undici Agent that connects only to a
 * previously validated IP address.
 *
 * The original hostname remains unchanged for HTTP
 * and TLS hostname verification.
 */
export function createPinnedAgent(
  addresses: Array<{
    address: string;
    family: number;
  }>,
): Agent {
  if (addresses.length === 0) {
    throw new SsrfError("No validated IP addresses available");
  }

  const pinnedAddress = addresses[0];

  const pinnedLookup: LookupFunction = (
    _hostname,
    options,
    callback,
  ) => {
    if (options.all) {
      callback(null, [pinnedAddress]);
    } else {
      callback(
        null,
        pinnedAddress.address,
        pinnedAddress.family,
      );
    }
  };

  return new Agent({
    connect: {
      lookup: pinnedLookup,
    },
  });
}