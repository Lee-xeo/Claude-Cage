// Run after node mobile/build-ui.mjs. The bundled phone UI selects its locale
// at / and needs no running workbench or development server for these tests.
import { fileURLToPath } from "node:url";

export const phoneURL = "https://phone.invalid/";
const resources = new URL("../../mobile/.build/resources/mobile-ui/", import.meta.url);

export async function serveMobileBuild(page) {
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/" && !/^\/assets\/[\w.-]+$/.test(path)) return route.abort();
    return route.fulfill({path:fileURLToPath(new URL(path.slice(1) || "mobile.html", resources))});
  });
}
