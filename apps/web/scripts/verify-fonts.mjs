import { createServer } from 'node:http';
import { chromium, devices } from 'playwright-core';
import assert from 'node:assert/strict';
let updated=false, records=[];
const server=createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  try { let response=await fetch((process.env.WEB_VERIFY_UPSTREAM || 'http://127.0.0.1:8787')+req.url,{method:req.method});
  let buf=Buffer.from(await response.arrayBuffer());
  if(u.pathname==='/maps-v6.json'){
    let obj=JSON.parse(buf.toString());
    if(updated){obj.gameMaps[0].name='磷症岔龘地图';obj.gameMaps[0].difficulties[0].floors[0].name='鱻房间';obj.layouts[0].name='磷症岔龘房间';obj.layouts[0].displayName='磷症岔龘房间';obj.dataVersion+=1;
      const hash='a'.repeat(64), full=`/r2/maps/layout/full/${hash}`, route=`/r2/maps/layout/route/${hash}.svg`;
      obj.layouts[0].presentation={full:{horizontal:{viewBox:'0 0 900 1500',logicalWidth:900,logicalHeight:1500,rasterWidth:900,rasterHeight:1500,svgUrl:full+'.svg',rasterUrl:full+'.webp',routes:[{routeId:'a',name:'鱻路线',routeSvgUrl:route,rasterUrl:full+'.webp'},{routeId:'b',name:'备用路线',routeSvgUrl:route,rasterUrl:full+'.webp'}]}}};}
    buf=Buffer.from(JSON.stringify(obj).replaceAll(process.env.WEB_VERIFY_UPSTREAM || 'http://127.0.0.1:8787',`http://127.0.0.1:${server.address().port}`));
  }
  if(u.pathname.endsWith('.woff2')) records.push({path:u.pathname,bytes:buf.length});
  let headers=Object.fromEntries(response.headers);delete headers['content-length'];delete headers['content-encoding'];delete headers['etag'];headers['cache-control']=u.pathname.endsWith('.woff2')?'public,max-age=31536000,immutable':'no-cache';res.writeHead(response.status,headers);res.end(buf);
  }catch(e){res.writeHead(502);res.end(String(e))}
});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
for(const [name,opts] of [['desktop',{}],['mobile-360',{...devices['Pixel 7'],viewport:{width:360,height:780},defaultBrowserType:undefined}],['mobile-390',{...devices['Pixel 7'],viewport:{width:390,height:844},defaultBrowserType:undefined}]]){
 updated=false;records=[]; const ctx=await browser.newContext(opts); const p=await ctx.newPage();
 const measure=async(label,fn)=>{let before=records.length; let start=Date.now();await fn();await p.evaluate(()=>document.fonts.ready);let fontReadyMs=Date.now()-start;await p.waitForTimeout(500);let f=records.slice(before);console.log(JSON.stringify({device:name,stage:label,fontReadyMs,fontRequests:f.length,shards:f.filter(x=>x.path.startsWith('/assets/font-shards/')).length,bytes:f.reduce((s,x)=>s+x.bytes,0),fonts:f}));};
 await measure('home-cold',async()=>{await p.goto(base,{waitUntil:'networkidle'});await p.getByText('左-Y门',{exact:true}).first().waitFor()});
 await p.evaluate(()=>navigator.serviceWorker.ready);await p.waitForTimeout(1500);
 assert.equal(await p.evaluate(async()=>{let a=[];for(let n of await caches.keys()) if(n.includes('precache')) for(let r of await (await caches.open(n)).keys()) if(r.url.includes('font-shards/'))a.push(r.url);return a.length}),0,'分片不能全量预缓存');
 await measure('layout-cold',async()=>{await p.getByText('左-Y门',{exact:true}).first().click();await p.locator('#strategy-v2-view').waitFor()});
 await measure('home-warm',async()=>{await p.getByRole('button',{name:'返回手记目录'}).click();await p.getByText('左-Y门',{exact:true}).first().waitFor()});
 await measure('layout-warm',async()=>{await p.getByText('左-Y门',{exact:true}).first().click();await p.locator('#strategy-v2-view').waitFor()});
 await p.getByRole('button',{name:'返回手记目录'}).click();const beforeOffline=records.filter(x=>x.path.startsWith('/assets/font-shards/')).length;await p.getByRole('button',{name:'下载地图离线包',exact:true}).click();await p.waitForFunction(()=>document.body.innerText.includes('清除缓存'),null,{timeout:15000}).catch(()=>{});await p.getByText('清除缓存',{exact:true}).waitFor();assert.equal(records.filter(x=>x.path.startsWith('/assets/font-shards/')).length,beforeOffline,'离线包不能下载字体全集');
 await ctx.setOffline(true); await p.reload({waitUntil:'domcontentloaded'});await p.getByText('左-Y门',{exact:true}).first().waitFor({timeout:15000});await p.getByText('左-Y门',{exact:true}).first().click();await p.locator('#strategy-v2-view').waitFor();await ctx.setOffline(false);
 updated=true;await p.getByRole('button',{name:'返回手记目录'}).click();await p.reload({waitUntil:'networkidle'});await p.getByText('磷症岔龘房间',{exact:true}).first().waitFor();assert.ok((await p.locator('body').innerText()).includes('磷症岔龘地图'));await p.getByText('磷症岔龘房间',{exact:true}).first().click();await p.locator('#strategy-v2-view').waitFor();await p.getByText('鱻房间',{exact:true}).first().waitFor();await p.getByText('鱻路线',{exact:true}).first().waitFor();await p.evaluate(()=>document.fonts.ready);
 const s=await ctx.newCDPSession(p);await s.send('DOM.enable');await s.send('CSS.enable');const root=(await s.send('DOM.getDocument')).root.nodeId;const id=(await s.send('DOM.querySelector',{nodeId:root,selector:'.map-title'})).nodeId;const rendered=await s.send('CSS.getPlatformFontsForNode',{nodeId:id});
 const routeId=(await s.send('DOM.querySelector',{nodeId:root,selector:'.map-route-subtitle'})).nodeId;const routeFonts=await s.send('CSS.getPlatformFontsForNode',{nodeId:routeId});assert.equal(routeFonts.fonts.reduce((n,f)=>n+(f.isCustomFont&&f.familyName.includes('Noto Serif SC')?f.glyphCount:0),0),3,'路线名应使用自托管字体');
 assert.equal(rendered.fonts.reduce((n,f)=>n+(f.isCustomFont && f.familyName.includes('Noto Serif SC')?f.glyphCount:0),0),6,'动态布局标题应全部使用自托管字体');
 await p.evaluate(()=>document.fonts.ready);const dynamic=records.filter(x=>x.path.startsWith('/assets/font-shards/'));console.log(JSON.stringify({device:name,stage:'dynamic',shards:dynamic.length,bytes:dynamic.reduce((n,x)=>n+x.bytes,0)}));
 await ctx.setOffline(true);await p.reload({waitUntil:'domcontentloaded'});await p.locator('#strategy-v2-view').waitFor();await p.evaluate(()=>document.fonts.ready);const root2=(await s.send('DOM.getDocument',{depth:0})).root.nodeId;const id2=(await s.send('DOM.querySelector',{nodeId:root2,selector:'.map-title'})).nodeId;const offline=await s.send('CSS.getPlatformFontsForNode',{nodeId:id2});assert.equal(offline.fonts.reduce((n,f)=>n+(f.isCustomFont&&f.familyName.includes('Noto Serif SC')?f.glyphCount:0),0),6,'已访问字形离线可用');
 await ctx.close();
}
}finally{await browser.close();server.close()}
