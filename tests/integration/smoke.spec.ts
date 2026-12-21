import { expect, test } from "@playwright/test";
import { forEachViewport, seedTheme } from "@brain-bbqs/test-utils/playwright";
import { THEME_KEY } from "../../src/lib/settings";
import { dropFile } from "./helpers/drop";

const VALID_TSV = "Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel\n1\t-8.2\t4.2\t30.1\tA1";
const VALID_CSV = "Electrode,MNI152_x,MNI152_y,MNI152_z,Label\n1,-8.2,4.2,30.1,A1";

// The shared shell's header as it lays out its own 3rem logo, restated from @brain-bbqs/ui's
// shell.css so a test can put it back and see that the app's larger drawing moved nothing.
const SHELL_HEADER = `
  .site-header { position: static !important; }
  .header-logo-link {
    position: static !important;
    max-width: none !important;
    transform: none !important;
  }
  .header-logo {
    width: auto !important;
    max-width: none !important;
    height: 3rem !important;
    max-height: none !important;
    transform: none !important;
  }
  @media (min-width: 601px) {
    .site-header { grid-template-columns: 1fr auto 1fr !important; }
    .header-logo-link, .site-header > h1, .header-actions { grid-area: auto !important; }
  }
  @media (max-width: 600px) {
    .site-header { grid-template-columns: auto 1fr !important; }
    .header-logo-link { grid-area: 1 / 1 !important; }
  }
`;

