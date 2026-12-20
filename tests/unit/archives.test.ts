// @vitest-environment jsdom
import { jsonResponse, routeFetch, textResponse } from "@brain-bbqs/test-utils/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  contentIdFromBlobUrl,
  dandisetWebUrl,
  EMBER_ARCHIVE,
  fetchDandisetName,
  fetchDandisetTables,
  indexDandisets,
  listManifestObjects,
  mergeDandisets,
  parseListing,
  pickManifestVersion,
  selectTableAssets,
  tableFileName,
  tableRefusal,
  type ArchiveDandiset,
  type ArchiveTable,
} from "../../src/lib/archives";
import { MAX_TABLE_BYTES } from "../../src/lib/electrodeTable";

const BUCKET = EMBER_ARCHIVE.origin;

function listingXml(
  keys: [key: string | null, size: string | number | null, etag?: string, lastModified?: string][],
  nextToken?: string,
): string {
  const contents = keys
    .map(
      ([key, size, etag, lastModified]) =>
        `<Contents>${key === null ? "" : `<Key>${key}</Key>`}${size === null ? "" : `<Size>${String(size)}</Size>`}${etag === undefined ? "" : `<ETag>${etag}</ETag>`}${lastModified === undefined ? "" : `<LastModified>${lastModified}</LastModified>`}</Contents>`,
    )
    .join("");
  const next = nextToken ? `<NextContinuationToken>${nextToken}</NextContinuationToken>` : "";
  return `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${next}${contents}</ListBucketResult>`;
}

function dandiset(
  id: string,
  manifestBytes = 0,
  version = "draft",
  manifestEtag: string | null = null,
): ArchiveDandiset {
  return { id, version, manifestBytes, manifestEtag, embargoed: false };
}

