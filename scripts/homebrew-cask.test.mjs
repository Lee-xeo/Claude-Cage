import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  parseMacOSChecksums,
  parseStableVersion,
  renderHomebrewCask,
  validateHomebrewCask,
} from "./homebrew-cask.mjs";

const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const caskPath = join(repoRoot, "Casks", "claude-cage.rb");
const scriptPath = join(repoRoot, "scripts", "homebrew-cask.mjs");
const armSha = "e6ff315fc47f0001fbc2b2a61ac96e833f4cd2573d002fec4c4127801a9a8507";
const intelSha = "5ab2b58efc28a18ea68de9b418b1055e4aeddbca531b0199231d4fd42a765876";

test("parseStableVersion accepts stable versions and rejects prereleases", () => {
  assert.equal(parseStableVersion("0.2.9"), "0.2.9");
  assert.equal(parseStableVersion("v0.2.9"), "0.2.9");
  assert.throws(() => parseStableVersion("0.2.9-rc"), /stable semantic version/i);
  assert.throws(() => parseStableVersion("0.2.9-alpha.1"), /stable semantic version/i);
  assert.throws(() => parseStableVersion("latest"), /stable semantic version/i);
});

test("parseMacOSChecksums extracts Apple Silicon and Intel DMG digests from SHA256SUMS", () => {
  const sums = [
    `\uFEFF61d14a3c5e127fcd78529ef6fc2529f172c5e07441bd8dc19929a05561be3832  Cage-0.2.9-android-arm64.apk`,
    `${intelSha.toUpperCase()}  Cage-0.2.9-macos-amd64.dmg`,
    `${armSha} *Cage-0.2.9-macos-arm64.dmg`,
    `b4665fbaf9b8bdfa33697e77e44aac57d45654e98272fe3381d61a1a4aeb44e3  Cage-0.2.9-windows-amd64-setup.exe`,
  ].join("\r\n");

  assert.deepEqual(parseMacOSChecksums(sums, "v0.2.9"), {
    version: "0.2.9",
    armSha256: armSha,
    intelSha256: intelSha,
  });

  assert.throws(
    () => parseMacOSChecksums(`${armSha}  Cage-0.2.9-macos-arm64.dmg\n`, "0.2.9"),
    /Cage-0\.2\.9-macos-amd64\.dmg/,
  );
  assert.throws(
    () => parseMacOSChecksums(`${armSha}  Cage-0.2.9-macos-arm64.dmg\n${armSha}  Cage-0.2.9-macos-arm64.dmg\n`, "0.2.9"),
    /duplicate/i,
  );
});

test("renderHomebrewCask and validateHomebrewCask enforce canonical Cask structure", () => {
  const rendered = renderHomebrewCask({ version: "0.2.9", armSha256: armSha, intelSha256: intelSha });
  assert.match(rendered, /cask "claude-cage" do/);
  assert.match(rendered, /arch arm: "arm64", intel: "amd64"/);
  assert.match(rendered, /depends_on macos: ">= :sonoma"/);
  assert.match(rendered, /app "Cage\.app"/);
  assert.match(rendered, /binary "#\{appdir\}\/Cage\.app\/Contents\/Resources\/cage"/);
  assert.match(rendered, /uninstall quit: "io\.github\.lee-xeo\.claude-cage"/);
  assert.ok(!rendered.includes("~/.claude-cage\""));

  assert.deepEqual(validateHomebrewCask(rendered), {
    version: "0.2.9",
    armSha256: armSha,
    intelSha256: intelSha,
  });

  assert.throws(
    () => validateHomebrewCask(rendered.replace("Lee-xeo/Claude-Cage", "evil/Claude-Cage")),
    /does not match canonical template/i,
  );
  assert.throws(
    () => renderHomebrewCask({ version: "0.2.9", armSha256: "not-hex", intelSha256: intelSha }),
    /SHA-256/,
  );
});

test("committed Casks/claude-cage.rb passes validation and CLI --from-sums round-trip", async t => {
  const committed = await readFile(caskPath, "utf8");
  const parsed = validateHomebrewCask(committed);

  const dir = await mkdtemp(join(tmpdir(), "cage-homebrew-cask-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sumsFile = join(dir, "SHA256SUMS");
  const outFile = join(dir, "claude-cage.rb");
  await writeFile(
    sumsFile,
    `${parsed.armSha256}  Cage-${parsed.version}-macos-arm64.dmg\n${parsed.intelSha256}  Cage-${parsed.version}-macos-amd64.dmg\n`,
  );

  execFileSync(process.execPath, [scriptPath, "--version", parsed.version, "--from-sums", sumsFile, "--write", outFile], {
    encoding: "utf8",
  });
  assert.equal(await readFile(outFile, "utf8"), committed);

  execFileSync(process.execPath, [scriptPath, "--check", caskPath], { encoding: "utf8" });

  const ruby = spawnSync("ruby", ["-c", caskPath], { encoding: "utf8" });
  if (!ruby.error) {
    assert.equal(ruby.status, 0, ruby.stderr || ruby.stdout);
  }
});
