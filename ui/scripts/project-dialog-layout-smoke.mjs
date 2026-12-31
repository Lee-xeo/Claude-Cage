import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";
import { formatMessage } from "../src/message-catalog.mjs";

for (const language of ["ru", "fr", "ar"]) {
  const catalog = JSON.parse(readFileSync(new URL("../src/locales/" + language + ".json", import.meta.url)));
  const t = (key, ...args) => formatMessage(catalog[key], ...args);
  const context = { mode:"local", connection_id:"local", client_platform:"darwin", server_platform:"darwin", connection:{state:"disconnected"} };
  const path = "/projects/demo";
  const { browser, page, errors, state } = await createWorkbench({
    viewport: { width:820, height:580 }, waitForReady:false, clientContext:context,
    clientRequest: async (route, path) => {
      if (path === "/client/language") return route.fulfill({ json:{ active:language, language } });
      if (path === "/client/context") return route.fulfill({ json:context });
      return route.fulfill({ json:{} });
    },
    beforeNavigate: async (_page,state) => {
      state.settings.workspace = path;
      Object.assign(state.status, { ready:true, vm_running:true, workspace:path, projects:[path] });
    },
  });
  try {
    page.setDefaultTimeout(6000);
    const button = (parent, name) => parent.getByRole("button", { name, exact:true });
    const dialog = page.getByRole("dialog");
    const verify = async (container, cancel) => {
      const undo = button(container, t(cancel));
      const confirm = button(container, t("确认移除项目"));
      await page.evaluate(async () => {
        document.documentElement.style.fontSize = "24px";
        await document.fonts.ready;
        await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations < Infinity).map(a => a.finished.catch(() => {})));
      });
      const visible = async target => {
        await target.focus();
        await target.evaluate(el => el.scrollIntoView({block:"center"}));
        assert.ok(await target.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const clip = el.closest(".modal").getBoundingClientRect();
          return rect.left >= clip.left && rect.right <= clip.right && rect.top >= clip.top && rect.bottom <= clip.bottom &&
            el.contains(document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2));
        }), language + " must keep the entire action in the dialog");
      };
      await visible(undo);
      await page.keyboard.press("Tab");
      assert.ok(await confirm.evaluate(el => el === document.activeElement));
      await visible(confirm);
      await page.keyboard.press("Shift+Tab");
      assert.ok(await undo.evaluate(el => el === document.activeElement));
      await page.keyboard.press("Enter");
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    };
    await button(page, t("添加项目")).click();
    await button(dialog, t("移除 {0}", "demo")).click();
    const inline = dialog.locator(".project-remove-confirm");
    await verify(inline, "取消移除");
    await inline.waitFor({state:"hidden"});
    await button(dialog, t("取消")).click();
    await button(page, t("{0} 的操作", "demo")).click();
    await page.getByRole("menuitem", { name:t("移除项目"), exact:true }).click();
    await dialog.waitFor();
    await verify(dialog.locator(".modal-footer"), "取消");
    await dialog.waitFor({state:"hidden"});
    assert.deepEqual(state.status.projects, [path]);
    assert.ok(!state.requests.some(r => r.path === "/projects/remove"));
    assert.deepEqual(errors, []);
    console.log("PASS project removal layout and keyboard cancellation", language);
  } finally {
    await browser.close();
  }
}
