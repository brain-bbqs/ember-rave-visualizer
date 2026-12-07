import { bytes } from "@brain-bbqs/utils";
import { friendlyError, type ArchiveConfig } from "@brain-bbqs/ember-client";
import { dandisetWebUrl, mergeDandisets, tableRefusal, type ArchiveDandiset, type ArchiveTable } from "../lib/archives";
import { listEmbargoedTables, listOwnedEmbargoedDandisets } from "../lib/embargoed";
import { fetchRaveCompatibilityIndex } from "../lib/raveCompatibilityIndex";
import type { AppElements } from "./elements";

// Public browsing comes from the precomputed compatibility index. A signed-in visitor's own
// embargoed datasets still come directly from the API until private compatibility caching is added.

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

interface BrowseState {
  datasets: ArchiveDandiset[];
  tables: Map<string, ArchiveTable[]>;
  generatedAt: string | null;
  selected: string | null;
  selectedTable: string | null;
  abort: AbortController;
}

export function createBrowsePane(els: BrowsePaneElements, host: BrowsePaneHost): BrowsePane {
  let browse: BrowseState | null = null;
  let generation = 0;
  let builtSignedIn = false;
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  const rowMeta = new Map<string, HTMLElement>();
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

  function nameOf(dandiset: ArchiveDandiset): string {
    return dandiset.name || "";
  }

  function countLine(current: BrowseState): string {
    const mine = current.datasets.filter((d) => d.embargoed).length;
    const publicCount = current.datasets.length - mine;
    const publicLabel = publicCount === 1 ? "1 public EMBER dataset" : `${publicCount} public EMBER datasets`;
    const privateLabel = mine ? `, plus ${mine} embargoed and yours` : "";
    const freshness = current.generatedAt ? ` Index updated ${current.generatedAt.slice(0, 10)}.` : "";
    return `${publicLabel} with RAVE-compatible tables${privateLabel}.${freshness}`;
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
      generatedAt: null,
      selected: null,
      selectedTable: picked,
      abort: new AbortController(),
    };
    browse = current;
    const signal = current.abort.signal;
    els.browseDandisetLink.hidden = true;
    els.browseTableHeading.textContent = "Tables";
    tablesEmpty("Choose a dataset to see the tables in it.");
    els.browseDandisets.replaceChildren();

    const fake = host.fakeListing();
    if (fake) {
      current.datasets = fake.datasets;
      current.tables = fake.tables;
      renderDandisets();
      say("");
      return;
    }

    say("Reading the RAVE-compatible EMBER index…");
    try {
      if (host.hasToken()) await host.ensureFreshToken();
      const [index, owned] = await Promise.all([fetchRaveCompatibilityIndex(signal), listOwnedEmbargoed(signal)]);
      if (thisGeneration !== generation) return;
      current.datasets = mergeDandisets(index.datasets, owned);
      current.tables = index.tables;
      current.generatedAt = index.generatedAt;
      renderDandisets();
      say(countLine(current));
      const previous = reopen ? current.datasets.find((d) => d.id === reopen) : undefined;
      if (previous) void selectDandiset(previous);
    } catch (error) {
      if (signal.aborted) return;
      console.error("Could not read the RAVE-compatible EMBER index:", error);
      say(`Could not read the RAVE-compatible EMBER index: ${friendlyError(error)}`, true);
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

  function tableCount(count: number): string {
    if (count === 0) return "no tables";
    return count === 1 ? "1 table" : `${count} tables`;
  }

  function visibleDandisets(current: BrowseState): ArchiveDandiset[] {
    const query = els.browseFilter.value.trim().toLowerCase();
    if (!query) return current.datasets;
    return current.datasets.filter((dandiset) => {
      if (dandiset.id.includes(query) || nameOf(dandiset).toLowerCase().includes(query)) return true;
      return (current.tables.get(dandiset.id) ?? []).some((table) => table.path.toLowerCase().includes(query));
    });
  }

  interface RowParts {
    li: HTMLLIElement;
    button: HTMLButtonElement;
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
    return { li, button, metaEl };
  }

  function emptyReason(): string {
    return els.browseFilter.value.trim()
      ? "No dataset matches that filter."
      : "No public EMBER dataset currently holds a RAVE-compatible table.";
  }

  function renderDandisets(): void {
    rowMeta.clear();
    const current = browse;
    if (!current) return;
    const matches = visibleDandisets(current);
    if (!matches.length) {
      empty(els.browseDandisets, emptyReason());
      return;
    }
    const shown = matches.slice(0, BROWSE_ROW_LIMIT);
    els.browseDandisets.replaceChildren();
    for (const dandiset of shown) {
      const tables = current.tables.get(dandiset.id);
      const meta = tables ? tableCount(tables.length) : "";
      const { li, button, metaEl } = row(
        dandiset.id,
        nameOf(dandiset),
        meta,
        () => void selectDandiset(dandiset),
        dandiset.embargoed ? "embargoed" : undefined,
      );
      if (dandiset.id === current.selected) button.setAttribute("aria-current", "true");
      rowMeta.set(dandiset.id, metaEl);
      els.browseDandisets.append(li);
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
    const thisGeneration = generation;
    current.selected = dandiset.id;
    renderDandisets();
    els.browseTableHeading.textContent = `Tables in ${dandiset.id}`;
    els.browseDandisetLink.href = dandisetWebUrl(dandiset);
    els.browseDandisetLink.hidden = false;
    const known = current.tables.get(dandiset.id);
    if (known) {
      renderTables(known);
      return;
    }

    tablesEmpty(`Reading the file list for ${dandiset.id}…`);
    try {
      const tables = dandiset.embargoed
        ? await listEmbargoedTables(host.config(), dandiset.id, current.abort.signal)
        : [];
      if (thisGeneration !== generation || current.selected !== dandiset.id) return;
      current.tables.set(dandiset.id, tables);
      const meta = rowMeta.get(dandiset.id);
      if (meta) meta.textContent = tableCount(tables.length);
      renderTables(tables);
    } catch (error) {
      if (current.abort.signal.aborted || thisGeneration !== generation) return;
      console.error(`Could not read the file list for ${dandiset.id}:`, error);
      tablesEmpty(`The file list for ${dandiset.id} could not be read: ${friendlyError(error)}`);
    }
  }

  function markSelectedTable(): void {
    for (const [assetUrl, button] of tableRows) {
      if (assetUrl === browse?.selectedTable) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }

  function renderTables(tables: readonly ArchiveTable[]): void {
    if (!tables.length) {
      tablesEmpty("This dataset holds no .tsv or .csv tables.");
      return;
    }
    tableRows.clear();
    els.browseTables.replaceChildren();
    for (const table of tables) {
      const refusal = tableRefusal(table);
      const { li, button } = row("", table.path, bytes(table.size), () => pickTable(table));
      if (refusal) {
        button.classList.add("blocked");
        button.title = refusal;
      }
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
