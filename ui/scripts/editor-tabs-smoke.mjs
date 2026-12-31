import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const projects=["alpha", "beta", "a-long-project-title-with-uncommitted-work", "delta", "epsilon", "zeta", "eta"];
const {browser,page,state,errors} = await createWorkbench({
  beforeNavigate: async (_page, state) => {
    state.status.projects.push(...projects.map(name=>"/projects/"+name));
    state.status.ready = state.status.vm_running = true;
  },
});
try {
  page.setDefaultTimeout(6000);
  const header=page.locator(".browser-header-cell:visible");
  const strip=header.getByRole("tablist",{name:"文件编辑器"});
  const active=name=>strip.getByRole("tab",{name,exact:true,selected:true});
  const open=async name=>{
    await page.getByRole("button",{name:name+" 的操作",exact:true}).click();
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith("/browser/editor") && r.ok()),
      page.getByRole("menuitem",{name:"打开文件",exact:true}).click(),
    ]);
    await header.getByRole("button",{name:"恢复编辑器",exact:true}).waitFor();
  };
  await open("alpha");
  assert.equal(await strip.count(),0);
  await open("beta");
  assert.equal(state.tabs.filter(tab=>tab.kind==="editor").length,2);
  await active("beta").waitFor();
  const ids=state.tabs.map(tab=>tab.id);
  const first=state.tabs.find(tab=>tab.workspace==="/projects/alpha").id;
  const activate=action=>Promise.all([
    page.waitForResponse(r=>r.url().endsWith("/browser/activate") && r.ok()),action(),
  ]);
  const selected=async name=>{
    await active(name).waitFor();
    const id=state.tabs.find(tab=>tab.workspace==="/projects/"+name).id;
    assert.equal(state.active,id);
  };
  await activate(()=>strip.getByRole("tab",{name:"alpha",exact:true}).click());
  await selected("alpha");
  assert.equal(state.active,first);
  await activate(()=>active("alpha").press("ArrowRight"));
  await selected("beta");
  assert.ok(await active("beta").evaluate(el=>el===document.activeElement));
  await activate(()=>active("beta").press("Home"));
  await selected("alpha");
  await open("beta");
  await selected("beta");
  assert.deepEqual(state.tabs.map(tab=>tab.id),ids);
  const close=header.getByRole("button",{name:"关闭",exact:true});
  await close.click();
  const dialog=page.getByRole("dialog",{name:"关闭文件编辑器？"});
  await dialog.getByRole("button",{name:"取消"}).click();
  assert.equal(await strip.getByRole("tab").count(),2);
  await close.click();
  await dialog.getByRole("button",{name:"关闭编辑器"}).click();
  await strip.waitFor({state:"hidden"});
  assert.equal(state.tabs.find(tab=>tab.kind==="editor").id,first);
  for (const name of projects.slice(1)) {
    await open(name);
    await active(name).waitFor();
  }
  for(const width of [1280,650,375]){
    await page.setViewportSize({width,height:810});
    if (width===375) {
      await open("alpha");
      await header.getByRole("button",{name:"展开侧栏"}).waitFor();
      await activate(()=>strip.getByRole("tab",{name:"eta",exact:true}).click());
      await selected("eta");
    }
    await activate(()=>active("eta").press("Home"));
    await selected("alpha");
    await activate(()=>active("alpha").press("End"));
    await selected("eta");
    await page.waitForFunction(()=>{
      const current=document.querySelector(".browser-header-cell [role=tab][aria-selected=true]");
      const box=current.getBoundingClientRect(), list=current.parentElement.getBoundingClientRect();
      return box.left>=list.left-1 && box.right<=list.right+1;
    });
    assert.ok(await active("eta").evaluate(el=>{
      const {left,top,width,height}=el.getBoundingClientRect();
      return width>=32 && el.contains(document.elementFromPoint(left+width/2,top+height/2));
    }),"the active tab must be clickable, even beside the sidebar");
    assert.ok(await header.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.ok(await close.evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1));
    if (process.env.EDITOR_EVIDENCE) await page.screenshot({path:process.env.EDITOR_EVIDENCE+"-"+width+".png",animations:"disabled"});
  }
  // The editor has neither a terminal breadcrumb nor, at this width, a sidebar.
  const modifier=await page.evaluate(()=>/Mac/i.test(navigator.platform)?"Meta":"Control");
  const menu=page.getByRole("menu",{name:"新建终端",exact:true});
  await page.keyboard.press(modifier+"+Shift+Enter");
  await menu.waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({state:"hidden"});
  assert.ok(await active("eta").evaluate(el=>el===document.activeElement));
  assert.equal(state.terminals.length,0);
  await activate(()=>page.keyboard.press(modifier+"+1"));
  await selected("alpha");
  await page.evaluate(()=>window.cageNativeAction("newTerminal"));
  await menu.getByRole("menuitem",{name:"普通终端"}).click();
  await page.locator(".terminal-chrome:visible").waitFor();
  assert.deepEqual(state.terminals.map(tab=>tab.workspace),["/projects/alpha"]);
  assert.deepEqual(errors,[]);
  console.log("PASS editor tabs: distinct editors, activation, reuse, cancel and close, overflow at three widths, new terminal in the active project");
} finally {
  await browser.close();
}

// A grouped project can have multiple editors with the same project title.
const members = ["/projects/client/src", "/projects/server/src", "/projects/新项目"];
const grouped = await createWorkbench({
  beforeNavigate: async (_page,state) => {
    Object.assign(state.status, {
      ready:true, vm_running:true, workspace:members[0], projects:members,
      project_groups:[{ name:"设置", workspace:members[0], folders:members }],
    });
    state.settings.workspace = members[0];
  },
});
try {
  const {page,state,errors} = grouped;
  const header = page.locator(".editor-header:visible");
  for (const [index,path] of members.entries()) {
    await page.locator(".sidebar-project-folders > button").nth(index).click();
    await header.getByRole("button",{name:"恢复编辑器",exact:true}).waitFor();
    assert.equal(state.tabs.find(tab => tab.id === state.active)?.workspace, path);
  }
  const tabs = header.getByRole("tab");
  await tabs.nth(2).waitFor();
  const names = ["client/src · 设置", "server/src · 设置", "新项目 · 设置"];
  assert.deepEqual(await tabs.allTextContents(),names);
  for (const [index,name] of names.entries()) {
    await header.getByRole("tab",{name,exact:true}).click();
    await header.getByRole("tab",{name,exact:true,selected:true}).waitFor();
    assert.equal(state.tabs.find(tab => tab.id === state.active)?.workspace,members[index]);
  }
  assert.deepEqual(errors,[]);
  console.log("PASS editors in one project retain distinct, literal member labels");
} finally {
  await grouped.browser.close();
}
