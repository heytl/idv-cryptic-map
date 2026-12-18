import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { verifyPublisherRoutes } from "./verify-publisher-routes.mjs";

const { chromium } = createRequire(new URL("../../web/package.json", import.meta.url))("playwright-core");
const root = fileURLToPath(new URL("../", import.meta.url));
const server = await createServer({ root, server: { host: "127.0.0.1", port: 0, hmr: false }, logLevel: "error" });
await server.listen();
const address = "http://127.0.0.1:" + server.httpServer.address().port;
const media = new Map();
const floors = ["b1","b2","b3"].map((id,i) => ({ id, name:id.toUpperCase(), sort:i+1, visible:true }));
const entranceKey = "maps/entrance/fixture.webp";
let config = { schemaVersion:4, version:1, updatedAt:"2026-01-01", difficulties:[{id:"hard",name:"困难",sort:1}],
  entranceTypes:[{id:"side",name:"侧门",sort:1}], gameMaps:[{id:"demo",name:"测试",sort:1,published:false,
    difficulties:[{difficultyId:"hard",sort:1,visible:true,floors,entranceRules:{allowed:["side"],enabled:["side"]}}]}],
  layouts:[{id:9, gameMapId:"demo", mode:"hard", name:"fixture", displayName:"测试布局", modeLocked:false,
    sort:1, published:false, remarks:"", floorImages:{},entrances:[{id:"entry-9",type:"side",image:{key:entranceKey}}]}] };
