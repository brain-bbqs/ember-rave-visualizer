import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMBER_ARCHIVE } from "../../src/lib/archives";
import { MAX_TABLE_BYTES, RAVE_HEADER_VALIDATOR_VERSION, RAVE_REQUIRED_COLUMNS } from "../../src/lib/electrodeTable";
import {
  fetchRaveCompatibilityIndex,
  fetchRaveCompatibilityResults,
  parseRaveCompatibilityIndex,
  parseRaveCompatibilityResults,
  RAVE_COMPATIBILITY_INDEX_SCHEMA_VERSION,
  RAVE_COMPATIBILITY_INDEX_URL,
  RAVE_COMPATIBILITY_RESULTS_URL,
} from "../../src/lib/raveCompatibilityIndex";

const META = {
  format: "ember-rave-compatible-tables",
  schemaVersion: RAVE_COMPATIBILITY_INDEX_SCHEMA_VERSION,
  validatorVersion: RAVE_HEADER_VALIDATOR_VERSION,
  generatedAt: "2026-12-06T12:00:00Z",
  requiredColumns: RAVE_REQUIRED_COLUMNS,
  maxTableBytes: MAX_TABLE_BYTES,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonl(meta: Record<string, unknown> = META, table: Record<string, unknown> = {}): string {
  return [
    JSON.stringify({ $meta: meta }),
    JSON.stringify({
      "000002": {
        name: "Second",
        version: "draft",
        tables: [{ contentId: "abcdef123456", path: "sub-02/electrodes.csv", size: 42, ...table }],
      },
    }),
    JSON.stringify({
      "000001": {
        name: "First",
        version: "draft",
        tables: [{ contentId: "123456abcdef", path: "sub-01/electrodes.tsv", size: 24 }],
      },
    }),
  ].join("\n");
}

describe("parseRaveCompatibilityIndex", () => {
  it("validates the contract and turns content IDs into trusted public EMBER blob URLs", () => {
    const parsed = parseRaveCompatibilityIndex(jsonl());
    expect(parsed.generatedAt).toBe(META.generatedAt);
    expect(parsed.datasets.map((dandiset) => [dandiset.id, dandiset.name])).toEqual([
      ["000001", "First"],
      ["000002", "Second"],
    ]);
    expect(parsed.tables.get("000002")).toEqual([
      {
        dandisetId: "000002",
        path: "sub-02/electrodes.csv",
        size: 42,
        assetUrl: `${EMBER_ARCHIVE.origin}/blobs/abc/def/abcdef123456`,
        downloadUrl: `${EMBER_ARCHIVE.origin}/blobs/abc/def/abcdef123456`,
        embargoed: false,
        contentId: "abcdef123456",
      },
    ]);
  });

  it.each([
    ["schema", { ...META, schemaVersion: 2 }, /schema version 2/],
    ["validator", { ...META, validatorVersion: 2 }, /validator version 2/],
    ["columns", { ...META, requiredColumns: ["Electrode"] }, /required-column contract/],
    ["size", { ...META, maxTableBytes: 1 }, /different table size limit/],
    ["timestamp", { ...META, generatedAt: "never" }, /generation time/],
    ["format", { ...META, format: "something-else" }, /not a RAVE compatibility index/],
  ])("rejects an incompatible %s contract", (_, meta, message) => {
    expect(() => parseRaveCompatibilityIndex(jsonl(meta))).toThrow(message);
  });

  it.each([
    ["content ID", { contentId: "bad/id" }],
    ["extension", { path: "electrodes.txt" }],
    ["size", { size: MAX_TABLE_BYTES + 1 }],
  ])("rejects a table with an invalid %s", (_, table) => {
    expect(() => parseRaveCompatibilityIndex(jsonl(META, table))).toThrow(/invalid table 1/);
  });

  it.each([
    ["metadata value", `${JSON.stringify({ $meta: null })}`, /valid metadata record/],
    ["Dandiset identifier", jsonl().replace('"000002"', '"two"'), /invalid Dandiset ID/],
    ["Dandiset value", jsonl().replace('"name":"Second"', '"name":2'), /invalid record for Dandiset/],
  ])("rejects an invalid %s", (_, contents, message) => {
    expect(() => parseRaveCompatibilityIndex(contents)).toThrow(message);
  });

  it.each([
    ["empty input", "", /empty/],
    ["invalid JSON", "not json", /invalid JSON on line 1/],
    ["non-record JSON", "[]", /invalid record on line 1/],
    ["missing metadata", jsonl().split("\n").slice(1).join("\n"), /no metadata record/],
    ["duplicate metadata", `${JSON.stringify({ $meta: META })}\n${JSON.stringify({ $meta: META })}`, /repeats/],
  ])("rejects %s", (_, contents, message) => {
    expect(() => parseRaveCompatibilityIndex(contents)).toThrow(message);
  });
});

describe("fetchRaveCompatibilityIndex", () => {
  it("downloads and decompresses the published gzip artifact", async () => {
    const fetcher = vi.fn(() =>
      Promise.resolve(new Response(new Uint8Array(gzipSync(jsonl())), { status: 200 })),
    ) as unknown as typeof fetch;
    expect((await fetchRaveCompatibilityIndex(undefined, fetcher)).datasets).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledWith(RAVE_COMPATIBILITY_INDEX_URL, { signal: undefined, cache: "no-cache" });
  });

  it("also accepts an uncompressed artifact response", async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response(jsonl()))) as unknown as typeof fetch;
    expect((await fetchRaveCompatibilityIndex(undefined, fetcher)).datasets).toHaveLength(2);
  });

  it("explains when a browser cannot decompress the published artifact", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    const fetcher = vi.fn(() =>
      Promise.resolve(new Response(new Uint8Array(gzipSync(jsonl())), { status: 200 })),
    ) as unknown as typeof fetch;
    await expect(fetchRaveCompatibilityIndex(undefined, fetcher)).rejects.toThrow(/cannot decompress/);
  });

  it("reports a failed download", async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response("no", { status: 503 }))) as unknown as typeof fetch;
    await expect(fetchRaveCompatibilityIndex(undefined, fetcher)).rejects.toThrow(/HTTP 503/);
  });
});

