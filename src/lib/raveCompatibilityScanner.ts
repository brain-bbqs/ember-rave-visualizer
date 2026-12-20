import { publicBlobUrl, type ArchiveDandiset, type ArchiveTable } from "./archives";
import {
  hasRaveCompatibleHeader,
  isTableFileName,
  MAX_TABLE_BYTES,
  RAVE_HEADER_VALIDATOR_VERSION,
} from "./electrodeTable";

export const RAVE_SCAN_CACHE_KEY = "ember-rave-visualizer.rave-compatibility.v1";
export const RAVE_SCAN_CONCURRENCY = 4;
const MAX_CACHED_RESULTS = 5000;
const MAX_CACHED_DANDISETS = 1000;
const DANDISET_ID = /^\d{6}$/;
const CONTENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{5,}$/;

type StoredTable = [path: string, size: number | null, contentId: string];

interface StoredDandiset {
  etag: string;
  name: string | null;
  tables: StoredTable[];
}

interface StoredResults {
  validatorVersion: number;
  results: [string, boolean][];
  dandisets: [string, StoredDandiset][];
}

interface LoadedResults {
  results: Map<string, boolean>;
  dandisets: Map<string, StoredDandiset>;
}

export interface CachedDandiset {
  name?: string;
  tables: ArchiveTable[];
}

export interface CompatibilityScanRequest {
  table: ArchiveTable;
  read: (signal?: AbortSignal) => Promise<File>;
  signal?: AbortSignal;
  priority?: boolean;
}

export interface RaveCompatibilityScanner {
  result: (table: ArchiveTable) => boolean | undefined;
  seed: (table: ArchiveTable, compatible: boolean) => void;
  scan: (request: CompatibilityScanRequest) => Promise<boolean>;
  prioritizeDandiset: (dandisetId: string) => void;
  cachedDandiset: (dandiset: ArchiveDandiset) => CachedDandiset | undefined;
  rememberDandiset: (dandiset: ArchiveDandiset, tables: readonly ArchiveTable[]) => void;
}

export interface RaveCompatibilityScannerOptions {
  concurrency?: number;
  storage?: Storage | null;
  maxCachedResults?: number;
  maxCachedDandisets?: number;
}

interface Job {
  key: string;
  dandisetId: string;
  request: CompatibilityScanRequest;
  priority: boolean;
  resolve: (compatible: boolean) => void;
  reject: (error: unknown) => void;
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function storedTable(value: unknown): StoredTable | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [path, size, contentId] = value as unknown[];
  if (
    typeof path !== "string" ||
    !path ||
    path.length > 4096 ||
    !isTableFileName(path) ||
    (size !== null &&
      (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > MAX_TABLE_BYTES)) ||
    typeof contentId !== "string" ||
    contentId.length > 256 ||
    !CONTENT_ID.test(contentId)
  ) {
    return null;
  }
  return [path, size, contentId];
}

function storedDandiset(value: unknown): StoredDandiset | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as { etag?: unknown; name?: unknown; tables?: unknown };
  if (
    typeof raw.etag !== "string" ||
    !raw.etag ||
    raw.etag.length > 512 ||
    (raw.name !== null && (typeof raw.name !== "string" || raw.name.length > 512)) ||
    !Array.isArray(raw.tables)
  ) {
    return null;
  }
  const tables = raw.tables.map(storedTable);
  if (tables.some((table) => table === null)) return null;
  return { etag: raw.etag, name: raw.name, tables: tables as StoredTable[] };
}

