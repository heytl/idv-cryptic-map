import { afterEach, describe, expect, it, vi } from "vitest";
import type { VectorViewRef } from "@idv-map/shared/dynamic";
import {
  boundedImageSize, classifyBatchFiles, inspectSvgText, isSvgFile, rasterizeEntranceSvg, rasterizeVectorView,
  type BatchContext,
} from "./svgTools";

const terrain = '<g data-kind="room"><path d="M0 0 L10 10"/></g>';
const route = "<g id='route-annotations'>" + '<path fill="#3c404e"/>'.repeat(20) + "</g>";
const svg = (width: number, height: number, body = terrain) => `<svg viewBox="0 0 ${width} ${height}">${body}</svg>`;
const file = (filename: string, width: number, height: number, body?: string) => ({
  filename, isSvg: true, inspection: inspectSvgText(svg(width, height, body), filename),
});
const context: BatchContext = {
  configuredFloors: [{ id: "basement", name: "地下室" }, { id: "basement2", name: "负二楼" },
    { id: "floor1", name: "首层" }, { id: "upper", name: "二楼" }],
  floorImages: {},
};
const vector = (logicalWidth: number, logicalHeight: number, routeSvgKey?: string): VectorViewRef => ({
  svgKey: "base.svg", rasterKey: "base.webp", routeSvgKey, viewBox: `0 0 ${logicalWidth} ${logicalHeight}`,
  logicalWidth, logicalHeight, rasterWidth: logicalWidth, rasterHeight: logicalHeight,
});
const codes = (row: ReturnType<typeof classifyBatchFiles>["rows"][number]) => row.issues.map(issue => issue.code);

describe("SVG inspection", () => {
  it("recognizes MIME, filename or text headers and rejects WebP masquerading as SVG", async () => {
    for (const value of [
      new Blob(["svg"], { type: "image/svg+xml" }),
      new File(["svg"], "map.SVG"),
      new Blob([" \n <svg/>"]),
      new Blob(["<?xml version='1.0'?><svg/>"]),
      new Blob(["<!-- exported -->\n<svg/>"]),
    ]) await expect(isSvgFile(value)).resolves.toBe(true);
    await expect(isSvgFile(new Blob(["image"]))).resolves.toBe(false);
    await expect(isSvgFile(new File(["RIFF1234WEBPbody"], "map.svg", { type: "image/svg+xml" }))).resolves.toBe(false);
  });

  it("derives logical dimensions from the root and distinguishes roles", () => {
    expect(inspectSvgText("<!-- <svg/> --> <svg width='20px' height='10'/>")).toMatchObject({
      viewBox: "0 0 20 10", logicalWidth: 20, logicalHeight: 10, ratio: 2, role: "base_map",
    });
    expect(inspectSvgText("<svg width='500' viewBox='-4, 2, 120, 300'/>")).toMatchObject({
      viewBox: "-4 2 120 300", logicalWidth: 120, logicalHeight: 300, ratio: 0.4,
    });
    expect(inspectSvgText(svg(100, 100, route))).toMatchObject({
      hasRouteAnnotations: true, hasMapTerrain: false, role: "pure_route",
    });
    expect(inspectSvgText(svg(100, 100, terrain + route))).toMatchObject({
      hasRouteAnnotations: true, hasMapTerrain: true, role: "merged_route_map",
    });
    expect(inspectSvgText(svg(100, 100, '<path/>'), "一楼路线.svg").role).toBe("pure_route");
    expect(inspectSvgText(svg(100, 100, '<use href="#room"/>'.repeat(20)), "floor1_route.svg").role).toBe("base_map");
  });

  it.each(["<svg/>", "<svg width='50%' height='100'/>", "<svg viewBox='0 0 0 100'/>", "<html><svg/></html>",
    "<svg viewBox='0 0 10 10'><g></svg>"])(
    "reports invalid dimensions or root for %s", text => {
      expect(() => inspectSvgText(text)).toThrow("文件不是有效的地图矢量图");
    },
  );
});

