import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}

/**
 * Returns true only for globally routable unicast IP addresses.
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
 * Validates a URL and rejects private or non-public destinations.
 */
export async function validatePublicUrl(
  input: string,
): Promise<void> {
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

  // IP literals do not require DNS resolution.
  if (ipaddr.isValid(hostname)) {
    if (!isPublicIp(hostname)) {
      throw new SsrfError("Non-public IP addresses are not allowed");
    }

    return;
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
}