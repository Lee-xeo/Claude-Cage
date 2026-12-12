import assert from "node:assert/strict";
import { createWorkbench } from "./workbench-fixture.mjs";

const profile = {
  number: 12, id: "account-12", label: "Personal alias", name: "private-command",
  email: "private@example.invalid", organization: "Example Office", enabled: true, status: "ready",
};
const detected = { email: "detected@example.invalid", identity: "fixture", organization: "Private Org" };
const mutations = [];
const { browser, page, errors } = await createWorkbench({
  beforeNavigate: async page => {
    await page.route("**/api/claude-accounts*", route => {
      if (route.request().method() !== "GET") mutations.push(route.request().postDataJSON());
      return route.fulfill({ json: { accounts: [profile], detected, scheduling: { mode: "balanced" } } });
    });
  },
});
try {
  page.setDefaultTimeout(8000);
  const showAccounts = page.getByRole("button", { name: "Claude 账号管理", exact: true });
  const toggle = page.getByRole("button", { name: "隐藏 Claude 账号名和邮箱", exact: true });
  const panel = page.locator(".claude-profiles");
  const verifyHidden = async () => {
    const markup = await panel.innerHTML();
    for (const value of [profile.label, profile.name, profile.email, profile.organization, detected.email, detected.organization]) {
      assert.ok(!markup.includes(value), "private value exposed in account card or tooltip");
    }
  };
  await showAccounts.click();
  const card = page.getByRole("article", { name: "#12 Personal alias", exact: true });
  await card.getByRole("button", { name: "设置", exact: true }).click();
  assert.ok((await panel.innerHTML()).includes(profile.email));
  await toggle.click();
  await page.getByRole("article", { name: "#12", exact: true }).waitFor();
  await verifyHidden();
  await page.reload();
  await showAccounts.click();
  await page.getByRole("article", { name: "#12", exact: true }).waitFor();
  await verifyHidden();
  await toggle.click();
  await card.waitFor();
  assert.ok((await panel.innerHTML()).includes(profile.email));
  assert.deepEqual(mutations, []);
  assert.deepEqual(errors, []);
  console.log("Account masking, tooltips, details, reload and restoration passed without account writes.");
} finally {
  await browser.close();
}
