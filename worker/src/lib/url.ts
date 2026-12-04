
import { prisma } from "./prisma.js";

export async function registerUrl(
  crawlId: string,
  normalizedUrl: string,
  depth: number,
) {
  try {
    return await prisma.$transaction(async (tx) => {
      const crawls = await tx.$queryRaw<
        Array<{ id: string; status: string; maxPages: number }>
      >`
        SELECT "id", "status", "maxPages"
        FROM "Crawl"
        WHERE "id" = ${crawlId}
        FOR UPDATE
      `;

      const crawl = crawls[0];

      if (!crawl) {
        throw new Error(`Crawl not found: ${crawlId}`);
      }

      if (
        crawl.status === "COMPLETED" ||
        crawl.status === "FAILED"
      ) {
        return {
          created: false,
          url: null,
          crawlTerminal: true,
          pageLimitReached: false,
        };
      }

      const urlCount = await tx.url.count({
        where: { crawlId },
      });

      if (urlCount >= crawl.maxPages) {
        return {
          created: false,
          url: null,
          crawlTerminal: false,
          pageLimitReached: true,
        };
      }

      const url = await tx.url.create({
        data: {
          crawlId,
          url: normalizedUrl,
          normalizedUrl,
          depth,
        },
      });

      return {
        created: true,
        url,
        crawlTerminal: false,
        pageLimitReached: false,
      };
    });
  } catch (error: unknown) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "P2002"
    ) {
      return {
        created: false,
        url: null,
        crawlTerminal: false,
        pageLimitReached: false,
      };
    }

    throw error;
  }
}
