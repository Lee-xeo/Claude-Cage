// Keep the CLI usable without a web build. Shared update messages are edited
// in ui/src/locales. The other notices live in cmd/cage/update_messages.
// Run with --write to prefill a new CLI locale and list the remaining work.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const read = file => JSON.parse(readFileSync(file, "utf8"));
const root = new URL("../../", import.meta.url);

export function sharedTranslation(key, ui) {
  // A wrapped Go error is specific to the CLI. Keep its %w verb intact.
  if (key.includes("%w")) return undefined;
  let count = 0;
  const source = key.replaceAll("%s", () => "{" + count++ + "}");
  if (!Object.hasOwn(ui, source)) return undefined;
  const value = ui[source];
  if (!count) return value;
  const order = Array.from(value.matchAll(/\{(\d+)\}/g), m => Number(m[1]));
  if (order.length !== count || order.toSorted((a, b) => a - b).some((n, i) => n !== i)) {
    throw new Error("Missing or repeated placeholder in " + source);
  }
  const sequential = order.every((n, i) => n === i);
  return value.replaceAll("%", "%%").replace(/\{(\d+)\}/g,
    (_, n) => sequential ? "%s" : "%[" + (Number(n) + 1) + "]s");
}

export function syncUpdateTranslations(write = false, base = root) {
  const locales = read(new URL("internal/uilocale/languages.json", base)).filter(({ id }) => id !== "zh-CN");
  const shellFile = new URL("internal/uilocale/native.json", base);
  const native = read(shellFile);
  const file = id => new URL("cmd/cage/update_messages/" + id + ".json", base);
  // An existing CLI catalog defines the scope. Never pull the full desktop
  // vocabulary into the binary or drop language-specific entries on a sync.
  const reference = locales.find(({ id }) => existsSync(file(id)));
  if (!reference) throw new Error("No CLI update catalog found");
  const keys = Object.keys(read(file(reference.id)));
  const issues = [];
  let shellChanged = false;
  for (const { id } of locales) {
    const ui = read(new URL("ui/src/locales/" + id + ".json", base));
    const cli = existsSync(file(id)) ? read(file(id)) : {};
    const extra = Object.keys(cli).filter(key => !keys.includes(key));
    if (extra.length) issues.push(id + " extra CLI messages: " + extra.join(", "));
    let changed = false;
    for (const key of keys) {
      const shared = sharedTranslation(key, ui);
      const value = shared ?? cli[key] ?? "";
      if (cli[key] !== value) {
        changed = true;
        if (write) cli[key] = value;
        else issues.push(id + " CLI: " + key);
      }
      if (!value.trim()) issues.push(id + " needs a translation: " + key);
      if (shared && Object.hasOwn(native[id] ?? {}, key) && native[id][key] !== shared) {
        if (write) {
          native[id][key] = shared;
          shellChanged = true;
        } else issues.push(id + " native: " + key);
      }
    }
    if (write && changed) writeFileSync(file(id), JSON.stringify(cli, null, 2) + "\n");
  }
  if (shellChanged) writeFileSync(shellFile, JSON.stringify(native, null, 2) + "\n");
  return issues;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const issues = syncUpdateTranslations(process.argv.includes("--write"));
  if (issues.length) {
    console.error(issues.join("\n"));
    process.exitCode = 1;
  }
}
