import { EMBER_INSTANCE } from "@brain-bbqs/ember-client";
import { isTableFileName, MAX_TABLE_BYTES } from "./electrodeTable";

export interface PublicArchive {
  bucket: string;
  origin: string;
  web: string;
}

/** EMBER's public bucket, as registered on the AWS Registry of Open Data. */
export const EMBER_ARCHIVE: PublicArchive = {
  bucket: "ember-open-data",
  origin: "https://ember-open-data.s3.amazonaws.com",
  web: EMBER_INSTANCE.web,
};

export const DANDISET_ID = /^\d{6}$/;

const MANIFEST_PREFIX = "dandisets/";
const ASSETS_MANIFEST = "assets.jsonld";
const DANDISET_MANIFEST = "dandiset.jsonld";
const PAGE_SIZE = 1000;
const MAX_LIST_PAGES = 200;

export interface BucketEntry {
  key: string;
  size: number;
  etag: string | null;
}

interface ListingPage {
  entries: BucketEntry[];
  nextToken: string | null;
}

function tagText(parent: Document | Element, tag: string): string | null {
  return parent.getElementsByTagName(tag).item(0)?.textContent || null;
}

export function parseListing(xml: string): ListingPage {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error("The archive's bucket listing could not be parsed as XML.");
  }
  const entries: BucketEntry[] = [];
  for (const contents of Array.from(doc.getElementsByTagName("Contents"))) {
    const key = tagText(contents, "Key");
    if (!key) continue;
    const etag = tagText(contents, "ETag");
    const lastModified = tagText(contents, "LastModified");
    entries.push({
      key,
      size: Number(tagText(contents, "Size") ?? 0) || 0,
      etag: etag || (lastModified ? `last-modified:${lastModified}` : null),
    });
  }
  return { entries, nextToken: tagText(doc, "NextContinuationToken") };
}

async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`GET ${url} failed with HTTP ${response.status}`);
  return response.text();
}

export async function listManifestObjects(signal?: AbortSignal): Promise<BucketEntry[]> {
  const entries: BucketEntry[] = [];
  let token: string | null = null;
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const params = new URLSearchParams({ "list-type": "2", prefix: MANIFEST_PREFIX, "max-keys": String(PAGE_SIZE) });
    if (token) params.set("continuation-token", token);
    const parsed = parseListing(await fetchText(`${EMBER_ARCHIVE.origin}/?${params.toString()}`, signal));
    entries.push(...parsed.entries);
    if (!parsed.nextToken) return entries;
    token = parsed.nextToken;
  }
  return entries;
}

export interface ArchiveDandiset {
  id: string;
  version: string;
  /** Retained for the shared fake/private shape; indexed public datasets set this to zero. */
  manifestBytes: number;
  /** Version marker for the public assets manifest; null when the archive does not expose one. */
  manifestEtag: string | null;
  embargoed: boolean;
  name?: string;
}

export function pickManifestVersion(versions: readonly string[]): string | null {
  if (versions.includes("draft")) return "draft";
  return [...versions].sort().at(-1) ?? null;
}

export function indexDandisets(entries: readonly BucketEntry[]): ArchiveDandiset[] {
  const byId = new Map<string, Map<string, { size: number; etag: string | null }>>();
  for (const { key, size, etag } of entries) {
    const parts = key.split("/");
    if (parts.length !== 4 || parts[0] !== "dandisets" || parts[3] !== ASSETS_MANIFEST) continue;
    const versions = byId.get(parts[1]) ?? new Map<string, { size: number; etag: string | null }>();
    versions.set(parts[2], { size, etag });
    byId.set(parts[1], versions);
  }
  const datasets: ArchiveDandiset[] = [];
  for (const [id, versions] of byId) {
    const version = pickManifestVersion([...versions.keys()]);
    const manifest = version ? versions.get(version) : undefined;
    if (version && manifest) {
      datasets.push({
        id,
        version,
        manifestBytes: manifest.size,
        manifestEtag: manifest.etag,
        embargoed: false,
      });
    }
  }
  return datasets.sort((a, b) => a.id.localeCompare(b.id));
}

