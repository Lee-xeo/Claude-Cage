import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const { browser, page, state, errors } = await createWorkbench();
let releaseStart;
const startGate = new Promise(resolve => { releaseStart = resolve; });
let starts = 0;
const loading = page.getByRole("button", { name: "正在处理…", exact: true });
const assertLoading = async () => {
  await loading.waitFor({ timeout: 500 });
  assert.equal(await loading.isDisabled(), true);
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.getByRole("heading", { name: "正在准备 Cage 环境", exact: true }).waitFor({ timeout: 500 });
};
try {
  await page.route("**/api/start", async route => {
    starts++;
    await startGate;
    await route.fulfill({ json: { id: "delayed-start" } });
  });
  const startRequested = page.waitForRequest("**/api/start");
  await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).click();
  await startRequested;
  await assertLoading();
  const startResponse = page.waitForResponse("**/api/start");
  releaseStart();
  await startResponse;
  // An older idle status must not re-enable the button after acceptance.
  await page.waitForResponse("**/api/status");
  await assertLoading();
  assert.equal(starts, 1);
  state.status.job = { id: "delayed-start", kind: "start", running: true, message: "正在准备测试环境…" };
  await page.locator(".welcome-subtitle").getByText("正在准备测试环境…", { exact: true }).waitFor();
  await assertLoading();
  state.status.job = { ...state.status.job, running: false, error: "测试启动失败" };
  await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).waitFor();

  await page.route("**/api/start", route => route.fulfill({ status: 503, contentType: "text/plain; charset=utf-8", body: "测试请求失败" }));
  await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).click();
  await page.getByText("测试请求失败", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "启动 Cage 环境", exact: true }).isEnabled(), true);

  assert.equal(state.requests.some(request => request.path === "/host/git"), false);
  assert.deepEqual(errors, []);
  console.log("PASS: immediate feedback; direct start without Git checks; continuous loading across delayed requests and stale polling; job handoff; failure allows retry.");
} finally {
  releaseStart();
  await browser.close();
}

// Smoke-test the actual settings prefix and startup progress used by the Go backend.
{
  const locale = "ru";
  const clientContext = { mode: "local", client_platform: "darwin", server_platform: "darwin" };
  const { browser, page, state, errors } = await createWorkbench({
    viewport: { width: 820, height: 580 },
    waitForReady: false,
    clientContext,
    clientRequest: (route, path) => {
      if (path === "/client/language") return route.fulfill({ json: { language: locale, active: locale, system: "zh-CN" } });
      if (path === "/client/context") return route.fulfill({ json: clientContext });
      return route.fulfill({ json: {} });
    },
    beforeNavigate: async (_, fixture) => {
      fixture.status.vm_running = true;
      fixture.status.job = {
        id: "settings", kind: "settings", running: true,
        message: "设置已保存，正在启动本机环境与共享文件…",
      };
    },
  });
  const welcome = page.locator(".welcome");
  const checkCard = async () => {
    for (const size of [14, 24]) {
      const result = await welcome.evaluate((root, px) => {
        document.documentElement.style.fontSize = px + "px";
        const box = root.querySelector(".start-project-box");
        const button = box.querySelector(".start-project-row .primary");
        const label = box.querySelector(".environment-summary strong");
        const status = box.querySelector(".environment-status-line");
        const a = button.getBoundingClientRect(), b = status.getBoundingClientRect();
        return {
          overflow: [root, box, button, label, status].some(el => el.scrollWidth > el.clientWidth + 1),
          overlap: Math.min(a.right, b.right) > Math.max(a.left, b.left) && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top),
        };
      }, size);
      assert.deepEqual(result, { overflow: false, overlap: false }, `Russian home card at ${size}px`);
    }
  };
  try {
    const subtitle = welcome.locator(".welcome-status .welcome-subtitle");
    const text = await subtitle.innerText();
    assert.match(text, /^Настройки сохранены\. Запуск локальной среды/);
    assert.doesNotMatch(text, /\p{Script=Han}/u);
    await checkCard();
    state.status.job = { running: false };
    state.status.vm_running = false;
    await welcome.getByRole("button", { name: "Запустить среду Cage" }).waitFor();
    await checkCard();
    assert.deepEqual(errors, []);
    console.log("PASS: saved settings and Russian home card at default and maximum text sizes");
  } finally { await browser.close(); }
}
