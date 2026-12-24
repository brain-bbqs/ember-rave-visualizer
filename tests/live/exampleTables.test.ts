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

/** Loads a file the way pasting its GitHub page's address into the app does. */
async function loadWikiTable(path: string): Promise<ElectrodeTableSummary> {
  return readElectrodeTable((await fetchRemoteTable(`${RAVE_WIKI}/${path}`)).file);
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
    const tables = (await fetchRaveCompatibilityIndex()).tables.get(DEMO_DANDISET) ?? [];
    expect(tables.map(tableFileName)).toContainEqual(expect.stringMatching(/\.tsv$/i));

    for (const table of tables) {
      const name = tableFileName(table);
      const { rowCount } = await downloadTableFile(table.downloadUrl ?? "", name)
        .then(readElectrodeTable)
        .catch((cause: unknown) => {
          throw new Error(`${name} did not load`, { cause });
        });
      expect(rowCount, name).toBeGreaterThan(0);
    }
  });
});
