// Run after node mobile/build-ui.mjs. Serve the bundled client and a paired
// host entirely inside Playwright, including delayed acknowledgements.
import assert from "node:assert/strict";
import { phoneURL, serveMobileBuild } from "./mobile-built-fixture.mjs";
import { crc32, deflateSync } from "node:zlib";

const playwright = await import(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const engine = process.env.CAGE_TEST_MOBILE_BROWSER || "chromium";

function png(width, height) {
  function chunk(name, data = Buffer.alloc(0)) {
    const bytes = Buffer.concat([Buffer.from(name), data]);
    const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(bytes));
    return Buffer.concat([size, bytes, checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  // Grayscale pixels with a filter byte per row, small on the wire even for panoramas.
  const data = deflateSync(Buffer.alloc((width + 1) * height));
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", data), chunk("IEND")]);
}

const browser = await playwright[engine].launch();
try {
  const page = await browser.newPage({viewport:{width:390,height:844}, hasTouch:true, isMobile:true, userAgent:"CageMobile/1"});
  page.setDefaultTimeout(8000);
  const errors = [], texts = [], navigations = [], delivered = [];
  page.on("pageerror", error => errors.push(error.message));
  const image = await page.evaluate(() => document.createElement("canvas").toDataURL("image/jpeg").split(",")[1]);
  const session = {id:"70d7194d-33c0-428d-867e-f9e4cb9f902e", workspace:"/work/extra", title:"附加目录会话",
    revision:1, generation:"qa", turns:[], updated_at:new Date().toISOString()};
  await page.addInitScript(({id,workspace}) => {
    window.__cageDevices = {current:"a", devices:[{id:"a",name:"Test host"}]};
    window.CageDevices = {postMessage(){}};
    history.replaceState({cageCLI:{tool:"code", project:workspace, session:id, displayID:""}}, "");
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function() {
      if (this.name !== "old.png") return read.call(this);
      return new Promise(resolve => {
        window.releaseOldPhoto = async () => resolve(await read.call(this));
      });
    };
  }, session);
  let frame, upload, hold;
  const delayNext = type => {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    hold = {type, promise};
    const started = page.waitForRequest(req => {
      if (!req.url().includes("/api/mobile/")) return false;
      const body = req.postDataJSON();
      return (body?.op || body?.type) === type;
    });
    return {started, release};
  };
  await serveMobileBuild(page);
  await page.route("**/api/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const body = req.postDataJSON();
    const reply = json => route.fulfill({json});
    if (path.endsWith("/projects")) return reply({ready:true, projects:[
      {path:"/work/first",name:"First"}, {path:"/work/group",name:"Grouped",folders:["/work/group",session.workspace]},
    ]});
    if (path.endsWith("/sessions")) return reply({sessions:[session]});
    if (path.endsWith("/account")) return reply({session,supported:false,candidates:[]});
    if (path.endsWith("/" + session.id)) return reply(session);
    if (path.endsWith("/favorites")) return reply({items:[{id:"saved",title:"Saved",url:"https://saved.example.com/"}]});
    if (path.endsWith("/history")) return reply({items:[]});
    if (path.endsWith("/open")) {
      frame = {...body, document:"doc", focus:"compose", window:"desktop", image, photo_upload_supported:true,
        url:"https://original.example.com/", action_frame:true};
      return reply({id:frame.id, action_frame:true});
    }
    if (path.endsWith("/frame")) return reply(frame);
    if (path.endsWith("/close")) return reply({id:body.id});
    if (hold && (body?.op || body?.type) === hold.type) {
      const pending = hold;
      hold = null;
      await pending.promise;
    }
    if (path.endsWith("/action")) {
      if (body.type === "resize") Object.assign(frame, {width:body.width,height:body.height});
      if (body.type === "text") texts.push(body.text);
      if (body.type === "navigate") { navigations.push(body.url); frame.url = body.url; }
      return reply(frame);
    }
    if (path.endsWith("/upload")) {
      if (body.op === "start") { upload = []; return reply({upload_id:"test",chunk_size:4096}); }
      if (body.op === "chunk") {
        upload.push(Buffer.from(body.data, "base64"));
        return reply({received:body.offset + upload.at(-1).length});
      }
      if (body.op === "finish") delivered.push(Buffer.concat(upload));
      return reply({ok:true});
    }
    return route.fulfill({status:404});
  });

  await page.goto(phoneURL);
  await page.getByRole("textbox", {name:"消息"}).waitFor();
  const button = name => page.getByRole("button", {name, exact:true});
  const drawer = page.getByRole("dialog", {name:"工作区侧栏"});
  await button("展开侧栏").click();
  const group = button("项目 Grouped");
  assert.equal(await group.getAttribute("aria-expanded"), "true");
  assert.equal(await button(session.title).getAttribute("aria-current"), "page");
  await group.click();
  assert.equal(await group.getAttribute("aria-expanded"), "false");
  await group.click();
  await button(session.title).waitFor();

  await drawer.getByRole("button", {name:"浏览器",exact:true}).click();
  await drawer.waitFor({state:"hidden"});
  await page.getByRole("img", {name:"远程浏览器画面"}).waitFor();
  const address = page.getByRole("textbox", {name:"远程网页地址"});
  const next = "https://next.example.com/";
  await address.focus();
  await address.fill("saved");
  const navigation = delayNext("navigate");
  await page.locator(".remote-suggestion").filter({hasText:"Saved"}).click();
  await navigation.started;
  await address.fill(next);
  navigation.release();
  const ready = () => page.locator('button[aria-label="前往网址"]:enabled').waitFor();
  await ready();
  assert.equal(await address.inputValue(), next);
  assert.ok(await address.evaluate(el => document.activeElement === el));
  await button("前往网址").click();
  await ready();
  assert.deepEqual(navigations, ["https://saved.example.com/", next]);

  await button("展开侧栏").click();
  await drawer.getByRole("button", {name:"Claude Desktop",exact:true}).click();
  await drawer.waitFor({state:"hidden"});
  await button("输入文字").click();
  const field = page.getByLabel("待插入文字");
  const write = delayNext("text");
  await field.fill("已提交的文本");
  await button("插入文字").click();
  await write.started;
  await field.fill("等待时新输入的文本");
  write.release();
  await page.waitForFunction(() => !document.querySelector('[aria-label="插入文字"]').disabled || !document.querySelector('[aria-label="待插入文字"]').value);
  assert.equal(await field.inputValue(), "等待时新输入的文本");
  await button("插入文字").click();
  await page.waitForFunction(() => document.querySelector('[aria-label="待插入文字"]').value === "");
  assert.deepEqual(texts, ["已提交的文本", "等待时新输入的文本"]);
  await button("收起输入框").click();

  const input = page.locator('input[type="file"]');
  const pick = (name, buffer) => input.setInputFiles({name,mimeType:"image/png",buffer});
  const small = png(20, 10);
  await pick("old.png", small);
  await page.waitForFunction(() => typeof window.releaseOldPhoto === "function");
  const bar = page.locator(".remote-upload-bar");
  await button("取消").click();
  const chunk = delayNext("chunk");
  await pick("new.png", small);
  await chunk.started;
  await page.evaluate(async () => {
    await window.releaseOldPhoto();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.ok(await bar.getByRole("button", {name:"取消"}).isVisible());
  chunk.release();
  await bar.waitFor({state:"detached"});
  assert.deepEqual(delivered, [small]);
  const large = png(6400, 6400);
  assert.ok(large.length < 8 * 1024 * 1024);
  const finish = page.waitForResponse(res => res.url().endsWith("/upload") && res.request().postDataJSON().op === "finish");
  await pick("large.png", large);
  await finish;
  await bar.waitFor({state:"detached"});
  const dimensions = await page.evaluate(async data => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    return [img.naturalWidth,img.naturalHeight];
  }, delivered[1].toString("base64"));
  assert.deepEqual(dimensions, [2048,2048]);
  assert.deepEqual(errors, []);
  console.log(engine + ": grouped session, address and text drafts, upload cancellation and PNG dimensions passed");
} finally {
  await browser.close();
}
