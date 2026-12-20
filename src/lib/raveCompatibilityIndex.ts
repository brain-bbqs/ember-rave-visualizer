import { EMBER_ARCHIVE, type ArchiveDandiset, type ArchiveTable } from "./archives";
import {
  isTableFileName,
  MAX_TABLE_BYTES,
  RAVE_HEADER_VALIDATOR_VERSION,
  RAVE_REQUIRED_COLUMNS,
} from "./electrodeTable";

export const RAVE_COMPATIBILITY_INDEX_SCHEMA_VERSION = 1;
export const RAVE_COMPATIBILITY_INDEX_URL =
  "https://raw.githubusercontent.com/ember-cache/qualifying-rave-visualizer-content-ids/refs/heads/dist/derivatives/rave_compatible_tables.jsonl.gz";
export const RAVE_COMPATIBILITY_RESULTS_URL =
  "https://raw.githubusercontent.com/ember-cache/qualifying-rave-visualizer-content-ids/refs/heads/dist/derivatives/rave_table_compatibility.jsonl.gz";

const INDEX_FORMAT = "ember-rave-compatible-tables";
const META_KEY = "$meta";
const DANDISET_ID = /^\d{6}$/;
const CONTENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{5,}$/;

export interface RaveCompatibilityIndex {
  generatedAt: string;
  datasets: ArchiveDandiset[];
  tables: Map<string, ArchiveTable[]>;
}

export class RaveCompatibilityIndexError extends Error {
  override name = "RaveCompatibilityIndexError";
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function fail(message: string): never {
  throw new RaveCompatibilityIndexError(message);
}

function oneRecord(line: string, lineNumber: number, source = "index"): [string, unknown] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line) as unknown;
  } catch {
    fail(`The RAVE compatibility ${source}: invalid JSON on line ${lineNumber}.`);
  }
  const record = object(parsed);
  const entries = record ? Object.entries(record) : [];
  if (entries.length !== 1) fail(`The RAVE compatibility ${source}: invalid record on line ${lineNumber}.`);
  return entries[0];
}

function parseMeta(value: unknown): string {
  const meta = object(value);
  if (!meta) fail("The RAVE compatibility index has no valid metadata record.");
  if (meta.format !== INDEX_FORMAT) fail("The downloaded file is not a RAVE compatibility index.");
  if (meta.schemaVersion !== RAVE_COMPATIBILITY_INDEX_SCHEMA_VERSION) {
    fail(`The RAVE compatibility index uses unsupported schema version ${String(meta.schemaVersion)}.`);
  }
  if (meta.validatorVersion !== RAVE_HEADER_VALIDATOR_VERSION) {
    fail(`The RAVE compatibility index uses unsupported validator version ${String(meta.validatorVersion)}.`);
  }
  if (meta.maxTableBytes !== MAX_TABLE_BYTES) fail("The RAVE compatibility index uses a different table size limit.");
  const requiredColumns = meta.requiredColumns;
  if (
    !Array.isArray(requiredColumns) ||
    requiredColumns.length !== RAVE_REQUIRED_COLUMNS.length ||
    !RAVE_REQUIRED_COLUMNS.every((column, index) => requiredColumns[index] === column)
  ) {
    fail("The RAVE compatibility index uses a different required-column contract.");
  }
  if (typeof meta.generatedAt !== "string" || !Number.isFinite(Date.parse(meta.generatedAt))) {
    fail("The RAVE compatibility index has no valid generation time.");
  }
  return meta.generatedAt;
}

function blobUrl(contentId: string): string {
  const key = `blobs/${contentId.slice(0, 3)}/${contentId.slice(3, 6)}/${encodeURIComponent(contentId)}`;
  return `${EMBER_ARCHIVE.origin}/${key}`;
}

