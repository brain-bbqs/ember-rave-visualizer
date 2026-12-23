import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import {
  DEFAULT_ATLAS,
  DEFAULT_ATLAS_DISPLAY,
  DEFAULT_ELECTRODE_COLOR,
  DEFAULT_SLICE_MODE,
} from "../../scripts/raveViewerData";
import { dropFile } from "./helpers/drop";

const EXAMPLE_TABLE = resolve(process.cwd(), "public/examples/example-electrodes.tsv");
const BIDS_LIKE_TSV = [
  "Electrode\tMNI152_x\tMNI152_y\tMNI152_z\tLabel\tSubjectCode",
  "1\t-16.8\t-1.7\t-19.0\tLA1\tPAV081",
  "2\t-21.5\t-2.2\t-19.3\tLA2\tPAV081",
].join("\n");

interface ScreenPoint {
  x: number;
  y: number;
}

interface WorldPoint extends ScreenPoint {
  z: number;
  clone(): WorldPoint;
  project(camera: unknown): WorldPoint;
  toArray(): number[];
}

interface RaveElectrode {
  name: string;
  position: WorldPoint;
  getWorldPosition(target: WorldPoint): WorldPoint;
}

interface RaveLayout {
  controllerClosed: boolean;
  controllerGUI: {
    _closed: boolean;
    folders: { _closed: boolean }[];
    getController(name: string): { getValue(): unknown };
  };
  canvas: {
    side_width: number;
    main_canvas: { clientWidth: number };
    mainCamera: { view: { offsetX: number; fullWidth: number } | null };
    compass: { container: { position: { clone(): { project(camera: unknown): ScreenPoint } } } };
    main_renderer: { domElement: HTMLCanvasElement };
    electrodes: Map<string, Record<string, RaveElectrode>>;
    object_chosen?: RaveElectrode;
    _crosshairPosition: WorldPoint;
    sideCanvasList: Record<string, { $footer: HTMLElement }>;
    get_atlas_types(): string[];
    get_state(name: string): unknown;
  };
}

