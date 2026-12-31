"""Exercise the managed service transaction using disposable files and fake services."""
import gzip
import hashlib
import io
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tarfile
import tempfile
import unittest

SCRIPT = Path(__file__).with_name("lifecycle.sh")
IMAGE = "sha256:" + "1" * 64
OLD = b"#!/bin/bash\nexit 0\n"
NEW = b"#!/bin/bash\n# updated\nexit 0\n"


class CloudLifecycleRollbackTest(unittest.TestCase):
    def setUp(self):
        self.bash = shutil.which("bash")
        if not self.bash or subprocess.run([self.bash, "--version"], capture_output=True).returncode:
            self.skipTest("bash unavailable")
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.work = Path(work.name)
        self.profile = self.work / "profile"
        self.root = self.profile / "cloud-host"
        self.bin = self.root / "bin"
        self.bin.mkdir(parents=True)
        self.tools = self.root / "engine" / "tools"
        self.tools.mkdir(parents=True)
        self.write_exe(self.tools / "docker", OLD)
        self.write_exe(self.bin / "cage", OLD)
        self.write_exe(self.bin / "mihomo", OLD)
        (self.root / "owner").write_text("profile/custom.json")
        (self.root / "ready").touch()
        (self.root / "kit-id").write_text("0" * 64)
        (self.root / "image-id").write_text(IMAGE)
        (self.profile / "container.json").write_text('{"image":"' + IMAGE + '"}')
        (self.profile / "custom.json").write_text('{"revision":1}')
        (self.profile / "workbench.json").write_text('{"old":true}')
        # Isolated personal data that lifecycle operations must never touch.
        (self.profile / "account.json").write_text('{"id":"isolated-account"}')
        (self.profile / "projects.json").write_text('{"projects":[{"name":"demo"}]}')
        project = self.work / "projects" / "demo"
        project.mkdir(parents=True)
        (project / "main.py").write_text("print('keep me')\n")
        disk = self.root / "engine" / "data" / "storage" / "containers" / "demo" / "disk.img"
        disk.parent.mkdir(parents=True)
        disk.write_bytes(b"isolated persistent disk data\n")
        source = SCRIPT.read_text(encoding="utf-8")
        # Use the production dispatch and file operations. Stub only the host,
        # ELF executables and service manager, never a real systemd or Docker.
        self.source = source.replace('case "$action" in', """
preflight() { :; }
check_elf_arch() { grep -q '^#!/bin/bash' "$1"; }
systemctl() { echo "$*" >> service.log; }
sleep() { :; }
command -v flock >/dev/null 2>&1 || flock() { :; }
case "$action" in""")

    @staticmethod
    def write_exe(path, data):
        path.write_bytes(data)
        path.chmod(0o700)

    def command(self, action, digest=None):
        (self.work / "lifecycle.sh").write_bytes(self.source.encode())
        args = [self.bash, "lifecycle.sh", action, "cage", "profile/custom.json"]
        if action in ("upgrade", "install") and digest is not None:
            args.append(digest)
        return args

    def invoke(self, action, payload=b"", digest=None):
        if action == "upgrade" and digest is None:
            digest = hashlib.sha256(payload).hexdigest()
        return subprocess.run(self.command(action, digest), cwd=self.work, input=payload,
                              capture_output=True, timeout=45,
                              env={**os.environ, "BASH_ENV": "", "HOME": str(self.work)})

    def assert_personal_data(self):
        self.assertEqual((self.profile / "account.json").read_text(), '{"id":"isolated-account"}')
        self.assertEqual((self.profile / "projects.json").read_text(), '{"projects":[{"name":"demo"}]}')
        self.assertEqual((self.work / "projects" / "demo" / "main.py").read_text(), "print('keep me')\n")
        disk = self.root / "engine" / "data" / "storage" / "containers" / "demo" / "disk.img"
        self.assertEqual(disk.read_bytes(), b"isolated persistent disk data\n")

    @staticmethod
    def kit(binary=NEW, compressed=False, image=IMAGE):
        payload = io.BytesIO()
        with tarfile.open(fileobj=payload, mode="w") as archive:
            files = {"cage": binary, "mihomo": NEW, "image-id": image.encode()}
            if compressed:
                files = {"./" + k + ".gz": gzip.compress(v) for k, v in files.items() if k != "image-id"}
            for name, content in files.items():
                info = tarfile.TarInfo(name)
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))
        return payload.getvalue()

    def test_syntax(self):
        p = subprocess.run([self.bash, "-n"], input=SCRIPT.read_bytes(), capture_output=True)
        self.assertEqual(p.returncode, 0, p.stderr)

    def test_install_and_explicit_rollback(self):
        payload = self.kit(compressed=True)
        result = self.invoke("upgrade", payload)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.bin / "cage").read_bytes(), NEW)
        self.assertEqual((self.root / "kit-id").read_text(), hashlib.sha256(payload).hexdigest())
        point = (self.root / "rollback-point").read_text()
        self.assertNotEqual(self.invoke("upgrade", payload).returncode, 0)
        self.assertEqual((self.root / "rollback-point").read_text(), point)
        (self.profile / "custom.json").write_text("{}")
        (self.profile / "workbench.json").write_text("{}")
        result = self.invoke("rollback")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.bin / "cage").read_bytes(), OLD)
        self.assertEqual((self.bin / "mihomo").read_bytes(), OLD)
        self.assertEqual((self.profile / "custom.json").read_text(), '{"revision":1}')
        self.assertEqual((self.profile / "workbench.json").read_text(), '{"old":true}')
        self.assertEqual((self.root / "kit-id").read_text(), "0" * 64)

    def test_health_failure_restores_the_previous_release(self):
        result = self.invoke("upgrade", self.kit(
            b"#!/bin/bash\necho '{}' > profile/custom.json\necho failed > probe.log\nexit 1\n"))
        self.assertEqual(result.returncode, 73, result.stderr)
        self.assertTrue((self.work / "probe.log").exists(), result.stderr)
        self.assertEqual((self.bin / "cage").read_bytes(), OLD)
        self.assertEqual((self.bin / "mihomo").read_bytes(), OLD)
        self.assertEqual((self.profile / "custom.json").read_text(), '{"revision":1}')
        self.assertEqual((self.root / "kit-id").read_text(), "0" * 64)

    def test_invalid_kit_never_stops_a_healthy_service(self):
        for data, digest in [(self.kit(), "f" * 64), (self.kit(b"wrong-arch"), None),
                             (self.kit(image="sha256:" + "2" * 64), None)]:
            result = self.invoke("upgrade", data, digest)
            self.assertEqual(result.returncode, 69, result.stderr)
            self.assertFalse((self.work / "service.log").exists())
            self.assertFalse((self.root / "rollback-point").exists())
            self.assertEqual((self.bin / "cage").read_bytes(), OLD)

    def test_corrupt_snapshot_rejected_before_service_stop(self):
        result = self.invoke("upgrade", self.kit())
        self.assertEqual(result.returncode, 0, result.stderr)
        point = (self.root / "rollback-point").read_text().strip()
        (self.root / point / "profile.tar.gz").write_bytes(b"broken")
        before = (self.work / "service.log").read_text()
        self.assertNotEqual(self.invoke("rollback").returncode, 0)
        self.assertEqual((self.work / "service.log").read_text(), before)
        self.assertEqual((self.bin / "cage").read_bytes(), NEW)

    def test_rollback_cannot_overwrite_a_migrated_container(self):
        result = self.invoke("upgrade", self.kit())
        self.assertEqual(result.returncode, 0, result.stderr)
        before = (self.work / "service.log").read_text()
        image = "sha256:" + "2" * 64
        (self.root / "image-id").write_text(image)
        (self.profile / "container.json").write_text('{"image":"' + image + '"}')
        self.assertNotEqual(self.invoke("rollback").returncode, 0)
        self.assertEqual((self.work / "service.log").read_text(), before)
        self.assertEqual((self.bin / "cage").read_bytes(), NEW)
        self.assertEqual((self.root / "image-id").read_text(), image)

    def test_isolated_personal_data_survives_interrupted_update_reinstall_and_rollback(self):
        import time

        self.assert_personal_data()
        # 1. Interrupt an update while the new service is failing to become ready.
        slow = b"#!/bin/bash\nif [ \"${1:-}\" = server-entry ]; then touch .upgrade-started; sleep 10; fi\nexit 0\n"
        payload = self.kit(slow)
        proc = subprocess.Popen(self.command("upgrade", hashlib.sha256(payload).hexdigest()),
                                cwd=self.work, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, start_new_session=True,
                                env={**os.environ, "BASH_ENV": "", "HOME": str(self.work)})
        proc.stdin.write(payload)
        proc.stdin.close()
        marker = self.work / ".upgrade-started"
        deadline = time.time() + 10
        while not marker.exists() and time.time() < deadline and proc.poll() is None:
            time.sleep(0.05)
        if not marker.exists():
            if os.name == "nt":
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True)
            else:
                os.killpg(proc.pid, signal.SIGKILL)
            proc.wait(timeout=10)
        self.assertTrue(marker.exists(), "upgrade did not reach the new service start")
        if os.name == "nt":
            subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True)
        else:
            os.killpg(proc.pid, signal.SIGKILL)
        proc.wait(timeout=10)
        for stream in (proc.stdin, proc.stdout, proc.stderr):
            if stream:
                stream.close()
        self.assert_personal_data()
        result = self.invoke("rollback")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.bin / "cage").read_bytes(), OLD)
        self.assertEqual((self.profile / "custom.json").read_text(), '{"revision":1}')
        self.assert_personal_data()

        # 2. A completed update followed by reinstall keeps personal data.
        result = self.invoke("upgrade", self.kit())
        self.assertEqual(result.returncode, 0, result.stderr)
        result = self.invoke("install", b"", digest="0" * 64)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.bin / "cage").read_bytes(), NEW)
        self.assert_personal_data()

        # 3. Explicit rollback after upgrade keeps personal data.
        result = self.invoke("rollback")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.bin / "cage").read_bytes(), OLD)
        self.assert_personal_data()


if __name__ == "__main__":
    unittest.main()
