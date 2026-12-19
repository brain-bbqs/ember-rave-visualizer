import type { ArchiveTable } from "./archives";
import { hasRaveCompatibleHeader, MAX_TABLE_BYTES, RAVE_HEADER_VALIDATOR_VERSION } from "./electrodeTable";

export const RAVE_SCAN_CACHE_KEY = "ember-rave-visualizer.rave-compatibility.v1";
export const RAVE_SCAN_CONCURRENCY = 4;
const MAX_CACHED_RESULTS = 5000;

interface StoredResults {
  validatorVersion: number;
  results: [string, boolean][];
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
}

export interface RaveCompatibilityScannerOptions {
  concurrency?: number;
  storage?: Storage | null;
  maxCachedResults?: number;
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

function loadResults(storage: Storage | null, limit: number): Map<string, boolean> {
  if (!storage) return new Map();
  try {
    const parsed = JSON.parse(storage.getItem(RAVE_SCAN_CACHE_KEY) ?? "null") as {
      validatorVersion?: unknown;
      results?: unknown;
    } | null;
    if (parsed?.validatorVersion !== RAVE_HEADER_VALIDATOR_VERSION || !Array.isArray(parsed.results)) return new Map();
    const valid = parsed.results.filter(
      (entry: unknown): entry is [string, boolean] =>
        Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === "string" &&
        entry[0].length > 0 &&
        entry[0].length <= 256 &&
        typeof entry[1] === "boolean",
    );
    return new Map(valid.slice(-limit));
  } catch {
    return new Map();
  }
}

function saveResults(storage: Storage | null, results: Map<string, boolean>): void {
  if (!storage) return;
  const value: StoredResults = { validatorVersion: RAVE_HEADER_VALIDATOR_VERSION, results: [...results] };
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
}: RaveCompatibilityScannerOptions = {}): RaveCompatibilityScanner {
  if (!Number.isInteger(concurrency) || concurrency < 1)
    throw new Error("Scanner concurrency must be a positive integer.");
  const persisted = loadResults(storage, maxCachedResults);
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
    saveResults(storage, persisted);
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
  };
}
