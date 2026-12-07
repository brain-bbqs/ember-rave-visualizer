// @vitest-environment jsdom
import { jsonResponse, routeFetch, textResponse } from "@brain-bbqs/test-utils/vitest";
import { resolveConfig } from "@brain-bbqs/ember-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TABLE_BYTES } from "../../src/lib/electrodeTable";
import { RAVE_COMPATIBILITY_INDEX_URL } from "../../src/lib/raveCompatibilityIndex";
import { fakeArchiveBrowse } from "../../src/lib/testInjection";
import { createBrowsePane, type BrowsePaneElements, type BrowsePaneHost } from "../../src/ui/browsePane";
import { API, archiveRoutes, compatibilityIndex, type FakeDataset } from "./helpers/fakeArchive";

function elements(): BrowsePaneElements {
  const els: BrowsePaneElements = {
    browseFilter: document.createElement("input"),
    browseStatus: document.createElement("div"),
    browseDandisets: document.createElement("ul"),
    browseTables: document.createElement("ul"),
    browseTableHeading: document.createElement("span"),
    browseDandisetLink: document.createElement("a"),
  };
  document.body.replaceChildren(...Object.values(els));
  return els;
}

function host(overrides: Partial<BrowsePaneHost> = {}): BrowsePaneHost {
  return {
    config: () => resolveConfig({ dandisetId: "", oauthAccessToken: "" }),
    signedIn: () => false,
    hasToken: () => false,
    ensureFreshToken: vi.fn(() => Promise.resolve()),
    username: vi.fn(() => Promise.resolve("ada")),
    fakeListing: () => null,
    openTable: vi.fn(),
    ...overrides,
  };
}

function rows(list: HTMLUListElement): (string | null)[] {
  return [...list.querySelectorAll("li")].map((li) => li.textContent);
}

function rowButton(list: HTMLUListElement, text: string): HTMLButtonElement {
  const button = [...list.querySelectorAll<HTMLButtonElement>(".browse-item")].find((candidate) =>
    candidate.textContent?.includes(text),
  );
  if (!button) throw new Error(`No row containing ${text}`);
  return button;
}

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the public compatibility index", () => {
  const datasets: FakeDataset[] = [
    {
      id: "000001",
      name: "Alpha",
      tables: [
        ["sub-01/ieeg/sub-01_electrodes.tsv", 2048],
        ["big.csv", MAX_TABLE_BYTES + 1],
      ],
    },
    { id: "000002", name: "Beta", tables: [["video.mp4", 10]] },
    { id: "000003", name: "Private", tables: [["hidden.tsv", 1]] },
    { id: "000004", name: "Gamma", tables: [["electrodes.csv", 512]] },
  ];

  it("lists only public datasets holding indexed compatible tables", async () => {
    const fetchMock = routeFetch(archiveRoutes(datasets, ["000003"]));
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table", "000004Gamma1 table"]);
    expect(els.browseStatus.textContent).toBe(
      "2 public EMBER datasets with RAVE-compatible tables. Index updated 2026-12-06.",
    );
    expect(rows(els.browseTables)).toEqual(["Choose a dataset to see the tables in it."]);
    expect(fetchMock.callsTo("list-type=2")).toEqual([]);
    expect(fetchMock.callsTo("assets.jsonld")).toEqual([]);
  });

  it("opens an indexed dataset and sends a picked table to its host", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets, ["000003"])));
    const els = elements();
    const paneHost = host();
    await createBrowsePane(els, paneHost).refresh();

    rowButton(els.browseDandisets, "Alpha").click();
    expect(rowButton(els.browseDandisets, "Alpha").getAttribute("aria-current")).toBe("true");
    expect(els.browseTableHeading.textContent).toBe("Tables in 000001");
    expect(els.browseDandisetLink.href).toBe("https://dandi.emberarchive.org/dandiset/000001/draft");
    expect(rows(els.browseTables)).toEqual(["sub-01/ieeg/sub-01_electrodes.tsv2.0 KB"]);

    rowButton(els.browseTables, "sub-01").click();
    expect(paneHost.openTable).toHaveBeenCalledWith(
      expect.objectContaining({ path: "sub-01/ieeg/sub-01_electrodes.tsv", embargoed: false }),
    );
    expect(rowButton(els.browseTables, "sub-01").getAttribute("aria-current")).toBe("true");
  });

  it("filters by identifier, title or indexed file name", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets, ["000003"])));
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    vi.useFakeTimers();
    const filter = async (query: string): Promise<(string | null)[]> => {
      els.browseFilter.value = query;
      els.browseFilter.dispatchEvent(new Event("input"));
      await vi.advanceTimersByTimeAsync(150);
      return rows(els.browseDandisets);
    };
    expect(await filter("gamma")).toEqual(["000004Gamma1 table"]);
    expect(await filter("0001")).toEqual(["000001Alpha1 table"]);
    expect(await filter("electrodes.csv")).toEqual(["000004Gamma1 table"]);
    expect(await filter("nothing like it")).toEqual(["No dataset matches that filter."]);
  });

  it("fails closed when the compatibility index cannot be downloaded", async () => {
    vi.stubGlobal(
      "fetch",
      routeFetch([
        { match: RAVE_COMPATIBILITY_INDEX_URL, respond: () => textResponse("down", 500) },
        ...archiveRoutes([]),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    expect(els.browseStatus.textContent).toMatch(/^Could not read the RAVE-compatible EMBER index: GET .* HTTP 500/);
    expect(els.browseStatus.classList.contains("err")).toBe(true);
  });

  it("says when no compatible public table is indexed", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes([{ id: "000002", name: "Beta", tables: [] }])));
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    expect(rows(els.browseDandisets)).toEqual(["No public EMBER dataset currently holds a RAVE-compatible table."]);
  });

  it("caps the rows it draws at once", async () => {
    const many = Array.from({ length: 201 }, (_, index) => ({
      id: String(index).padStart(6, "0"),
      name: `Dataset ${index}`,
      tables: [["electrodes.tsv", 1]] as [string, number][],
    }));
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(many)));
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    const listed = rows(els.browseDandisets);
    expect(listed.length).toBe(201);
    expect(listed.at(-1)).toBe("Showing 200 of 201 matches; narrow the filter to see the rest.");
  });
});

