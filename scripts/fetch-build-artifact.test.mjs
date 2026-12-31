import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { curlArgs, fetchBuildArtifact, resolveArtifactURL } from "./fetch-build-artifact.mjs";

const content = Buffer.from("verified build input");
const checksum = createHash("sha256").update(content).digest("hex");
const url = "https://build-fixture.invalid/dependency.gz";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "cage-build-download-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, destination: join(root, "dependency.gz") };
}

test("an interrupted transfer resumes and the verified file becomes a cache hit", async t => {
  const { root, destination } = await fixture(t);
  const chunk = content.subarray(0, 8);
  const offsets = [];
  await fetchBuildArtifact(url, checksum, destination, async (_url, part, resume) => {
    await assert.rejects(readFile(destination), { code: "ENOENT" });
    if (!resume) {
      offsets.push(0);
      await writeFile(part, chunk);
      return { code: 18, http: "200" };
    }
    offsets.push((await readFile(part)).length);
    await appendFile(part, content.subarray(chunk.length));
    return { code: 0, http: "206" };
  });
  assert.deepEqual(offsets, [0, 8]);
  assert.deepEqual(await readFile(destination), content);
  assert.deepEqual(await readdir(root), ["dependency.gz"]);
  await fetchBuildArtifact(url, checksum, destination, () => assert.fail("warm cache must not download"));
});

test("a server that rejects Range causes a safe full retry", async t => {
  const { destination } = await fixture(t);
  const attempts = [];
  await fetchBuildArtifact(url, checksum, destination, async (_url, part, resume) => {
    attempts.push(resume);
    if (attempts.length === 1) {
      await writeFile(part, "partial");
      return { code: 18, http: "200" };
    }
    if (resume) return { code: 33, http: "200" };
    await assert.rejects(readFile(part), { code: "ENOENT" });
    await writeFile(part, content);
    return { code: 0, http: "200" };
  });
  assert.deepEqual(attempts, [false, true, false]);
  assert.deepEqual(await readFile(destination), content);
});

test("a complete file with a wrong checksum is never published", async t => {
  const { root, destination } = await fixture(t);
  await assert.rejects(fetchBuildArtifact(url, checksum, destination, async (_url, part) => {
    await writeFile(part, "not the reviewed artifact");
    return { code: 0, http: "200" };
  }), /checksum mismatch/);
  assert.deepEqual(await readdir(root), []);
});

test("a slow transfer that keeps progressing resumes past the four-attempt limit", async t => {
  const { destination } = await fixture(t);
  const offsets = [];
  await fetchBuildArtifact(url, checksum, destination, async (_url, part, resume) => {
    const kept = resume ? (await readFile(part)).length : 0;
    offsets.push(kept);
    const next = Math.min(content.length, kept + 2);
    await appendFile(part, content.subarray(kept, next));
    return next === content.length ? { code: 0, http: "206" } : { code: 28, http: "206" };
  });
  assert.equal(offsets.length, Math.ceil(content.length / 2));
  assert.deepEqual(offsets, offsets.map((_, index) => index * 2));
  assert.deepEqual(await readFile(destination), content);
});

test("four attempts in a row without new bytes fail and keep nothing", async t => {
  const { root, destination } = await fixture(t);
  let calls = 0;
  await assert.rejects(fetchBuildArtifact(url, checksum, destination, async (_url, part) => {
    calls++;
    if (calls === 1) await writeFile(part, content.subarray(0, 4));
    return { code: 28, http: "206" };
  }), /Could not download/);
  assert.equal(calls, 5);
  assert.deepEqual(await readdir(root), []);
});

test("a SHA-512 pin is verified with SHA-512", async t => {
  const { destination } = await fixture(t);
  const sha512 = createHash("sha512").update(content).digest("hex");
  await fetchBuildArtifact(url, sha512.toUpperCase(), destination, async (_url, part) => {
    await writeFile(part, content);
    return { code: 0, http: "200" };
  });
  assert.deepEqual(await readFile(destination), content);
  await assert.rejects(fetchBuildArtifact(url, "ab".repeat(48), destination, () => assert.fail()), /pinned SHA-256 or SHA-512/);
});

test("a missing object fails at once and keeps nothing", async t => {
  const { root, destination } = await fixture(t);
  let calls = 0;
  await assert.rejects(fetchBuildArtifact(url, checksum, destination, async () => {
    calls++;
    return { code: 22, http: "404" };
  }), /Could not download dependency\.gz \(curl exit 22, HTTP 404\)/);
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(root), []);
});

test("a permanent refusal while resuming discards the partial file", async t => {
  const { root, destination } = await fixture(t);
  let calls = 0;
  await assert.rejects(fetchBuildArtifact(url, checksum, destination, async (_url, part) => {
    calls++;
    if (calls === 1) {
      await writeFile(part, content.subarray(0, 4));
      return { code: 18, http: "200" };
    }
    return { code: 22, http: "403" };
  }), /HTTP 403/);
  assert.equal(calls, 2);
  assert.deepEqual(await readdir(root), []);
});

test("rate limits and server errors are retried", async t => {
  const { destination } = await fixture(t);
  const replies = [{ code: 22, http: "429" }, { code: 22, http: "503" }];
  await fetchBuildArtifact(url, checksum, destination, async (_url, part) => {
    if (replies.length) return replies.shift();
    await writeFile(part, content);
    return { code: 0, http: "200" };
  });
  assert.deepEqual(await readFile(destination), content);
});

