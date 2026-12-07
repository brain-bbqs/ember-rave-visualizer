// A stubbed public compatibility index for browse-pane and app boot tests.
import { textResponse, type FetchRoute } from "@brain-bbqs/test-utils/vitest";
import { EMBER_ARCHIVE } from "../../../src/lib/archives";
import {
  isTableFileName,
  MAX_TABLE_BYTES,
  RAVE_HEADER_VALIDATOR_VERSION,
  RAVE_REQUIRED_COLUMNS,
} from "../../../src/lib/electrodeTable";
import {
  RAVE_COMPATIBILITY_INDEX_SCHEMA_VERSION,
  RAVE_COMPATIBILITY_INDEX_URL,
} from "../../../src/lib/raveCompatibilityIndex";

export const BUCKET = EMBER_ARCHIVE.origin;
export const API = "https://api-dandi.emberarchive.org/api";
export const OAUTH = "https://api-dandi.emberarchive.org/oauth";
export const INDEX_GENERATED_AT = "2026-12-06T12:00:00Z";

export interface FakeDataset {
  id: string;
  name?: string;
  /** Table paths and sizes represented in the generated index fixture. */
  tables?: [string, number][];
}

export function indexedContentId(id: string, index: number): string {
  return `${id}${String(index).padStart(2, "0")}`;
}

export function indexedBlobUrl(id: string, index: number): string {
  const contentId = indexedContentId(id, index);
  return `${BUCKET}/blobs/${contentId.slice(0, 3)}/${contentId.slice(3, 6)}/${contentId}`;
}

export function compatibilityIndex(datasets: FakeDataset[], notPublic: string[] = []): string {
  const records: Record<string, unknown>[] = [
    {
      $meta: {
        format: "ember-rave-compatible-tables",
        schemaVersion: RAVE_COMPATIBILITY_INDEX_SCHEMA_VERSION,
        validatorVersion: RAVE_HEADER_VALIDATOR_VERSION,
        generatedAt: INDEX_GENERATED_AT,
        requiredColumns: RAVE_REQUIRED_COLUMNS,
        maxTableBytes: MAX_TABLE_BYTES,
      },
    },
  ];
  for (const dataset of datasets) {
    if (notPublic.includes(dataset.id)) continue;
    const tables = (dataset.tables ?? []).flatMap(([path, size], index) =>
      isTableFileName(path) && size <= MAX_TABLE_BYTES
        ? [{ contentId: indexedContentId(dataset.id, index), path, size }]
        : [],
    );
    if (tables.length) {
      records.push({
        [dataset.id]: { name: dataset.name ?? "", version: "draft", tables },
      });
    }
  }
  return records.map((record) => JSON.stringify(record)).join("\n");
}

/** The published browser index, all datasets public unless named in `notPublic`. */
export function archiveRoutes(datasets: FakeDataset[], notPublic: string[] = []): FetchRoute[] {
  return [
    { match: RAVE_COMPATIBILITY_INDEX_URL, respond: () => textResponse(compatibilityIndex(datasets, notPublic)) },
  ];
}
