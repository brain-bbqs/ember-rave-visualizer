// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";

const postMessage = vi.spyOn(self, "postMessage").mockImplementation(() => undefined);

beforeAll(async () => {
  await import("../../src/workers/raveCompatibility.worker");
});

describe("the RAVE compatibility worker", () => {
  it.each([
    ["Electrode,MNI152_x,MNI152_y,MNI152_z,Label", true],
    ["name,value", false],
    [42, false],
  ])("answers whether a posted header is compatible", (data, expected) => {
    self.dispatchEvent(new MessageEvent("message", { data }));
    expect(postMessage).toHaveBeenLastCalledWith(expected);
  });
});
