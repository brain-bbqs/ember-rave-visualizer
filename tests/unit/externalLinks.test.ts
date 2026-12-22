import { describe, expect, it } from "vitest";
import { externalLinks, isLive } from "../../scripts/externalLinks";

describe("externalLinks", () => {
  it("reads a page's href and src attributes, and nothing else", () => {
    const html = `
      <a class="logo" href="https://rave.wiki/" target="_blank"><img src='https://img.example.org/logo.png' /></a>
      <a href="https://example.org/search?a=1&amp;b=2">Search</a>
      <link rel="icon" href="/src/assets/logo.png" />
      <input placeholder="https://github.com/…/electrodes.tsv" />
      <svg xmlns="http://www.w3.org/2000/svg"></svg>
      <p>Not a link: https://example.org/prose</p>
    `;
    expect(externalLinks("index.html", html)).toEqual([
      "https://rave.wiki/",
      "https://img.example.org/logo.png",
      "https://example.org/search?a=1&b=2",
    ]);
  });

  it.each([
    ["an inline link", "See [RAVE](https://rave.wiki/).", ["https://rave.wiki/"]],
    ["a link with a title", '[RAVE](https://rave.wiki/ "RAVE")', ["https://rave.wiki/"]],
    ["a link in a table cell", "| [Open](https://example.org/?test&a=1) |", ["https://example.org/?test&a=1"]],
    [
      "a linked badge",
      "[![b](https://img.example.org/b.svg)](https://example.org/b)",
      ["https://img.example.org/b.svg", "https://example.org/b"],
    ],
    ["an address with its own parentheses", "[x](https://example.org/a_(b))", ["https://example.org/a_(b)"]],
    ["an autolink", "<https://example.org/auto>", ["https://example.org/auto"]],
    ["a bare address ending a sentence", "Served at https://example.org/site/.", ["https://example.org/site/"]],
    ["an emphasized address", "**https://example.org/bold**", ["https://example.org/bold"]],
    [
      "inline HTML",
      `<a href="https://example.org/a"><img src='https://example.org/i.svg'></a>`,
      ["https://example.org/a", "https://example.org/i.svg"],
    ],
    ["a reference definition", "[rave]: https://rave.wiki/", ["https://rave.wiki/"]],
  ])("reads %s in Markdown", (_name, markdown, expected) => {
    expect(externalLinks("README.md", markdown)).toEqual(expected);
  });

  it.each([
    ["an inline code span", "Served at `http://localhost:5173/` in development."],
    ["a double-backtick span", "The format ``([#N](https://example.org/pull/N))`` is required."],
    ["a fenced block", "```bash\ncurl https://example.org/install.sh\n```"],
    ["a tilde-fenced block", "~~~\nhttps://example.org/a\n~~~"],
    ["an indented fenced block", "- Run:\n\n   ```\n   curl https://example.org/a\n   ```"],
  ])("skips an address in %s", (_name, markdown) => {
    expect(externalLinks("docs/README.md", markdown)).toEqual([]);
  });

  it("keeps the links around a code block", () => {
    const markdown = "[a](https://example.org/a)\n\n```\nhttps://example.org/code\n```\n\n[b](https://example.org/b)";
    expect(externalLinks("README.md", markdown)).toEqual(["https://example.org/a", "https://example.org/b"]);
  });

  it("lists an address once, without its fragment", () => {
    const markdown = "[a](https://example.org/a#one) [b](https://example.org/a#two) [c](https://example.org/a)";
    expect(externalLinks("README.md", markdown)).toEqual(["https://example.org/a"]);
  });
});

describe("isLive", () => {
  it.each([200, 204, 206, 401, 403, 429])("takes %i as an answer from a live page", (status) => {
    expect(isLive(status)).toBe(true);
  });

  it.each([301, 400, 404, 410, 500, 502, 503])("takes %i as a dead link", (status) => {
    expect(isLive(status)).toBe(false);
  });
});