test("CAGE_GITHUB_MIRROR prefixes only GitHub HTTPS URLs and keeps checksum verification", async t => {
  const ghURL = "https://github.com/MetaCubeX/mihomo/releases/download/v1.19.33/mihomo.gz";
  assert.equal(
    resolveArtifactURL(ghURL, "https://mirror.example.com/"),
    "https://mirror.example.com/https://github.com/MetaCubeX/mihomo/releases/download/v1.19.33/mihomo.gz",
  );
  assert.equal(resolveArtifactURL(url, "https://mirror.example.com"), url);
  assert.throws(() => resolveArtifactURL(ghURL, "http://insecure.example.com"), /HTTPS URL/);
  assert.throws(() => resolveArtifactURL(ghURL, "https://user:pass@mirror.example.com"), /without credentials/);
  assert.throws(() => resolveArtifactURL(ghURL, "https://mirror.example.com/?q=1"), /query, or fragment/);
  assert.throws(() => resolveArtifactURL(ghURL, "https://mirror.example.com/#frag"), /query, or fragment/);

  const { destination } = await fixture(t);
  let requested = "";
  await fetchBuildArtifact(ghURL, checksum, destination, async (target, part) => {
    requested = target;
    await writeFile(part, content);
    return { code: 0, http: "200" };
  }, { mirror: "https://mirror.example.com/" });
  assert.equal(requested, "https://mirror.example.com/" + ghURL);
  assert.deepEqual(await readFile(destination), content);
});

test("Schannel credential failure yields immediately to the Windows fallback, transient TLS failures retry", async t => {
  const { root, destination } = await fixture(t);
  let attempts = 0;
  await assert.rejects(fetchBuildArtifact(url, checksum, destination, async () => {
    attempts++;
    return { code: 35, http: "000", stderr: "schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030E)" };
  }), /curl exit 35/);
  assert.deepEqual(await readdir(root), []);
  assert.equal(attempts, 1);

  attempts = 0;
  await fetchBuildArtifact(url, checksum, destination, async (_url, part) => {
    if (++attempts === 1) return { code: 35, http: "000", stderr: "TLS handshake was interrupted" };
    await writeFile(part, content);
    return { code: 0, http: "200" };
  });
  assert.equal(attempts, 2);
  assert.deepEqual(await readFile(destination), content);
});

test("curlArgs adds --ssl-revoke-best-effort only on Windows when opted in", () => {
  const defaultWin = curlArgs(url, "out.part", false, { platform: "win32" });
  assert.ok(!defaultWin.includes("--ssl-revoke-best-effort"));
  assert.ok(defaultWin.includes("--disable"));

  const bestEffortWin = curlArgs(url, "out.part", true, { platform: "win32", revokeBestEffort: true });
  assert.ok(bestEffortWin.includes("--ssl-revoke-best-effort"));
  assert.ok(bestEffortWin.includes("--continue-at"));

  const nonWin = curlArgs(url, "out.part", false, { platform: "darwin", revokeBestEffort: true });
  assert.ok(!nonWin.includes("--ssl-revoke-best-effort"));
});

test("Schannel offline revocation enables best-effort retry while keeping strict checks for revoked certificates", async t => {
  const { destination } = await fixture(t);
  const seen = [];
  await fetchBuildArtifact(url, checksum, destination, async (_url, part, resume, options) => {
    seen.push({ resume, revokeBestEffort: Boolean(options?.revokeBestEffort) });
    if (seen.length === 1) {
      return {
        code: 35,
        http: "000",
        stderr: "curl: (35) schannel: next InitializeSecurityContext failed: CRYPT_E_REVOCATION_OFFLINE (0x80092013)",
      };
    }
    if (seen.length === 2) {
      await writeFile(part, content.subarray(0, 6));
      return { code: 18, http: "200" };
    }
    await appendFile(part, content.subarray(6));
    return { code: 0, http: "206" };
  });
  assert.deepEqual(seen, [
    { resume: false, revokeBestEffort: false },
    { resume: false, revokeBestEffort: true },
    { resume: true, revokeBestEffort: true },
  ]);
  assert.deepEqual(await readFile(destination), content);

  // If revocation still reports offline after best-effort is enabled, fail fast
  // to the Windows fallback rather than looping four times.
  const second = await fixture(t);
  let offlineAttempts = 0;
  await assert.rejects(fetchBuildArtifact(url, checksum, second.destination, async (_url, _part, _resume, options) => {
    offlineAttempts++;
    return {
      code: 35,
      http: "000",
      stderr: options?.revokeBestEffort
        ? "curl: (35) schannel: CRYPT_E_REVOCATION_OFFLINE (0x80092013)"
        : "curl: (35) schannel: next InitializeSecurityContext failed: 0x80092013",
    };
  }), /Schannel revocation check offline/);
  assert.equal(offlineAttempts, 2);
  assert.deepEqual(await readdir(second.root), []);

  // A certificate actually reported as revoked (CRYPT_E_REVOKED / 0x80092010)
  // must never relax revocation checking.
  const third = await fixture(t);
  const revokedFlags = [];
  await assert.rejects(fetchBuildArtifact(url, checksum, third.destination, async (_url, _part, _resume, options) => {
    revokedFlags.push(Boolean(options?.revokeBestEffort));
    return {
      code: 35,
      http: "000",
      stderr: "curl: (35) schannel: next InitializeSecurityContext failed: CRYPT_E_REVOKED (0x80092010)",
    };
  }), /curl exit 35/);
  assert.ok(revokedFlags.length > 0 && revokedFlags.every(flag => flag === false));
});
