// Run after node mobile/build-ui.mjs. An older shell uses the in-page Settings route.
import assert from "node:assert/strict";
import { phoneURL, serveMobileBuild } from "./mobile-built-fixture.mjs";

const playwright = await import(process.env.CAGE_PLAYWRIGHT_MODULE || "playwright");
const engine = process.env.CAGE_TEST_BROWSER || "chromium";
const browser = await playwright[engine].launch();
try {
  const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,userAgent:"CageMobile/1"});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const project = "/fixture/project";
  const session = {id:"1d3c18a9-91df-432b-a8e7-0d5fde3d6dfe",title:"Fixture conversation",
    workspace:project,generation:"fixture",revision:1,turns:[],can_send:true,terminal_available:true};
  let granted = true, available = true, offline = false;
  await serveMobileBuild(page);
  await page.route("**/api/mobile/**", route => {
    const url = new URL(route.request().url()), path = url.pathname;
    const reply = json => route.fulfill({json});
    if (path.endsWith("/projects")) return reply({ready:true,projects:granted ? [{name:"Fixture",path:project}] : []});
    if (path.endsWith("/sessions")) {
      if (offline) return route.fulfill({status:502});
      return reply({sessions:available && !url.searchParams.get("archived") ? [session] : []});
    }
    if (!granted || !available) {
      errors.push("Requested an unavailable conversation");
      return route.fulfill({status:granted ? 410 : 403});
    }
    if (path.endsWith("/account")) return reply({session,supported:false,candidates:[]});
    if (path.endsWith("/"+session.id)) return reply(session);
    errors.push(path);
    return route.fulfill({status:404});
  });
  await page.goto(phoneURL);
  const drawer = page.getByRole("dialog",{name:"工作区侧栏"});
  const menu = page.getByRole("button",{name:"展开侧栏",exact:true});
  const composer = page.getByRole("textbox",{name:"消息",exact:true});
  const row = drawer.getByRole("button",{name:session.title,exact:true});
  const settings = drawer.getByRole("button",{name:"设置",exact:true});
  const openSettings = async () => {
    if (!await drawer.isVisible()) await menu.click();
    await settings.click();
    await drawer.waitFor({state:"hidden"});
  };
  const leaveSettings = async () => {
    await page.getByRole("button",{name:"返回会话",exact:true}).click();
    await page.waitForFunction(() => history.state?.cageCLI?.tool === "code");
    return page.evaluate(() => history.state.cageCLI.session);
  };
  // Without a selection, returning from Settings still opens the project drawer.
  await drawer.waitFor();
  await openSettings();
  assert.equal(await leaveSettings(),"");
  await drawer.waitFor();
  await row.tap();
  await drawer.waitFor({state:"hidden"});
  await composer.fill("unsent fixture draft");
  await openSettings();
  assert.equal(await leaveSettings(),session.id,"Return to conversation discarded the selected session");
  await composer.waitFor();
  assert.equal(await composer.inputValue(),"unsent fixture draft");
  assert.equal(await drawer.isVisible(),false);

  // A failed notification must not survive the round-trip through Settings and archives.
  offline = true;
  await page.evaluate(detail => window.dispatchEvent(new CustomEvent("cage-open-session",{detail})),
    "f1b9acae-e7af-4072-9031-db7932664230");
  const retry = drawer.getByRole("button",{name:"打开提醒中的会话"});
  await retry.waitFor();
  offline = false;
  await openSettings();
  await page.getByRole("button",{name:"已归档会话",exact:true}).click();
  await page.getByRole("button",{name:"返回设置",exact:true}).click();
  assert.equal(await leaveSettings(),session.id);
  await composer.waitFor();
  assert.equal(await composer.inputValue(),"unsent fixture draft");
  await menu.click();
  await drawer.waitFor();
  assert.equal(await retry.count(),0);

  // A stale catalog must not expose a draft or turn an ordinary read failure into a notification.
  for (const change of ["revoke", "archive", "back", "offline"]) {
    await openSettings();
    granted = change !== "revoke" && change !== "back";
    available = change !== "archive";
    offline = change === "offline";
    if (change === "back") await page.goBack();
    else assert.equal(await leaveSettings(),"");
    await drawer.waitFor();
    assert.equal(await composer.count(),0);
    assert.equal(await retry.count(),0);
    granted = available = true;
    offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await row.tap();
    await drawer.waitFor({state:"hidden"});
    assert.equal(await composer.inputValue(),"unsent fixture draft");
  }
  assert.deepEqual(errors,[]);
  console.log("Settings and archives restore only a granted conversation and its draft.");

  // Chromium exposes native touch cancellation through CDP.
  if (engine === "chromium") {
    await menu.click();
    await drawer.waitFor();
    await cancelledSwipe(page, row);
    await drawer.waitFor({state:"hidden"});
    assert.equal(await composer.inputValue(),"unsent fixture draft");
    await menu.click();
    await drawer.waitFor();
    await row.tap();
    await drawer.waitFor({state:"hidden"});
    assert.deepEqual(errors,[]);
    console.log("Keyboard activation after touch cancellation and ordinary touch selection passed.");
  }
} finally {
  await browser.close();
}

async function cancelledSwipe(page, row) {
  await row.click({trial:true});
  const box = await row.boundingBox();
  const x = Math.round(box.x + box.width * .75), y = Math.round(box.y + box.height / 2);
  const client = await page.context().newCDPSession(page);
  const touch = (type, point) => client.send("Input.dispatchTouchEvent", {
    type,touchPoints:point ? [{x:point.x,y:point.y,id:0}] : [],
  });
  await touch("touchStart",{x,y});
  await touch("touchMove",{x:x-55,y});
  await page.waitForFunction(() => document.querySelector(".session-slide")?.style.transition === "none");
  await touch("touchCancel");
  await page.waitForFunction(() => document.querySelector(".session-slide")?.style.transition !== "none");
  // The cancelled touch has no click. The next keyboard activation should select the row.
  await row.press("Enter");
}