/** Merges a visitor's owned datasets into the public index, the owned entry winning by identifier. */
export function mergeDandisets(pub: readonly ArchiveDandiset[], owned: readonly ArchiveDandiset[]): ArchiveDandiset[] {
  const byId = new Map(pub.map((dandiset) => [dandiset.id, dandiset]));
  for (const dataset of owned) byId.set(dataset.id, dataset);
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export interface ArchiveTable {
  dandisetId: string;
  path: string;
  size: number | null;
  assetUrl: string;
  downloadUrl: string | null;
  embargoed: boolean;
  /** Immutable bucket blob/checksum identifier, when the archive supplies one. */
  contentId: string | null;
}

export function tableFileName(table: ArchiveTable): string {
  return table.path.split("/").pop() || table.path;
}

export function tableRefusal(table: ArchiveTable): string | null {
  return table.size !== null && table.size > MAX_TABLE_BYTES ? "This table is larger than the 20 MB limit." : null;
}

function manifestUrl(dandiset: ArchiveDandiset, name: string): string {
  return `${EMBER_ARCHIVE.origin}/${MANIFEST_PREFIX}${dandiset.id}/${dandiset.version}/${name}`;
}

async function fetchManifest(url: string, signal?: AbortSignal): Promise<unknown> {
  return JSON.parse(await fetchText(url, signal)) as unknown;
}

export async function fetchDandisetName(dandiset: ArchiveDandiset, signal?: AbortSignal): Promise<string | null> {
  try {
    const doc = (await fetchManifest(manifestUrl(dandiset, DANDISET_MANIFEST), signal)) as { name?: unknown };
    return typeof doc.name === "string" && doc.name ? doc.name : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    console.warn(`Could not read the name of EMBER dandiset ${dandiset.id}:`, error);
    return null;
  }
}

interface AssetManifestEntry {
  path?: unknown;
  contentSize?: unknown;
  contentUrl?: unknown;
}

function isBucketUrl(url: string, bucket: string): boolean {
  try {
    return new URL(url).hostname.startsWith(`${bucket}.s3.`);
  } catch {
    return false;
  }
}

export function contentIdFromBlobUrl(url: string): string | null {
  try {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    const blob = parts.indexOf("blobs");
    return blob >= 0 && parts.length > blob + 1 ? decodeURIComponent(parts.at(-1) ?? "") || null : null;
  } catch {
    return null;
  }
}

export function publicBlobUrl(contentId: string): string {
  const key = `blobs/${contentId.slice(0, 3)}/${contentId.slice(3, 6)}/${encodeURIComponent(contentId)}`;
  return `${EMBER_ARCHIVE.origin}/${key}`;
}

export function selectTableAssets(dandisetId: string, manifest: unknown): ArchiveTable[] {
  if (!Array.isArray(manifest)) return [];
  const tables: ArchiveTable[] = [];
  for (const entry of manifest as unknown[]) {
    const raw = (entry ?? {}) as AssetManifestEntry;
    const path = typeof raw.path === "string" ? raw.path : "";
    if (!path || !isTableFileName(path)) continue;
    const urls = (Array.isArray(raw.contentUrl) ? raw.contentUrl : []).filter(
      (candidate): candidate is string => typeof candidate === "string",
    );
    const downloadUrl = urls.find((candidate) => isBucketUrl(candidate, EMBER_ARCHIVE.bucket));
    if (!downloadUrl) continue;
    tables.push({
      dandisetId,
      path,
      size: typeof raw.contentSize === "number" ? raw.contentSize : null,
      assetUrl: urls.find((candidate) => candidate !== downloadUrl) ?? downloadUrl,
      downloadUrl,
      embargoed: false,
      contentId: contentIdFromBlobUrl(downloadUrl),
    });
  }
  return tables.sort((a, b) => a.path.localeCompare(b.path));
}

export async function fetchDandisetTables(dandiset: ArchiveDandiset, signal?: AbortSignal): Promise<ArchiveTable[]> {
  return selectTableAssets(dandiset.id, await fetchManifest(manifestUrl(dandiset, ASSETS_MANIFEST), signal));
}

export function dandisetWebUrl(dandiset: ArchiveDandiset): string {
  return `${EMBER_ARCHIVE.web}/dandiset/${dandiset.id}/${dandiset.version}`;
}
