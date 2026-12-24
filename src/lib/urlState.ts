import { DANDISET_ID } from "./archives";

/** What the address bar names in Browse EMBER: a dataset and, optionally, one table in it. */
export interface DandisetLink {
  dandiset: string;
  path: string | null;
}

const DANDISET_PARAM = "dandiset";
const PATH_PARAM = "path";
const OWNED_PARAMS: readonly string[] = [DANDISET_PARAM, PATH_PARAM];

const STASH_KEY = "ember-rave-visualizer.url-state.v1";

/** Reads the link out of a query string; null when it names no well-formed dataset. */
export function readUrlState(search: string): DandisetLink | null {
  const params = new URLSearchParams(search);
  const dandiset = params.get(DANDISET_PARAM) ?? "";
  if (!DANDISET_ID.test(dandiset)) return null;
  return { dandiset, path: params.get(PATH_PARAM) || null };
}

/** Whether a query string names a dataset that readUrlState refuses, such as a number cut short in copying. */
export function hasMalformedLink(search: string): boolean {
  return new URLSearchParams(search).has(DANDISET_PARAM) && readUrlState(search) === null;
}

function isOwned(part: string): boolean {
  return [...new URLSearchParams(part).keys()].some((key) => OWNED_PARAMS.includes(key));
}

/**
 * `search` with its link replaced by `link`, or removed for null. Every other parameter is carried
 * over as the text it was, since URLSearchParams would respell a bare `&flag` as `&flag=`.
 */
export function writeUrlState(search: string, link: DandisetLink | null): string {
  const parts = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part && !isOwned(part));
  if (link) {
    const own = new URLSearchParams({ [DANDISET_PARAM]: link.dandiset });
    if (link.path) own.set(PATH_PARAM, link.path);
    // A slash is allowed in a query string, and a file path reads better with its own.
    parts.push(own.toString().replaceAll("%2F", "/"));
  }
  return parts.length > 0 ? `?${parts.join("&")}` : "";
}

/** Holds the link in `search` across the sign-in round trip, which returns to the bare page address. */
export function stashUrlState(search: string): void {
  const link = readUrlState(search);
  try {
    if (link) sessionStorage.setItem(STASH_KEY, writeUrlState("", link));
    else sessionStorage.removeItem(STASH_KEY);
  } catch (error) {
    console.warn("Could not hold the open EMBER table across sign-in:", error);
  }
}

/** Takes back the link stashUrlState held, clearing it: it is only good for the load that returns. */
export function takeStashedUrlState(): DandisetLink | null {
  try {
    const held = sessionStorage.getItem(STASH_KEY);
    sessionStorage.removeItem(STASH_KEY);
    return held === null ? null : readUrlState(held);
  } catch (error) {
    console.warn("Could not restore the EMBER table held across sign-in:", error);
    return null;
  }
}
