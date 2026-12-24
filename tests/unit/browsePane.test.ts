// @vitest-environment jsdom
import { jsonResponse, routeFetch, textResponse } from "@brain-bbqs/test-utils/vitest";
import { resolveConfig } from "@brain-bbqs/ember-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TABLE_BYTES } from "../../src/lib/electrodeTable";
import { RAVE_COMPATIBILITY_INDEX_URL, RAVE_COMPATIBILITY_RESULTS_URL } from "../../src/lib/raveCompatibilityIndex";
import { fakeArchiveBrowse } from "../../src/lib/testInjection";
import type { DandisetLink } from "../../src/lib/urlState";
import { createBrowsePane, type BrowsePaneElements, type BrowsePaneHost } from "../../src/ui/browsePane";
import { API, archiveRoutes, compatibilityIndex, indexedBlobUrl, type FakeDataset } from "./helpers/fakeArchive";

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
    onOpen: vi.fn(),
    onLinkError: vi.fn(),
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

describe("the public compatibility index and local fallback", () => {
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
    await vi.waitFor(() =>
      expect(els.browseStatus.textContent).toBe(
        "2 public EMBER datasets with RAVE-compatible tables. Index updated 2026-12-06.",
      ),
    );
    expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table", "000004Gamma1 table"]);
    expect(rows(els.browseTables)).toEqual(["Choose a dataset to see the tables in it."]);
    expect(fetchMock.callsTo("list-type=2")).toHaveLength(1);
    expect(fetchMock.callsTo("assets.jsonld")).toHaveLength(3);
    expect(fetchMock.callsTo("/blobs/")).toEqual([]);
  });

  it("opens an indexed dataset and sends a picked table to its host", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets, ["000003"])));
    const els = elements();
    const paneHost = host();
    await createBrowsePane(els, paneHost).refresh();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toContain("000001Alpha1 table"));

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
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toHaveLength(2));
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

  it("scans unknown public files when the compatibility index cannot be downloaded", async () => {
    const fallback: FakeDataset[] = [
      {
        id: "000005",
        name: "Fallback",
        tables: [
          ["z-compatible.csv", 100, { indexed: false }],
          ["a-compatible.csv", 100, { indexed: false }],
          ["not-rave.tsv", 100, { indexed: false, compatible: false }],
        ],
      },
    ];
    const routes = archiveRoutes(fallback);
    vi.stubGlobal(
      "fetch",
      routeFetch([
        { match: RAVE_COMPATIBILITY_INDEX_URL, respond: () => textResponse("down", 500) },
        ...routes.slice(1),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toEqual(["000005Fallback2 tables"]));
    rowButton(els.browseDandisets, "Fallback").click();
    expect(rows(els.browseTables)).toEqual(["a-compatible.csv100 B", "z-compatible.csv100 B"]);
    expect(els.browseStatus.classList.contains("err")).toBe(false);
    expect(console.warn).toHaveBeenCalledWith(
      "Could not read the RAVE compatibility index; scanning files locally:",
      expect.any(Error),
    );
    const publicDownloads = (fetch as ReturnType<typeof routeFetch>).callsTo("/blobs/");
    expect(publicDownloads).toHaveLength(3);
    for (const call of publicDownloads) expect(new Headers(call.init?.headers).get("Authorization")).toBeNull();
  });

  it("uses cached incompatible results without downloading public table bodies again", async () => {
    const fetchMock = routeFetch(
      archiveRoutes([{ id: "000005", name: "Not RAVE", tables: [["ordinary.csv", 100, { compatible: false }]] }]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    await vi.waitFor(() =>
      expect(rows(els.browseDandisets)).toEqual(["No public EMBER dataset currently holds a RAVE-compatible table."]),
    );
    expect(fetchMock.callsTo("/blobs/")).toEqual([]);
  });

  it("skips an unchanged Dandiset manifest after caching its compatible tables", async () => {
    const datasets: FakeDataset[] = [{ id: "000005", name: "Cached", tables: [["electrodes.tsv", 100]] }];
    const fetchMock = routeFetch(archiveRoutes(datasets));
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    const pane = createBrowsePane(els, host());

    await pane.refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("1 public EMBER dataset"));
    expect(fetchMock.callsTo("/dandisets/000005/draft/assets.jsonld")).toHaveLength(1);

    await pane.refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("1 public EMBER dataset"));
    expect(fetchMock.callsTo("/dandisets/000005/draft/assets.jsonld")).toHaveLength(1);
    expect(rows(els.browseDandisets)).toEqual(["000005Cached1 table"]);
  });

  it("rechecks a changed manifest while reusing cached content assessments", async () => {
    const datasets: FakeDataset[] = [
      {
        id: "000005",
        name: "Changed",
        manifestEtag: "first",
        tables: [["electrodes.tsv", 100, { indexed: false }]],
      },
    ];
    const fetchMock = routeFetch(archiveRoutes(datasets));
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    const pane = createBrowsePane(els, host());

    await pane.refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("1 public EMBER dataset"));
    expect(fetchMock.callsTo("/blobs/")).toHaveLength(1);

    datasets[0].manifestEtag = "second";
    await pane.refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("1 public EMBER dataset"));
    expect(fetchMock.callsTo("/dandisets/000005/draft/assets.jsonld")).toHaveLength(2);
    expect(fetchMock.callsTo("/blobs/")).toHaveLength(1);
  });

  it("does not cache a partial Dandiset result after a table download fails", async () => {
    const datasets: FakeDataset[] = [
      { id: "000005", name: "Retry", tables: [["electrodes.tsv", 100, { indexed: false }]] },
    ];
    const blobUrl = indexedBlobUrl("000005", 0);
    const routes = archiveRoutes(datasets);
    const fetchMock = routeFetch([
      { match: blobUrl, respond: () => textResponse("down", 500) },
      ...routes.filter((route) => route.match !== blobUrl),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    const pane = createBrowsePane(els, host());

    await pane.refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("0 public EMBER datasets"));
    await pane.refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("0 public EMBER datasets"));
    expect(fetchMock.callsTo("/dandisets/000005/draft/assets.jsonld")).toHaveLength(2);
    expect(fetchMock.callsTo(blobUrl)).toHaveLength(2);
  });

  it("keeps a confirmed dataset clickable while another dataset finishes checking", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const datasets: FakeDataset[] = [
      { id: "000001", name: "Confirmed", tables: [["confirmed.tsv", 10]] },
      { id: "000002", name: "Checking", tables: [["checking.tsv", 10, { indexed: false }]] },
    ];
    const heldUrl = indexedBlobUrl("000002", 0);
    const routes = archiveRoutes(datasets);
    const fetchMock = routeFetch([
      {
        match: heldUrl,
        respond: async () => {
          await held;
          return new Response("Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel");
        },
      },
      ...routes.filter((route) => route.match !== heldUrl),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    await vi.waitFor(() => expect(fetchMock.callsTo(heldUrl)).toHaveLength(1));
    const confirmedButton = rowButton(els.browseDandisets, "Confirmed");

    release();
    await vi.waitFor(() => expect(els.browseDandisets.textContent).toContain("Checking"));
    expect(rowButton(els.browseDandisets, "Confirmed")).toBe(confirmedButton);
    expect(confirmedButton.isConnected).toBe(true);
    confirmedButton.click();
    expect(rows(els.browseTables)).toEqual(["confirmed.tsv10 B"]);
  });

  it("scans public files locally when the complete cached results cannot be downloaded", async () => {
    const datasets: FakeDataset[] = [
      { id: "000005", name: "Not RAVE", tables: [["ordinary.csv", 100, { compatible: false }]] },
    ];
    const routes = archiveRoutes(datasets);
    const fetchMock = routeFetch([
      { match: RAVE_COMPATIBILITY_RESULTS_URL, respond: () => textResponse("down", 500) },
      ...routes.filter((route) => route.match !== RAVE_COMPATIBILITY_RESULTS_URL),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    await vi.waitFor(() =>
      expect(rows(els.browseDandisets)).toEqual(["No public EMBER dataset currently holds a RAVE-compatible table."]),
    );
    expect(fetchMock.callsTo("/blobs/")).toHaveLength(1);
    expect(console.warn).toHaveBeenCalledWith("Could not read cached RAVE compatibility results:", expect.any(Error));
  });

  it("says when no compatible public table is indexed", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes([{ id: "000002", name: "Beta", tables: [] }])));
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    await vi.waitFor(() =>
      expect(rows(els.browseDandisets)).toEqual(["No public EMBER dataset currently holds a RAVE-compatible table."]),
    );
  });

  it("does not reveal a stale indexed dataset absent from the anonymous public listing", async () => {
    const datasets: FakeDataset[] = [
      { id: "000001", name: "Public", tables: [["public.tsv", 10]] },
      { id: "000002", name: "No longer public", tables: [["private.tsv", 10]] },
    ];
    vi.stubGlobal(
      "fetch",
      routeFetch([
        { match: RAVE_COMPATIBILITY_INDEX_URL, respond: () => textResponse(compatibilityIndex(datasets)) },
        ...archiveRoutes(datasets, ["000002"]).slice(1),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toEqual(["000001Public1 table"]));
    expect(els.browseDandisets.textContent).not.toContain("No longer public");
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
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toHaveLength(201));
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

  it("shows only compatible embargoed files after scanning them with the archive token", async () => {
    const fetchMock = routeFetch([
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
        respond: () =>
          jsonResponse({
            results: [
              { asset_id: "a1", blob: "private-compatible", path: "sub-01_electrodes.tsv", size: 80 },
              { asset_id: "a2", blob: "private-incompatible", path: "notes.csv", size: 20 },
            ],
          }),
      },
      { match: "/assets/a1/download/", respond: () => new Response("Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel") },
      { match: "/assets/a2/download/", respond: () => new Response("name,value") },
      ...archiveRoutes([{ id: "000001", name: "Alpha", tables: [["e.tsv", 1]] }]),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    const paneHost = signedInHost();
    await createBrowsePane(els, paneHost).refresh();
    expect(paneHost.ensureFreshToken).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table", "000009embargoedMine1 table"]),
    );

    rowButton(els.browseDandisets, "Mine").click();
    expect(rows(els.browseTables)).toEqual(["sub-01_electrodes.tsv80 B"]);
    expect(els.browseTables.textContent).not.toContain("notes.csv");
    for (const call of fetchMock.callsTo("/assets/a")) {
      expect(new Headers(call.init?.headers).get("Authorization")).toBe("Bearer tok");
    }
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
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table"]));
    expect(console.warn).toHaveBeenCalledWith("Could not list your embargoed datasets:", expect.any(Error));
  });

  it("hides owned datasets that have no compatible files", async () => {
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
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("1 public EMBER dataset"));
    expect(els.browseDandisets.textContent).not.toContain("Empty");
    expect(els.browseDandisets.textContent).not.toContain("Large");
  });

  it("explains an empty owned dataset if it was selected while its file list loaded", async () => {
    let release = (): void => undefined;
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
            return jsonResponse({ results: [] });
          },
        },
        ...archiveRoutes([]),
      ]),
    );
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();
    rowButton(els.browseDandisets, "Mine").click();
    release();
    await vi.waitFor(() => expect(rows(els.browseTables)).toEqual(["This dataset holds no .tsv or .csv tables."]));
    expect(els.browseDandisets.textContent).not.toContain("Mine");
  });

  it("explains an incompatible owned dataset if it was selected while its files were checked", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fetchMock = routeFetch([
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
        respond: () => jsonResponse({ results: [{ asset_id: "a1", blob: "not-rave", path: "notes.csv", size: 20 }] }),
      },
      {
        match: "/assets/a1/download/",
        respond: async () => {
          await held;
          return new Response("name,value");
        },
      },
      ...archiveRoutes([]),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();
    await vi.waitFor(() => expect(fetchMock.callsTo("/assets/a1/download/")).toHaveLength(1));
    rowButton(els.browseDandisets, "Mine").click();
    release();
    await vi.waitFor(() =>
      expect(rows(els.browseTables)).toEqual(["This dataset holds no RAVE-compatible .tsv or .csv tables."]),
    );
    expect(els.browseDandisets.textContent).not.toContain("Mine");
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

  it("shows a selected embargoed dataset while its compatibility check is pending", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const fetchMock = routeFetch([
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
        respond: () => jsonResponse({ results: [{ asset_id: "a1", blob: "held-blob", path: "held.tsv", size: 10 }] }),
      },
      {
        match: "/assets/a1/download/",
        respond: async () => {
          await held;
          return new Response("Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel");
        },
      },
      ...archiveRoutes([]),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();
    await vi.waitFor(() => expect(fetchMock.callsTo("/assets/a1/download/")).toHaveLength(1));
    rowButton(els.browseDandisets, "Mine").click();
    expect(rows(els.browseTables)).toEqual(["Checking files for RAVE-compatible headers…"]);
    release();
    await vi.waitFor(() => expect(rows(els.browseTables)).toEqual(["held.tsv10 B"]));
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
    await vi.waitFor(() => expect(els.browseDandisets.textContent).toContain("Alpha"));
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
    await vi.waitFor(() => expect(els.browseDandisets.textContent).toContain("Alpha"));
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

describe("a link", () => {
  const datasets: FakeDataset[] = [
    {
      id: "000001",
      name: "Alpha",
      tables: [
        ["sub-01/a.tsv", 10],
        ["sub-02/b.tsv", 10],
        ["notes.csv", 10, { compatible: false }],
      ],
    },
    { id: "000002", name: "Beta", tables: [["other.tsv", 10]] },
  ];

  /** Opens `link` in a fresh pane, as the page does at boot. */
  async function openLinked(link: DandisetLink, overrides: Partial<BrowsePaneHost> = {}) {
    const els = elements();
    const paneHost = host(overrides);
    const pane = createBrowsePane(els, paneHost);
    pane.openLink(link);
    await pane.refresh();
    return { els, pane, paneHost };
  }

  /** The archive serving `datasets`, with one table's download held back until `release` is called. */
  function heldArchive(served: FakeDataset[], id: string, index: number, body: string) {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const url = indexedBlobUrl(id, index);
    const fetchMock = routeFetch([
      {
        match: url,
        respond: async () => {
          await held;
          return new Response(body);
        },
      },
      ...archiveRoutes(served).filter((route) => route.match !== url),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    return { release, waiting: () => vi.waitFor(() => expect(fetchMock.callsTo(url)).toHaveLength(1)) };
  }

  const unchecked = (compatible: boolean): FakeDataset[] => [
    { id: "000001", name: "Alpha", tables: [["new.tsv", 10, { indexed: false, compatible }]] },
    datasets[1],
  ];

  function settled(els: BrowsePaneElements): Promise<void> {
    return vi.waitFor(() => expect(els.browseStatus.textContent).toContain("with RAVE-compatible tables"));
  }

  it("to a dataset selects it and loads nothing", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets)));
    const { els, paneHost } = await openLinked({ dandiset: "000001", path: null });
    await settled(els);
    expect(rowButton(els.browseDandisets, "Alpha").getAttribute("aria-current")).toBe("true");
    expect(els.browseTableHeading.textContent).toBe("Tables in 000001");
    expect(rows(els.browseTables)).toEqual(["sub-01/a.tsv10 B", "sub-02/b.tsv10 B"]);
    expect(paneHost.openTable).not.toHaveBeenCalled();
    expect(paneHost.onLinkError).not.toHaveBeenCalled();
    expect(paneHost.onOpen).toHaveBeenLastCalledWith({ dandiset: "000001", path: null });
  });

  it("to a table selects its dataset, marks it and loads it once", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets)));
    const { els, paneHost } = await openLinked({ dandiset: "000001", path: "sub-02/b.tsv" });
    await settled(els);
    expect(rowButton(els.browseTables, "sub-02/b.tsv").getAttribute("aria-current")).toBe("true");
    expect(rowButton(els.browseTables, "sub-01/a.tsv").getAttribute("aria-current")).toBeNull();
    expect(paneHost.openTable).toHaveBeenCalledTimes(1);
    expect(paneHost.openTable).toHaveBeenCalledWith(
      expect.objectContaining({ dandisetId: "000001", path: "sub-02/b.tsv" }),
    );
    expect(paneHost.onOpen).toHaveBeenLastCalledWith({ dandiset: "000001", path: "sub-02/b.tsv" });
  });

  it("to a table still being checked waits for the check", async () => {
    const archive = heldArchive(unchecked(true), "000001", 0, "Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel");
    const { els, paneHost } = await openLinked({ dandiset: "000001", path: "new.tsv" });
    await archive.waiting();
    expect(rows(els.browseTables)).toEqual(["Checking files for RAVE-compatible headers…"]);
    expect(paneHost.openTable).not.toHaveBeenCalled();
    expect(paneHost.onLinkError).not.toHaveBeenCalled();

    archive.release();
    await vi.waitFor(() => expect(paneHost.openTable).toHaveBeenCalledTimes(1));
    expect(rowButton(els.browseTables, "new.tsv").getAttribute("aria-current")).toBe("true");
  });

  it("to a table that turns out not to be compatible says so, leaving the dataset open", async () => {
    const archive = heldArchive(unchecked(false), "000001", 0, "name,value");
    const { els, paneHost } = await openLinked({ dandiset: "000001", path: "new.tsv" });
    await archive.waiting();
    archive.release();
    await vi.waitFor(() => expect(paneHost.onLinkError).toHaveBeenCalledTimes(1));
    expect(paneHost.onLinkError).toHaveBeenCalledWith({
      title: "Could not open the linked table",
      detail: "No RAVE-compatible table was found at new.tsv in dataset 000001.",
    });
    expect(els.browseTableHeading.textContent).toBe("Tables in 000001");
  });

  it.each(["sub-99/missing.tsv", "notes.csv"])(
    "to %s, which is not offered, says so and lists the rest",
    async (path) => {
      vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets)));
      const { els, paneHost } = await openLinked({ dandiset: "000001", path });
      await settled(els);
      expect(paneHost.onLinkError).toHaveBeenCalledTimes(1);
      expect(paneHost.onLinkError).toHaveBeenCalledWith({
        title: "Could not open the linked table",
        detail: `No RAVE-compatible table was found at ${path} in dataset 000001.`,
      });
      expect(paneHost.openTable).not.toHaveBeenCalled();
      expect(rowButton(els.browseDandisets, "Alpha").getAttribute("aria-current")).toBe("true");
      expect(rows(els.browseTables)).toEqual(["sub-01/a.tsv10 B", "sub-02/b.tsv10 B"]);
    },
  );

  it.each([
    [
      "to a table whose check failed says that, not that the table is missing",
      "new.tsv",
      "new.tsv in dataset 000001 could not be checked. Reload the page to try again.",
    ],
    [
      "to a missing table says so even when the check of another one failed",
      "old.tsv",
      "No RAVE-compatible table was found at old.tsv in dataset 000001.",
    ],
  ])("%s", async (_what, path, detail) => {
    const blobUrl = indexedBlobUrl("000001", 0);
    vi.stubGlobal(
      "fetch",
      routeFetch([
        { match: blobUrl, respond: () => textResponse("down", 503) },
        ...archiveRoutes(unchecked(true)).filter((route) => route.match !== blobUrl),
      ]),
    );
    const { paneHost } = await openLinked({ dandiset: "000001", path });
    await vi.waitFor(() => expect(paneHost.onLinkError).toHaveBeenCalledTimes(1));
    expect(paneHost.onLinkError).toHaveBeenCalledWith({ title: "Could not open the linked table", detail });
  });

  it("to one of two paths holding the same content opens that path, also from the browser's cache", async () => {
    const sessions = ["ses-01/a.tsv", "ses-02/a.tsv"];
    const fetchMock = routeFetch(
      archiveRoutes([
        {
          id: "000001",
          name: "Alpha",
          tables: sessions.map((path) => [path, 10, { indexed: false, contentId: "same-content" }]),
        },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    for (const path of sessions) {
      const { els, paneHost } = await openLinked({ dandiset: "000001", path });
      await settled(els);
      expect(paneHost.openTable).toHaveBeenCalledTimes(1);
      expect(paneHost.openTable).toHaveBeenCalledWith(expect.objectContaining({ path }));
      expect(rows(els.browseTables)).toEqual(sessions.map((listed) => `${listed}10 B`));
    }
    expect(fetchMock.callsTo("assets.jsonld")).toHaveLength(1);
    expect(fetchMock.callsTo("/blobs/")).toHaveLength(1);
  });

  it("to a dataset whose file list fails says that, not that the table is missing", async () => {
    vi.stubGlobal(
      "fetch",
      routeFetch([
        { match: "/dandisets/000001/draft/assets.jsonld", respond: () => textResponse("down", 500) },
        ...archiveRoutes(datasets).filter((route) => !String(route.match).endsWith("000001/draft/assets.jsonld")),
      ]),
    );
    const { paneHost } = await openLinked({ dandiset: "000001", path: "sub-01/a.tsv" });
    await vi.waitFor(() => expect(paneHost.onLinkError).toHaveBeenCalledTimes(1));
    expect(paneHost.onLinkError).toHaveBeenCalledWith({
      title: "Could not open the linked table",
      detail: expect.stringMatching(/^The file list for 000001 could not be read: .*HTTP 500/),
    });
  });

  it.each([
    [
      "signed out, offering sign-in",
      false,
      "Dataset 000003 is not a public EMBER dataset. If it is an embargoed one of your own, sign in with EMBER to open it.",
    ],
    ["signed in", true, "Dataset 000003 is not a public EMBER dataset or one of your own embargoed ones."],
  ])("to a dataset that is not listed says so %s", async (_when, signedIn, detail) => {
    vi.stubGlobal(
      "fetch",
      routeFetch(archiveRoutes([...datasets, { id: "000003", tables: [["x.tsv", 1]] }], ["000003"])),
    );
    const { els, paneHost } = await openLinked({ dandiset: "000003", path: "x.tsv" }, { signedIn: () => signedIn });
    await settled(els);
    expect(paneHost.onLinkError).toHaveBeenCalledTimes(1);
    expect(paneHost.onLinkError).toHaveBeenCalledWith({ title: "Could not open the linked dataset", detail });
    expect(paneHost.onOpen).not.toHaveBeenCalled();
    expect(rows(els.browseTables)).toEqual(["Choose a dataset to see the tables in it."]);
  });

  const ownedList = `${API}/dandisets/?user=me&embargoed=true&page_size=1000`;
  const ownedOne = (): Response => jsonResponse({ results: [{ identifier: "000009", embargo_status: "EMBARGOED" }] });

  it.each([
    [
      "the visitor's own datasets",
      "000009",
      { match: ownedList, respond: () => textResponse("expired", 401) },
      "Dataset 000009 is not a public EMBER dataset, and your own embargoed ones could not be checked: Authentication failed: please sign out and sign in again.",
    ],
    [
      "its owners",
      "000009",
      { match: "/dandisets/000009/users/", respond: () => textResponse("down", 503) },
      expect.stringMatching(/^Dataset 000009 is not .* could not be checked: .*HTTP 503/),
    ],
    [
      "another dataset's owners",
      "000008",
      { match: "/dandisets/000009/users/", respond: () => textResponse("down", 503) },
      "Dataset 000008 is not a public EMBER dataset or one of your own embargoed ones.",
    ],
  ])("to an unlisted dataset, when listing %s fails, says what is known", async (_what, dandiset, failing, detail) => {
    vi.stubGlobal("fetch", routeFetch([failing, { match: ownedList, respond: ownedOne }, ...archiveRoutes(datasets)]));
    const { paneHost } = await openLinked(
      { dandiset, path: null },
      {
        config: () => resolveConfig({ dandisetId: "", oauthAccessToken: "tok" }),
        signedIn: () => true,
        hasToken: () => true,
      },
    );
    expect(paneHost.onLinkError).toHaveBeenCalledTimes(1);
    expect(paneHost.onLinkError).toHaveBeenCalledWith({ title: "Could not open the linked dataset", detail });
  });

  it("does not call a dataset private when the archive could not be read", async () => {
    vi.stubGlobal("fetch", routeFetch([{ match: "https://", respond: () => textResponse("down", 503) }]));
    const { paneHost } = await openLinked({ dandiset: "000001", path: null });
    expect(paneHost.onLinkError).toHaveBeenCalledWith({
      title: "Could not open the linked dataset",
      detail: expect.stringMatching(/^The EMBER archive could not be read: /),
    });
  });

  it("gives way to a dataset picked while its table is being checked", async () => {
    const archive = heldArchive(unchecked(true), "000001", 0, "Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel");
    const { els, paneHost } = await openLinked({ dandiset: "000001", path: "new.tsv" });
    await archive.waiting();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toEqual(["000002Beta1 table"]));
    rowButton(els.browseDandisets, "Beta").click();
    expect(paneHost.onOpen).toHaveBeenLastCalledWith({ dandiset: "000002", path: null });

    archive.release();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toContain("000001Alpha1 table"));
    await settled(els);
    rowButton(els.browseDandisets, "Alpha").click();
    expect(rows(els.browseTables)).toEqual(["new.tsv10 B"]);
    expect(paneHost.openTable).not.toHaveBeenCalled();
    expect(paneHost.onLinkError).not.toHaveBeenCalled();
  });

  it("stands when its own dataset is clicked while its table is being checked", async () => {
    const partly: FakeDataset[] = [
      {
        id: "000001",
        name: "Alpha",
        tables: [
          ["known.tsv", 10],
          ["new.tsv", 10, { indexed: false }],
        ],
      },
    ];
    const archive = heldArchive(partly, "000001", 1, "Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel");
    const { els, paneHost } = await openLinked({ dandiset: "000001", path: "new.tsv" });
    await archive.waiting();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toEqual(["000001Alpha1 table"]));
    rowButton(els.browseDandisets, "Alpha").click();
    expect(paneHost.onOpen).toHaveBeenLastCalledWith({ dandiset: "000001", path: "new.tsv" });
    archive.release();
    await vi.waitFor(() => expect(paneHost.openTable).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["on its way", "dropLink"],
    ["loaded", "releaseTable"],
  ] as const)("gives way to a table from elsewhere %s before the archive has been read", async (_when, method) => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets)));
    const els = elements();
    const paneHost = host();
    const pane = createBrowsePane(els, paneHost);
    pane.openLink({ dandiset: "000001", path: "sub-01/a.tsv" });
    const read = pane.refresh();
    pane[method]();
    await read;
    await settled(els);
    expect(paneHost.openTable).not.toHaveBeenCalled();
    expect(paneHost.onOpen).not.toHaveBeenCalled();
    expect(rows(els.browseTables)).toEqual(["Choose a dataset to see the tables in it."]);
  });

  it("opens in a faked listing", async () => {
    const fetchMock = routeFetch([]);
    vi.stubGlobal("fetch", fetchMock);
    const { els, paneHost } = await openLinked(
      { dandiset: "214001", path: "sub-05/ieeg/sub-05_electrodes.tsv" },
      { fakeListing: () => fakeArchiveBrowse(7, false) },
    );
    expect(rowButton(els.browseDandisets, "214001").getAttribute("aria-current")).toBe("true");
    expect(rowButton(els.browseTables, "sub-05").getAttribute("aria-current")).toBe("true");
    expect(paneHost.openTable).toHaveBeenCalledTimes(1);
    expect(fetchMock.calls).toEqual([]);
  });

  it("reports a table or a dataset missing from a faked listing", async () => {
    const fakeListing = () => fakeArchiveBrowse(0, false);
    const table = await openLinked({ dandiset: "214000", path: "sub-01/none.tsv" }, { fakeListing });
    expect(table.paneHost.onLinkError).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not open the linked table" }),
    );
    expect(rows(table.els.browseTables)).toEqual(["This dataset holds no .tsv or .csv tables."]);
    const dataset = await openLinked({ dandiset: "999999", path: null }, { fakeListing });
    expect(dataset.paneHost.onLinkError).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not open the linked dataset" }),
    );
  });
});

