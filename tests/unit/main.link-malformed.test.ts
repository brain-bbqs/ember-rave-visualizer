// @vitest-environment jsdom
// Boots the real app on a link whose dataset number was cut short: the load card says why nothing opened.
import { routeFetch } from "@brain-bbqs/test-utils/vitest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { archiveRoutes } from "./helpers/fakeArchive";
import { bootMain, el } from "./helpers/mainHarness";

beforeAll(async () => {
  await bootMain({
    url: "?test&fake_viewer&dandiset=694",
    fetch: routeFetch(archiveRoutes([{ id: "000001", name: "Public Lab", tables: [["sub-01_electrodes.csv", 70]] }])),
  });
});

describe("main.ts boot on a link with a malformed dataset number", () => {
  it("says so beside the datasets that can be opened", async () => {
    await vi.waitFor(() => expect(el("browse-status").textContent).toContain("1 public EMBER dataset"));
    expect(el("ember-source-pane").hidden).toBe(false);
    expect(el("load-status").classList.contains("error")).toBe(true);
    expect(el("load-status").textContent).toBe(
      "Could not open the linked dataset" + "The link does not name a dataset by its six-digit number.",
    );
  });
});
