import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { externalLinks, isLive } from "../../scripts/externalLinks";

// Whether every external link the page and the repository's documents show a reader still leads
// somewhere: the header logo's link to RAVE.wiki, the footer's, the README's. Nothing else notices
// when one of those sites moves a page or lets its domain lapse.

const ROOT = new URL("../..", import.meta.url);

/** Every tracked page and document, apart from the vendored viewer, whose links are RAVE's to keep. */
const FILES = execFileSync("git", ["ls-files", "*.html", "*.md", ":!public/vendor"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter(Boolean);

/** Links left unchecked. */
const UNCHECKED = [
  // The changelog adds one of these per pull request, and none can go while the repository, which
  // the page links to and so is checked, is still there.
  /^https:\/\/github\.com\/brain-bbqs\/ember-rave-visualizer\/(?:pull|issues)\/\d+$/,
];

/** How long one site gets to answer. */
const TIMEOUT_MS = 30_000;

/** Some sites refuse a request with no browser-like identity outright. */
const HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; link-check)",
  Accept: "text/html,application/xhtml+xml,*/*;q=0.8",
};

/** Each checked link with the files it appears in, so a failure names where to fix it. */
function linksByFile(): [url: string, files: string][] {
  const found = new Map<string, string[]>();
  for (const file of FILES) {
    for (const url of externalLinks(file, readFileSync(new URL(file, ROOT), "utf8"))) {
      if (UNCHECKED.some((pattern) => pattern.test(url))) continue;
      found.set(url, [...(found.get(url) ?? []), file]);
    }
  }
  return [...found].map(([url, files]) => [url, files.join(", ")]);
}

const LINKS = linksByFile();

describe("external links", () => {
  it("finds the page's links", () => {
    expect(FILES).toContain("index.html");
    expect(LINKS.length).toBeGreaterThan(0);
  });

  // `%s` because Vitest shortens a `$property` in a title, and a failure has to show the whole link.
  it.each(LINKS)("%s still answers (in %s)", async (url) => {
    const resp = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
    await resp.body?.cancel();
    expect(isLive(resp.status), `${url} answered ${resp.status}`).toBe(true);
  });
});
