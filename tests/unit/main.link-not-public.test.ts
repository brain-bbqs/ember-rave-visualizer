// @vitest-environment jsdom
// Boots the real app, signed out, on a link to a dataset EMBER does not list as public: the load
// card says so without claiming that it exists, and signing in from there holds on to the link.
import { routeFetch } from "@brain-bbqs/test-utils/vitest";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { oauth } from "../../src/lib/oauth";
import { takeStashedUrlState } from "../../src/lib/urlState";
import { archiveRoutes } from "./helpers/fakeArchive";
import { bootMain, el } from "./helpers/mainHarness";

// Signing in leaves the page for the archive, which jsdom cannot follow.
vi.mock("../../src/lib/oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/oauth")>();
  return { ...actual, oauth: { ...actual.oauth, startLogin: vi.fn(() => Promise.resolve()) } };
});

const LINK = "?dandiset=000009&path=sub-02/sub-02_electrodes.tsv";

beforeAll(async () => {
  await bootMain({
    url: `${LINK}&test&fake_viewer`,
    fetch: routeFetch(archiveRoutes([{ id: "000001", name: "Public Lab", tables: [["sub-01_electrodes.csv", 70]] }])),
  });
});

describe("main.ts boot on a link to a dataset that is not public", () => {
  it("reports it in the load card, where the finished archive scan does not overwrite it", async () => {
    await vi.waitFor(() => expect(el("browse-status").textContent).toContain("1 public EMBER dataset"));
    expect(el("load-status").classList.contains("error")).toBe(true);
    expect(el("load-status").textContent).toBe(
      "Could not open the linked dataset" +
        "Dataset 000009 is not a public EMBER dataset. If it is an embargoed one of your own, sign in with EMBER to open it.",
    );
    expect(el("ember-source-pane").hidden).toBe(false);
    expect(el("browse-dandisets").textContent).not.toContain("000009");
  });

  it("keeps the link in the address, and across sign-in", () => {
    expect(window.location.search).toBe(`?test&fake_viewer&${LINK.slice(1)}`);
    expect(sessionStorage.length).toBe(0);
    el("oauth-signin-btn").click();
    expect(oauth.startLogin).toHaveBeenCalledTimes(1);
    expect(takeStashedUrlState()).toEqual({ dandiset: "000009", path: "sub-02/sub-02_electrodes.tsv" });
  });

  it("takes the message away once another dataset is opened", () => {
    el("browse-dandisets").querySelector<HTMLButtonElement>(".browse-item")?.click();
    expect(window.location.search).toBe("?test&fake_viewer&dandiset=000001");
    expect(el("load-status").hidden).toBe(true);
    expect(el("load-status").textContent).toBe("");
  });
});
