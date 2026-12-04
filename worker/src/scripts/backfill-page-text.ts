
import "dotenv/config";
import { prisma } from "../lib/prisma.js";
import { extractText } from "../lib/html.js";

const BATCH_SIZE = 100;

async function backfillPageText(): Promise<void> {
  let lastId: string | undefined;
  let processed = 0;

  while (true) {
    const pages = await prisma.page.findMany({
      where: {
        textContent: "",
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      orderBy: {
        id: "asc",
      },
      take: BATCH_SIZE,
      select: {
        id: true,
        content: true,
      },
    });

    if (pages.length === 0) {
      break;
    }

    const updates = pages.map((page) =>
      prisma.page.update({
        where: {
          id: page.id,
        },
        data: {
          textContent: extractText(page.content),
        },
      }),
    );

    await prisma.$transaction(updates);

    processed += pages.length;
    lastId = pages[pages.length - 1].id;

    console.log(`Processed ${processed} pages`);
  }

  console.log(`Backfill completed. Total pages processed: ${processed}`);
}

backfillPageText()
  .catch((error) => {
    console.error("Backfill failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });