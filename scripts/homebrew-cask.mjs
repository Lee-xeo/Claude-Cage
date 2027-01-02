import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMainModule } from "./is-main-module.mjs";

const defaultCaskPath = fileURLToPath(new URL("../Casks/claude-cage.rb", import.meta.url));
const stableVersionPattern = /^\d+\.\d+\.\d+$/;
const sha256Pattern = /^[a-f0-9]{64}$/i;

export function parseStableVersion(raw) {
  const version = String(raw ?? "").trim().replace(/^v/, "");
  if (!stableVersionPattern.test(version)) {
    throw new Error(`Homebrew Cask requires a stable semantic version (x.y.z), got: ${raw}`);
  }
  return version;
}

function normalizeSha256(value, label) {
  const text = String(value ?? "").trim();
  if (!sha256Pattern.test(text)) {
    throw new Error(`Invalid ${label} SHA-256 digest: ${value}`);
  }
  return text.toLowerCase();
}

export function parseMacOSChecksums(sumsText, rawVersion) {
  const version = parseStableVersion(rawVersion);
  const armAsset = `Cage-${version}-macos-arm64.dmg`;
  const intelAsset = `Cage-${version}-macos-amd64.dmg`;
  const entries = new Map();
  const clean = String(sumsText ?? "").replace(/^\uFEFF/, "");
  for (const line of clean.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^([a-f0-9]{64}) [ *]([A-Za-z0-9][A-Za-z0-9._-]*)$/i.exec(line);
    if (!match) throw new Error(`Invalid SHA256SUMS entry: ${line}`);
    const [, digest, name] = match;
    if (entries.has(name)) throw new Error(`Duplicate SHA256SUMS entry: ${name}`);
    entries.set(name, digest.toLowerCase());
  }
  const armSha256 = entries.get(armAsset);
  if (!armSha256) throw new Error(`Missing Apple Silicon DMG checksum in SHA256SUMS: ${armAsset}`);
  const intelSha256 = entries.get(intelAsset);
  if (!intelSha256) throw new Error(`Missing Intel DMG checksum in SHA256SUMS: ${intelAsset}`);
  return { version, armSha256, intelSha256 };
}

export function renderHomebrewCask({ version: rawVersion, armSha256: rawArm, intelSha256: rawIntel }) {
  const version = parseStableVersion(rawVersion);
  const armSha256 = normalizeSha256(rawArm, "Apple Silicon");
  const intelSha256 = normalizeSha256(rawIntel, "Intel");
  return `cask "claude-cage" do
  arch arm: "arm64", intel: "amd64"

  version "${version}"
  sha256 arm:   "${armSha256}",
         intel: "${intelSha256}"

  url "https://github.com/Lee-xeo/Claude-Cage/releases/download/v#{version}/Cage-#{version}-macos-#{arch}.dmg",
      verified: "github.com/Lee-xeo/Claude-Cage/"
  name "Cage"
  desc "Isolated local Linux workspace for Claude Code and Claude Desktop"
  homepage "https://claude-cage.com/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on macos: ">= :sonoma"

  app "Cage.app"
  binary "#{appdir}/Cage.app/Contents/Resources/cage"

  # Upgrades and uninstalls keep ~/.claude-cage (virtual machine disks,
  # configuration, and project data) intact.
  uninstall quit: "io.github.lee-xeo.claude-cage"

  zap trash: [
    "~/Library/Caches/io.github.lee-xeo.claude-cage",
    "~/Library/Preferences/io.github.lee-xeo.claude-cage.plist",
    "~/Library/Saved Application State/io.github.lee-xeo.claude-cage.savedState",
  ]
end
`;
}

export function validateHomebrewCask(content) {
  const text = String(content ?? "");
  const versionMatch = /^\s*version "([^"]+)"$/m.exec(text);
  const armMatch = /^\s*sha256 arm:\s+"([a-f0-9]{64})",$/m.exec(text);
  const intelMatch = /^\s*intel:\s+"([a-f0-9]{64})"$/m.exec(text);
  if (!versionMatch || !armMatch || !intelMatch) {
    throw new Error("Homebrew Cask is missing a valid version or arm/intel sha256 stanza.");
  }
  const parsed = {
    version: parseStableVersion(versionMatch[1]),
    armSha256: normalizeSha256(armMatch[1], "Apple Silicon"),
    intelSha256: normalizeSha256(intelMatch[1], "Intel"),
  };
  const expected = renderHomebrewCask(parsed);
  if (text !== expected) {
    throw new Error("Homebrew Cask does not match canonical template; regenerate with scripts/homebrew-cask.mjs.");
  }
  return parsed;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      check: { type: "boolean" },
      version: { type: "string" },
      "from-sums": { type: "string" },
      write: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage:\n" +
      "  node scripts/homebrew-cask.mjs --check [Casks/claude-cage.rb]\n" +
      "  node scripts/homebrew-cask.mjs --version X.Y.Z --from-sums SHA256SUMS [--write Casks/claude-cage.rb]",
    );
    return;
  }
  if (values.check) {
    const target = resolve(positionals[0] || defaultCaskPath);
    const parsed = validateHomebrewCask(await readFile(target, "utf8"));
    console.log(`Verified Homebrew Cask ${parsed.version} (${target}).`);
    return;
  }
  if (!values.version || !values["from-sums"]) {
    throw new Error("Provide --check or both --version and --from-sums.");
  }
  const sumsText = await readFile(resolve(values["from-sums"]), "utf8");
  const rendered = renderHomebrewCask(parseMacOSChecksums(sumsText, values.version));
  if (values.write) {
    const target = resolve(values.write);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, rendered, "utf8");
    console.log(`Wrote Homebrew Cask to ${target}.`);
  } else {
    process.stdout.write(rendered);
  }
}

if (isMainModule(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