test("loads the real RAVE viewer from its data folder and plots the README example as TSV and CSV", async ({
  page,
}) => {
  // The real WebGL engine renders in software here and fetches ~13 MB of template data.
  test.setTimeout(180_000);
  const failedViewerRequests: string[] = [];
  page.on("response", (response) => {
    if (response.url().includes("/vendor/rave/") && !response.ok()) {
      failedViewerRequests.push(`${response.status()} ${response.url()}`);
    }
  });

  await page.goto("/");
  await expect(page.locator("#viewer-loading")).toBeHidden({ timeout: 150_000 });

  const layout = await page
    .frameLocator("#viewer-frame")
    .locator("body")
    .evaluate(() => {
      const viewer = (window as unknown as { raveViewerApp: RaveLayout }).raveViewerApp;
      const { canvas } = viewer;
      return {
        panelClosed: viewer.controllerClosed && viewer.controllerGUI._closed,
        sectionsClosed: viewer.controllerGUI.folders.every((folder) => folder._closed),
        inactiveColor: viewer.controllerGUI.getController("Inactive Color").getValue(),
        atlas: viewer.controllerGUI.getController("Voxel Type").getValue(),
        atlasDisplay: viewer.controllerGUI.getController("Voxel Display").getValue(),
        sliceMode: viewer.controllerGUI.getController("Slice Mode").getValue(),
        atlasTypes: canvas.get_atlas_types(),
        activeAtlas: (canvas.get_state("activeDataCube2Instance") as { name?: string } | undefined)?.name,
        viewShift: canvas.mainCamera.view?.offsetX,
        framedWidth: canvas.mainCamera.view?.fullWidth,
        halfSidePanel: canvas.side_width / 2,
        canvasWidth: canvas.main_canvas.clientWidth,
        frameWidth: document.documentElement.clientWidth,
        compass: canvas.compass.container.position.clone().project(canvas.mainCamera),
      };
    });
  expect(layout.panelClosed).toBe(true);
  expect(layout.sectionsClosed).toBe(true);
  expect(layout.inactiveColor).toBe(DEFAULT_ELECTRODE_COLOR);
  expect(layout.atlas).toBe(DEFAULT_ATLAS);
  expect(layout.atlasDisplay).toBe(DEFAULT_ATLAS_DISPLAY);
  expect(layout.sliceMode).toBe(DEFAULT_SLICE_MODE);
  expect(layout.atlasTypes).toEqual([DEFAULT_ATLAS]);
  expect(layout.activeAtlas).toContain(DEFAULT_ATLAS);
  expect(layout.viewShift).toBe(-layout.halfSidePanel);
  // The canvas runs under the control panel, which starts closed, so the brain is framed across the
  // canvas's full width; the compass sits in its bottom-right corner.
  expect(layout.canvasWidth).toBe(layout.frameWidth);
  expect(layout.framedWidth).toBe(layout.canvasWidth);
  expect(layout.compass.x).toBeGreaterThan(0.8);
  expect(layout.compass.y).toBeLessThan(-0.6);

  await dropFile(page, {
    name: "example-electrodes.tsv",
    mimeType: "text/tab-separated-values",
    buffer: readFileSync(EXAMPLE_TABLE),
  });
  await expect(page.locator("#load-status")).toContainText("example-electrodes.tsv loaded");
  await expect(page.locator("#load-status")).toContainText("9 electrodes · 5 columns");

  const clickPoints = await page
    .frameLocator("#viewer-frame")
    .locator("body")
    .evaluate(() => {
      const { canvas } = (window as unknown as { raveViewerApp: RaveLayout }).raveViewerApp;
      const subject = canvas.get_state("target_subject") as string;
      const bounds = canvas.main_renderer.domElement.getBoundingClientRect();
      return Object.values(canvas.electrodes.get(subject) ?? {}).map((electrode) => {
        const projected = electrode.getWorldPosition(electrode.position.clone()).project(canvas.mainCamera);
        return {
          x: bounds.left + ((projected.x + 1) / 2) * bounds.width,
          y: bounds.top + ((1 - projected.y) / 2) * bounds.height,
        };
      });
    });
  await page.locator("#viewer-frame").scrollIntoViewIfNeeded();
  const frameBounds = await page.locator("#viewer-frame").boundingBox();
  expect(frameBounds).not.toBeNull();
  let selected = false;
  for (const point of clickPoints) {
    await page.mouse.click(frameBounds!.x + point.x, frameBounds!.y + point.y);
    await page.waitForTimeout(250);
    selected = await page
      .frameLocator("#viewer-frame")
      .locator("body")
      .evaluate(() => Boolean((window as unknown as { raveViewerApp: RaveLayout }).raveViewerApp.canvas.object_chosen));
    if (selected) break;
  }
  expect(selected).toBe(true);

  const selection = await page
    .frameLocator("#viewer-frame")
    .locator("body")
    .evaluate(() => {
      const { canvas } = (window as unknown as { raveViewerApp: RaveLayout }).raveViewerApp;
      const electrode = canvas.object_chosen;
      if (!electrode) throw new Error("No electrode was selected.");
      return {
        electrode: electrode.getWorldPosition(electrode.position.clone()).toArray(),
        crosshair: canvas._crosshairPosition.toArray(),
        regions: Object.values(canvas.sideCanvasList).map((side) => side.$footer.textContent ?? ""),
      };
    });
  selection.crosshair.forEach((coordinate, index) => expect(coordinate).toBeCloseTo(selection.electrode[index]));
  expect(selection.regions.every((region) => /^\[\d+\] .+/.test(region))).toBe(true);

  const asCsv = readFileSync(EXAMPLE_TABLE, "utf8").replaceAll("\t", ",");
  await dropFile(page, { name: "example-electrodes.csv", mimeType: "text/csv", buffer: Buffer.from(asCsv) });
  await expect(page.locator("#load-status")).toContainText("example-electrodes.csv loaded");
  await expect(page.locator("#load-status")).toContainText("9 electrodes · 5 columns");

  await dropFile(page, {
    name: "bids-electrodes.tsv",
    mimeType: "text/tab-separated-values",
    buffer: Buffer.from(BIDS_LIKE_TSV),
  });
  await expect(page.locator("#load-status")).toContainText("bids-electrodes.tsv loaded");
  const colored = await page
    .frameLocator("#viewer-frame")
    .locator("body")
    .evaluate(() => {
      const viewer = (window as unknown as { raveViewerApp: RaveLayout }).raveViewerApp;
      return {
        display: viewer.controllerGUI.getController("Display Data").getValue(),
        inactiveColor: viewer.controllerGUI.getController("Inactive Color").getValue(),
      };
    });
  expect(colored.display).toBe("[None]");
  expect(colored.inactiveColor).toBe(DEFAULT_ELECTRODE_COLOR);
  expect(failedViewerRequests).toEqual([]);
});

test("renders the mock table's eight electrodes in the real RAVE viewer from ?test&mock_table", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/?test&mock_table");
  await expect(page.locator("#viewer-test-placeholder")).toBeHidden();
  await expect(page.locator("#viewer-loading")).toBeHidden({ timeout: 150_000 });
  await expect(page.locator("#load-status")).toContainText("test-injection-mock-electrodes.tsv loaded", {
    timeout: 30_000,
  });
  await expect(page.locator("#load-status")).toContainText("8 electrodes · 7 columns");
});
