import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const workspace = "/projects/demo";
const project = "Учебная система";
const folders = [workspace, workspace + "/components-long-name-without-spaces"];
for (const [language, uiFontSize] of [["ru", 14], ["ru", 20], ["ar", 20], ["so", 24], ["fr", 24]]) {
  const { page, browser, errors } = await createWorkbench({
    viewport: { width: 1280, height: 900 },
    async beforeNavigate(page, state) {
      state.appearance.uiFontSize = uiFontSize;
      state.settings.workspace = workspace;
      Object.assign(state.status, {
        ready: true, vm_running: true, environment_directory: workspace, account_desktops_supported: true,
        projects: [workspace], project_groups: [{ workspace, name: project, folders }],
      });
      state.terminals = [{ id: "ended", workspace, title: "Terminal title", generation: 1, closed: true }];
      await page.addInitScript(path => {
        localStorage.setItem("cage-sidebar-project-pins", JSON.stringify({ [path]: [path] }));
      }, workspace);
      await page.route("**/api/client/language", route => route.fulfill({ json: { language, active: language, system: language } }));
      await page.route("**/api/desktop-instances**", route => route.fulfill({ json: {
        supported: true, accounts: [], instances: [{ id: "default", number: 0, label: "默认 Desktop", running: true }],
      } }));
    },
  });
  try {
    const sidebar = page.locator(".workspace-sidebar");
    const separator = page.locator('.workbench-shell > [role="separator"]');
    await sidebar.locator(".project-pin").waitFor();
    await sidebar.locator(".instance-group-label", { hasText: "Claude Desktop" }).waitFor();
    await sidebar.locator(".terminal-state-label").waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const key of ["Home", "End"]) {
      await separator.press(key);
      const problems = await sidebar.evaluate(el => {
        const one = selector => el.querySelector(selector);
        const box = selector => one(selector).getBoundingClientRect();
        const rtl = getComputedStyle(el).direction === "rtl";
        const start = selector => rtl ? box(selector).right : box(selector).left;
        const center = selector => box(selector).left + box(selector).width / 2;
        const failures = [];
        for (const node of el.querySelectorAll(".sidebar-navigation, .instance-group-label, .sidebar-scroll, .sidebar-project-folders, .sidebar-tab > button, .project-disclosure > span")) {
          if (node.scrollWidth > node.clientWidth + 1 || (node.matches("span") && node.scrollHeight > node.clientHeight + 1)) {
            failures.push("clipped " + (node.className || node.textContent));
          }
        }
        if (Math.abs(start(".sidebar-tabs") + (rtl ? -0.5 : 0.5) - center(".project-disclosure > svg")) > 1) failures.push("tree guide");
        if (Math.abs(start(".sidebar-tab > button > span") - start(".sidebar-project-folders span")) > 1) failures.push("folder indent");
        if (Math.abs(center(".sidebar-section-actions button:last-child") - center(".project-more-button")) > 1) failures.push("actions");
        if (box(".sidebar-tab > button > span").width < 24) failures.push("state displaced title");
        return failures;
      });
      assert.deepEqual(problems, [], `${language} ${uiFontSize}px ${key}`);
    }
    assert.deepEqual(errors, []);
    console.log("PASS: localized sidebar project layout", language, uiFontSize);
  } finally { await browser.close(); }
}
