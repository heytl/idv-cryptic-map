import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import type { Layout } from "@idv-map/shared/dynamic";
import { sanitizeSvg } from "../../../workers/svg-sanitizer";
import { parseProject } from "./routeProject";
import { deriveRouteViews, exportLayeredRoute, exportOriginalRoute, migrateRouteProject, openLayeredRoute,
  routeGeometryBaseline, toolchainFloorMap, type RouteMapping, type RouteSheet } from "./routeGeometry";

const originalBytes = readFileSync(new URL("./fixtures/route-107004.json", import.meta.url));
const originalSha256 = createHash("sha256").update(originalBytes).digest("hex");
const canonicalOriginalSha256 = createHash("sha256")
  .update(originalBytes.toString("utf8").replace(/\r\n/g, "\n"), "utf8")
  .digest("hex");
const original = JSON.parse(originalBytes.toString("utf8"));
const blob = (value: unknown) => new Blob([JSON.stringify(value)]);
// 此映射只使用离线测试 ID，不对应任何实际站内布局。
const binding: RouteMapping = { confirmed: true, sourceLayoutId: "107004", sourceRevision: "local-fixture",
  targetLayoutId: 1, routeId: "fixture-route", floorMap: { "floor_-1": "test-a", "floor_-2": "test-b", "floor_-3": "test-c", "floor_-4": "test-d" } };
const dimensions = [[1380,1560], [2100,2160], [2160,2100], [540,420]];
const horizontalPoints = [[0,300], [1440,0], [3600,30], [5820,870]];
const verticalPoints = [[390,0], [30,1620], [0,3840], [810,6000]];
function sheet(width: number, height: number, points: number[][], source = false): RouteSheet {
  return { width, height, viewBox: `0 0 ${width} ${height}`, panels: points.map(([x,y], index) => ({
    floorId: source ? Object.keys(binding.floorMap)[index] : Object.values(binding.floorMap)[index],
    x,y,width:dimensions[index][0],height:dimensions[index][1],
  })) };
}
const source = sheet(6360,2160,horizontalPoints,true);
const sheets = { horizontal: sheet(6360,2160,horizontalPoints), vertical: sheet(2160,6420,verticalPoints) };
const fixture = () => migrateRouteProject(new Blob([Uint8Array.from(originalBytes)]), binding, source);
const fromItems = (items: unknown[]) => migrateRouteProject(blob({ ...original, items }), binding, source);

const fromV2 = (items: unknown[]) => migrateRouteProject(blob({ ...original, version:2, items }), binding, source);

it("v2 按楼层派生房间和上楼徽标，跨层虚线置于裁切之外", async () => {
  const room = { kind:"roomHighlight",floor:"floor_-2",owner:"12", label:"维修 & 房",
    labelPos:{x:110,y:140},paths:[[{x:80,y:80},{x:200,y:80},{x:200,y:200},{x:80,y:200}]] };
  const portal = { kind:"portalLink",from:{floor:"floor_-2",owner:"12",x:120,y:160},to:{floor:"floor_-1",owner:"12",x:160,y:200},
    directionRoutes:{horizontal:[{x:1560,y:160},{x:1400,y:160},{x:1400,y:500},{x:160,y:500}]} };
  const line = { kind:"line",color:"#2F6BFF",width:7.5,arrow:true,dash:"solid",role:"secondary",corner:"miter",arrowStyle:"filled",
    points:[{x:1500,y:90},{x:1620,y:90},{x:1620,y:250}] };
  const project = await fromV2([room,portal,line]);
  expect(project.review).toEqual([]);
  const reopened = await openLayeredRoute(await exportLayeredRoute(project));
  expect(reopened.links).toHaveLength(1);
  const { views, retainedSlot } = await deriveRouteViews(reopened,sheets);
  expect(retainedSlot).toBeNull();
  expect(views.map(v => v.slot)).toEqual(["floor:test-a","floor:test-b","full:horizontal","full:vertical"]);
  expect(views[0].shapes).not.toContain("stroke-dasharray");
  expect(views[1].shapes).toContain("维修 &amp; 房");
  expect(views[1].shapes).toContain('font-size="60"');
  expect(views[1].shapes).toContain('font-weight="800"');
  expect(views[1].shapes).toContain('stroke-width="9.5"');
  expect(views[1].shapes).toContain("#FFE600");
  expect(views[1].shapes).toContain('stroke-linejoin="miter"');
  expect(views[2].shapes).toContain('</g><g id="route-portal-links">');
  expect(views[2].shapes).toContain('points="1560,160 1400,160 1400,500 ');
  expect(views[2].shapes).toMatch(/<polygon fill="#FF2D2D" points="[^"]* 160,500 [^"]*"/);
  expect(views[3].shapes).toContain('stroke-dasharray="12 10"');
  expect(views[3].shapes).not.toContain("1560,160 1400,160");
  for (const v of views) expect(sanitizeSvg(new Uint8Array(await v.svg.arrayBuffer())).viewBox).toBe(v.viewBox);

  await expect(fromV2([{...room,labelPos:{x:3000,y:10}}])).rejects.toThrow("特殊房间");
  await expect(fromV2([{...portal,to:{...portal.to,x:3000}}])).rejects.toThrow("跨层联通端点");
  await expect(fromV2([{...portal,directionRoutes:{vertical:[{x:1,y:1},{x:2,y:2}]}}])).rejects.toThrow("正交");
});

