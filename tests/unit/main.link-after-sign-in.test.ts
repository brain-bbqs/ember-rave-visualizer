// @vitest-environment jsdom
// Boots the real app on the archive's redirect back from its authorize page, with the link that was
// open when sign-in started held in sessionStorage: the visitor's own embargoed table opens.
import { jsonResponse, routeFetch } from "@brain-bbqs/test-utils/vitest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { OAUTH_PKCE_STORAGE_KEY } from "../../src/lib/oauth";
import { stashUrlState } from "../../src/lib/urlState";
import { API, archiveRoutes, COMPATIBLE_CSV, OAUTH } from "./helpers/fakeArchive";
import { bootMain, el } from "./helpers/mainHarness";

const archive = routeFetch([
  {
    match: `${OAUTH}/token/`,
    respond: () => jsonResponse({ access_token: "new-token", refresh_token: "rt", expires_in: 3600 }),
  },
  { match: `${API}/users/me/`, respond: () => jsonResponse({ username: "ada", name: "Ada Lovelace" }) },
  {
    match: `${API}/dandisets/?user=me&embargoed=true&page_size=1000`,
    respond: () => jsonResponse({ results: [{ identifier: "000009", embargo_status: "EMBARGOED" }] }),
  },
  { match: `${API}/dandisets/000009/users/`, respond: () => jsonResponse([{ username: "ada" }]) },
  {
    match: `${API}/dandisets/000009/versions/draft/assets/`,
    respond: () => jsonResponse({ results: [{ asset_id: "a1", path: "sub-02/sub-02_electrodes.csv", size: 40 }] }),
  },
  { match: `${API}/assets/a1/download/`, respond: () => new Response(COMPATIBLE_CSV) },
  ...archiveRoutes([]),
]);

beforeAll(async () => {
  await bootMain({
    url: "?code=the-code&state=the-state",
    fetch: archive,
    sessionStorage: { [OAUTH_PKCE_STORAGE_KEY]: JSON.stringify({ verifier: "v", state: "the-state" }) },
    beforeImport: () => stashUrlState("?dandiset=000009&path=sub-02/sub-02_electrodes.csv"),
  });
});

describe("main.ts boot, landing from a sign-in that started on a link", () => {
  it("takes the link back and opens it", async () => {
    expect(el("ember-source-pane").hidden).toBe(false);
    expect(sessionStorage.length).toBe(0);
    await vi.waitFor(() => expect(el("browse-table-heading").textContent).toBe("Tables in 000009"));
    await vi.waitFor(() => expect(archive.callsTo("/assets/a1/download/").length).toBeGreaterThan(1));
    expect(el("browse-tables").querySelector("[aria-current=true]")?.textContent).toContain("sub-02_electrodes.csv");
  });

  it("leaves the embargoed file's path out of the address", () => {
    expect(window.location.search).toBe("?dandiset=000009");
  });
});