describe("a signed-in visitor", () => {
  const owned = `${API}/dandisets/?user=me&embargoed=true&page_size=1000`;
  const signedInHost = (overrides: Partial<BrowsePaneHost> = {}) =>
    host({
      config: () => resolveConfig({ dandisetId: "", oauthAccessToken: "tok" }),
      signedIn: () => true,
      hasToken: () => true,
      ...overrides,
    });

  it("merges owned embargoed datasets and reads their tables on demand", async () => {
    vi.stubGlobal(
      "fetch",
      routeFetch([
        {
          match: owned,
          respond: () =>
            jsonResponse({
              results: [{ identifier: "000009", embargo_status: "EMBARGOED", draft_version: { name: "Mine" } }],
            }),
        },
        { match: "/dandisets/000009/users/", respond: () => jsonResponse([{ username: "ada" }]) },
        {
          match: "/dandisets/000009/versions/draft/assets/",
          respond: () => jsonResponse({ results: [{ asset_id: "a1", path: "sub-01_electrodes.tsv", size: 5 }] }),
        },
        ...archiveRoutes([{ id: "000001", name: "Alpha", tables: [["e.tsv", 1]] }]),
      ]),
    );
    const els = elements();
    const paneHost = signedInHost();
    await createBrowsePane(els, paneHost).refresh();
    expect(paneHost.ensureFreshToken).toHaveBeenCalled();
    expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table", "000009embargoedMine"]);

    rowButton(els.browseDandisets, "Mine").click();
    await vi.waitFor(() => expect(rows(els.browseTables)).toEqual(["sub-01_electrodes.tsv5 B"]));
    rowButton(els.browseTables, "sub-01").click();
    expect(paneHost.openTable).toHaveBeenCalledWith(
      expect.objectContaining({ embargoed: true, assetUrl: `${API}/assets/a1/download/` }),
    );
  });

  it("keeps the public index when owned datasets cannot be listed", async () => {
    vi.stubGlobal(
      "fetch",
      routeFetch([
        { match: owned, respond: () => textResponse("no", 500) },
        ...archiveRoutes([{ id: "000001", name: "Alpha", tables: [["e.tsv", 1]] }]),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();
    expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table"]);
    expect(console.warn).toHaveBeenCalledWith("Could not list your embargoed datasets:", expect.any(Error));
  });

  it("shows an empty owned dataset and marks an oversized private table as blocked", async () => {
    let assetRead = 0;
    vi.stubGlobal(
      "fetch",
      routeFetch([
        {
          match: owned,
          respond: () =>
            jsonResponse({
              results: [
                { identifier: "000008", embargo_status: "EMBARGOED", draft_version: { name: "Empty" } },
                { identifier: "000009", embargo_status: "EMBARGOED", draft_version: { name: "Large" } },
              ],
            }),
        },
        { match: "/dandisets/000008/users/", respond: () => jsonResponse([{ username: "ada" }]) },
        { match: "/dandisets/000009/users/", respond: () => jsonResponse([{ username: "ada" }]) },
        {
          match: "/versions/draft/assets/",
          respond: () =>
            jsonResponse(
              assetRead++ === 0
                ? { results: [] }
                : { results: [{ asset_id: "large", path: "large.csv", size: MAX_TABLE_BYTES + 1 }] },
            ),
        },
        ...archiveRoutes([{ id: "000001", name: "Alpha", tables: [["e.tsv", 1]] }]),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();

    rowButton(els.browseDandisets, "Empty").click();
    await vi.waitFor(() => expect(rows(els.browseTables)).toEqual(["This dataset holds no .tsv or .csv tables."]));
    expect(rowButton(els.browseDandisets, "Empty").textContent).toContain("no tables");

    rowButton(els.browseDandisets, "Large").click();
    await vi.waitFor(() => expect(rows(els.browseTables)).toEqual(["large.csv20.00 MB"]));
    expect(rowButton(els.browseTables, "large.csv").classList.contains("blocked")).toBe(true);
  });

  it("reports a private file-list failure", async () => {
    vi.stubGlobal(
      "fetch",
      routeFetch([
        {
          match: owned,
          respond: () =>
            jsonResponse({
              results: [{ identifier: "000009", embargo_status: "EMBARGOED", draft_version: { name: "Mine" } }],
            }),
        },
        { match: "/dandisets/000009/users/", respond: () => jsonResponse([{ username: "ada" }]) },
        { match: "/dandisets/000009/versions/draft/assets/", respond: () => textResponse("down", 500) },
        ...archiveRoutes([]),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();
    rowButton(els.browseDandisets, "Mine").click();
    await vi.waitFor(() => expect(rows(els.browseTables)[0]).toMatch(/could not be read.*HTTP 500/));
  });

  it("drops an owned file list that lands after another dataset is selected", async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal(
      "fetch",
      routeFetch([
        {
          match: owned,
          respond: () =>
            jsonResponse({
              results: [{ identifier: "000009", embargo_status: "EMBARGOED", draft_version: { name: "Mine" } }],
            }),
        },
        { match: "/dandisets/000009/users/", respond: () => jsonResponse([{ username: "ada" }]) },
        {
          match: "/dandisets/000009/versions/draft/assets/",
          respond: async () => {
            await held;
            return jsonResponse({ results: [{ asset_id: "late", path: "late.tsv", size: 1 }] });
          },
        },
        ...archiveRoutes([{ id: "000001", name: "Alpha", tables: [["public.tsv", 1]] }]),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();
    rowButton(els.browseDandisets, "Mine").click();
    rowButton(els.browseDandisets, "Alpha").click();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rows(els.browseTables)).toEqual(["public.tsv1 B"]);
  });
});

describe("rebuilding", () => {
  it("ignores a filter event before the pane has been read", async () => {
    vi.useFakeTimers();
    const els = elements();
    createBrowsePane(els, host());
    els.browseFilter.dispatchEvent(new Event("input"));
    await vi.advanceTimersByTimeAsync(150);
    expect(rows(els.browseDandisets)).toEqual([]);
  });

  it("refreshes only when auth state changes and reopens the selected table", async () => {
    const fetchMock = routeFetch(archiveRoutes([{ id: "000001", name: "Alpha", tables: [["e.tsv", 1]] }]));
    vi.stubGlobal("fetch", fetchMock);
    let signedIn = false;
    const els = elements();
    const pane = createBrowsePane(els, host({ signedIn: () => signedIn }));
    pane.syncToAuth();
    expect(fetchMock.calls).toEqual([]);

    await pane.refresh();
    rowButton(els.browseDandisets, "Alpha").click();
    rowButton(els.browseTables, "e.tsv").click();
    const reads = fetchMock.callsTo("rave_compatible_tables.jsonl.gz").length;
    pane.syncToAuth();
    expect(fetchMock.callsTo("rave_compatible_tables.jsonl.gz").length).toBe(reads);

    signedIn = true;
    pane.syncToAuth();
    await vi.waitFor(() => expect(fetchMock.callsTo("rave_compatible_tables.jsonl.gz").length).toBe(reads + 1));
    await vi.waitFor(() => expect(els.browseTableHeading.textContent).toBe("Tables in 000001"));
    expect(rowButton(els.browseTables, "e.tsv").getAttribute("aria-current")).toBe("true");
  });

  it("does not let a superseded index request paint over the current one", async () => {
    let release: () => void = () => {};
    const slow = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    vi.stubGlobal(
      "fetch",
      routeFetch([
        {
          match: RAVE_COMPATIBILITY_INDEX_URL,
          respond: async () => {
            if (first) {
              first = false;
              await slow;
              return textResponse(compatibilityIndex([{ id: "000666", name: "Stale", tables: [["stale.tsv", 1]] }]));
            }
            return textResponse(compatibilityIndex([{ id: "000001", name: "Alpha", tables: [["e.tsv", 1]] }]));
          },
        },
      ]),
    );
    const els = elements();
    const pane = createBrowsePane(els, host());
    const stale = pane.refresh();
    await pane.refresh();
    release();
    await stale;
    expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table"]);
  });

  it("silently ends a refresh whose index request is aborted by a replacement", async () => {
    let request = 0;
    const body = compatibilityIndex([{ id: "000001", name: "Alpha", tables: [["e.tsv", 1]] }]);
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      request += 1;
      if (request === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        });
      }
      return Promise.resolve(new Response(body));
    }) as unknown as typeof fetch;
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    const pane = createBrowsePane(els, host());
    const replaced = pane.refresh();
    await Promise.resolve();
    await pane.refresh();
    await replaced;
    expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table"]);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("a faked listing", () => {
  it("is drawn as handed over, with nothing read from the archive or index", async () => {
    const fetchMock = routeFetch([]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, host({ fakeListing: () => fakeArchiveBrowse(4, true) })).refresh();
    expect(rows(els.browseDandisets)).toEqual(["214000Test dataset 13 tables", "214001embargoedTest dataset 21 table"]);
    expect(fetchMock.calls).toEqual([]);
  });
});