test.describe("EMBER RAVE Visualizer", () => {
  test("renders the BBQS shell, source picker, viewer, and credits", async ({ page }) => {
    await page.setViewportSize({ width: 2048, height: 1100 });
    await page.goto("/?test&fake_viewer");
    await expect(page).toHaveTitle("EMBER RAVE Visualizer");
    await expect(page.locator("h1")).toHaveText("EMBER RAVE Visualizer");
    await expect(page.locator(".site-subtitle")).toContainText("MNI152 template brain");
    await expect(page.locator(".header-logo")).toBeVisible();
    const logoLink = page.getByRole("link", { name: "RAVE.wiki" });
    await expect(logoLink).toHaveAttribute("href", "https://rave.wiki/");
    await expect(logoLink).toHaveAttribute("target", "_blank");
    await expect(page.locator(".brand-watermark-logo")).toBeVisible();
    await expect(page.locator("#version-indicator")).toHaveAttribute(
      "href",
      "https://github.com/brain-bbqs/ember-rave-visualizer",
    );
    await expect(page.locator("#dropzone")).toBeVisible();
    await expect(page.locator("#viewer-card")).toBeVisible();
    await expect(page.locator("#viewer-test-placeholder")).toBeVisible();
    await expect(page.locator(".viewer-credit")).toContainText("three-brain-js");
  });

  test("loads and removes a dropped local electrode table", async ({ page }) => {
    await page.goto("/?test&fake_viewer");
    await dropFile(page, {
      name: "subject.tsv",
      mimeType: "text/tab-separated-values",
      buffer: Buffer.from(VALID_TSV),
    });
    const status = page.locator("#load-status");
    await expect(status).toContainText("subject.tsv loaded");
    await expect(status).toContainText("1 electrode · 5 columns · Local file");
    await expect(page.locator("#clear-electrodes-btn")).toBeVisible();

    await page.locator("#clear-electrodes-btn").click();
    await expect(status).toBeHidden();
  });

  forEachViewport(test, "keeps Reset on one line in the load card's top-right corner", async ({ page }) => {
    await page.goto("/?test&fake_viewer&mock_table");
    const reset = page.locator("#clear-electrodes-btn");
    await expect(reset).toHaveText("Reset");
    const row = await page.locator("#load-card .card-toprow").boundingBox();
    const button = await reset.boundingBox();
    const picker = await page.locator("#source-tabs").boundingBox();
    if (!row || !button || !picker) throw new Error("The load card's top row is not laid out");
    const lines = await reset.evaluate((element) => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    });

    expect(button.x + button.width).toBeCloseTo(row.x + row.width, 0);
    expect(button.y + button.height).toBeLessThanOrEqual(picker.y + picker.height);
    expect(button.x >= picker.x + picker.width || button.y + button.height <= picker.y).toBe(true);
    expect(lines).toBe(1);
  });

  forEachViewport(test, "draws the header logo larger without moving the rest of the header", async ({ page }) => {
    await page.goto("/?test&fake_viewer");
    const logo = page.locator(".header-logo");
    await expect(logo).toHaveJSProperty("complete", true);
    const measure = () =>
      page.evaluate(() => {
        const box = (rect: DOMRect) => [rect.left, rect.top, rect.right, rect.bottom];
        const text = (element: Element) => {
          const range = element.ownerDocument.createRange();
          range.selectNodeContents(element);
          return box(range.getBoundingClientRect());
        };
        const find = (selector: string) => {
          const element = document.querySelector(selector);
          if (!element) throw new Error(`${selector} is not on the page`);
          return element;
        };
        return {
          logo: box(find(".header-logo").getBoundingClientRect()),
          title: text(find(".site-header h1")),
          description: text(find(".site-subtitle span")),
          actions: box(find(".header-actions").getBoundingClientRect()),
          card: box(find("#load-card").getBoundingClientRect()),
        };
      });

    const drawn = await measure();
    await page.addStyleTag({ content: SHELL_HEADER });
    const shell = await measure();

    const [left, top, right, bottom] = drawn.logo;
    expect(bottom - top).toBeGreaterThan(shell.logo[3] - shell.logo[1]);
    expect(top).toBeGreaterThanOrEqual(0);
    for (const part of ["title", "description", "actions", "card"] as const) {
      for (const [edge, value] of drawn[part].entries()) expect(value).toBeCloseTo(shell[part][edge], 0);
      const [partLeft, partTop, partRight, partBottom] = drawn[part];
      expect(right <= partLeft || left >= partRight || bottom <= partTop || top >= partBottom).toBe(true);
    }
  });

  test("rejects a non-table drop before trying to load it", async ({ page }) => {
    await page.goto("/?test&fake_viewer");
    await dropFile(page, { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await expect(page.locator("#dropzone-reject")).toContainText("not a table");
    await expect(page.locator("#load-status")).toBeHidden();
  });

  test("converts a GitHub blob URL to raw content and loads it", async ({ page }) => {
    const rawUrl = "https://raw.githubusercontent.com/rave-ieeg/rave-ieeg.github.io/abc123/posts/3dviewer/PAV080.csv";
    await page.route(rawUrl, async (route) => {
      await route.fulfill({ status: 200, contentType: "text/csv", body: VALID_CSV });
    });
    await page.goto("/?test&fake_viewer");
    await page.locator("#source-url-btn").click();
    await expect(page.locator("#url-source-pane")).toBeVisible();
    await page
      .locator("#url-input")
      .fill("https://github.com/rave-ieeg/rave-ieeg.github.io/blob/abc123/posts/3dviewer/PAV080.csv");
    await page.locator("#load-url-btn").click();
    await expect(page.locator("#load-status")).toContainText("PAV080.csv loaded");
    await expect(page.locator("#load-status")).toContainText("raw.githubusercontent.com");
  });

  test("lands on a deterministic loaded state from ?test&fake_viewer&mock_table", async ({ page }) => {
    await page.goto("/?test&fake_viewer&mock_table");
    await expect(page.locator("#load-status")).toContainText("test-injection-mock-electrodes.tsv loaded");
    await expect(page.locator("#viewer-test-placeholder")).toBeVisible();
  });

  test("expands the MNI152 viewer to full screen and exits again", async ({ page }) => {
    await page.goto("/?test&fake_viewer");
    const fullscreenButton = page.locator("#viewer-fullscreen-btn");

    await fullscreenButton.click();
    await expect(fullscreenButton).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe("viewer-card");

    await fullscreenButton.click();
    await expect(fullscreenButton).toHaveAttribute("aria-pressed", "false");
  });

  test("flips the theme and keeps it across reloads", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/?test&fake_viewer");
    await page.locator("#theme-toggle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("applies a stored theme before first paint", async ({ page }) => {
    await seedTheme(page, "dark", { storageKey: THEME_KEY });
    await page.goto("/?test&fake_viewer");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("opens What's New from the footer and the changelog fragment", async ({ page }) => {
    await page.goto("/?test&fake_viewer");
    const modal = page.locator("#whats-new-modal");
    await page.locator("#whats-new-button").click();
    await expect(modal).toBeVisible();
    await expect(page).toHaveURL(/#changelog$/);
    await page.locator("#whats-new-close").click();
    await expect(modal).toBeHidden();
    await expect(page).not.toHaveURL(/#changelog$/);

    await page.goto("/?test&fake_viewer#changelog");
    await expect(modal).toBeVisible();
  });

  test("flows the footer below the wide viewer at a standard desktop viewport", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/?test&fake_viewer");
    await expect(page.locator(".brand-watermark-link")).toBeHidden();
    await expect(page.locator(".page-footer-bar")).toHaveCSS("position", "static");
    await expect(page.locator(".footer-brand-link")).toBeVisible();
  });
});