it("大字号房间标签在面板边缘显示完整，窄房使用紧凑字号", async () => {
  const project = await fromV2([{ kind: "roomHighlight", floor: "floor_-2", owner: "12",
    label: "锅炉房", labelPos: {x: 4, y: 2}, paths: [[{x: 0, y: 0}, {x: 80, y: 0}, {x: 80, y: 60}, {x: 0, y: 60}]] }]);
  const result = await deriveRouteViews(project, sheets);
  expect(result.views[0].shapes).toMatch(/<text x="78" y="34\.8"[^>]+font-size="48"/);
});

it("保留房间文字属性与独立文字的楼层归属，删除房间文字仍保留房间框", async () => {
  const room = { kind: "roomHighlight", floor: "floor_-2", owner: "12", label: "维修<房>",
    labelPos: {x: 420, y: 239}, paths: [[{x: 20, y: 20}, {x: 120, y: 20}, {x: 80, y: 80}]],
    fontSize: 78, labelColor: "#72DCC8", labelOutlineColor: "#161522", labelOutlineWidth: 3 };
  const note = { kind: "text", floor: "floor_-2", x: 550, y: 300, text: "路线 & 备注",
    color: "#EEEEFF", size: 58, outlineColor: "#202030", outlineWidth: 0 };
  const project = await fromV2([room, note, {...room, owner: "13", label: ""}]);
  expect(project.review).toEqual([]);
  const reopened = await openLayeredRoute(await exportLayeredRoute(project));
  expect(reopened.items[1]).toMatchObject({ floorId: "test-b", item: note });
  const { views } = await deriveRouteViews(reopened, sheets);
  expect(views.map(view => view.slot)).toEqual(["floor:test-b", "full:horizontal", "full:vertical"]);
  for (const view of views) {
    expect(view.shapes.match(/<polygon /g)).toHaveLength(2);
    expect(view.shapes.match(/<text /g)).toHaveLength(2);
    expect(view.shapes).toContain('fill="#72DCC8" stroke="#161522" stroke-width="3"');
    expect(view.shapes).toContain('font-size="78"');
    expect(view.shapes).toContain("维修&lt;房&gt;");
    expect(view.shapes).toContain("路线 &amp; 备注");
    expect(sanitizeSvg(new Uint8Array(await view.svg.arrayBuffer())).viewBox).toBe(view.viewBox);
  }
  await expect(fromV2([{...note, x: 2150}])).rejects.toThrow("文字越界");
  await expect(fromV2([{...note, floor: "floor_-9"}])).rejects.toThrow("楼层未知");
  await expect(fromV2([{...room, labelColor: "url(#bad)"}])).rejects.toThrow("特殊房间");
  const { floor: _floor, ...legacy } = note;
  expect((await fromV2([legacy])).review).toEqual([{ index: 0, reason: "text" }]);
});

