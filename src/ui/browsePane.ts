import { friendlyError, type ArchiveConfig } from "@brain-bbqs/ember-client";
import { bytes, runQueue } from "@brain-bbqs/utils";
import {
  dandisetWebUrl,
  fetchDandisetName,
  fetchDandisetTables,
  indexDandisets,
  listManifestObjects,
  mergeDandisets,
  type ArchiveDandiset,
  type ArchiveTable,
  type BucketEntry,
} from "../lib/archives";
import {
  downloadEmbargoedTable,
  listEmbargoedTables,
  listOwnedEmbargoedDandisets,
  listPublicDandisetIds,
} from "../lib/embargoed";
import {
  fetchRaveCompatibilityIndex,
  fetchRaveCompatibilityResults,
  type RaveCompatibilityIndex,
} from "../lib/raveCompatibilityIndex";
import { createRaveCompatibilityScanner, type RaveCompatibilityScanner } from "../lib/raveCompatibilityScanner";
import { downloadTableFile } from "../lib/remoteTable";
import type { AppElements } from "./elements";

export type BrowsePaneElements = Pick<
  AppElements,
  "browseFilter" | "browseStatus" | "browseDandisets" | "browseTables" | "browseTableHeading" | "browseDandisetLink"
>;

export interface BrowsePaneHost {
  config: () => ArchiveConfig;
  signedIn: () => boolean;
  hasToken: () => boolean;
  ensureFreshToken: () => Promise<void>;
  username: (cfg: ArchiveConfig) => Promise<string>;
  fakeListing: () => { datasets: ArchiveDandiset[]; tables: Map<string, ArchiveTable[]> } | null;
  openTable: (table: ArchiveTable) => void;
}

export interface BrowsePane {
  refresh: () => Promise<void>;
  syncToAuth: () => void;
}

const BROWSE_ROW_LIMIT = 200;
const DISCOVERY_CONCURRENCY = 8;

interface DatasetProgress {
  discovered: boolean;
  candidates: number;
  pending: number;
  error: string | null;
}

interface BrowseState {
  datasets: ArchiveDandiset[];
  tables: Map<string, ArchiveTable[]>;
  progress: Map<string, DatasetProgress>;
  discovery: Map<string, Promise<void>>;
  scans: Promise<void>[];
  scanner: RaveCompatibilityScanner;
  cachedCompatibility: Map<string, boolean>;
  generatedAt: string | null;
  selected: string | null;
  selectedTable: string | null;
  abort: AbortController;
  complete: boolean;
}

interface BrowseSources {
  objects: BucketEntry[] | Error;
  publicIds: Set<string> | Error;
  owned: ArchiveDandiset[];
  index: RaveCompatibilityIndex | null;
  cachedCompatibility: Map<string, boolean>;
}

function tableIdentity(table: ArchiveTable): string {
  return table.contentId ? `content:${table.contentId}` : `asset:${table.assetUrl}`;
}

function blankProgress(): DatasetProgress {
  return { discovered: false, candidates: 0, pending: 0, error: null };
}

function addCompatible(current: BrowseState, table: ArchiveTable): void {
  const tables = current.tables.get(table.dandisetId) ?? [];
  const identity = tableIdentity(table);
  const previous = tables.findIndex((candidate) => tableIdentity(candidate) === identity);
  if (previous >= 0) tables[previous] = table;
  else tables.push(table);
  tables.sort((a, b) => a.path.localeCompare(b.path));
  current.tables.set(table.dandisetId, tables);
}

