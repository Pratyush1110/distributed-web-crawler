import "dotenv/config";
import Fastify from "fastify";
import { prisma } from "./lib/prisma.js";
import { normalizeUrl } from "./lib/url.js";
import { crawlQueue } from "./lib/queue.js";

const app = Fastify({
  logger: true,
});

app.get("/health", async () => {
  return { status: "ok" };
});

app.get("/search", async (request, reply) => {
  const { q, limit } = request.query as {
    q?: unknown;
    limit?: unknown;
  };

  // Validate the search query.
  if (typeof q !== "string" || q.trim().length === 0) {
    return reply.status(400).send({
      error: "q query parameter is required",
    });
  }

  const searchTerm = q.trim();

  if (searchTerm.length > 200) {
    return reply.status(400).send({
      error: "Search query must not exceed 200 characters",
    });
  }

  // Default to 10 results; maximum 50.
  let resultLimit = 10;

  if (limit !== undefined) {
    if (typeof limit !== "string" || !/^\d+$/.test(limit)) {
      return reply.status(400).send({
        error: "limit must be a positive integer",
      });
    }

    const parsedLimit = Number(limit);

    if (parsedLimit < 1 || parsedLimit > 50) {
      return reply.status(400).send({
        error: "limit must be between 1 and 50",
      });
    }

    resultLimit = parsedLimit;
  }

  const results = await prisma.$queryRaw<
    Array<{
      id: string;
      title: string | null;
      url: string;
      statusCode: number;
      relevance: number;
      snippet: string;
    }>
  >`
    WITH search_query AS (
      SELECT plainto_tsquery('english', ${searchTerm}) AS query
    )
    SELECT
      p.id,
      CASE
          WHEN p.title IS NULL THEN NULL
          ELSE BTRIM(
              REGEXP_REPLACE(p.title, '[[:space:]]+', ' ', 'g')
          )
      END AS title,
      u."normalizedUrl" AS url,
      p."statusCode" AS "statusCode",
      ts_rank(p.search_vector, search_query.query) AS relevance,
      ts_headline(
        'english',
        p."textContent",
        search_query.query,
        'StartSel=[, StopSel=], MaxWords=25, MinWords=10'
      ) AS snippet
    FROM "Page" p
    JOIN "Url" u ON u.id = p."urlId"
    CROSS JOIN search_query
    WHERE p.search_vector @@ search_query.query
    ORDER BY relevance DESC, p."fetchedAt" DESC
    LIMIT ${resultLimit}
  `;

  return reply.send({
    query: searchTerm,
    count: results.length,
    results,
  });
});


app.post("/crawl", async (request, reply) => {
  const body = request.body as {
    startUrl?: unknown;
    maxDepth?: unknown;
  };

  if (typeof body.startUrl !== "string") {
    return reply.status(400).send({
      error: "startUrl must be a string",
    });
  }

  if (typeof body.maxDepth !== "number" || !Number.isInteger(body.maxDepth)) {
    return reply.status(400).send({
      error: "maxDepth must be an integer",
    });
  }

  if (body.maxDepth < 0) {
    return reply.status(400).send({
      error: "maxDepth must be greater than or equal to 0",
    });
  }

  let normalizedStartUrl: string;

  try {
    const parsedUrl = new URL(body.startUrl);

    if (
      parsedUrl.protocol !== "http:" &&
      parsedUrl.protocol !== "https:"
    ) {
      return reply.status(400).send({
        error: "startUrl must use HTTP or HTTPS",
      });
    }

    normalizedStartUrl = normalizeUrl(body.startUrl);
  } catch {
    return reply.status(400).send({
      error: "startUrl must be a valid URL",
    });
  }

  const crawl = await prisma.crawl.create({
    data: {
      startUrl: normalizedStartUrl,
      maxDepth: body.maxDepth,
    },
  });

  await crawlQueue.add("crawl", {
    crawlId: crawl.id,
    url: normalizedStartUrl,
    depth: 0,
  });

  return reply.status(201).send({
    crawlId: crawl.id,
    status: crawl.status,
  });
});

app.get("/crawl/:id", async (request, reply) => {
  const { id } = request.params as { id: string };

  const crawl = await prisma.crawl.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      urls: {
        select: {
          status: true,
          page: {
            select: {
              id: true,
            },
          },
        },
      },
    },
  });

  if (!crawl) {
    return reply.status(404).send({
      error: "Crawl not found",
    });
  }

  const pagesCrawled = crawl.urls.filter(
    (url) => url.page !== null,
  ).length;

  const pagesQueued = crawl.urls.filter(
    (url) => url.status === "PENDING",
  ).length;

  const pagesFailed = crawl.urls.filter(
    (url) => url.status === "FAILED",
  ).length;

  return reply.send({
    crawlId: crawl.id,
    status: crawl.status.toLowerCase(),
    pagesCrawled,
    pagesQueued,
    pagesFailed,
  });
});

const start = async () => {
  try {
    await app.listen({
      host: "127.0.0.1",
      port: 3000,
    });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
};

start();