import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { sharedTranslation, syncUpdateTranslations } from "../scripts/sync-update-translations.mjs";

test("the CLI and native update alerts follow shared workbench translations", () => {
  assert.deepEqual(syncUpdateTranslations(), [], "run node ui/scripts/sync-update-translations.mjs --write");
});

test("shared Go formats preserve argument order, literal percent signs and wrapped errors", () => {
  const key = "%s当前原因：%s";
  const source = "{0}当前原因：{1}";
  assert.equal(sharedTranslation(key, { [source]: "{0} {1}" }), "%s %s");
  assert.equal(sharedTranslation(key, { [source]: "{1} 100% {0}" }), "%[2]s 100%% %[1]s");
  assert.throws(() => sharedTranslation(key, { [source]: "{0} {0}" }));
  assert.equal(sharedTranslation("%w", { "%w": "ignored" }), undefined);
});

test("new CLI catalogs inherit shared translations and keep CLI-only notices", t => {
  const folder = mkdtempSync(join(tmpdir(), "cage-translation-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const base = pathToFileURL(folder + "/");
  const save = (path, data) => writeFileSync(new URL(path, base), JSON.stringify(data));
  const read = path => JSON.parse(readFileSync(new URL(path, base), "utf8"));
  for (const dir of ["internal/uilocale", "ui/src/locales", "cmd/cage/update_messages"]) {
    mkdirSync(new URL(dir, base), { recursive: true });
  }
  save("internal/uilocale/languages.json", [{ id: "zh-CN" }, { id: "fr" }, { id: "ru" }]);
  save("internal/uilocale/native.json", { fr: {}, ru: { "更新": "old", "菜单": "Меню" } });
  save("ui/src/locales/fr.json", { "更新": "Mise à jour" });
  save("ui/src/locales/ru.json", { "更新": "Обновление", "其他": "Другое" });
  save("cmd/cage/update_messages/fr.json", { "更新": "Mise à jour", "确认": "Confirmer" });
  assert.equal(syncUpdateTranslations(true, base).length, 1);
  const target = "cmd/cage/update_messages/ru.json";
  assert.deepEqual(read(target), { "更新": "Обновление", "确认": "" });
  assert.deepEqual(read("internal/uilocale/native.json").ru, { "更新": "Обновление", "菜单": "Меню" });
  save(target, { "更新": "old", "确认": "Подтвердить" });
  assert.equal(syncUpdateTranslations(false, base).length, 1);
  assert.equal(read(target)["更新"], "old");
  assert.deepEqual(syncUpdateTranslations(true, base), []);
  assert.equal(read(target)["确认"], "Подтвердить");
  assert.deepEqual(syncUpdateTranslations(false, base), []);
});
