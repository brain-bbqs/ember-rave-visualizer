// Finds the external links a page or a document shows its reader, and judges the answer one gives,
// for the daily link check in tests/live/links.test.ts.

/** An `href` or `src` attribute holding an absolute web address. */
const HTML_LINK = /\b(?:href|src)\s*=\s*(["'])(https?:\/\/.*?)\1/gi;

/** A fenced block, then an inline span: an address inside either is an example, not a link. */
const MARKDOWN_CODE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n {0,3}\1[^\n]*$|(`+)[^\n]*?\2/gm;

/** A web address up to the first character Markdown or inline HTML ends one with. */
const MARKDOWN_LINK = /https?:\/\/[^\s<>"`|\\\]]+/g;

/** Punctuation that ends a sentence or closes a quote or emphasis around an address, not the address. */
const TRAILING_PUNCTUATION = ".,;:!?'*_~";

/** Answers that say a server is there and turned a script away, which is no verdict on the page. */
const GUARDED_STATUSES = [401, 403, 429];

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** Drops what follows an address in prose: closing punctuation, and a `)` its own text never opened. */
function trimTrailing(link: string): string {
  let end = link.length;
  for (;;) {
    const last = link.charAt(end - 1);
    const kept = link.slice(0, end);
    const unopened = last === ")" && count(kept, ")") > count(kept, "(");
    if (end === 0 || !(TRAILING_PUNCTUATION.includes(last) || unopened)) return kept;
    end--;
  }
}

function htmlLinks(html: string): string[] {
  return [...html.matchAll(HTML_LINK)].map((match) => match[2].replaceAll("&amp;", "&"));
}

function markdownLinks(markdown: string): string[] {
  return (markdown.replace(MARKDOWN_CODE, " ").match(MARKDOWN_LINK) ?? []).map(trimTrailing);
}

/**
 * The distinct `http(s)` addresses `text` links to, in the order they first appear and without their
 * fragments. A `.html` file is read for its `href` and `src` attributes; any other file is read as
 * Markdown, where every address outside code counts, since GitHub links a bare one too.
 */
export function externalLinks(path: string, text: string): string[] {
  const links = path.endsWith(".html") ? htmlLinks(text) : markdownLinks(text);
  return [...new Set(links.map((link) => link.replace(/#.*$/, "")))];
}

/** Whether an HTTP status, read after redirects, leaves the link standing. */
export function isLive(status: number): boolean {
  return (status >= 200 && status < 300) || GUARDED_STATUSES.includes(status);
}
