// @vitest-environment jsdom
import { jsonResponse, routeFetch, textResponse } from "@brain-bbqs/test-utils/vitest";
import { resolveConfig } from "@brain-bbqs/ember-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_TABLE_BYTES } from "../../src/lib/electrodeTable";
import { RAVE_COMPATIBILITY_INDEX_URL, RAVE_COMPATIBILITY_RESULTS_URL } from "../../src/lib/raveCompatibilityIndex";
import { fakeArchiveBrowse } from "../../src/lib/testInjection";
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

describe("the order file lists are read in", () => {
  // More datasets than the pane reads at once, so the last ones wait for a free slot.
  const sizes = [5000, 40, 3000, 10, 700, 20, 90, 2000, 60];
  const datasets: FakeDataset[] = [
    ...sizes.map((manifestBytes, index): FakeDataset => ({
      id: `00000${index + 1}`,
      name: "New",
      manifestBytes,
      tables: [["electrodes.tsv", 100, { indexed: false }]],
    })),
    { id: "000010", name: "Indexed", manifestBytes: 800, tables: [["electrodes.tsv", 100]] },
  ];
  const [indexRoute, ...archive] = archiveRoutes(datasets);
  const smallToLarge = ["000004", "000006", "000002", "000009", "000007", "000005", "000008", "000003", "000001"];

  it.each([
    ["starts with indexed datasets, then goes from small to large", indexRoute, ["000010", ...smallToLarge]],
    [
      "goes from small to large when the index cannot be downloaded",
      { match: RAVE_COMPATIBILITY_INDEX_URL, respond: () => textResponse("down", 500) },
      [...smallToLarge.slice(0, 6), "000010", ...smallToLarge.slice(6)],
    ],
  ])("%s, while the list stays sorted by identifier", async (_name, index, expected) => {
    const fetchMock = routeFetch([index, ...archive]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, host()).refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("10 public EMBER datasets"));
    expect(fetchMock.callsTo("assets.jsonld").map((call) => call.url.split("/").at(-3))).toEqual(expected);
    expect(rows(els.browseDandisets)).toEqual([
      ...sizes.map((_size, position) => `00000${position + 1}New1 table`),
      "000010Indexed1 table",
    ]);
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

  it("reads the file lists of owned datasets right after the indexed ones", async () => {
    const fetchMock = routeFetch([
      {
        match: owned,
        respond: () =>
          jsonResponse({
            results: [{ identifier: "000009", embargo_status: "EMBARGOED", draft_version: { name: "Mine" } }],
          }),
      },
      { match: "/dandisets/000009/users/", respond: () => jsonResponse([{ username: "ada" }]) },
      { match: "/dandisets/000009/versions/draft/assets/", respond: () => jsonResponse({ results: [] }) },
      ...archiveRoutes([
        { id: "000001", name: "New", tables: [["electrodes.tsv", 100, { indexed: false }]] },
        { id: "000002", name: "Indexed", tables: [["electrodes.tsv", 100]] },
      ]),
    ]);
    vi.stubGlobal("fetch", fetchMock);
    const els = elements();
    await createBrowsePane(els, signedInHost()).refresh();
    await vi.waitFor(() => expect(els.browseStatus.textContent).toContain("2 public EMBER datasets"));
    const read = fetchMock.callsTo("/draft/assets").map((call) => /\/dandisets\/(\d+)\//.exec(call.url)?.[1]);
    expect(read).toEqual(["000002", "000009", "000001"]);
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
