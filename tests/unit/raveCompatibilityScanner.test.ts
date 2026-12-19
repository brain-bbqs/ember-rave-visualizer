// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArchiveTable } from "../../src/lib/archives";
import { MAX_TABLE_BYTES } from "../../src/lib/electrodeTable";
import { createRaveCompatibilityScanner, RAVE_SCAN_CACHE_KEY } from "../../src/lib/raveCompatibilityScanner";

const COMPATIBLE = "Electrode,MNI152_x,MNI152_y,MNI152_z,Label\n1,not,fully,validated,A1";

function table(contentId: string | null, assetUrl = `https://example.test/${contentId ?? "asset"}.csv`): ArchiveTable {
  return {
    dandisetId: "000001",
    path: "electrodes.csv",
    size: 100,
    assetUrl,
    downloadUrl: assetUrl,
    embargoed: false,
    contentId,
  };
}

function file(contents: string): File {
  const value = new File([contents], "electrodes.csv", { type: "text/csv" });
  Object.defineProperty(value, "text", { value: () => Promise.resolve(contents) });
  return value;
}

beforeEach(() => localStorage.clear());

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("RAVE compatibility scanning", () => {
  it("persists positive and negative results by immutable content ID", async () => {
    const positive = table("positive-content");
    const negative = table("negative-content");
    const first = createRaveCompatibilityScanner();
    await expect(first.scan({ table: positive, read: async () => file(COMPATIBLE) })).resolves.toBe(true);
    await expect(first.scan({ table: negative, read: async () => file("name,value\na,b") })).resolves.toBe(false);

    const second = createRaveCompatibilityScanner();
    expect(second.result({ ...positive, path: "renamed.csv" })).toBe(true);
    expect(second.result({ ...negative, path: "also-renamed.csv" })).toBe(false);
    expect(JSON.parse(localStorage.getItem(RAVE_SCAN_CACHE_KEY) ?? "null")).toMatchObject({ validatorVersion: 1 });
  });

  it("does not persist a download failure", async () => {
    const candidate = table("retry-content");
    const failed = createRaveCompatibilityScanner();
    await expect(
      failed.scan({ table: candidate, read: async () => Promise.reject(new Error("offline")) }),
    ).rejects.toThrow("offline");

    const read = vi.fn(async () => file(COMPATIBLE));
    await expect(createRaveCompatibilityScanner().scan({ table: candidate, read })).resolves.toBe(true);
    expect(read).toHaveBeenCalledOnce();
  });

  it("keeps URL-keyed results in memory when no immutable content ID is available", async () => {
    const candidate = table(null);
    const scanner = createRaveCompatibilityScanner();
    const read = vi.fn(async () => file(COMPATIBLE));
    await scanner.scan({ table: candidate, read });
    await scanner.scan({ table: { ...candidate, path: "renamed.csv" }, read });
    expect(read).toHaveBeenCalledOnce();
    expect(localStorage.getItem(RAVE_SCAN_CACHE_KEY)).toBeNull();
  });

  it("rejects oversized metadata without reading and caches that result", async () => {
    const candidate = { ...table("large-content"), size: MAX_TABLE_BYTES + 1 };
    const read = vi.fn(async () => file(COMPATIBLE));
    await expect(createRaveCompatibilityScanner().scan({ table: candidate, read })).resolves.toBe(false);
    expect(read).not.toHaveBeenCalled();
    expect(createRaveCompatibilityScanner().result(candidate)).toBe(false);
  });

  it("ignores malformed, stale, and invalid persisted entries", () => {
    localStorage.setItem(RAVE_SCAN_CACHE_KEY, "not json");
    expect(createRaveCompatibilityScanner().result(table("unknown"))).toBeUndefined();
    localStorage.setItem(RAVE_SCAN_CACHE_KEY, JSON.stringify({ validatorVersion: 2, results: [["unknown", true]] }));
    expect(createRaveCompatibilityScanner().result(table("unknown"))).toBeUndefined();
    localStorage.setItem(
      RAVE_SCAN_CACHE_KEY,
      JSON.stringify({
        validatorVersion: 1,
        results: [
          ["", true],
          ["ok-content", true],
          ["bad-content", "yes"],
        ],
      }),
    );
    expect(createRaveCompatibilityScanner().result(table("ok-content"))).toBe(true);
    expect(createRaveCompatibilityScanner().result(table("bad-content"))).toBeUndefined();
  });

  it("bounds persisted results and survives unavailable storage", async () => {
    const scanner = createRaveCompatibilityScanner({ maxCachedResults: 1 });
    await scanner.scan({ table: table("old-content"), read: async () => file(COMPATIBLE) });
    await scanner.scan({ table: table("new-content"), read: async () => file(COMPATIBLE) });
    const recreated = createRaveCompatibilityScanner();
    expect(recreated.result(table("old-content"))).toBeUndefined();
    expect(recreated.result(table("new-content"))).toBe(true);

    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage") as PropertyDescriptor;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get: () => {
        throw new Error("blocked");
      },
    });
    try {
      expect(createRaveCompatibilityScanner().result(table("new-content"))).toBeUndefined();
    } finally {
      Object.defineProperty(globalThis, "localStorage", descriptor);
    }
  });

  it("reports a fallback FileReader failure", async () => {
    class BrokenReader {
      error = new Error("unreadable");
      private onError = (): void => undefined;
      addEventListener(name: string, listener: () => void): void {
        if (name === "error") this.onError = listener;
      }
      readAsText(): void {
        this.onError();
      }
    }
    vi.stubGlobal("FileReader", BrokenReader);
    const unreadable = { size: 10 } as File;
    await expect(
      createRaveCompatibilityScanner({ storage: null }).scan({
        table: table("unreadable"),
        read: async () => unreadable,
      }),
    ).rejects.toThrow("unreadable");
    vi.unstubAllGlobals();
  });

  it("validates headers in a browser Worker and terminates it", async () => {
    let message: (event: MessageEvent<unknown>) => void = () => undefined;
    const terminate = vi.fn();
    class HeaderWorker {
      addEventListener(name: string, listener: (event: MessageEvent<unknown>) => void): void {
        if (name === "message") message = listener;
      }
      postMessage(): void {
        message({ data: true } as MessageEvent<unknown>);
      }
      terminate = terminate;
    }
    vi.stubGlobal("Worker", HeaderWorker);
    await expect(
      createRaveCompatibilityScanner({ storage: null }).scan({
        table: table("worker-content"),
        read: async () => file("the worker decides"),
      }),
    ).resolves.toBe(true);
    expect(terminate).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("falls back when a Worker cannot start or reports an error", async () => {
    class MissingWorker {
      constructor() {
        throw new Error("workers blocked");
      }
    }
    vi.stubGlobal("Worker", MissingWorker);
    await expect(
      createRaveCompatibilityScanner({ storage: null }).scan({
        table: table("blocked-worker"),
        read: async () => file(COMPATIBLE),
      }),
    ).resolves.toBe(true);

    let error = (): void => undefined;
    class FailedWorker {
      addEventListener(name: string, listener: () => void): void {
        if (name === "error") error = listener;
      }
      postMessage(): void {
        error();
      }
      terminate(): void {}
    }
    vi.stubGlobal("Worker", FailedWorker);
    await expect(
      createRaveCompatibilityScanner({ storage: null }).scan({
        table: table("failed-worker"),
        read: async () => file("not,a,rave,header"),
      }),
    ).resolves.toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("the bounded priority queue", () => {
  it("starts a selected dataset before previously queued background work", async () => {
    let releaseFirst = (): void => undefined;
    const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
    const order: string[] = [];
    const scanner = createRaveCompatibilityScanner({ concurrency: 1, storage: null });
    const scan = (id: string, dandisetId: string, held?: Promise<void>) =>
      scanner.scan({
        table: { ...table(id), dandisetId },
        read: async () => {
          order.push(id);
          await held;
          return file(COMPATIBLE);
        },
      });
    const first = scan("first", "000001", firstHeld);
    const background = scan("background", "000002");
    const selected = scan("selected", "000003");
    scanner.prioritizeDandiset("000003");
    releaseFirst();
    await Promise.all([first, background, selected]);
    expect(order).toEqual(["first", "selected", "background"]);
  });

  it("never exceeds its configured concurrency", async () => {
    let active = 0;
    let peak = 0;
    const scanner = createRaveCompatibilityScanner({ concurrency: 2, storage: null });
    const scans = Array.from({ length: 6 }, (_, index) =>
      scanner.scan({
        table: table(`content-${index}`),
        read: async () => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 0));
          active -= 1;
          return file(COMPATIBLE);
        },
      }),
    );
    await Promise.all(scans);
    expect(peak).toBe(2);
  });

  it("validates concurrency and refuses an already aborted request", async () => {
    expect(() => createRaveCompatibilityScanner({ concurrency: 0 })).toThrow(/positive integer/);
    const controller = new AbortController();
    controller.abort();
    await expect(
      createRaveCompatibilityScanner({ storage: null }).scan({
        table: table("aborted"),
        read: async () => file(COMPATIBLE),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("drops an aborted queued job and deduplicates a promoted one", async () => {
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const scanner = createRaveCompatibilityScanner({ concurrency: 1, storage: null });
    const blocker = scanner.scan({
      table: table("blocker"),
      read: async () => {
        await held;
        return file(COMPATIBLE);
      },
    });
    const controller = new AbortController();
    const cancelled = scanner.scan({
      table: table("cancelled"),
      signal: controller.signal,
      read: async () => file(COMPATIBLE),
    });
    const queued = scanner.scan({ table: table("shared"), read: async () => file(COMPATIBLE) });
    const promoted = scanner.scan({
      table: table("shared"),
      priority: true,
      read: async () => file("not used"),
    });
    expect(promoted).toBe(queued);
    controller.abort();
    release();
    await blocker;
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    await expect(queued).resolves.toBe(true);
  });
});
