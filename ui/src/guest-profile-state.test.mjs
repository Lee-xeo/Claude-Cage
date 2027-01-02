import assert from "node:assert/strict";
import test from "node:test";
import { clearUnsupportedVenus, supportsVenusGuest } from "./guest-profile-state.mjs";

test("only Debian 13 offers Venus and keeps it selected", () => {
  const profile = Object.freeze({ gpu_backend: "venus", hostname: "guest" });
  assert.equal(supportsVenusGuest("debian-13"), true);
  assert.equal(clearUnsupportedVenus(profile, "debian-13"), profile);

  for (const system of ["debian-12", "ubuntu-24.04", "windows-11", "macos", undefined]) {
    assert.equal(supportsVenusGuest(system), false);
    const reset = clearUnsupportedVenus(profile, system);
    assert.deepEqual(reset, { hostname: "guest" });
    assert.equal(clearUnsupportedVenus(reset, "debian-13").gpu_backend, undefined);
  }
});

test("clearing Venus preserves other GPU options and an empty profile", () => {
  for (const profile of [null, {}, { gpu_backend: "default" }, { gpu_backend: "virgl" }, { gpu_backend: "host-gpu" }]) {
    assert.equal(clearUnsupportedVenus(profile, "debian-12"), profile);
  }
});
