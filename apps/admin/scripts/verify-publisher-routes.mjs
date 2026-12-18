import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const json = async path => JSON.parse(await readFile(path, "utf8"));

// node apps/admin/scripts/verify-layered-batch.mjs <本地 update 回放的候选摘要目录>
export async function verifyPublisherRoutes(folder, { page, modal, button, review, save, media, writes, setConfig, getConfig }) {
  folder = resolve(folder);
  const planBytes = await readFile(join(folder, "candidate.json"));
  assert.equal(sha(planBytes), basename(folder));
  const plan = JSON.parse(planBytes);
  assert.equal(plan.kind, "update");
  const replay = resolve(folder, "../..");
  const approved = await json(join(replay, "review.json"));
  const pinned = async pin => {
    const bytes = await readFile(resolve(replay, pin.file));
    assert.equal(sha(bytes), pin.sha256);
    return JSON.parse(bytes);
  };
  const { config } = await pinned(approved.backup);
  const layout = plan.layout;
  assert.equal(layout.id, approved.target.id);
  assert.equal(layout.layeredSource.origin.layoutId, String(approved.sourceId));
  assert.equal(layout.layeredSource.origin.revision, approved.revision);
  assert.deepEqual(layout.layeredSource.floors.map(f => f.sourceId), ["-1","-2","-3"]);
  const index = config.layouts.findIndex(l => l.id === layout.id);
  assert.ok(index >= 0);
  config.layouts[index] = layout;
  assert.equal(config.version, plan.baseVersion);
  config.version++;
  const baseline = structuredClone(config);
  setConfig(config);
  for (const view of [...Object.values(layout.presentation.floors), layout.presentation.full.horizontal]) {
    media.set(view.svgKey, await readFile(join(folder, "assets", view.svgKey)));
    media.set(view.rasterKey, await readFile(join(folder, "assets", view.rasterKey)));
  }
  // 独立读取导出件的实际面板平移和楼层尺寸，避免用目标拼版的计算结果作为预期。
  const source = (await pinned(approved.mapManifest)).find(row => row.id === approved.sourceId);
  assert.deepEqual(source.floors, approved.floors.map(f => f.sourceId));
  const svgDir = resolve(replay, dirname(approved.mapManifest.file), source.output_dir, "svg");
  const floorSvgs = await Promise.all(approved.floors.map(async f => {
    const bytes = await readFile(join(svgDir, "floor_" + f.sourceId + ".svg"));
    assert.equal(sha(bytes), f.sha256);
    return bytes.toString("utf8");
  }));
  const sheet = await page.evaluate(({ full, floors, ids }) => {
    const parse = svg => new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
    const root = parse(full);
    const groups = [...root.children].filter(el => el.localName === "g");
    if (groups.length !== ids.length) throw Error("实际整图面板数量与核准的楼层不符");
    return { width: Number(root.getAttribute("width")), height: Number(root.getAttribute("height")),
      viewBox: root.getAttribute("viewBox"), panels: groups.map((group, i) => {
        const match = /^translate\((\d+),(\d+)\)$/.exec(group.getAttribute("transform"));
        const floor = parse(floors[i]);
        return { floorId: "floor_" + ids[i], x: Number(match[1]), y: Number(match[2]),
          width: Number(floor.getAttribute("width")), height: Number(floor.getAttribute("height")) };
      }) };
  }, { full: await readFile(join(svgDir, "all_horizontal.svg"), "utf8"), floors: floorSvgs, ids: source.floors });
  assert.deepEqual(sheet.panels.map(p => [p.floorId,p.x,p.y,p.width,p.height]), [
    ["floor_-1",0,90,1680,1680], ["floor_-2",1740,90,1980,1680], ["floor_-3",3780,0,1740,1860],
  ]);
  const before = writes.length;
  await page.reload();
  await page.getByText(/^噩梦（/).first().click();
  await page.getByPlaceholder("搜索布局名称或备注").fill("#" + layout.id);
  await button("编辑").click();
  await button("批量录入分层路线").click();
  const routeId = "replay-b2";
  const upload = (name, doc) => modal.locator('input[type=file]').setInputFiles({
    name, mimeType:"application/json", buffer:Buffer.from(JSON.stringify(doc)),
  });
  const raw = { format:"codex-route", version:1, name:"B2 回放标记",
    map:{ id:String(approved.sourceId), floor:"all", direction:"horizontal", width:sheet.width, height:sheet.height },
    items:[{ kind:"icon", icon:"flag", color:"#112233", size:24, x:sheet.panels[1].x+80, y:sheet.panels[1].y+64 }] };
  await upload("b4.json", { ...raw, map:{ ...raw.map, floor:"floor_-4", width:540, height:420 },
    items:[{ ...raw.items[0], x:80, y:64 }] });
  await modal.locator("input.n-input__input-el").first().fill(routeId);
  await button("本地预览").click();
  await modal.getByText("源工程与已确认布局的楼层或尺寸不符").waitFor();
  await upload("b2.json", raw);
  await modal.locator("input.n-input__input-el").first().fill(routeId);
  await review();
  assert.ok(await button("确认并保存版本").isDisabled());
  const dl = page.waitForEvent("download");
  await modal.getByRole("button",{name:"导出带映射工程"}).click();
  const project = await json(await (await dl).path());
  assert.deepEqual(project.sourceSheet, sheet);
  assert.deepEqual(project.binding.floorMap, {"floor_-1":"b1","floor_-2":"b2","floor_-3":"b3"});
  assert.deepEqual(project.items, [{ floorId:"b2", item:{ ...raw.items[0], x:80, y:64 } }]);
  assert.equal(project.source.sha256, sha(Buffer.from(JSON.stringify(raw))));
  await upload("wrong.layered.json", { ...project, binding:{ ...project.binding, targetLayoutId:layout.id+1 } });
  await button("本地预览").click();
  await modal.getByText(/目标布局、来源版本、路线 ID 或楼层映射不符/).waitFor();
  await upload("b2.layered.json", project);
  await review();
  getConfig().version++;
  await save();
  await modal.getByText(/配置、目标或来源已变化/).waitFor();
  getConfig().version--;
  await review();
  assert.equal(writes.length, before);
  assert.deepEqual(getConfig(), baseline);
  await save();
  await modal.waitFor({state:"hidden"});
  const saved = getConfig();
  assert.deepEqual(writes.slice(before).filter(key => key === "config"), ["config"]);
  assert.equal(saved.version, baseline.version+1);
  const target = saved.layouts[index];
  const expected = structuredClone(baseline.layouts);
  for (const [group, key, slot] of [["floors","b2","floor:b2"], ["full","horizontal","full:horizontal"]]) {
    const view = target.presentation[group][key];
    const refs = view.routes.filter(r => r.routeId === routeId);
    assert.equal(refs.length, 1);
    const svg = media.get(refs[0].routeSvgKey).toString();
    const match = /<desc>route-binding-v1 ([^<]+)<\/desc>/.exec(svg);
    assert.deepEqual(JSON.parse(decodeURIComponent(match[1])), { layoutId:layout.id, slot, routeId,
      viewBox:view.viewBox, baseSha256:basename(view.svgKey, ".svg") });
    (expected[index].presentation[group][key].routes ??= []).push(refs[0]);
  }
  assert.deepEqual(saved.layouts, expected);
  console.log(JSON.stringify({ publisherCandidate:basename(folder), layoutId:layout.id, previewWrites:0,
    changedSlots:["floor:b2","full:horizontal"], fromVersion:baseline.version, toVersion:saved.version }));
}
