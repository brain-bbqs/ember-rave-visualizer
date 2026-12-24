// @vitest-environment jsdom
// Boots the real app on a shared link to a public EMBER table: the table loads as if it had been
// picked, and from then on the address follows what is open.
import { routeFetch } from "@brain-bbqs/test-utils/vitest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { archiveRoutes, COMPATIBLE_CSV, type FakeDataset } from "./helpers/fakeArchive";
import { bootMain, el, pickFile } from "./helpers/mainHarness";

const DATASETS: FakeDataset[] = [
  {
    id: "000001",
    name: "Public Lab",
    tables: [
      ["sub-01/ieeg/sub-01_electrodes.csv", 70],
      ["sub-02/ieeg/sub-02_electrodes.csv", 70],
    ],
  },
  { id: "000002", name: "Other Lab", tables: [["other.csv", 70]] },
];
const REMOTE_TABLE = "https://tables.test/remote.csv";

beforeAll(async () => {
  await bootMain({
    url: "?test&dandiset=000001&fake_viewer&path=sub-02/ieeg/sub-02_electrodes.csv#section",
    fetch: routeFetch([
      { match: REMOTE_TABLE, respond: () => new Response(COMPATIBLE_CSV) },
      ...archiveRoutes(DATASETS),
    ]),
  });
});

function click(listId: string, text: string): void {
  const button = [...el(listId).querySelectorAll<HTMLButtonElement>(".browse-item")].find((candidate) =>
    candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`No row containing ${text}`);
  button.click();
}

function submitUrl(url: string): void {
  el<HTMLInputElement>("url-input").value = url;
  el<HTMLFormElement>("url-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function current(listId: string): (string | null)[] {
  return [...el(listId).querySelectorAll("[aria-current=true] .browse-label")].map((label) => label.textContent);
}

/** The address after the page's own path, less the flags and the fragment that must never change. */
function openInAddress(): string {
  const address = window.location.search + window.location.hash;
  expect(address).toMatch(/^\?test&fake_viewer(&.*)?#section$/);
  return address.slice("?test&fake_viewer".length, -"#section".length);
}

function loaded(name: string): Promise<void> {
  return vi.waitFor(() => expect(el("load-status").textContent).toContain(`${name} loaded`));
}

describe("main.ts boot on a link to a public table", () => {
  it("opens Browse EMBER on the dataset and loads the table", async () => {
    expect(el("ember-source-pane").hidden).toBe(false);
    expect(el("source-ember-btn").getAttribute("aria-pressed")).toBe("true");
    await loaded("sub-02_electrodes.csv");
    expect(current("browse-dandisets")).toEqual(["Public Lab"]);
    expect(current("browse-tables")).toEqual(["sub-02/ieeg/sub-02_electrodes.csv"]);
    expect(openInAddress()).toBe("&dandiset=000001&path=sub-02/ieeg/sub-02_electrodes.csv");
  });

  it("names another table as soon as it is picked", async () => {
    click("browse-tables", "sub-01");
    expect(el("load-status").textContent).toContain("Downloading sub-01_electrodes.csv");
    expect(openInAddress()).toBe("&dandiset=000001&path=sub-01/ieeg/sub-01_electrodes.csv");
    await loaded("sub-01_electrodes.csv");
  });

  it("drops the table from the address when another dataset is selected", async () => {
    click("browse-dandisets", "Other Lab");
    expect(openInAddress()).toBe("&dandiset=000002");
    await vi.waitFor(() => expect(el("browse-tables").textContent).toContain("other.csv"));
    click("browse-tables", "other.csv");
    expect(openInAddress()).toBe("&dandiset=000002&path=other.csv");
    await loaded("other.csv");
  });

  it("stays put while the source tabs are switched", () => {
    el("source-local-btn").click();
    el("source-url-btn").click();
    el("source-ember-btn").click();
    expect(openInAddress()).toBe("&dandiset=000002&path=other.csv");
  });

  it("keeps the dataset and drops the table on Reset", () => {
    el("clear-electrodes-btn").click();
    expect(openInAddress()).toBe("&dandiset=000002");
    expect(current("browse-dandisets")).toEqual(["Other Lab"]);
    expect(current("browse-tables")).toEqual([]);
  });

  it("keeps both when a local file or a URL is refused, as the table is still in the viewer", async () => {
    click("browse-tables", "other.csv");
    await loaded("other.csv");
    const refused = async (title: string): Promise<void> => {
      await vi.waitFor(() => expect(el("load-status").textContent).toContain(title));
      expect(openInAddress()).toBe("&dandiset=000002&path=other.csv");
      expect(current("browse-tables")).toEqual(["other.csv"]);
    };
    pickFile(new File(["name,value"], "notes.csv", { type: "text/csv" }));
    await refused("Could not load the electrode table");
    submitUrl("https://tables.test/notes.txt");
    await refused("Could not download the electrode table");
  });

  it("drops both for a local file, and stays bare on its Reset", async () => {
    pickFile(new File([COMPATIBLE_CSV], "mine.csv", { type: "text/csv" }));
    await loaded("mine.csv");
    expect(openInAddress()).toBe("");
    expect(current("browse-tables")).toEqual([]);
    el("clear-electrodes-btn").click();
    expect(openInAddress()).toBe("");
  });

  it("drops both for a table loaded from a URL", async () => {
    click("browse-tables", "other.csv");
    expect(openInAddress()).toBe("&dandiset=000002&path=other.csv");
    submitUrl(REMOTE_TABLE);
    await loaded("remote.csv");
    expect(openInAddress()).toBe("");
  });
});
