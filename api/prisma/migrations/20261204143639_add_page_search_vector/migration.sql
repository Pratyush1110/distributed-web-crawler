-- AlterTable
ALTER TABLE "Page" ADD COLUMN     "search_vector" tsvector;

-- Generate a weighted search vector for each page.
CREATE OR REPLACE FUNCTION update_page_search_vector()
RETURNS trigger AS $$
BEGIN
    NEW."search_vector" :=
        setweight(
            to_tsvector('english', COALESCE(NEW."title", '')),
            'A'
        )
        ||
        setweight(
            to_tsvector('english', COALESCE(NEW."textContent", '')),
            'B'
        );

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Backfill search vectors for existing pages.
UPDATE "Page"
SET "search_vector" =
    setweight(
        to_tsvector('english', COALESCE("title", '')),
        'A'
    )
    ||
    setweight(
        to_tsvector('english', COALESCE("textContent", '')),
        'B'
    );

-- Keep the search vector synchronized on inserts and relevant updates.
CREATE TRIGGER page_search_vector_update
BEFORE INSERT OR UPDATE OF "title", "textContent"
ON "Page"
FOR EACH ROW
EXECUTE FUNCTION update_page_search_vector();

-- Create an index for efficient full-text searching.
CREATE INDEX "Page_search_vector_idx"
ON "Page"
USING GIN ("search_vector");