describe("batch assignment", () => {
  it.each([
    ["floor_-1.svg", "basement"], ["负一.svg", "basement"], ["地下一层.svg", "basement"], ["B1.svg", "basement"],
    ["floor-2.svg", "basement2"], ["b2.svg", "basement2"], ["负二层.svg", "basement2"], ["floor_1.svg", "floor1"],
    ["一楼.svg", "floor1"], ["f1.svg", "floor1"], ["f2.svg", "upper"], ["二楼.svg", "upper"],
  ])("matches %s to the configured floor %s", (filename, floor) => {
    const result = classifyBatchFiles([file(filename, 200, 100)], context);
    expect(result.rows[0].target).toBe("floor:" + floor);
    expect(result.autoPass).toBe(true);
  });

  it("detects explicit, inferred and corrected full map directions", () => {
    const result = classifyBatchFiles([
      file("all_horizontal.svg", 100, 150),
      file("全楼层_竖屏.svg", 150, 100),
      file("全图.svg", 150, 150),
    ], context);
    expect(result.rows.map(row => row.target)).toEqual(["full:vertical", "full:horizontal", "full:horizontal"]);
    expect(codes(result.rows[0])).toEqual(["orientation_mismatch"]);
    expect(codes(result.rows[1])).toContain("orientation_mismatch");
    expect(codes(result.rows[2])).toEqual(["duplicate_target"]);
    expect(result.autoPass).toBe(false);
  });

  it("uses the configured floor name when its number differs from the identifier", () => {
    const result = classifyBatchFiles([file("b1.svg", 200, 100), file("b2.svg", 200, 100)], {
      ...context, configuredFloors: [{ id: "basement-track", name: "负二楼轨道" }],
    });
    expect(result.rows.map(row => row.target)).toEqual([null, "floor:basement-track"]);
  });

  it("accepts matching routes before their corresponding base files without a conflict", () => {
    const result = classifyBatchFiles([
      file("floor1_route.svg", 204, 100, route),
      file("f1.svg", 200, 100),
      file("all_vertical.svg", 100, 200),
    ], context);
    expect(result.rows.map(row => row.target)).toEqual(["floor:floor1", "floor:floor1", "full:vertical"]);
    expect(result.autoPass).toBe(true);
  });

  it("reassigns to a better same-batch or existing target and skips incompatible routes", () => {
    const result = classifyBatchFiles([
      file("floor1_route.svg", 300, 100, route),
      file("B1_route.svg", 100, 150, route),
      file("横屏路线.svg", 64, 100, route),
      file("竖屏全图.svg", 100, 150),
    ], { ...context, presentation: { full: { horizontal: vector(300, 100, "old.svg") } } });
    expect(result.rows.map(row => row.target)).toEqual(["full:horizontal", "full:vertical", null, "full:vertical"]);
    expect(result.rows[0].willOverwrite).toBe(true);
    expect(codes(result.rows[0])).toEqual(["route_reassigned"]);
    expect(codes(result.rows[1])).toEqual(["route_reassigned"]);
    expect(codes(result.rows[2])).toContain("route_ratio_mismatch");
    expect(result.autoPass).toBe(false);
  });

  it("skips unknown floors and images, flags merged maps, and surfaces migration and overwrites", () => {
    const result = classifyBatchFiles([
      file("all.svg", 200, 100, terrain + route),
      file("五层.svg", 200, 100),
      { filename: "map.webp", isSvg: false },
      file("二楼.svg", 200, 100),
    ], {
      ...context,
      floorImages: { full: { key: "old.webp" } },
      floorRegions: {
        sourceKey: "old.webp", imageWidth: 200, imageHeight: 100, regions: { upper: { x: 0, y: 0, width: 20, height: 30 } },
      },
    });
    expect(result.rows.map(row => row.target)).toEqual(["full:horizontal", null, null, "floor:upper"]);
    expect(result.rows.map(codes)).toEqual([["merged_route_map"], ["unmatched_floor"], ["non_svg_in_batch"], []]);
    expect(result.rows[2].issues[0].message).toBe("普通图片请单独在对应位置上传");
    expect(result.rows.filter(row => row.willOverwrite).map(row => row.index)).toEqual([0, 3]);
    expect(result.isLegacyToVectorMigration).toBe(true);
    expect(result.autoPass).toBe(false);
  });

  it("flags the existing region as an overwrite without migrating the full map for a single floor", () => {
    const legacy = {
      ...context,
      floorImages: { full: { key: "old.webp" } },
      floorRegions: {
        sourceKey: "old.webp", imageWidth: 200, imageHeight: 100,
        regions: { floor1: { x: 0, y: 0, width: 200, height: 40 }, upper: { x: 0, y: 40, width: 200, height: 60 } },
      },
    };
    const singleFloor = classifyBatchFiles([file("一楼.svg", 200, 40)], legacy);
    expect(singleFloor.rows[0]).toMatchObject({ target: "floor:floor1", willOverwrite: true });
    expect(singleFloor.isLegacyToVectorMigration).toBe(false);

    const mixed = { ...legacy, presentation: { floors: { floor1: vector(200, 40) } } };
    const full = classifyBatchFiles([file("全图.svg", 200, 100)], mixed);
    expect(full.rows[0]).toMatchObject({ target: "full:horizontal", willOverwrite: true });
    expect(full.isLegacyToVectorMigration).toBe(true);
    const photo = classifyBatchFiles([{ filename: "map.webp", isSvg: false }], mixed);
    expect(photo.rows[0].issues).toEqual([{
      code: "non_svg_in_batch", message: "地图底图仅支持矢量文件；普通入口图请在下方“入口选项图”上传",
    }]);
  });
});