function loadResults(storage: Storage | null, resultLimit: number, dandisetLimit: number): LoadedResults {
  const empty = (): LoadedResults => ({ results: new Map(), dandisets: new Map() });
  if (!storage) return empty();
  try {
    const parsed = JSON.parse(storage.getItem(RAVE_SCAN_CACHE_KEY) ?? "null") as {
      validatorVersion?: unknown;
      results?: unknown;
      dandisets?: unknown;
    } | null;
    if (parsed?.validatorVersion !== RAVE_HEADER_VALIDATOR_VERSION || !Array.isArray(parsed.results)) return empty();
    const valid = parsed.results.filter(
      (entry: unknown): entry is [string, boolean] =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        entry[0].length > 0 &&
        entry[0].length <= 256 &&
        typeof entry[1] === "boolean",
    );
    const dandisets = Array.isArray(parsed.dandisets)
      ? parsed.dandisets.flatMap((entry: unknown): [string, StoredDandiset][] => {
          if (
            !Array.isArray(entry) ||
            entry.length !== 2 ||
            typeof entry[0] !== "string" ||
            !DANDISET_ID.test(entry[0])
          ) {
            return [];
          }
          const value = storedDandiset(entry[1]);
          return value ? [[entry[0], value]] : [];
        })
      : [];
    return { results: new Map(valid.slice(-resultLimit)), dandisets: new Map(dandisets.slice(-dandisetLimit)) };
  } catch {
    return empty();
  }
}

function saveResults(
  storage: Storage | null,
  results: Map<string, boolean>,
  dandisets: Map<string, StoredDandiset>,
): void {
  if (!storage) return;
  const value: StoredResults = {
    validatorVersion: RAVE_HEADER_VALIDATOR_VERSION,
    results: [...results],
    dandisets: [...dandisets],
  };
  try {
    storage.setItem(RAVE_SCAN_CACHE_KEY, JSON.stringify(value));
  } catch {
    // Browsing still works when storage is blocked or full.
  }
}

function tableKey(table: ArchiveTable): string {
  return table.contentId ? `content:${table.contentId}` : `asset:${table.assetUrl}`;
}

function aborted(): DOMException {
  return new DOMException("The compatibility scan was cancelled.", "AbortError");
}

function fileText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(typeof reader.result === "string" ? reader.result : ""));
    reader.addEventListener("error", () => reject(reader.error ?? new Error("The table could not be read.")));
    reader.readAsText(file);
  });
}

function checkHeader(text: string): Promise<boolean> {
  if (typeof Worker === "undefined") return Promise.resolve(hasRaveCompatibleHeader(text));
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("../workers/raveCompatibility.worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve(hasRaveCompatibleHeader(text));
      return;
    }
    const finish = (compatible: boolean): void => {
      worker.terminate();
      resolve(compatible);
    };
    worker.addEventListener("message", (event: MessageEvent<unknown>) => finish(event.data === true), { once: true });
    worker.addEventListener("error", () => finish(hasRaveCompatibleHeader(text)), { once: true });
    worker.postMessage(text);
  });
}