describe("what it tells its host is open", () => {
  const datasets: FakeDataset[] = [
    { id: "000001", name: "Alpha", tables: [["a.tsv", 10]] },
    { id: "000002", name: "Beta", tables: [["b.tsv", 10]] },
  ];

  it("follows the dataset on show and the table marked in it", async () => {
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets)));
    const els = elements();
    const paneHost = host();
    const pane = createBrowsePane(els, paneHost);
    await pane.refresh();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toHaveLength(2));
    const click = (list: HTMLUListElement, text: string): unknown => {
      rowButton(list, text).click();
      return vi.mocked(paneHost.onOpen).mock.lastCall?.[0];
    };
    expect(click(els.browseDandisets, "Alpha")).toEqual({ dandiset: "000001", path: null });
    expect(click(els.browseTables, "a.tsv")).toEqual({ dandiset: "000001", path: "a.tsv" });
    expect(click(els.browseDandisets, "Alpha")).toEqual({ dandiset: "000001", path: "a.tsv" });
    expect(click(els.browseDandisets, "Beta")).toEqual({ dandiset: "000002", path: null });
    expect(click(els.browseDandisets, "Alpha")).toEqual({ dandiset: "000001", path: "a.tsv" });

    pane.releaseTable();
    expect(rowButton(els.browseTables, "a.tsv").getAttribute("aria-current")).toBeNull();
    expect(click(els.browseDandisets, "Alpha")).toEqual({ dandiset: "000001", path: null });
  });

  it("leaves out the file paths of an embargoed dataset", async () => {
    const els = elements();
    const paneHost = host({ fakeListing: () => fakeArchiveBrowse(4, true) });
    await createBrowsePane(els, paneHost).refresh();
    rowButton(els.browseDandisets, "embargoed").click();
    rowButton(els.browseTables, "sub-04").click();
    expect(paneHost.openTable).toHaveBeenCalledTimes(1);
    expect(vi.mocked(paneHost.onOpen).mock.calls).toEqual([
      [{ dandiset: "214001", path: null }],
      [{ dandiset: "214001", path: null }],
    ]);
  });

  it("does not take a dataset for gone when the archive cannot be read after signing out", async () => {
    let signedIn = true;
    vi.stubGlobal("fetch", routeFetch(archiveRoutes(datasets)));
    const els = elements();
    const paneHost = host({ signedIn: () => signedIn });
    const pane = createBrowsePane(els, paneHost);
    await pane.refresh();
    await vi.waitFor(() => expect(rows(els.browseDandisets)).toHaveLength(2));
    rowButton(els.browseDandisets, "Alpha").click();
    vi.mocked(paneHost.onOpen).mockClear();

    vi.stubGlobal("fetch", routeFetch([{ match: "https://", respond: () => textResponse("down", 503) }]));
    signedIn = false;
    pane.syncToAuth();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("Could not read the EMBER archive"));
    expect(paneHost.onOpen).not.toHaveBeenCalled();
  });

  it("follows a dataset lost to signing out, and is quiet about one that is reopened", async () => {
    let signedIn = true;
    const els = elements();
    const paneHost = host({
      signedIn: () => signedIn,
      fakeListing: () => fakeArchiveBrowse(signedIn ? 4 : 3, signedIn),
    });
    const pane = createBrowsePane(els, paneHost);
    await pane.refresh();
    rowButton(els.browseDandisets, "embargoed").click();
    signedIn = false;
    pane.syncToAuth();
    await vi.waitFor(() => expect(paneHost.onOpen).toHaveBeenLastCalledWith(null));

    rowButton(els.browseDandisets, "214000").click();
    vi.mocked(paneHost.onOpen).mockClear();
    signedIn = true;
    pane.syncToAuth();
    await vi.waitFor(() => expect(els.browseTableHeading.textContent).toBe("Tables in 214000"));
    expect(paneHost.onOpen).not.toHaveBeenCalled();
    expect(paneHost.onLinkError).not.toHaveBeenCalled();
  });
});