describe("compatible images", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("bounds the pixel area and edge while preserving the aspect ratio", () => {
    expect(boundedImageSize(8000, 4000)).toEqual({ width: 4096, height: 2048 });
    expect(boundedImageSize(6000, 6000)).toEqual({ width: 4000, height: 4000 });
    expect(boundedImageSize(75, 50)).toEqual({ width: 75, height: 50 });
  });

  function mockDrawing() {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const context = { drawImage, fillRect, fillStyle: "" };
    const encode = vi.fn((callback: BlobCallback, type: string, _quality: number) =>
      callback(new Blob(["IMAGE"], { type })));
    vi.stubGlobal("Image", class { src = ""; async decode() {} });
    vi.stubGlobal("document", { createElement: vi.fn(() => ({
      width: 0, height: 0, getContext: () => context, toBlob: encode,
    })) });
    return { context, drawImage, fillRect, encode };
  }

  it("paints the background, then the base, then the route before encoding", async () => {
    const { context, drawImage, fillRect, encode } = mockDrawing();
    const result = await rasterizeVectorView(svg(8192, 4096), svg(8192, 4096, route));
    expect(result).toMatchObject({ width: 4096, height: 2048, blob: { type: "image/webp" } });
    expect(context.fillStyle).toBe("#151d23");
    expect(fillRect).toHaveBeenCalledWith(0, 0, 4096, 2048);
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(drawImage).toHaveBeenNthCalledWith(2, expect.anything(), 0, 0, 4096, 2048);
    expect(fillRect.mock.invocationCallOrder[0]).toBeLessThan(drawImage.mock.invocationCallOrder[0]);
    expect(encode).toHaveBeenCalledWith(expect.any(Function), "image/webp", 0.88);
  });

  it("produces proportional entrance images and gives a readable error on decode failure", async () => {
    const { fillRect } = mockDrawing();
    await expect(rasterizeEntranceSvg(svg(400, 800))).resolves.toMatchObject({
      width: 300, height: 600, image: { type: "image/webp" }, thumb: { type: "image/webp" },
    });
    expect(fillRect.mock.calls).toEqual([[0, 0, 300, 600], [0, 0, 300, 600]]);
    await rasterizeEntranceSvg(svg(800, 400));
    expect(fillRect.mock.calls.slice(2)).toEqual([[0, 0, 600, 300], [0, 0, 300, 150]]);
    vi.stubGlobal("Image", class { async decode() { throw new Error(); } });
    await expect(rasterizeEntranceSvg(svg(100, 100))).rejects.toThrow("生成多端兼容显示图失败");
  });
});