function table(path: string, size: number | null): ArchiveTable {
  return {
    dandisetId: "000001",
    path,
    size,
    assetUrl: "https://example.test/a",
    downloadUrl: null,
    embargoed: false,
    contentId: null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("public bucket discovery", () => {
  it("parses listing entries, missing keys and sizes, and continuation tokens", () => {
    expect(
      parseListing(
        listingXml(
          [
            ["dandisets/000001/draft/assets.jsonld", 10, '"manifest-etag"', "2026-12-20T00:00:00Z"],
            [null, 9],
            ["missing-size", null, "", "2026-12-19T00:00:00Z"],
            ["bad-size", "nope"],
          ],
          "next",
        ),
      ),
    ).toEqual({
      entries: [
        { key: "dandisets/000001/draft/assets.jsonld", size: 10, etag: '"manifest-etag"' },
        { key: "missing-size", size: 0, etag: "last-modified:2026-12-19T00:00:00Z" },
        { key: "bad-size", size: 0, etag: null },
      ],
      nextToken: "next",
    });
    expect(() => parseListing("<<not xml")).toThrow(/could not be parsed/);
  });

  it("follows listing continuation tokens", async () => {
    const fetchMock = routeFetch([
      {
        match: "continuation-token=tok",
        respond: () => textResponse(listingXml([["dandisets/000002/draft/assets.jsonld", 2]])),
      },
      {
        match: `${BUCKET}/?list-type=2`,
        respond: () => textResponse(listingXml([["dandisets/000001/draft/assets.jsonld", 1]], "tok")),
      },
    ]);
    vi.stubGlobal("fetch", fetchMock);
    expect(await listManifestObjects()).toEqual([
      { key: "dandisets/000001/draft/assets.jsonld", size: 1, etag: null },
      { key: "dandisets/000002/draft/assets.jsonld", size: 2, etag: null },
    ]);
    expect(fetchMock.calls[1].url).toContain("continuation-token=tok");
  });

  it("stops at its page backstop and reports HTTP failures", async () => {
    const endless = routeFetch([{ match: BUCKET, respond: () => textResponse(listingXml([], "again")) }]);
    vi.stubGlobal("fetch", endless);
    expect(await listManifestObjects()).toEqual([]);
    expect(endless.calls).toHaveLength(200);

    vi.stubGlobal("fetch", routeFetch([{ match: BUCKET, respond: () => textResponse("denied", 403) }]));
    await expect(listManifestObjects()).rejects.toThrow(/HTTP 403/);
  });
});

describe("dataset indexing", () => {
  it.each([
    [["0.1", "draft"], "draft"],
    [["0.1", "0.2"], "0.2"],
    [[], null],
  ])("picks a manifest version from %j", (versions, expected) => {
    expect(pickManifestVersion(versions)).toBe(expected);
  });

  it("indexes only asset manifests and prefers draft", () => {
    expect(
      indexDandisets([
        { key: "dandisets/000002/draft/assets.jsonld", size: 20, etag: '"draft"' },
        { key: "dandisets/000001/0.1/assets.jsonld", size: 5, etag: '"old"' },
        { key: "dandisets/000001/0.2/assets.jsonld", size: 7, etag: '"latest"' },
        { key: "dandisets/000002/draft/dandiset.jsonld", size: 3, etag: '"metadata"' },
        { key: "other/000003/draft/assets.jsonld", size: 1, etag: '"other"' },
      ]),
    ).toEqual([dandiset("000001", 7, "0.2", '"latest"'), dandiset("000002", 20, "draft", '"draft"')]);
  });

  it("orders public and owned datasets together, with the owned entry winning", () => {
    const owned: ArchiveDandiset = { ...dandiset("000002"), embargoed: true, name: "Mine" };
    expect(mergeDandisets([dandiset("000003"), dandiset("000002")], [owned])).toEqual([owned, dandiset("000003")]);
  });
});

describe("dataset manifests", () => {
  const bucketUrl = `${BUCKET}/blobs/abc/def/abcdef123456`;
  const apiUrl = "https://api-dandi.emberarchive.org/api/assets/a1/download/";

  it("selects table assets, immutable blob IDs, sizes and API URLs", () => {
    expect(
      selectTableAssets("000001", [
        { path: "z.tsv", contentSize: 12, contentUrl: [apiUrl, bucketUrl] },
        { path: "a.csv", contentUrl: [bucketUrl] },
        { path: "video.mp4", contentUrl: [bucketUrl] },
        { path: "elsewhere.tsv", contentUrl: ["not a url", "https://example.test/e.tsv", 4] },
        { contentUrl: [bucketUrl] },
        null,
      ]),
    ).toEqual([
      {
        dandisetId: "000001",
        path: "a.csv",
        size: null,
        assetUrl: bucketUrl,
        downloadUrl: bucketUrl,
        embargoed: false,
        contentId: "abcdef123456",
      },
      {
        dandisetId: "000001",
        path: "z.tsv",
        size: 12,
        assetUrl: apiUrl,
        downloadUrl: bucketUrl,
        embargoed: false,
        contentId: "abcdef123456",
      },
    ]);
    expect(selectTableAssets("000001", { nope: true })).toEqual([]);
    expect(contentIdFromBlobUrl("https://example.test/not-a-blob")).toBeNull();
    expect(contentIdFromBlobUrl("not a url")).toBeNull();
  });

  it("reads table and title manifests", async () => {
    vi.stubGlobal(
      "fetch",
      routeFetch([
        { match: "/dandiset.jsonld", respond: () => jsonResponse({ name: "A title" }) },
        {
          match: "/assets.jsonld",
          respond: () => jsonResponse([{ path: "e.tsv", contentSize: 3, contentUrl: [bucketUrl] }]),
        },
      ]),
    );
    expect(await fetchDandisetName(dandiset("000001"))).toBe("A title");
    expect(await fetchDandisetTables(dandiset("000001"))).toHaveLength(1);
  });

  it("treats an unreadable or unnamed title as missing and passes cancellation through", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", routeFetch([{ match: BUCKET, respond: () => textResponse("denied", 403) }]));
    expect(await fetchDandisetName(dandiset("000001"))).toBeNull();

    vi.stubGlobal("fetch", routeFetch([{ match: BUCKET, respond: () => jsonResponse({ name: 4 }) }]));
    expect(await fetchDandisetName(dandiset("000001"))).toBeNull();

    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal("fetch", routeFetch([]));
    await expect(fetchDandisetName(dandiset("000001"), controller.signal)).rejects.toThrow();
  });
});

describe("display helpers", () => {
  it("names, limits, and links tables and datasets", () => {
    expect(tableFileName(table("sub-01/ieeg/sub-01_electrodes.tsv", 1))).toBe("sub-01_electrodes.tsv");
    expect(tableFileName(table("dir/", 1))).toBe("dir/");
    expect(tableRefusal(table("a.tsv", MAX_TABLE_BYTES + 1))).toMatch(/20 MB/);
    expect(tableRefusal(table("a.tsv", MAX_TABLE_BYTES))).toBeNull();
    expect(tableRefusal(table("a.tsv", null))).toBeNull();
    expect(dandisetWebUrl(dandiset("000123"))).toBe("https://dandi.emberarchive.org/dandiset/000123/draft");
  });
});