describe("the complete cached compatibility results", () => {
  const results = [
    JSON.stringify({ abcdef123456: { validatorVersion: RAVE_HEADER_VALIDATOR_VERSION, compatible: true } }),
    JSON.stringify({ fedcba654321: { validatorVersion: RAVE_HEADER_VALIDATOR_VERSION, compatible: false } }),
  ].join("\n");

  it("keeps both compatible and incompatible immutable content IDs", () => {
    expect([...parseRaveCompatibilityResults(results)]).toEqual([
      ["abcdef123456", true],
      ["fedcba654321", false],
    ]);
  });

  it.each([
    ["content ID", results.replace("abcdef123456", "bad/id")],
    ["validator version", results.replace('"validatorVersion":1', '"validatorVersion":2')],
    ["result", results.replace('"compatible":true', '"compatible":"yes"')],
    ["duplicate", `${results}\n${results.split("\n")[0]}`],
  ])("rejects an invalid %s", (_, contents) => {
    expect(() => parseRaveCompatibilityResults(contents)).toThrow(/compatibility results/);
  });

  it("downloads and decompresses the published result cache", async () => {
    const fetcher = vi.fn(() =>
      Promise.resolve(new Response(new Uint8Array(gzipSync(results)), { status: 200 })),
    ) as unknown as typeof fetch;
    expect([...(await fetchRaveCompatibilityResults(undefined, fetcher))]).toEqual([
      ["abcdef123456", true],
      ["fedcba654321", false],
    ]);
    expect(fetcher).toHaveBeenCalledWith(RAVE_COMPATIBILITY_RESULTS_URL, {
      signal: undefined,
      cache: "no-cache",
    });
  });

  it("reports a failed result-cache download", async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response("no", { status: 503 }))) as unknown as typeof fetch;
    await expect(fetchRaveCompatibilityResults(undefined, fetcher)).rejects.toThrow(/HTTP 503/);
  });
});
