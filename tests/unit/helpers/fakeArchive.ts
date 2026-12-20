import { jsonResponse, textResponse, type FetchRoute } from "@brain-bbqs/test-utils/vitest";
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
  RAVE_COMPATIBILITY_RESULTS_URL,
} from "../../../src/lib/raveCompatibilityIndex";

export const BUCKET = EMBER_ARCHIVE.origin;
export const API = "https://api-dandi.emberarchive.org/api";
export const OAUTH = "https://api-dandi.emberarchive.org/oauth";
export const INDEX_GENERATED_AT = "2026-12-06T12:00:00Z";
export const COMPATIBLE_CSV = "Electrode,MNI152_x,MNI152_y,MNI152_z,Label\n1,1,2,3,A1";

export interface FakeTableOptions {
  indexed?: boolean;
  compatible?: boolean;
  body?: string;
  contentId?: string;
}

export type FakeTable = [path: string, size: number, options?: FakeTableOptions];

export interface FakeDataset {
  id: string;
  name?: string;
  manifestBytes?: number;
  manifestEtag?: string | null;
  tables?: FakeTable[];
}

export function indexedContentId(id: string, index: number): string {
  return `${id}${String(index).padStart(2, "0")}`;
}

function contentId(dataset: FakeDataset, index: number): string {
  return dataset.tables?.[index]?.[2]?.contentId ?? indexedContentId(dataset.id, index);
}

export function indexedBlobUrl(id: string, index: number, explicitContentId?: string): string {
  const idValue = explicitContentId ?? indexedContentId(id, index);
  return `${BUCKET}/blobs/${idValue.slice(0, 3)}/${idValue.slice(3, 6)}/${idValue}`;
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
    const tables = (dataset.tables ?? []).flatMap(([path, size, options], index) =>
      isTableFileName(path) && size <= MAX_TABLE_BYTES && options?.indexed !== false && options?.compatible !== false
        ? [{ contentId: contentId(dataset, index), path, size }]
        : [],
    );
    if (tables.length) records.push({ [dataset.id]: { name: dataset.name ?? "", version: "draft", tables } });
  }
  return records.map((record) => JSON.stringify(record)).join("\n");
}

export function compatibilityResults(datasets: FakeDataset[], notPublic: string[] = []): string {
  return datasets
    .filter((dataset) => !notPublic.includes(dataset.id))
    .flatMap((dataset) =>
      (dataset.tables ?? []).flatMap(([path, size, options], index) =>
        isTableFileName(path) && size <= MAX_TABLE_BYTES && options?.indexed !== false
          ? [
              JSON.stringify({
                [contentId(dataset, index)]: {
                  validatorVersion: RAVE_HEADER_VALIDATOR_VERSION,
                  compatible: options?.compatible !== false,
                },
              }),
            ]
          : [],
      ),
    )
    .join("\n");
}

function listingXml(datasets: FakeDataset[]): string {
  const contents = datasets
    .map((dataset) => {
      const etag =
        dataset.manifestEtag === null ? "" : `<ETag>"${dataset.manifestEtag ?? `etag-${dataset.id}`}"</ETag>`;
      return `<Contents><Key>dandisets/${dataset.id}/draft/assets.jsonld</Key><Size>${dataset.manifestBytes ?? 100}</Size>${etag}</Contents>`;
    })
    .join("");
  return `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${contents}</ListBucketResult>`;
}

export function archiveRoutes(datasets: FakeDataset[], notPublic: string[] = []): FetchRoute[] {
  return [
    { match: RAVE_COMPATIBILITY_INDEX_URL, respond: () => textResponse(compatibilityIndex(datasets, notPublic)) },
    {
      match: RAVE_COMPATIBILITY_RESULTS_URL,
      respond: () => textResponse(compatibilityResults(datasets, notPublic)),
    },
    { match: `${BUCKET}/?list-type=2`, respond: () => textResponse(listingXml(datasets)) },
    {
      match: `${API}/dandisets/?page_size=1000`,
      respond: () =>
        jsonResponse({ results: datasets.filter((d) => !notPublic.includes(d.id)).map((d) => ({ identifier: d.id })) }),
    },
    ...datasets.flatMap((dataset): FetchRoute[] => [
      {
        match: `${BUCKET}/dandisets/${dataset.id}/draft/dandiset.jsonld`,
        respond: () => jsonResponse({ name: dataset.name ?? "" }),
      },
      {
        match: `${BUCKET}/dandisets/${dataset.id}/draft/assets.jsonld`,
        respond: () =>
          jsonResponse(
            (dataset.tables ?? []).map(([path, size], index) => ({
              path,
              contentSize: size,
              contentUrl: [indexedBlobUrl(dataset.id, index, contentId(dataset, index))],
            })),
          ),
      },
      ...(dataset.tables ?? []).map(([path, , options], index): FetchRoute => ({
        match: indexedBlobUrl(dataset.id, index, contentId(dataset, index)),
        respond: () =>
          new Response(options?.body ?? (options?.compatible === false ? "name,value\nnot,rave" : COMPATIBLE_CSV), {
            headers: { "content-type": path.endsWith(".csv") ? "text/csv" : "text/tab-separated-values" },
          }),
      })),
    ]),
  ];
}