function parseDandiset(id: string, value: unknown): { dandiset: ArchiveDandiset; tables: ArchiveTable[] } {
  if (!DANDISET_ID.test(id)) fail(`The RAVE compatibility index contains an invalid Dandiset ID: ${id}.`);
  const raw = object(value);
  if (!raw || typeof raw.name !== "string" || raw.version !== "draft" || !Array.isArray(raw.tables)) {
    fail(`The RAVE compatibility index contains an invalid record for Dandiset ${id}.`);
  }
  if (raw.tables.length === 0) fail(`The RAVE compatibility index lists Dandiset ${id} without any tables.`);

  const tables = raw.tables.map((value, index): ArchiveTable => {
    const table = object(value);
    const contentId = table?.contentId;
    const path = table?.path;
    const size = table?.size;
    if (
      typeof contentId !== "string" ||
      !CONTENT_ID.test(contentId) ||
      typeof path !== "string" ||
      !path ||
      !isTableFileName(path) ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > MAX_TABLE_BYTES
    ) {
      fail(`The RAVE compatibility index contains an invalid table ${index + 1} for Dandiset ${id}.`);
    }
    const downloadUrl = blobUrl(contentId);
    return { dandisetId: id, path, size, assetUrl: downloadUrl, downloadUrl, embargoed: false, contentId };
  });

  return {
    dandiset: { id, version: "draft", manifestBytes: 0, embargoed: false, name: raw.name },
    tables,
  };
}

export function parseRaveCompatibilityIndex(text: string): RaveCompatibilityIndex {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (!lines.length) fail("The RAVE compatibility index is empty.");
  let generatedAt = "";
  let metaSeen = false;
  const datasets: ArchiveDandiset[] = [];
  const tables = new Map<string, ArchiveTable[]>();
  const keys = new Set<string>();

  for (const [index, line] of lines.entries()) {
    const [key, value] = oneRecord(line, index + 1);
    if (keys.has(key)) fail(`The RAVE compatibility index repeats the ${key} record.`);
    keys.add(key);
    if (key === META_KEY) {
      generatedAt = parseMeta(value);
      metaSeen = true;
      continue;
    }
    const parsed = parseDandiset(key, value);
    datasets.push(parsed.dandiset);
    tables.set(key, parsed.tables);
  }

  if (!metaSeen) fail("The RAVE compatibility index has no metadata record.");
  datasets.sort((a, b) => a.id.localeCompare(b.id));
  return { generatedAt, datasets, tables };
}

export function parseRaveCompatibilityResults(text: string): Map<string, boolean> {
  const results = new Map<string, boolean>();
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  for (const [index, line] of lines.entries()) {
    const [contentId, value] = oneRecord(line, index + 1, "results");
    const assessment = object(value);
    if (
      !CONTENT_ID.test(contentId) ||
      assessment?.validatorVersion !== RAVE_HEADER_VALIDATOR_VERSION ||
      typeof assessment.compatible !== "boolean"
    ) {
      fail(`The RAVE compatibility results contain an invalid record on line ${index + 1}.`);
    }
    if (results.has(contentId)) fail(`The RAVE compatibility results repeat content ID ${contentId}.`);
    results.set(contentId, assessment.compatible);
  }
  return results;
}

async function responseText(response: Response): Promise<string> {
  // The app receives a real Response. The lightweight response used by unit-test route stubs
  // intentionally implements only text/json, and their index fixture is already uncompressed.
  if (typeof response.arrayBuffer !== "function") return response.text();
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return new TextDecoder().decode(bytes);
  if (typeof DecompressionStream === "undefined") {
    fail("This browser cannot decompress the RAVE compatibility index.");
  }
  const decompressed = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(decompressed).text();
}

export async function fetchRaveCompatibilityIndex(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<RaveCompatibilityIndex> {
  const response = await fetcher(RAVE_COMPATIBILITY_INDEX_URL, { signal, cache: "no-cache" });
  if (!response.ok) throw new Error(`GET ${RAVE_COMPATIBILITY_INDEX_URL} failed with HTTP ${response.status}`);
  return parseRaveCompatibilityIndex(await responseText(response));
}

export async function fetchRaveCompatibilityResults(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Map<string, boolean>> {
  const response = await fetcher(RAVE_COMPATIBILITY_RESULTS_URL, { signal, cache: "no-cache" });
  if (!response.ok) throw new Error(`GET ${RAVE_COMPATIBILITY_RESULTS_URL} failed with HTTP ${response.status}`);
  return parseRaveCompatibilityResults(await responseText(response));
}
