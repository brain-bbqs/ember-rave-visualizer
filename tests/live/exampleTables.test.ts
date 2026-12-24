import { describe, expect, it } from "vitest";
import { tableFileName } from "../../src/lib/archives";
import { readElectrodeTable, type ElectrodeTableSummary } from "../../src/lib/electrodeTable";
import { fetchRaveCompatibilityIndex } from "../../src/lib/raveCompatibilityIndex";
import { downloadTableFile, fetchRemoteTable } from "../../src/lib/remoteTable";

// Whether the app's own code still downloads and accepts the real electrode tables RAVE and EMBER
// publish as examples, which are read where they live rather than copied into this repository.

/** RAVE.wiki's sources at a fixed commit, so the counts below can only change with the app. */
const RAVE_WIKI = "https://github.com/rave-ieeg/rave-ieeg.github.io/blob/af4c65be7b2b64c75997ffd9424a87d35fc70d76";

/** The EMBER dataset holding the RAVE Visualizer's demo tables. */
const DEMO_DANDISET = "000694";

/** The origin the app's pages request from: its github.io address redirects here. */
const APP_ORIGIN = "https://rave-visualizer.brain-bbqs.org";

/** How long one request gets, short of the test's own limit so that a failure names its file. */
const TIMEOUT_MS = 30_000;

/**
 * Refuses a file a browser would keep from the app, since Node's `fetch` does not enforce CORS. An
 * error answer passes through, so that the app's code reports its status.
 */
const browserFetch: typeof fetch = async (input, init) => {
  const resp = await fetch(input, {
    ...init,
    headers: { Origin: APP_ORIGIN },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const allowed = resp.headers.get("access-control-allow-origin");
  if (resp.ok && allowed !== "*" && allowed !== APP_ORIGIN) {
    throw new Error(`${resp.url} does not let the app read it`);
  }
  return resp;
};

/** Loads a file the way pasting its GitHub page's address into the app does. */
async function loadWikiTable(path: string): Promise<ElectrodeTableSummary> {
  return readElectrodeTable((await fetchRemoteTable(`${RAVE_WIKI}/${path}`, undefined, browserFetch)).file);
}

describe("RAVE.wiki's example CSV files", () => {
  it.each([
    ["posts/3dviewer/PAV080.csv", 156, 39],
    ["posts/3dviewer/PAV081.csv", 220, 39],
    ["data/viewers/electrodes/electrodes-dragdrop-template.csv", 180, 7],
    ["data/viewers/electrodes/electrodes-dragdrop-native.csv", 180, 43],
  ])("%s loads with %i electrodes and %i columns", async (path, rowCount, columnCount) => {
    expect(await loadWikiTable(path)).toMatchObject({ rowCount, columnCount });
  });

  // Published beside the dragdrop tables, but holding animation values and colors, not positions.
  it.each([
    "data/viewers/electrodes/electroanimation-dragdrop-template.csv",
    "data/viewers/electrodes/electroanimation-dragdrop_colormap.csv",
  ])("%s is refused for its missing columns", async (path) => {
    await expect(loadWikiTable(path)).rejects.toThrow("Missing required columns");
  });
});

describe("EMBER's demo dataset", () => {
  // The dataset is a draft that may be edited, so neither its files nor their sizes are pinned.
  it("lists TSV tables that all load", async () => {
    const tables = (await fetchRaveCompatibilityIndex(undefined, browserFetch)).tables.get(DEMO_DANDISET) ?? [];
    expect(tables.map(tableFileName)).toContainEqual(expect.stringMatching(/\.tsv$/i));

    for (const table of tables) {
      const name = tableFileName(table);
      await downloadTableFile(table.downloadUrl ?? "", name, { fetcher: browserFetch })
        .then(readElectrodeTable)
        .catch((cause: unknown) => {
          throw new Error(`${name} did not load`, { cause });
        });
    }
  });
});