export function createRaveCompatibilityScanner({
  concurrency = RAVE_SCAN_CONCURRENCY,
  storage = defaultStorage(),
  maxCachedResults = MAX_CACHED_RESULTS,
  maxCachedDandisets = MAX_CACHED_DANDISETS,
}: RaveCompatibilityScannerOptions = {}): RaveCompatibilityScanner {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new Error("Scanner concurrency must be a positive integer.");
  if (
    !Number.isInteger(maxCachedResults) ||
    maxCachedResults < 1 ||
    !Number.isInteger(maxCachedDandisets) ||
    maxCachedDandisets < 1
  )
    throw new Error("Scanner cache limits must be positive integers.");
  const loaded = loadResults(storage, maxCachedResults, maxCachedDandisets);
  const persisted = loaded.results;
  const persistedDandisets = loaded.dandisets;
  const memory = new Map<string, boolean>();
  const pending = new Map<string, Promise<boolean>>();
  const jobs: Job[] = [];
  let active = 0;

  function remember(table: ArchiveTable, compatible: boolean, persist: boolean): void {
    const key = tableKey(table);
    memory.set(key, compatible);
    if (!persist || !table.contentId) return;
    persisted.delete(table.contentId);
    persisted.set(table.contentId, compatible);
    while (persisted.size > maxCachedResults) persisted.delete(persisted.keys().next().value as string);
    saveResults(storage, persisted, persistedDandisets);
  }

  function result(table: ArchiveTable): boolean | undefined {
    if (table.size !== null && table.size > MAX_TABLE_BYTES) return false;
    const current = memory.get(tableKey(table));
    if (current !== undefined) return current;
    return table.contentId ? persisted.get(table.contentId) : undefined;
  }

  function nextJob(): Job | undefined {
    const priorityIndex = jobs.findIndex((job) => job.priority);
    return priorityIndex < 0 ? jobs.shift() : jobs.splice(priorityIndex, 1)[0];
  }

  function pump(): void {
    while (active < concurrency) {
      const job = nextJob();
      if (!job) return;
      if (job.request.signal?.aborted) {
        pending.delete(job.key);
        job.reject(aborted());
        continue;
      }
      active += 1;
      void job.request
        .read(job.request.signal)
        .then(async (file) => file.size <= MAX_TABLE_BYTES && checkHeader(await fileText(file)))
        .then((compatible) => {
          remember(job.request.table, compatible, true);
          job.resolve(compatible);
        })
        .catch(job.reject)
        .finally(() => {
          active -= 1;
          pending.delete(job.key);
          pump();
        });
    }
  }

  return {
    result,
    seed: (table, compatible) => remember(table, compatible, false),
    scan: (request) => {
      if (request.table.size !== null && request.table.size > MAX_TABLE_BYTES) {
        remember(request.table, false, true);
        return Promise.resolve(false);
      }
      const known = result(request.table);
      if (known !== undefined) return Promise.resolve(known);
      if (request.signal?.aborted) return Promise.reject(aborted());
      const key = tableKey(request.table);
      const existing = pending.get(key);
      if (existing) {
        if (request.priority) {
          const job = jobs.find((candidate) => candidate.key === key);
          if (job) job.priority = true;
        }
        return existing;
      }
      const promise = new Promise<boolean>((resolve, reject) => {
        jobs.push({
          key,
          dandisetId: request.table.dandisetId,
          request,
          priority: request.priority === true,
          resolve,
          reject,
        });
      });
      pending.set(key, promise);
      pump();
      return promise;
    },
    prioritizeDandiset: (dandisetId) => {
      for (const job of jobs) if (job.dandisetId === dandisetId) job.priority = true;
      pump();
    },
    cachedDandiset: (dandiset) => {
      if (dandiset.embargoed || !dandiset.manifestEtag || !DANDISET_ID.test(dandiset.id)) return undefined;
      const cached = persistedDandisets.get(dandiset.id);
      if (!cached || cached.etag !== dandiset.manifestEtag) return undefined;
      return {
        ...(cached.name ? { name: cached.name } : {}),
        tables: cached.tables.map(([path, size, contentId]) => {
          const downloadUrl = publicBlobUrl(contentId);
          return {
            dandisetId: dandiset.id,
            path,
            size,
            assetUrl: downloadUrl,
            downloadUrl,
            embargoed: false,
            contentId,
          };
        }),
      };
    },
    rememberDandiset: (dandiset, tables) => {
      if (
        dandiset.embargoed ||
        !dandiset.manifestEtag ||
        dandiset.manifestEtag.length > 512 ||
        !DANDISET_ID.test(dandiset.id)
      )
        return;
      const stored: StoredTable[] = [];
      for (const table of tables) {
        if (table.embargoed || table.dandisetId !== dandiset.id || !table.contentId) return;
        const candidate = storedTable([table.path, table.size, table.contentId]);
        if (!candidate) return;
        stored.push(candidate);
      }
      persistedDandisets.delete(dandiset.id);
      persistedDandisets.set(dandiset.id, {
        etag: dandiset.manifestEtag,
        name: dandiset.name && dandiset.name.length <= 512 ? dandiset.name : null,
        tables: stored,
      });
      while (persistedDandisets.size > maxCachedDandisets) {
        persistedDandisets.delete(persistedDandisets.keys().next().value as string);
      }
      saveResults(storage, persisted, persistedDandisets);
    },
  };
}
