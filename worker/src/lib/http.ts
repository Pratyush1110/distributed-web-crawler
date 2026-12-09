import { fetch as undiciFetch } from "undici";
import type { Response as UndiciResponse } from "undici";
import {
  createPinnedAgent,
  resolvePublicAddresses,
} from "./ssrf.js";

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024;

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export async function readResponseBody(
  response: UndiciResponse,
): Promise<string> {
  const contentLength = response.headers.get("content-length");

  if (contentLength !== null) {
    const size = Number(contentLength);

    if (Number.isFinite(size) && size > MAX_RESPONSE_SIZE) {
      await response.body?.cancel();

      throw new HttpError(
        "Response body exceeds the 5 MB limit",
        413,
      );
    }
  }

  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalSize = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      totalSize += value.byteLength;

      if (totalSize > MAX_RESPONSE_SIZE) {
        await reader.cancel();

        throw new HttpError(
          "Response body exceeds the 5 MB limit",
          413,
        );
      }

      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }

  const combined = new Uint8Array(totalSize);
  let offset = 0;

  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(combined);
}

export async function fetchUrl(
  inputUrl: string,
  options?: {
    userAgent?: string;
  },
): Promise<{
  statusCode: number;
  contentType: string | null;
  body: string;
}> {
  let currentUrl = inputUrl;
  const maxRedirects = 5;

  for (let redirectCount = 0; ; redirectCount++) {
    const { url, addresses } =
      await resolvePublicAddresses(currentUrl);

    const agent = createPinnedAgent(addresses);

    try {
      const response = await undiciFetch(url.toString(), {
        dispatcher: agent,
        redirect: "manual",
        headers: options?.userAgent
          ? {
              "User-Agent": options.userAgent,
            }
          : undefined,
        signal: AbortSignal.timeout(15000),
      });

      if (
        [301, 302, 303, 307, 308].includes(response.status)
      ) {
        const location = response.headers.get("location");

        await response.body?.cancel();

        if (!location) {
          throw new HttpError(
            `HTTP request failed with status ${response.status}`,
            response.status,
          );
        }

        if (redirectCount >= maxRedirects) {
          throw new HttpError(
            "Maximum redirect limit exceeded",
            response.status,
          );
        }

        currentUrl = new URL(location, url).toString();
        continue;
      }

      if (!response.ok) {
        let retryAfterMs: number | undefined;

        if (response.status === 429) {
          const retryAfter =
            response.headers.get("retry-after");

          if (retryAfter) {
            const retryAfterSeconds = Number(retryAfter);

            if (
              Number.isFinite(retryAfterSeconds) &&
              retryAfterSeconds >= 0
            ) {
              retryAfterMs = retryAfterSeconds * 1000;
            }
          }
        }

	await response.body?.cancel().catch(() => {});

        throw new HttpError(
          `HTTP request failed with status ${response.status}`,
          response.status,
          retryAfterMs,
        );
      }

      const body = await readResponseBody(response);

      return {
        statusCode: response.status,
        contentType: response.headers.get("content-type"),
        body,
      };
    } finally {
      await agent.close();
    }
  }
}