const writes = [];
let reads = 0;
let failAfter = -1;
let conflict = false;
let capable = true;
const browser = await chromium.launch({ channel:"chrome", headless:true,
  args:["--disable-background-networking","--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.route("**/*", async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== address) return route.abort();
    if (req.method() === "GET" && (url.pathname.startsWith("/api/") || url.pathname.startsWith("/r2/"))) reads++;
    if (url.pathname === "/auth/session") return route.fulfill({ status:204 });
    if (url.pathname === "/api/admin/v4/capabilities") return route.fulfill({json:{layeredSourceWrites:capable}});
    if (url.pathname === "/api/admin/v4/maps") {
      if (req.method() === "PUT") {
        writes.push("config");
        const body = req.postDataJSON();
        if (conflict || body.baseVersion !== config.version) return route.fulfill({status:409,json:{error:"version_conflict"}});
        config = { ...body.config, version:config.version+1 };
      }
      return route.fulfill({json:config});
    }
    if (url.pathname.startsWith("/r2/") || url.pathname === "/api/admin/v4/assets") {
      const key = url.searchParams.get("key") ?? url.pathname.slice(4);
      if (req.method() === "PUT") {
        writes.push(key);
        if (failAfter === 0) { failAfter = -1; return route.fulfill({status:503,json:{error:"fixture_partial"}}); }
        failAfter--;
        const bytes = req.postDataBuffer();
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        assert.ok(key.includes(sha256)); assert.equal(media.has(key),false);
        media.set(key,bytes);
        return route.fulfill({json:{key,sha256}});
      }
      return route.fulfill(media.has(key) ? {body:media.get(key),contentType:key.endsWith(".svg")?"image/svg+xml":"image/webp"} : {status:404});
    }
    if (url.pathname.startsWith("/api/") || req.method() !== "GET") throw new Error("意外请求 " + req.method() + " " + url.pathname);
    return route.continue();
  });
  page.on("pageerror", error => console.error(error.message));
  await page.goto(address+"/admin/");
  const button = name => page.getByRole("button",{name,exact:true}).last();
  const modal = page.locator(".svg-import-modal").last();
  const open = async name => { await button("编辑").click(); await button(name).click(); };
  const svg = color => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect x="8" y="8" width="70" height="50" fill="${color}"/></svg>`);
  const file = (id,color) => ({name:id+".svg",mimeType:"image/svg+xml",buffer:svg(color)});
  const sourceArchive = Buffer.from("frozen synthetic export v1");
  async function selectArchive(bytes = sourceArchive) {
    await modal.getByLabel("来源归档").setInputFiles({name:"fixture.zip",mimeType:"application/zip",buffer:bytes});
  }
  async function review() {
    await button("本地预览").click();
    await button("确认并保存版本").waitFor().catch(async e => { throw new Error((await modal.innerText()) + "\n" + e.message); });
  }
  async function save() {
    await modal.getByRole("checkbox").check();
    await button("确认并保存版本").click();
  }
  await button("编辑").click();
  await page.locator(".map-media-section input[type=file]").first().setInputFiles(floors.map((f,i) =>
    file(f.id,["#ffeecc","#aaffcc","#ffccaa"][i])));
  assert.equal(writes.length,0);
  await button("按楼层拼版").click();
  await modal.locator("input.n-input__input-el").nth(0).fill("71");
  await modal.locator("input.n-input__input-el").nth(1).fill("r1");
  await selectArchive();
  for (const [i] of floors.entries()) await modal.getByPlaceholder("如 floor_-1").nth(i).fill("floor_-"+(i+1));
  await modal.getByLabel("b2 SVG").setInputFiles({name:"b2.svg", mimeType:"image/svg+xml",
    buffer:Buffer.from('<svg viewBox="0 0 100 100"><rect width="10" height="10"/></svg>')});
  await button("本地预览").click();
  await modal.getByText(/要求显式的 width/).waitFor(); assert.equal(writes.length,0);
  await modal.getByLabel("b2 SVG").setInputFiles(file("b2","#aaffcc"));
  await review(); assert.equal(writes.length,0);
  capable = false;
  await save(); await modal.getByText("此后端尚不支持分层配置条件提交").waitFor();
  assert.equal(writes.length,0);
  capable = true;
  await button("确认并保存版本").click();
  await modal.waitFor({state:"hidden"});
  assert.equal(config.layouts[0].layeredSource.origin.sha256,createHash("sha256").update(sourceArchive).digest("hex"));
  assert.equal(config.version,2); assert.equal(writes.length,11);
  // 在未受影响的 B3 中保留历史默认路线槽。
  const legacy = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><g id="route-annotations"/></svg>');
  const legacyKey = "maps/layout/route/" + createHash("sha256").update(legacy).digest("hex") + ".svg";
  media.set(legacyKey,legacy);
  config.layouts[0].presentation.floors.b3.routeSvgKey = legacyKey;
  const initial = structuredClone(config.layouts[0]);
  await page.reload();
  const initialCount = writes.length;
  // 解码实际生成的兼容 WebP，边距须为透明，楼层内容须可见。
  const alpha = await page.evaluate(async key => {
    const image = await createImageBitmap(await (await fetch("/r2/"+key)).blob());
    const canvas = document.createElement("canvas");
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext("2d"); ctx.drawImage(image,0,0); image.close();
    return [ctx.getImageData(0,0,1,1).data[3],ctx.getImageData(10,10,1,1).data[3],ctx.getImageData(120,10,1,1).data[3]];
  },initial.presentation.full.horizontal.rasterKey);
  assert.deepEqual(alpha,[0,255,0]);
  const routeFile = (id,index) => ({name:id+".json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({format:"codex-route",version:1,name:id,map:{id:"71",floor:"floor_-"+index,direction:"horizontal",width:100,height:100},
      items:[{kind:"line",points:[{x:20,y:24},{x:66,y:64}],color:"#dd2233",width:2,dash:"dashed",arrow:true}]}))});
  async function loadRoutes() {
    await modal.locator('input[type=file]').setInputFiles([routeFile("north",1),routeFile("south",2)]);
    await modal.locator("input.n-input__input-el").nth(0).fill("north");
    await modal.locator("input.n-input__input-el").nth(2).fill("south");
    await review();
  }
  await open("批量录入分层路线"); await loadRoutes();
  assert.equal(writes.length,initialCount);
  await modal.locator("input.n-input__input-el").nth(1).fill("改名");
  await button("确认并保存版本").waitFor({state:"hidden"});
  assert.equal(writes.length,initialCount);
  await modal.getByRole("button",{name:"取消"}).click();
  await button("批量录入分层路线").click(); await loadRoutes();
  assert.equal(writes.length,initialCount);
  const dl = page.waitForEvent("download");
  await modal.getByRole("button",{name:"导出带映射工程"}).first().click();
  const download = await dl;
  assert.equal(download.suggestedFilename(),"north.layered.json");
  const archive = JSON.parse(await (await import("node:fs/promises")).readFile(await download.path(),"utf8"));
  assert.equal(archive.binding.floorMap["floor_-1"],"b1");
  assert.equal(archive.source.sha256,createHash("sha256").update(routeFile("north",1).buffer).digest("hex"));
  await modal.locator('input[type=file]').setInputFiles([{name:"north.layered.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(archive))},routeFile("south",2)]);
  await modal.locator("input.n-input__input-el").nth(2).fill("south"); await review();
  // 过期配置须在写入第一个对象之前发现。
  config.version++;
  await save(); await modal.getByText(/配置、目标或来源已变化/).waitFor();
  assert.equal(writes.length,initialCount);
  config.version--;
  await review();
  failAfter = 1;
  await save(); await modal.getByText("fixture_partial").waitFor();
  assert.deepEqual(config.layouts[0],initial);
  assert.equal(writes.length-initialCount,2);
  conflict = true;
  await button("确认并保存版本").click();
  await modal.locator(".n-alert").waitFor();
  await page.waitForFunction(() => document.querySelector(".svg-import-modal .n-alert")?.textContent && !document.querySelector(".svg-import-modal .n-alert")?.textContent.includes("fixture_partial"));
  assert.deepEqual(config.layouts[0],initial);
  const afterConflict = writes.length;
  conflict = false;
  await review(); await save(); await modal.waitFor({state:"hidden"});
  assert.equal(writes.length-afterConflict,1);
  assert.equal(config.version,3);
  const { full, floors: views } = config.layouts[0].presentation;
  assert.deepEqual(full.horizontal.routes.map(r=>r.routeId),["north","south"]);
  assert.deepEqual(full.vertical.routes.map(r=>r.routeId),["north","south"]);
  assert.deepEqual(views.b1.routes.map(r=>r.routeId),["north"]);
  assert.deepEqual(views.b2.routes.map(r=>r.routeId),["south"]); assert.equal(views.b3.routes,undefined);
  const beforeAmbiguous = writes.length;
  await open("批量录入分层路线");
  await modal.locator('input[type=file]').setInputFiles([routeFile("一层",1),routeFile("二层",2)]);
  for (const i of [0,1]) {
    await modal.locator("input.n-input__input-el").nth(i*2).fill("multi");
    await modal.locator("input.n-input__input-el").nth(i*2+1).fill("多层路线");
  }
  await review();
  await modal.getByText(/multi → floor:b1.*multi → full:horizontal.*multi → full:vertical.*multi → floor:b2/).waitFor();
  assert.equal(await modal.getByRole("button",{name:"导出带映射工程"}).count(),2);
  const cross = JSON.parse(routeFile("cross",1).buffer.toString());
  Object.assign(cross.map,{floor:"all",width:420}); cross.items[0].points = [{x:50,y:50},{x:220,y:50}];
  await modal.locator('input[type=file]').setInputFiles({name:"cross.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(cross))});
  await modal.locator("input.n-input__input-el").first().fill("cross");
  await review(); await modal.getByText(/第1项越界或跨层/).waitFor();
  assert.equal(await modal.locator("img").count(),1);
  assert.ok(await button("确认并保存版本").isDisabled());
  await modal.getByRole("button",{name:"取消"}).click();
  assert.equal(writes.length,beforeAmbiguous);
  const checkWithdrawal = () => page.evaluate(async () => {
    const { storeV2 } = await import("/admin/src/store-v2.ts");
    const { setWithdrawn,routeRefs } = await import("/admin/src/routeProject.ts");
    const layout = JSON.parse(JSON.stringify(storeV2.maps[0]));
    await setWithdrawn(layout,"north",true,()=>storeV2.version);
    if (!routeRefs(layout,"north").every(r=>r.deletedAt)) throw Error("撤回不完整");
    await setWithdrawn(layout,"north",false,()=>storeV2.version);
    return routeRefs(layout,"north").every(r=>!r.deletedAt);
  });
  assert.ok(await checkWithdrawal());
  assert.equal(writes.length,beforeAmbiguous);
  await button("楼层拼版").click();
  await selectArchive(Buffer.from("frozen synthetic export v2"));
  await modal.getByLabel("b2 SVG").setInputFiles(file("b2","#ff3344"));
  await review(); const preChange = writes.length; await save(); await modal.waitFor({state:"hidden"});
  const changed = config.layouts[0];
  assert.equal(writes.length-preChange,7);
  assert.equal(changed.presentation.floors.b1.svgKey,initial.presentation.floors.b1.svgKey);
  assert.equal(changed.presentation.floors.b3.rasterKey,initial.presentation.floors.b3.rasterKey);
  assert.ok(changed.presentation.full.horizontal.routes.every(r=>r.deletedAt));
  assert.deepEqual(changed.entrances,initial.entrances);
  assert.equal(changed.presentation.floors.b3.routeSvgKey,legacyKey);
  await assert.rejects(checkWithdrawal(),/底图已变更/);
  // 手工方向锁住现有 SVG 与兼容图，修改 B2 仅更新 B2 和自动的竖向。
  await open("楼层拼版");
  await selectArchive(Buffer.from("frozen synthetic export v3"));
  await modal.getByLabel("b2 SVG").setInputFiles(file("b2","#cc66ee"));
  await modal.locator(".n-select").nth(1).click();
  await page.locator(".n-base-select-option").getByText("保留人工版或历史回退").click();
  await review(); const preManual = writes.length; await save(); await modal.waitFor({state:"hidden"});
  assert.equal(writes.length-preManual,5);
  const manual = config.layouts[0];
  assert.deepEqual(manual.presentation.full.horizontal,changed.presentation.full.horizontal);
  assert.equal(manual.layeredSource.directions.horizontal.mode,"manual");
  if (process.argv[2]) {
    await verifyPublisherRoutes(process.argv[2], {
      page, modal, button, review, save, media, writes, setConfig: value => { config = value; }, getConfig: () => config,
    });
  }
  console.log(JSON.stringify({baseCold:11, previewWrites:0,cancelWrites:0,expiredWrites:0,partialAttempts:2,
    conflictConfigAttempts:1,retryAfterConflict:1, changedB2Media:6, manualB2Media:4,readRequests:reads,configWrites:writes.filter(x=>x==="config").length,totalWrites:writes.length}));
} finally { await browser.close(); await server.close(); }

