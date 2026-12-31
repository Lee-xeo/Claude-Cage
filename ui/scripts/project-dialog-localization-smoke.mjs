// Open and cancel only. Every response, including the list of hosts, is simulated.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWorkbench } from "./workbench-fixture.mjs";
import { formatMessage } from "../src/message-catalog.mjs";

const catalog = JSON.parse(readFileSync(new URL("../src/locales/ru.json", import.meta.url)));
const button = (parent, name) => parent.getByRole("button", { name, exact: true });
const project = "Demo $& {0}";
const path = "/projects/demo";
const host = { id:"example", name:"Server $& {0}", host:"example.invalid", port:22, user:"demo", platform:"linux", auth:{kind:"agent"} };
const shares = [true, false].map((readonly, i) => ({
  id: "share-" + i, path: "/demo/" + i, readonly, guest_path: "/run/cage-client-projects/" + String(i).repeat(32),
}));
const connection = {
  state: "connected", connection_id: "fixture", instance_id: "a".repeat(64),
  manifest: { capabilities: { client_project_share: true } },
};

async function check(clientContext, run) {
  const { browser, page, errors, state } = await createWorkbench({
    waitForReady:false, clientContext,
    clientRequest: async (route, path) => {
      if (path === "/client/language") return route.fulfill({ json:{ active:"ru", language:"ru" } });
      if (path === "/client/context") return route.fulfill({ json:clientContext });
      if (path === "/client/hosts") return route.fulfill({ json:{ hosts:[host] } });
      if (path === "/client/project-shares") return route.fulfill({ json:{ shares } });
      return route.fulfill({ json:{} });
    },
    beforeNavigate: async (_page,state) => {
      state.settings.workspace = path;
      Object.assign(state.status, { ready:true, vm_running:true, workspace:path, projects:[path],
        project_groups:[{ name:project, workspace:path, folders:[path] }] });
    },
  });
  try {
    page.setDefaultTimeout(6000);
    await run(page, page.getByRole("dialog"));
    assert.deepEqual(errors, []);
    assert.deepEqual(state.requests.filter(r => r.method !== "GET" && /^\/(?:projects|client\/(?:hosts|project-shares))/.test(r.path)), []);
  } finally {
    await browser.close();
  }
}

await check({
  mode:"remote", client_only:true, name:host.name, host_id:host.id, connection,
  connection_id:connection.connection_id, instance_id:connection.instance_id, client_platform:"darwin", server_platform:"linux",
}, async (page, dialog) => {
  await button(page, catalog["添加项目"]).click();
  await button(dialog, formatMessage(catalog["移除 {0}"], project)).click();
  const question = await dialog.locator(".project-remove-confirm p").first().textContent();
  assert.ok(question.includes("«" + project + "»"));
  assert.doesNotMatch(question, /подключени/iu, "removing a project is different from removing a saved connection");
  assert.match(question, /файлы/iu);
  assert.match(question, /истори/iu);
  await button(dialog, catalog["取消移除"]).click();
  for (const [index, share] of shares.entries()) {
    await dialog.getByRole("radio").nth(index + 1).check();
    const mode = catalog[share.readonly ? "只读" : "读写"];
    await dialog.getByRole("button", { name: new RegExp("\\(" + mode + "\\)$") }).waitFor();
  }
  await button(dialog, catalog["共享本机项目…"]).click();
  assert.ok((await dialog.locator(".project-permissions legend").textContent()).includes(host.name));
  assert.equal(await dialog.getByRole("checkbox").isChecked(), false);
  await button(dialog, catalog["取消"]).click();
});

await check({ mode:"none", client_only:true, connection_id:"", client_platform:"darwin", connection:{state:"disconnected"} }, async (page, dialog) => {
  await button(page, catalog["移除连接"]).click();
  const question = await dialog.locator(".ssh-dialog-body p").first().textContent();
  assert.ok(question.includes("«" + host.name + "»"));
  assert.match(question, /подключени/iu);
  assert.doesNotMatch(question, /папк/iu);
  await button(dialog, catalog["取消"]).click();
});
console.log("PASS localized removal prompts, share modes and cancellation");
