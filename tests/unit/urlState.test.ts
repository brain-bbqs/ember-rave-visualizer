// @vitest-environment jsdom
import { throwingStorage } from "@brain-bbqs/test-utils/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasMalformedLink,
  readUrlState,
  stashUrlState,
  takeStashedUrlState,
  writeUrlState,
  type DandisetLink,
} from "../../src/lib/urlState";

const PATH = "sub-demo01/ieeg/sub-demo01_space-MNI152NLin6Asym_electrodes.tsv";
const TABLE: DandisetLink = { dandiset: "000694", path: PATH };
const DATASET: DandisetLink = { dandiset: "000694", path: null };

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("readUrlState", () => {
  it.each([
    ["a dataset and a table", `?dandiset=000694&path=${PATH}`, TABLE],
    ["a percent-encoded table", `?dandiset=000694&path=${encodeURIComponent(PATH)}`, TABLE],
    ["a dataset on its own", "?dandiset=000694", DATASET],
    ["a link beside other parameters", `?test&dandiset=000694&fake_viewer&path=${PATH}`, TABLE],
    ["an empty table", "?dandiset=000694&path=", DATASET],
    ["an empty address", "", null],
    ["a table without a dataset", `?path=${PATH}`, null],
    ["an empty dataset", "?dandiset=", null],
    ["a short dataset", "?dandiset=694", null],
    ["a long dataset", "?dandiset=0006940", null],
    ["a dataset that is not a number", `?dandiset=../694&path=${PATH}`, null],
  ])("reads %s", (_what, search, expected) => {
    expect(readUrlState(search)).toEqual(expected);
  });
});

describe("hasMalformedLink", () => {
  it.each([
    ["a short dataset", "?test&dandiset=694", true],
    ["an empty dataset", "?dandiset=", true],
    ["a well-formed dataset", "?dandiset=000694", false],
    ["no dataset", `?test&path=${PATH}`, false],
  ])("answers for %s", (_what, search, expected) => {
    expect(hasMalformedLink(search)).toBe(expected);
  });
});

describe("writeUrlState", () => {
  it.each([TABLE, DATASET, { dandiset: "000001", path: "sub 01/a+b & c=d %2F é#?.tsv" }])(
    "reads back what it wrote: %o",
    (link) => {
      expect(readUrlState(writeUrlState("", link))).toEqual(link);
    },
  );

  it("keeps the slashes of a table's path readable", () => {
    expect(writeUrlState("", TABLE)).toBe(`?dandiset=000694&path=${PATH}`);
  });

  it("replaces the link that was there", () => {
    expect(writeUrlState(`?dandiset=000001&path=old.tsv`, TABLE)).toBe(`?dandiset=000694&path=${PATH}`);
    expect(writeUrlState(`?dandiset=000694&path=${PATH}`, DATASET)).toBe("?dandiset=000694");
    expect(writeUrlState(`?dandiset=000694&path=${PATH}`, null)).toBe("");
  });

  it("keeps every other parameter as it was spelled, bare flags included", () => {
    const others = "test&fake_viewer&remote_listing=7&note=a%20b&empty=";
    expect(writeUrlState(`?${others}`, DATASET)).toBe(`?${others}&dandiset=000694`);
    expect(writeUrlState(`?dandiset=000694&${others}&path=old.tsv`, null)).toBe(`?${others}`);
  });
});

describe("the link held across signing in", () => {
  it("is handed back once", () => {
    stashUrlState(`?test&dandiset=000694&path=${PATH}`);
    expect(takeStashedUrlState()).toEqual(TABLE);
    expect(takeStashedUrlState()).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it("is not kept for an address without one, which also clears an older one", () => {
    stashUrlState("?dandiset=000694");
    stashUrlState("?test");
    expect(sessionStorage.length).toBe(0);
    expect(takeStashedUrlState()).toBeNull();
  });

  it("is given up when storage is blocked", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const restoreStorage = throwingStorage();
    try {
      stashUrlState("?dandiset=000694");
      expect(takeStashedUrlState()).toBeNull();
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      restoreStorage();
    }
  });
});
