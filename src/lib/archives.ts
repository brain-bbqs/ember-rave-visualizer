import { EMBER_INSTANCE } from "@brain-bbqs/ember-client";
import { MAX_TABLE_BYTES } from "./electrodeTable";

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

export interface ArchiveDandiset {
  id: string;
  version: string;
  /** Retained for the shared fake/private shape; indexed public datasets set this to zero. */
  manifestBytes: number;
  embargoed: boolean;
  name?: string;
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
}

export function tableFileName(table: ArchiveTable): string {
  return table.path.split("/").pop() || table.path;
}

export function tableRefusal(table: ArchiveTable): string | null {
  return table.size !== null && table.size > MAX_TABLE_BYTES ? "This table is larger than the 20 MB limit." : null;
}

export function dandisetWebUrl(dandiset: ArchiveDandiset): string {
  return `${EMBER_ARCHIVE.web}/dandiset/${dandiset.id}/${dandiset.version}`;
}
