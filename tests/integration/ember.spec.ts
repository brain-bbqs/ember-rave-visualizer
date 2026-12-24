import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, stubIdentity } from "@brain-bbqs/test-utils/playwright";
import { STORAGE_KEY } from "../../src/lib/settings";

test.describe("EMBER sign-in and browsing", () => {
  test("the sign-in button starts the EMBER OAuth redirect", async ({ page }) => {
    await page.goto("/?test&fake_viewer");
    // The archive itself is out of scope here: intercept the redirect and assert only that the app
    // leaves for the right authorize URL.
    await page.route("https://api-dandi.emberarchive.org/**", (route) => route.fulfill({ body: "" }));
    await page.locator("#oauth-signin-btn").click();
    await page.waitForURL(/api-dandi\.emberarchive\.org\/oauth\/authorize\//);
    const url = new URL(page.url());
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toMatch(/^http:\/\/(localhost|127\.0\.0\.1):\d+\/$/);
  });

  test("a returning visitor lands signed in, with their account in the header", async ({ page }) => {
    const tokens = { accessToken: "stored-token", expiresAt: Date.now() + 3_600_000 };
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
      STORAGE_KEY,
      JSON.stringify({ oauth: tokens }),
    ] as const);
    await stubIdentity(page, { username: "ada", name: "Ada Lovelace" });
    await page.goto("/?test&fake_viewer");
    await expect(page.locator("#oauth-signin-btn")).toBeHidden();
    await expect(page.locator("#oauth-avatar")).toHaveText("AL");
    await page.locator("#oauth-avatar").hover();
    await expect(page.locator("#oauth-username")).toHaveText("ada");
  });

  test("Browse EMBER lists datasets and their tables, and answers a pick", async ({ page }) => {
    await page.goto("/?test&fake_viewer&signed_in&remote_listing=4");
    const datasets = page.locator("#browse-dandisets .browse-item");
    await expect(datasets).toHaveCount(2);
    await expect(datasets.nth(1).locator(".badge")).toHaveText("embargoed");

    await datasets.first().click();
    await expect(page.locator("#browse-table-heading")).toHaveText("Tables in 214000");
    await expect(page.locator("#browse-dandiset-link")).toHaveAttribute(
      "href",
      "https://dandi.emberarchive.org/dandiset/214000/draft",
    );
    const tables = page.locator("#browse-tables .browse-item");
    await expect(tables).toHaveCount(3);
    await tables.first().click();
    await expect(page.locator("#load-status")).toContainText("Could not download the electrode table");
  });

  test("the address of an open table opens it again", async ({ page }) => {
    await page.goto("/?test&fake_viewer&remote_listing=7");
    await page.locator("#browse-dandisets .browse-item").nth(1).click();
    await expect(page).toHaveURL(/\/\?test&fake_viewer&remote_listing=7&dandiset=214001$/);
    await page.locator("#browse-tables .browse-item").nth(1).click();
    await expect(page).toHaveURL(/&dandiset=214001&path=sub-05\/ieeg\/sub-05_electrodes\.tsv$/);

    await page.reload();
    await expect(page.locator("#browse-table-heading")).toHaveText("Tables in 214001");
    await expect(page.locator("#browse-dandisets [aria-current=true]")).toContainText("214001");
    await expect(page.locator("#browse-tables [aria-current=true]")).toContainText("sub-05_electrodes.tsv");
    // The fake table's address leads nowhere, so loading it ends as a click on it would.
    await expect(page.locator("#load-status")).toContainText("Could not download the electrode table");
  });

  test("a link that cannot be opened is explained on a phone without overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/?test&fake_viewer&remote_listing=7&dandiset=214000&path=sub-99/ieeg/sub-99_electrodes.tsv");
    await expect(page.locator("#load-status")).toContainText("Could not open the linked table");
    await expectNoHorizontalOverflow(page);
  });

  test("Browse EMBER hides a dataset without compatible tables", async ({ page }) => {
    await page.goto("/?test&fake_viewer&remote_listing=0");
    await expect(page.locator("#browse-dandisets .browse-item")).toHaveCount(0);
    await expect(page.locator("#browse-dandisets")).toContainText(
      "No public EMBER dataset currently holds a RAVE-compatible table.",
    );
  });
});
