import { describe, expect, it } from "vitest";
import {
  dandisetWebUrl,
  mergeDandisets,
  tableFileName,
  tableRefusal,
  type ArchiveDandiset,
  type ArchiveTable,
} from "../../src/lib/archives";
import { MAX_TABLE_BYTES } from "../../src/lib/electrodeTable";

function dandiset(id: string): ArchiveDandiset {
  return { id, version: "draft", manifestBytes: 0, embargoed: false };
}

function table(path: string, size: number | null): ArchiveTable {
  return { dandisetId: "000001", path, size, assetUrl: "https://example.test/a", downloadUrl: null, embargoed: false };
}

describe("mergeDandisets", () => {
  it("orders public and owned datasets together, with the owned entry winning", () => {
    const owned: ArchiveDandiset = { ...dandiset("000002"), embargoed: true, name: "Mine" };
    expect(mergeDandisets([dandiset("000003"), dandiset("000002")], [owned])).toEqual([owned, dandiset("000003")]);
  });
});

describe("table helpers", () => {
  it("names a table by the last path segment", () => {
    expect(tableFileName(table("sub-01/ieeg/sub-01_electrodes.tsv", 1))).toBe("sub-01_electrodes.tsv");
    expect(tableFileName(table("dir/", 1))).toBe("dir/");
  });

  it("refuses only a table known to exceed the load limit", () => {
    expect(tableRefusal(table("a.tsv", MAX_TABLE_BYTES + 1))).toMatch(/20 MB/);
    expect(tableRefusal(table("a.tsv", MAX_TABLE_BYTES))).toBeNull();
    expect(tableRefusal(table("a.tsv", null))).toBeNull();
  });
});

describe("dandisetWebUrl", () => {
  it("links to the indexed version in EMBER", () => {
    expect(dandisetWebUrl(dandiset("000123"))).toBe("https://dandi.emberarchive.org/dandiset/000123/draft");
  });
});
