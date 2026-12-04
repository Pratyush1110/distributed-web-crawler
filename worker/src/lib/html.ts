import * as cheerio from "cheerio";

export function parseHtml(html: string) {
  return cheerio.load(html);
}

export function extractText(html: string): string {
  const $ = cheerio.load(html);

  // Remove elements that do not contain useful page content.
  $("script, style, noscript, svg, iframe, template").remove();

  const text = $("body").length > 0
    ? $("body").text()
    : $.root().text();

  // Normalize whitespace.
  return text.replace(/\s+/g, " ").trim();
}