function publicDatasets({ objects, publicIds, index }: BrowseSources): ArchiveDandiset[] {
  if (!(publicIds instanceof Set)) return index?.datasets ?? [];
  if (objects instanceof Error) return (index?.datasets ?? []).filter((dandiset) => publicIds.has(dandiset.id));
  const byId = new Map(
    indexDandisets(objects)
      .filter((dandiset) => publicIds.has(dandiset.id))
      .map((dandiset) => [dandiset.id, dandiset]),
  );
  for (const dandiset of (index?.datasets ?? []).filter((candidate) => publicIds.has(candidate.id))) {
    const existing = byId.get(dandiset.id);
    if (existing) byId.set(dandiset.id, { ...existing, name: dandiset.name });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function populateBrowseState(current: BrowseState, sources: BrowseSources): void {
  current.datasets = mergeDandisets(publicDatasets(sources), sources.owned);
  current.cachedCompatibility = sources.cachedCompatibility;
  current.generatedAt = sources.index?.generatedAt ?? null;
  for (const dandiset of current.datasets) current.progress.set(dandiset.id, blankProgress());
  const visibleIds = new Set(current.datasets.filter((dandiset) => !dandiset.embargoed).map((d) => d.id));
  const degradedDiscovery = sources.objects instanceof Error || sources.publicIds instanceof Error;
  for (const [dandisetId, tables] of sources.index?.tables ?? []) {
    if (!visibleIds.has(dandisetId)) continue;
    for (const table of tables) {
      if (table.contentId) current.cachedCompatibility.set(table.contentId, true);
      current.scanner.seed(table, true);
      if (degradedDiscovery) addCompatible(current, table);
    }
  }
}

function sourceFailure({ objects, publicIds }: BrowseSources): Error | null {
  return objects instanceof Error ? objects : publicIds instanceof Error ? publicIds : null;
}

/** Indexed datasets first, then the smallest manifests, so that compatible tables appear before the large downloads. */
function discoveryOrder(datasets: readonly ArchiveDandiset[], index: RaveCompatibilityIndex | null): ArchiveDandiset[] {
  const indexed = (dandiset: ArchiveDandiset): number => (index?.tables.has(dandiset.id) ? 1 : 0);
  return [...datasets].sort((a, b) => indexed(b) - indexed(a) || a.manifestBytes - b.manifestBytes);
}

export function createBrowsePane(els: BrowsePaneElements, host: BrowsePaneHost): BrowsePane {
  let browse: BrowseState | null = null;
  let generation = 0;
  let builtSignedIn = false;
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  const datasetRows = new Map<string, RowParts>();
  const tableRows = new Map<string, HTMLElement>();

  function say(message: string, error = false): void {
    els.browseStatus.textContent = message;
    els.browseStatus.classList.toggle("err", error);
  }

  function note(list: HTMLUListElement, message: string): void {
    const li = document.createElement("li");
    const p = document.createElement("p");
    p.className = "browse-empty";
    p.textContent = message;
    li.append(p);
    list.append(li);
  }

  function empty(list: HTMLUListElement, message: string): void {
    list.replaceChildren();
    note(list, message);
  }

  function tablesEmpty(message: string): void {
    tableRows.clear();
    empty(els.browseTables, message);
  }

  function compatibleTables(current: BrowseState, dandisetId: string): ArchiveTable[] {
    return current.tables.get(dandisetId) ?? [];
  }

  function nameOf(dandiset: ArchiveDandiset): string {
    return dandiset.name || "";
  }

  function shouldShowDataset(current: BrowseState, dandiset: ArchiveDandiset): boolean {
    if (compatibleTables(current, dandiset.id).length > 0) return true;
    const progress = current.progress.get(dandiset.id);
    return (
      dandiset.embargoed &&
      progress !== undefined &&
      (!progress.discovered || progress.pending > 0 || progress.error !== null)
    );
  }

  function visibleDatasets(current: BrowseState): ArchiveDandiset[] {
    const query = els.browseFilter.value.trim().toLowerCase();
    return current.datasets.filter((dandiset) => {
      const tables = compatibleTables(current, dandiset.id);
      if (!shouldShowDataset(current, dandiset)) return false;
      if (!query) return true;
      if (dandiset.id.includes(query) || nameOf(dandiset).toLowerCase().includes(query)) return true;
      return tables.some((table) => table.path.toLowerCase().includes(query));
    });
  }

  function countLine(current: BrowseState): string {
    const compatible = current.datasets.filter((dandiset) => compatibleTables(current, dandiset.id).length > 0);
    const mine = compatible.filter((dandiset) => dandiset.embargoed).length;
    const publicCount = compatible.length - mine;
    const publicLabel = publicCount === 1 ? "1 public EMBER dataset" : `${publicCount} public EMBER datasets`;
    const privateLabel = mine ? `, plus ${mine} embargoed and yours` : "";
    const freshness = current.generatedAt ? ` Index updated ${current.generatedAt.slice(0, 10)}.` : "";
    return `${publicLabel} with RAVE-compatible tables${privateLabel}.${freshness}`;
  }

  async function optionalIndex(signal: AbortSignal): Promise<RaveCompatibilityIndex | null> {
    try {
      return await fetchRaveCompatibilityIndex(signal);
    } catch (error) {
      if (signal.aborted) return null;
      console.warn("Could not read the RAVE compatibility index; scanning files locally:", error);
      return null;
    }
  }

  async function optionalCachedCompatibility(signal: AbortSignal): Promise<Map<string, boolean>> {
    try {
      return await fetchRaveCompatibilityResults(signal);
    } catch (error) {
      if (!signal.aborted) console.warn("Could not read cached RAVE compatibility results:", error);
      return new Map();
    }
  }

  async function listOwnedEmbargoed(signal: AbortSignal): Promise<ArchiveDandiset[]> {
    if (!host.hasToken()) return [];
    const cfg = host.config();
    try {
      return await listOwnedEmbargoedDandisets(cfg, await host.username(cfg));
    } catch (error) {
      if (!signal.aborted) console.warn("Could not list your embargoed datasets:", error);
      return [];
    }
  }

  function caught(error: unknown): Error {
    return error instanceof Error ? error : new Error(friendlyError(error));
  }

  async function readSources(signal: AbortSignal): Promise<BrowseSources> {
    const [objects, publicIds, owned, index, cachedCompatibility] = await Promise.all([
      listManifestObjects(signal).catch(caught),
      listPublicDandisetIds(host.config(), signal).catch(caught),
      listOwnedEmbargoed(signal),
      optionalIndex(signal),
      optionalCachedCompatibility(signal),
    ]);
    return { objects, publicIds, owned, index, cachedCompatibility };
  }

  async function refresh(): Promise<void> {
    const reopen = browse?.selected ?? null;
    const picked = browse?.selectedTable ?? null;
    browse?.abort.abort();
    builtSignedIn = host.signedIn();
    const thisGeneration = ++generation;
    const current: BrowseState = {
      datasets: [],
      tables: new Map(),
      progress: new Map(),
      discovery: new Map(),
      scans: [],
      scanner: createRaveCompatibilityScanner(),
      cachedCompatibility: new Map(),
      generatedAt: null,
      selected: null,
      selectedTable: picked,
      abort: new AbortController(),
      complete: false,
    };
    browse = current;
    const signal = current.abort.signal;
    els.browseDandisetLink.hidden = true;
    els.browseTableHeading.textContent = "Tables";
    tablesEmpty("Choose a dataset to see the tables in it.");
    datasetRows.clear();
    els.browseDandisets.replaceChildren();

    const fake = host.fakeListing();
    if (fake) {
      current.datasets = fake.datasets;
      current.tables = fake.tables;
      current.complete = true;
      renderDandisets();
      say("");
      return;
    }

    say("Reading the EMBER archive and RAVE compatibility index…");
    if (host.hasToken()) await host.ensureFreshToken();
    const sources = await readSources(signal);
    if (thisGeneration !== generation) return;
    populateBrowseState(current, sources);
    renderDandisets();
    say("Using the compatibility cache and looking for new EMBER tables…");
    const previous = reopen ? current.datasets.find((dandiset) => dandiset.id === reopen) : undefined;
    if (previous) void selectDandiset(previous);

    void finishBackgroundScan(current, thisGeneration, sources.index, sources.owned.length, sourceFailure(sources));
  }

  async function finishBackgroundScan(
    current: BrowseState,
    thisGeneration: number,
    index: RaveCompatibilityIndex | null,
    ownedCount: number,
    discoveryError: Error | null,
  ): Promise<void> {
    await runQueue(discoveryOrder(current.datasets, index), DISCOVERY_CONCURRENCY, async (dandiset) =>
      discoverDandiset(current, dandiset),
    );
    await Promise.all(current.scans);
    if (thisGeneration !== generation) return;
    current.complete = true;
    renderDandisets();
    if (current.selected) renderSelectedTables(current);
    if (discoveryError && !index && ownedCount === 0) {
      say(`Could not read the EMBER archive: ${friendlyError(discoveryError)}`, true);
    } else {
      say(countLine(current));
    }
  }

  async function readTable(table: ArchiveTable, signal?: AbortSignal): Promise<File> {
    const name = table.path.split("/").at(-1) ?? table.path;
    if (table.downloadUrl) return downloadTableFile(table.downloadUrl, name, { signal });
    await host.ensureFreshToken();
    return downloadEmbargoedTable(host.config(), table, signal);
  }

  function updateAfterScan(current: BrowseState, dandiset: ArchiveDandiset): void {
    if (current !== browse) return;
    renderDandisets();
    if (current.selected === dandiset.id) renderSelectedTables(current);
  }

  function queueScan(current: BrowseState, dandiset: ArchiveDandiset, table: ArchiveTable): Promise<boolean> {
    const progress = current.progress.get(dandiset.id) as DatasetProgress;
    const cached = table.contentId ? current.cachedCompatibility.get(table.contentId) : undefined;
    if (cached !== undefined) current.scanner.seed(table, cached);
    const known = current.scanner.result(table);
    if (known !== undefined) {
      if (known) addCompatible(current, table);
      return Promise.resolve(true);
    }
    progress.pending += 1;
    return current.scanner
      .scan({
        table,
        read: (signal) => readTable(table, signal),
        signal: current.abort.signal,
        priority: current.selected === dandiset.id,
      })
      .then((compatible) => {
        if (compatible) addCompatible(current, table);
        return true;
      })
      .catch((error: unknown) => {
        if (!current.abort.signal.aborted) console.warn(`Could not scan ${table.path} for RAVE compatibility:`, error);
        return false;
      })
      .finally(() => {
        progress.pending -= 1;
        updateAfterScan(current, dandiset);
      });
  }

  function discoverDandiset(current: BrowseState, dandiset: ArchiveDandiset): Promise<void> {
    const existing = current.discovery.get(dandiset.id);
    if (existing) return existing;
    const promise = (async () => {
      const progress = current.progress.get(dandiset.id) as DatasetProgress;
      try {
        const cached = current.scanner.cachedDandiset(dandiset);
        if (cached) {
          dandiset.name ||= cached.name;
          progress.discovered = true;
          progress.candidates = cached.tables.length;
          for (const table of cached.tables) addCompatible(current, table);
          updateAfterScan(current, dandiset);
          return;
        }
        const tables = dandiset.embargoed
          ? await listEmbargoedTables(host.config(), dandiset.id, current.abort.signal)
          : await fetchDandisetTables(dandiset, current.abort.signal);
        progress.discovered = true;
        progress.candidates = tables.length;
        const checks = tables.map((table) => queueScan(current, dandiset, table));
        if (!dandiset.name && tables.length > 0 && !dandiset.embargoed) {
          dandiset.name = (await fetchDandisetName(dandiset, current.abort.signal)) ?? undefined;
        }
        const cacheWrite = Promise.all(checks).then((completed) => {
          if (!current.abort.signal.aborted && completed.every(Boolean)) {
            current.scanner.rememberDandiset(dandiset, compatibleTables(current, dandiset.id));
          }
        });
        current.scans.push(cacheWrite);
      } catch (error) {
        if (!current.abort.signal.aborted) {
          progress.discovered = true;
          progress.error = friendlyError(error);
          console.warn(`Could not read the file list for ${dandiset.id}:`, error);
        }
      }
      updateAfterScan(current, dandiset);
    })();
    current.discovery.set(dandiset.id, promise);
    return promise;
  }

  function tableCount(count: number): string {
    return count === 1 ? "1 table" : `${count} tables`;
  }

  function datasetMeta(current: BrowseState, dandiset: ArchiveDandiset): string {
    const tables = compatibleTables(current, dandiset.id);
    const progress = current.progress.get(dandiset.id);
    if (tables.length > 0) return tableCount(tables.length);
    if (!progress?.discovered || progress.pending > 0) return "checking…";
    return progress.error ? "unavailable" : "checking…";
  }

  interface RowParts {
    li: HTMLLIElement;
    button: HTMLButtonElement;
    labelEl: HTMLElement;
    metaEl: HTMLElement;
  }

  function row(id: string, label: string, meta: string, onClick: () => void, badge?: string): RowParts {
    const li = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "browse-item";
    if (id || badge) {
      const idCol = document.createElement("span");
      idCol.className = "browse-idcol";
      if (id) {
        const identifier = document.createElement("span");
        identifier.className = "browse-id";
        identifier.textContent = id;
        idCol.append(identifier);
      }
      if (badge) {
        const badgeEl = document.createElement("span");
        badgeEl.className = "badge restricted";
        badgeEl.textContent = badge;
        idCol.append(badgeEl);
      }
      button.append(idCol);
    }
    const labelEl = document.createElement("span");
    labelEl.className = "browse-label";
    labelEl.textContent = label;
    const metaEl = document.createElement("span");
    metaEl.className = "browse-meta";
    metaEl.textContent = meta;
    button.append(labelEl, metaEl);
    button.addEventListener("click", onClick);
    li.append(button);
    return { li, button, labelEl, metaEl };
  }

  function emptyReason(current: BrowseState): string {
    if (!current.complete) return "Looking for datasets with RAVE-compatible tables…";
    return els.browseFilter.value.trim()
      ? "No dataset matches that filter."
      : "No public EMBER dataset currently holds a RAVE-compatible table.";
  }

  function renderDandisets(): void {
    const current = browse;
    if (!current) return;
    const matches = visibleDatasets(current);
    if (!matches.length) {
      datasetRows.clear();
      empty(els.browseDandisets, emptyReason(current));
      return;
    }
    const shown = matches.slice(0, BROWSE_ROW_LIMIT);
    const shownIds = new Set(shown.map((dandiset) => dandiset.id));
    for (const [id, parts] of datasetRows) {
      if (shownIds.has(id)) continue;
      parts.li.remove();
      datasetRows.delete(id);
    }
    for (const child of [...els.browseDandisets.children]) {
      if (!child.querySelector(".browse-item")) child.remove();
    }

    let next = els.browseDandisets.firstElementChild;
    for (const dandiset of shown) {
      let parts = datasetRows.get(dandiset.id);
      if (!parts) {
        parts = row(
          dandiset.id,
          nameOf(dandiset),
          datasetMeta(current, dandiset),
          () => void selectDandiset(dandiset),
          dandiset.embargoed ? "embargoed" : undefined,
        );
        datasetRows.set(dandiset.id, parts);
      }
      const { li, button, labelEl, metaEl } = parts;
      labelEl.textContent = nameOf(dandiset);
      metaEl.textContent = datasetMeta(current, dandiset);
      if (dandiset.id === current.selected) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      if (li !== next) els.browseDandisets.insertBefore(li, next);
      next = li.nextElementSibling;
    }
    if (matches.length > shown.length) {
      note(
        els.browseDandisets,
        `Showing ${shown.length} of ${matches.length} matches; narrow the filter to see the rest.`,
      );
    }
  }

  async function selectDandiset(dandiset: ArchiveDandiset): Promise<void> {
    const current = browse as BrowseState;
    current.selected = dandiset.id;
    current.scanner.prioritizeDandiset(dandiset.id);
    renderDandisets();
    els.browseTableHeading.textContent = `Tables in ${dandiset.id}`;
    els.browseDandisetLink.href = dandisetWebUrl(dandiset);
    els.browseDandisetLink.hidden = false;
    renderSelectedTables(current);
    if (!current.progress.has(dandiset.id)) return;
    await discoverDandiset(current, dandiset);
    current.scanner.prioritizeDandiset(dandiset.id);
    if (current === browse && current.selected === dandiset.id) renderSelectedTables(current);
  }

  function markSelectedTable(): void {
    for (const [assetUrl, button] of tableRows) {
      if (assetUrl === browse?.selectedTable) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }

  function renderSelectedTables(current: BrowseState): void {
    const selected = current.selected as string;
    const tables = compatibleTables(current, selected);
    if (tables.length > 0) {
      renderTables(tables);
      return;
    }
    const progress = current.progress.get(selected);
    if (!progress?.discovered) tablesEmpty(`Reading the file list for ${selected}…`);
    else if (progress.pending > 0) tablesEmpty("Checking files for RAVE-compatible headers…");
    else if (progress.error) tablesEmpty(`The file list for ${current.selected} could not be read: ${progress.error}`);
    else if (progress.candidates === 0) tablesEmpty("This dataset holds no .tsv or .csv tables.");
    else tablesEmpty("This dataset holds no RAVE-compatible .tsv or .csv tables.");
  }

  function renderTables(tables: readonly ArchiveTable[]): void {
    tableRows.clear();
    els.browseTables.replaceChildren();
    for (const table of tables) {
      const { li, button } = row("", table.path, bytes(table.size), () => pickTable(table));
      tableRows.set(table.assetUrl, button);
      els.browseTables.append(li);
    }
    markSelectedTable();
  }

  function pickTable(table: ArchiveTable): void {
    if (browse) browse.selectedTable = table.assetUrl;
    markSelectedTable();
    host.openTable(table);
  }

  els.browseFilter.addEventListener("input", () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(renderDandisets, 150);
  });

  return {
    refresh,
    syncToAuth: () => {
      if (browse && builtSignedIn !== host.signedIn()) void refresh();
    },
  };
}
