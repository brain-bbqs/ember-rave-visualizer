// @vitest-environment jsdom
// Boots the real app on an ordinary load after a sign-in that never came back: the link held for it
// is out of date by now, so it is cleared rather than opened.
import { beforeAll, describe, expect, it } from "vitest";
import { stashUrlState } from "../../src/lib/urlState";
import { bootMain, el } from "./helpers/mainHarness";

let booted: Awaited<ReturnType<typeof bootMain>>;

beforeAll(async () => {
  booted = await bootMain({
    url: "?test&fake_viewer",
    beforeImport: () => stashUrlState("?dandiset=000009&path=sub-02/sub-02_electrodes.csv"),
  });
});

describe("main.ts boot with a link left over from an abandoned sign-in", () => {
  it("forgets the link", () => {
    expect(sessionStorage.length).toBe(0);
    expect(window.location.search).toBe("?test&fake_viewer");
    expect(el("ember-source-pane").hidden).toBe(true);
    expect(booted.fetch?.calls).toEqual([]);
  });
});
