import { afterEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import { layoutPublicationIssues, validateMapConfigV4, type Layout, type MapConfigV4 } from "@idv-map/shared/dynamic";
import { uploadImageV2, type UploadKindV2 } from "./api-v2";
import { updateVectorMedia } from "./layoutMedia";
import { rasterizeVectorView } from "./svgTools";
import { useVectorMedia } from "./useVectorMedia";

vi.mock("./api-v2", () => ({ API_BASE: "", uploadImageV2: vi.fn() }));
vi.mock("./svgTools", async importOriginal => ({
  ...await importOriginal<typeof import("./svgTools")>(),
  rasterizeVectorView: vi.fn(),
}));
const warning = vi.fn(({ onPositiveClick }: { onPositiveClick: () => void }) => onPositiveClick());
const success = vi.fn();
vi.mock("naive-ui", () => ({
  useDialog: () => ({ warning }),
  useMessage: () => ({ success, error: vi.fn() }),
}));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

function mediaFixture() {
  const kinds: Partial<Record<UploadKindV2, string>> = {
    full: "layout/full", fullVertical: "layout/full-vertical", route: "layout/route", floor: "layout/floor",
  };
  const base = new Blob(['<svg viewBox="0 0 20 40"><path d="M0 0 L10 10"/></svg>'], { type: "image/svg+xml" });
  const raster = new Blob(["image"], { type: "image/webp" });
  const verticalUploads: string[] = [];
  let nextHash = 0;
  const upload = vi.mocked(uploadImageV2).mockImplementation(async (kind, blob) => {
    const isSvg = blob.type === "image/svg+xml";
    const hash = (++nextHash).toString(16).padStart(64, "0");
    const key = `maps/${kinds[kind]}/${hash}.${isSvg ? "svg" : "webp"}`;
    if (kind === "fullVertical") verticalUploads.push(key);
    return { asset: { key }, url: "/r2/" + key, viewBox: "0 0 20 40", width: 20, height: 40 };
  });
  vi.mocked(rasterizeVectorView).mockResolvedValue({ blob: raster, width: 20, height: 40 });
  const fetchMedia = vi.fn(async (url: string) => new Response(url.endsWith(".svg") ? base : raster));
  vi.stubGlobal("fetch", fetchMedia);

  const layout: Layout = {
    id: 1, gameMapId: "map", mode: "hard", modeLocked: false, name: "layout", displayName: "示例",
    remarks: "", sort: 10, published: false, floorImages: {},
    entrances: [{ id: "side-entry", type: "side", image: { key: "maps/entrance/example.webp" } }],
  };
  const config: MapConfigV4 = {
    schemaVersion: 4, version: 1, updatedAt: "2026-01-01",
    difficulties: [{ id: "hard", name: "困难", sort: 10 }],
    entranceTypes: [{ id: "side", name: "侧门", sort: 10 }],
    gameMaps: [{
      id: "map", name: "示例", sort: 10, published: false,
      difficulties: [{
        difficultyId: "hard", sort: 10, visible: true,
        floors: [{ id: "basement", name: "负一层", visible: true, sort: 10 }],
        entranceRules: { allowed: ["side"], enabled: ["side"] },
      }],
    }],
    layouts: [layout],
  };
  return { base, config, layout, upload, verticalUploads, fetchMedia };
}

it("keeps the compatibility full image valid through vertical-only, dual orientation, and removal", async () => {
  const { base, config, layout, upload, verticalUploads, fetchMedia } = mediaFixture();
  await updateVectorMedia(layout, "full:vertical", { file: base, role: "base_map" });
  expect(upload.mock.calls.map(([kind, file]) => [kind, file.type])).toEqual([
    ["fullVertical", "image/svg+xml"], ["fullVertical", "image/webp"], ["full", "image/webp"],
  ]);
  expect(layout.floorImages.full?.key).toMatch(/^maps\/layout\/full\//);
  expect(layoutPublicationIssues(layout, config.gameMaps[0])).toEqual([]);
  layout.published = true;
  expect(validateMapConfigV4(config)).toEqual({ valid: true, errors: [] });

  await updateVectorMedia(layout, "full:vertical", { file: base, role: "pure_route" });
  expect(layout.presentation?.full?.vertical?.routeSvgKey).toMatch(/^maps\/layout\/route\//);
  expect(rasterizeVectorView).toHaveBeenLastCalledWith(expect.any(Blob), expect.any(Blob), expect.any(Object));
  await updateVectorMedia(layout, "full:vertical", { remove: "route" });
  expect(layout.presentation?.full?.vertical?.routeSvgKey).toBeUndefined();
  expect(rasterizeVectorView).toHaveBeenLastCalledWith(expect.any(Blob), undefined, expect.any(Object));
  expect(validateMapConfigV4(config).valid).toBe(true);

  await updateVectorMedia(layout, "full:horizontal", { file: base, role: "base_map" });
  expect(layout.floorImages.full?.key).toBe(layout.presentation?.full?.horizontal?.rasterKey);
  await updateVectorMedia(layout, "full:horizontal", { remove: "base" });
  expect(fetchMedia).toHaveBeenLastCalledWith("/r2/" + verticalUploads.at(-1), expect.any(Object));
  expect(layout.floorImages.full?.key).toMatch(/^maps\/layout\/full\//);
  expect(validateMapConfigV4(config).valid).toBe(true);

  await updateVectorMedia(layout, "floor:basement", { file: base, role: "base_map" });
  expect(layout.floorImages.basement?.key).toBe(layout.presentation?.floors?.basement?.rasterKey);
  await updateVectorMedia(layout, "floor:basement", { remove: "base" });
  expect(layout.floorImages.basement).toBeUndefined();
  expect(layout.presentation?.floors).toBeUndefined();
  await updateVectorMedia(layout, "full:vertical", { remove: "base" });
  expect(layout.floorImages.full).toBeUndefined();
  expect(layout.presentation).toBeUndefined();
});

it("底图摘要变化后应移除旧路线，避免沿用旧位置", async () => {
  const { layout, base } = mediaFixture();
  await updateVectorMedia(layout, "floor:basement", { file: base, role: "base_map" });
  await updateVectorMedia(layout, "floor:basement", { file: routeFile(), role: "pure_route" });
  expect(layout.presentation?.floors?.basement?.routeSvgKey).toBeTruthy();
  await updateVectorMedia(layout, "floor:basement", { file: base, role: "base_map" });
  expect(layout.presentation?.floors?.basement?.routeSvgKey).toBeUndefined();
});

function legacyRegionFixture() {
  const fixture = mediaFixture();
  const { base, config, layout } = fixture;
  const floors = config.gameMaps[0].difficulties[0].floors;
  floors.push({ id: "upper", name: "二楼", visible: true, sort: 20 });
  const full = { key: `maps/layout/full/${"a".repeat(64)}.webp` };
  const regions = {
    sourceKey: full.key, imageWidth: 100, imageHeight: 150,
    regions: { basement: { x: 0, y: 0, width: 100, height: 60 }, upper: { x: 0, y: 60, width: 100, height: 90 } },
  };
  layout.floorImages.full = full;
  layout.floorRegions = structuredClone(regions);
  layout.published = true;
  const editor = useVectorMedia(layout, ref(""), ref(floors), {});
  const floorFile = new File([base], "负一层.svg", { type: "image/svg+xml" });
  const fullFile = new File([base], "竖屏全图.svg", { type: "image/svg+xml" });
  return { ...fixture, full, regions, editor, floorFile, fullFile };
}

const routeFile = (merged = false) => new File([
  `<svg viewBox="0 0 20 40">${merged ? '<g id="floor"/>' : ''}<g id="route-annotations"/></svg>`,
], "负一层路线.svg", { type: "image/svg+xml" });
const floorSelection = [{ index: 0, target: "floor:basement" as const }];

it("底图首发先本地确认，阻止混入路线，重选底图后才写入", async () => {
  const { base, config, layout, upload } = mediaFixture();
  layout.baseOnly = true;
  layout.entrances = [];
  const editor = useVectorMedia(layout, ref(""), ref(config.gameMaps[0].difficulties[0].floors), {});
  const file = new File([base], "负一层.svg", { type: "image/svg+xml" });
  await editor.importFiles([file], vi.fn());
  expect(editor.pending.value).toBeDefined();
  editor.cancelImport();
  await editor.importFiles([file, routeFile()], vi.fn());
  await editor.confirmImport([...floorSelection, { index: 1, target: "floor:basement" }]);
  expect(upload).not.toHaveBeenCalled();
  editor.cancelImport();
  await editor.uploadSlot("floor:basement", "base", file);
  expect(upload).not.toHaveBeenCalled();
  await editor.confirmImport(floorSelection);
  expect(upload.mock.calls.map(([kind]) => kind)).toEqual(["floor", "floor"]);
});

it("invalidates the candidate when the config version changes during the confirmed upload", async () => {
  const { config, layout, upload } = mediaFixture();
  let version = 5;
  const editor = useVectorMedia(layout, ref(""), ref(config.gameMaps[0].difficulties[0].floors), {}, () => version);
  const original = structuredClone(layout);
  await editor.uploadSlot("floor:basement", "base", routeFile(true));
  const normal = upload.getMockImplementation()!;
  upload.mockImplementationOnce(async (kind, blob) => {
    version++;
    return normal(kind, blob);
  });
  await editor.confirmImport(floorSelection);
  expect(layout).toEqual(original);
  expect(editor.pending.value).toBeDefined();
  await editor.confirmImport(floorSelection);
  expect(editor.pending.value).toBeUndefined();
  expect(layout.presentation?.floors?.basement?.svgKey).toBeTruthy();
});

it("stages even an automatically matched base and route, cancels locally and uploads only the revised selection", async () => {
  const { base, config, layout, upload, fetchMedia } = mediaFixture();
  const editor = useVectorMedia(layout, ref(""), ref(config.gameMaps[0].difficulties[0].floors), {});
  const files = [new File([base], "负一层.svg"), routeFile()];
  await editor.importFiles(files, vi.fn());
  expect(editor.pending.value?.rows.map(row => [row.target, row.issues])).toEqual([
    ["floor:basement", []], ["floor:basement", []],
  ]);
  editor.cancelImport();
  await editor.confirmImport(floorSelection);
  expect(upload).toHaveBeenCalledTimes(0);
  expect(fetchMedia).toHaveBeenCalledTimes(0);
  await editor.importFiles(files, vi.fn());
  await editor.confirmImport(floorSelection);
  expect(upload.mock.calls.map(([kind]) => kind)).toEqual(["floor", "floor"]);
  expect(layout.presentation?.floors?.basement?.routeSvgKey).toBeUndefined();
});

it.each([false, true])("requires fresh confirmation on the single slot for merged=%s", async merged => {
  const { editor, layout, floorFile, upload } = legacyRegionFixture();
  await editor.uploadSlot("floor:basement", "base", floorFile);
  upload.mockClear();
  const original = structuredClone(layout);
  const select = () => editor.uploadSlot("floor:basement", merged ? "base" : "route", routeFile(merged));
  await select();
  editor.cancelImport();
  await select();
  expect(upload).toHaveBeenCalledTimes(0);
  expect(layout).toEqual(original);
  await editor.confirmImport(floorSelection);
  expect(upload.mock.calls.map(([kind]) => kind)).toEqual([merged ? "floor" : "route", "floor"]);
  expect(editor.pending.value).toBeUndefined();
  await select();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(editor.pending.value).toBeDefined();
});

it("keeps the entire route batch pending after a partial upload failure until a fresh confirmation succeeds", async () => {
  const { editor, layout, floorFile, upload } = legacyRegionFixture();
  const before = structuredClone(layout);
  const normal = upload.getMockImplementation()!;
  upload.mockImplementation(async (kind, blob) => {
    if (kind === "route") throw new Error("路线上传失败");
    return normal(kind, blob);
  });
  await editor.importFiles([floorFile, routeFile()], vi.fn());
  const selections = [...floorSelection, { ...floorSelection[0], index: 1 }];
  await editor.confirmImport(selections);
  expect(upload.mock.calls.map(([kind]) => kind)).toEqual(["floor", "route"]);
  expect(layout).toEqual(before);
  expect(editor.pending.value).toBeDefined();
  upload.mockImplementation(normal);
  await editor.confirmImport(selections);
  expect(upload.mock.calls.slice(2).map(([kind]) => kind)).toEqual(["floor", "route", "floor"]);
  expect(layout.presentation?.floors?.basement?.routeSvgKey).toBeTruthy();
});

it("retains and validates the old full map and other regions after importing one floor", async () => {
  const { config, editor, floorFile, full, layout, regions } = legacyRegionFixture();
  await editor.importFiles([floorFile], vi.fn());
  await editor.confirmImport([{ index: 0, target: "floor:basement" }]);

  expect(warning).not.toHaveBeenCalled();
  expect(editor.lastMediaUndo.value?.kind).toBe("batch");
  expect(layout.floorImages.full).toEqual(full);
  expect(layout.presentation?.floors?.basement?.rasterKey).toBe(layout.floorImages.basement?.key);
  expect(layout.floorRegions).toEqual({ ...regions, regions: { upper: regions.regions.upper } });
  expect(layoutPublicationIssues(layout, config.gameMaps[0])).toEqual([]);
  expect(validateMapConfigV4(config)).toEqual({ valid: true, errors: [] });

  await editor.removeSlot("floor:basement", "base");
  expect(editor.lastMediaUndo.value?.kind).toBe("remove");
  expect(layout.presentation).toBeUndefined();
  expect(layout.floorImages).toEqual({ full });
  expect(layout.floorRegions).toEqual({ ...regions, regions: { upper: regions.regions.upper } });
  expect(validateMapConfigV4(config)).toEqual({ valid: true, errors: [] });

  editor.undoMedia();
  expect(layout.presentation?.floors?.basement).toBeDefined();
  expect(success).toHaveBeenCalledWith("已还原到修改前的画面");
});

it("only removes legacy regions when the vector full map successfully imports", async () => {
  const { config, editor, floorFile, fullFile, full, layout, regions, upload } = legacyRegionFixture();
  const uploadNormally = upload.getMockImplementation()!;
  upload.mockImplementation(async (kind, blob) => {
    if (kind === "fullVertical") throw new Error("上传失败");
    return uploadNormally(kind, blob);
  });
  await editor.importFiles([floorFile, fullFile], vi.fn());
  await editor.confirmImport([{ index: 0, target: "floor:basement" }, { index: 1, target: "full:vertical" }]);
  expect(warning).toHaveBeenCalledWith(expect.objectContaining({ title: "切换为清晰分层地图？" }));
  expect(layout.presentation?.floors?.basement).toBeDefined();
  expect(layout.floorImages.full).toEqual(full);
  expect(layout.floorRegions?.regions).toEqual({ upper: regions.regions.upper });
  expect(validateMapConfigV4(config)).toEqual({ valid: true, errors: [] });

  upload.mockImplementation(uploadNormally);
  await editor.uploadSlot("full:vertical", "base", fullFile);
  expect(editor.lastMediaUndo.value?.kind).toBe("replace");
  expect(layout.presentation?.full?.vertical).toBeDefined();
  expect(layout.floorImages.full).not.toEqual(full);
  expect(layout.floorRegions).toBeUndefined();
  expect(layoutPublicationIssues(layout, config.gameMaps[0])).toEqual([]);
  expect(validateMapConfigV4(config)).toEqual({ valid: true, errors: [] });
});