it("在工具链边界兼容两种楼层键，并拒绝来源别名冲突和重复目标", () => {
  const first = { sourceId: "-1", floorId: "b1" };
  expect(toolchainFloorMap([first, { sourceId: "floor_-2", floorId: "b2" }]))
    .toEqual({ "floor_-1": "b1", "floor_-2": "b2" });
  expect(() => toolchainFloorMap([first, { sourceId: "floor_-1", floorId: "b2" }])).toThrow("唯一映射");
  expect(() => toolchainFloorMap([first, { sourceId: "-2", floorId: "b1" }])).toThrow("唯一映射");
  expect(first.sourceId).toBe("-1");
});

it("保留 107004 原字节、笔画、工具图标、顺序及本地坐标，只派生三个槽", async () => {
  const project = await fixture();
  expect(canonicalOriginalSha256).toBe("b1b3dfb98be502b7b8e3c03a1d5a0ff56b790140f5d96603f908b49c298feb58");
  expect(project.source.sha256).toBe(originalSha256);
  expect(Buffer.from(await (await exportOriginalRoute(project)).arrayBuffer())).toEqual(originalBytes);
  const restored = await openLayeredRoute(await exportLayeredRoute(project));
  expect(restored).toEqual(project);
  expect(restored.items.map(e => e.floorId)).toEqual(["test-c","test-c"]);
  expect(restored.items[0].item).toMatchObject({ points: [{x:1077,y:1707},{x:987,y:1707},{x:987,y:1167},{x:747,y:1167},{x:747,y:927}],
    kind:"line",dash:"dashed",arrow:true,width:12,color:"#ff3b30" });
  expect(restored.items[1].item).toMatchObject({ x:980.3792967276586, y:1439.2269092085926, kind:"icon", size:100, icon:"warning" });
  const {views, review} = await deriveRouteViews(restored,sheets);
  expect(review).toEqual([]);
  expect(views.map(v=>v.slot)).toEqual(["floor:test-c","full:horizontal","full:vertical"]);
  for (const v of views) {
    const text = await v.svg.text();
    expect(text.indexOf("polyline")).toBeLessThan(text.indexOf('viewBox="0 0 24 24"'));
    expect(text).toContain('stroke-dasharray="36 24"');
    expect(sanitizeSvg(new Uint8Array(await v.svg.arrayBuffer())).viewBox).toBe(v.viewBox);
  }
  expect(views[2].shapes).toContain("translate(0,3840)");
  const moved = structuredClone(sheets.horizontal);
  moved.panels[2].x = 0; moved.panels[0].x = 2220; moved.panels[1].x = 3660;
  moved.panels.reverse();
  const reordered = await deriveRouteViews(restored,{ horizontal: moved });
  expect(reordered.views[0].shapes).toBe(views[0].shapes);
  expect(reordered.views[1].shapes).toContain("translate(0,30)");
  const three = { ...moved, panels: moved.panels.filter(p => p.floorId !== "test-d") };
  expect((await deriveRouteViews(restored,{horizontal:three})).views[1].shapes).toBe(reordered.views[1].shapes);
  await expect(deriveRouteViews(restored,{horizontal:{...three,panels:three.panels.filter(p=>p.floorId !== "test-c")}}))
    .rejects.toThrow("缺少有路线的楼层");
});

it.each([
  ["跨层", { ...original.items[0],points:[{x:3540,y:1000},{x:3600,y:1000}] }, "outside-or-crossing"],
  ["描边越界", { ...original.items[0],points:[{x:3601,y:500},{x:3700,y:500}] }, "outside-or-crossing"],
  ["箭头越界", { ...original.items[0],points:[{x:3610,y:500},{x:3620,y:500}] }, "outside-or-crossing"],
  ["图标越界", { ...original.items[1],x:3603,y:500 }, "outside-or-crossing"],
  ["文字", { ...original.items[1],kind:"text",text:"楼梯" }, "text"],
])("%s 保留整张历史视图、禁止部分覆盖", async (_title,item,reason) => {
  const project = await fromItems([original.items[1],item]);
  const before = structuredClone(sheets);
  const result = await deriveRouteViews(project,sheets);
  expect(result).toEqual({views:[],retainedSlot:"full:horizontal",review:[{index:1,reason}]});
  expect(sheets).toEqual(before);
  const saved = await openLayeredRoute(await exportLayeredRoute(project));
  expect(JSON.parse(await (await exportOriginalRoute(saved)).text()).items).toEqual([original.items[1],item]);
  await expect(deriveRouteViews({...saved, review:[]},sheets)).rejects.toThrow("待审");
});

it("重叠面板与非唯一归属均待审", async () => {
  const overlap = structuredClone(source);
  overlap.panels[3].x = 4400;
  overlap.panels[3].y = 1450;
  const project = await migrateRouteProject(blob(original),binding,overlap);
  expect(project.review.some(r=>r.reason==="ambiguous")).toBe(true);
  expect((await deriveRouteViews(project,sheets)).views).toHaveLength(0);
});

it("107004 原横图和派生横图在原尺寸逐像素一致", async () => {
  const old = await parseProject(blob(original));
  const legacy = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${old.width}" height="${old.height}" viewBox="0 0 ${old.width} ${old.height}">${old.shapes}</svg>`);
  const candidate = (await deriveRouteViews(await fixture(), { horizontal:sheets.horizontal })).views.at(-1)!;
  const rendered = await sharp(Buffer.from(await candidate.svg.arrayBuffer())).ensureAlpha().raw().toBuffer();
  const reference = await sharp(legacy).ensureAlpha().raw().toBuffer();
  expect(rendered.equals(reference)).toBe(true);
});

it("拒绝未确认、错误布局、未知或重复映射、不同目标楼层和损坏的原件", async () => {
  const file = blob(original);
  for (const b of [{...binding, confirmed:false}, {...binding, sourceLayoutId:"2"},
    {...binding, floorMap:{}}, {...binding, floorMap:{...binding.floorMap, "floor_-1":"test-b"}}]) {
    await expect(migrateRouteProject(file,b as RouteMapping,source)).rejects.toThrow();
  }
  const project = await fixture();
  const wrong = structuredClone(sheets.horizontal);
  wrong.panels[0].floorId = "other";
  await expect(deriveRouteViews(project,{horizontal:wrong})).rejects.toThrow("目标排版");
  project.items[0].floorId = "missing";
  await expect(exportLayeredRoute(project)).rejects.toThrow("未知");
  project.source.originalText += " ";
  await expect(exportOriginalRoute(project)).rejects.toThrow("摘要");
});

it("单层工程编辑后可离线重开，版本、编辑、底图、排版变化都会使基线过期", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    const project = await migrateRouteProject(blob({ ...original, map:{...original.map, floor:"floor_-1",width:1380,height:1560},
      items:[{...original.items[1],x:250,y:300}]}),binding,source);
    expect(project.originalSlot).toBe("floor:test-a");
    const layout = { id:1, presentation:{} } as Layout;
    const hash = await routeGeometryBaseline(layout,1,project,sheets);
    expect(await routeGeometryBaseline(layout,2,project,sheets)).not.toBe(hash);
    expect(await routeGeometryBaseline({...layout, presentation:{floors:{}}},1,project,sheets)).not.toBe(hash);
    expect(await routeGeometryBaseline(layout,1,project,{horizontal:sheets.horizontal})).not.toBe(hash);
    const icon = project.items[0].item;
    if (icon.kind !== "icon") throw new Error("样本标注错误");
    icon.x = 333;
    expect(await routeGeometryBaseline(layout,1,project,sheets)).not.toBe(hash);
    const reopened = await openLayeredRoute(await exportLayeredRoute(project));
    const result = await deriveRouteViews(reopened,sheets);
    expect(result.views[0].shapes).toContain('x="283"');
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); }
});

