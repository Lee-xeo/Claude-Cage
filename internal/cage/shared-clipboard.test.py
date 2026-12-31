import importlib.util
import io
import json
import multiprocessing
import os
from pathlib import Path
import queue
import tarfile
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch


spec = importlib.util.spec_from_file_location('shared_clipboard', Path(__file__).with_name('shared-clipboard.py'))
clipboard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(clipboard)


class DesktopSelectionTests(unittest.TestCase):
    def test_scoped_bridge_joins_mount_namespace_in_parent_and_keeps_worker_scoped(self):
        with patch.object(clipboard, 'desktop_display', return_value=(':0', '/run/test/Xauthority')), \
             patch.object(clipboard, 'enter_desktop_mount_namespace', return_value=123) as enter_mnt, \
             patch.object(clipboard.os, 'open', return_value=11) as open_ns, \
             patch.object(clipboard.os, 'close') as close, \
             patch.object(clipboard, 'probe_desktop_display', return_value=True) as probe, \
             patch.object(clipboard, 'bridge') as bridge:
            clipboard.bridge_desktop('a' * 24)
            enter_mnt.assert_called_once_with('a' * 24)
            open_ns.assert_called_once_with('/proc/123/ns/net', clipboard.os.O_RDONLY)
            probe.assert_called_once_with(123, ':0', 'cage', 11, True)
            self.assertIs(bridge.call_args.kwargs['files'], True)
            self.assertEqual(bridge.call_args.kwargs['displays'], ((':0', 'cage'),))
            self.assertEqual(bridge.call_args.kwargs['authorities'], {':0': '/run/test/Xauthority'})
            self.assertEqual(bridge.call_args.kwargs['namespace_fds'], (11,))
            close.assert_called_once_with(11)
            display_exists = bridge.call_args.kwargs['display_exists']
            with patch.object(clipboard.Path, 'is_dir', return_value=True):
                self.assertTrue(display_exists(':0'))
            with patch.object(clipboard.Path, 'is_dir', return_value=False):
                self.assertFalse(display_exists(':0'))

    def test_scoped_bridge_continues_when_proc_ns_open_is_denied(self):
        with patch.object(clipboard, 'desktop_display', return_value=(':0', '/run/test/Xauthority')), \
             patch.object(clipboard, 'enter_desktop_mount_namespace', side_effect=PermissionError(13, 'Permission denied')), \
             patch.object(clipboard, 'desktop_pid', return_value=123) as get_pid, \
             patch.object(clipboard.os, 'open', side_effect=PermissionError(13, 'Permission denied')), \
             patch.object(clipboard.os, 'close') as close, \
             patch.object(clipboard, 'probe_desktop_display', return_value=False) as probe, \
             patch.object(clipboard, 'bridge') as bridge:
            clipboard.bridge_desktop('a' * 24)
            get_pid.assert_called_once_with('a' * 24)
            probe.assert_called_once_with(123, ':0', 'cage', None, False)
            self.assertEqual(bridge.call_args.kwargs['displays'], ((':0', 'cage'),))
            self.assertEqual(bridge.call_args.kwargs['authorities'], {':0': '/run/test/Xauthority'})
            self.assertEqual(bridge.call_args.kwargs['namespace_fds'], ())
            self.assertIs(bridge.call_args.kwargs['files'], False)
            close.assert_not_called()

    def test_files_follow_the_mount_namespace_and_a_refused_network_is_not_entered(self):
        denied = PermissionError(1, 'Operation not permitted')
        for mount, scoped in ((123, False), (denied, True), (denied, False)):
            with self.subTest(mount=mount, scoped=scoped), \
                 patch.object(clipboard, 'desktop_display', return_value=(':0', '/run/test/Xauthority')), \
                 patch.object(clipboard, 'enter_desktop_mount_namespace', side_effect=[mount]), \
                 patch.object(clipboard, 'desktop_pid', return_value=123), \
                 patch.object(clipboard.os, 'open', return_value=11), \
                 patch.object(clipboard.os, 'close') as close, \
                 patch.object(clipboard, 'probe_desktop_display', return_value=scoped), \
                 patch.object(clipboard, 'bridge') as bridge:
                clipboard.bridge_desktop('a' * 24)
                self.assertEqual(bridge.call_args.kwargs['namespace_fds'], (11,) if scoped else ())
                self.assertIs(bridge.call_args.kwargs['files'], mount == 123)
                close.assert_called_once_with(11)

    def test_unverified_display_stops_the_bridge_and_closes_the_namespace(self):
        with patch.object(clipboard, 'desktop_display', return_value=(':0', '/run/test/Xauthority')), \
             patch.object(clipboard, 'enter_desktop_mount_namespace', side_effect=PermissionError), \
             patch.object(clipboard, 'desktop_pid', return_value=123), \
             patch.object(clipboard.os, 'open', return_value=11), \
             patch.object(clipboard.os, 'close') as close, \
             patch.object(clipboard, 'probe_desktop_display', side_effect=PermissionError), \
             patch.object(clipboard, 'bridge') as bridge:
            with self.assertRaises(PermissionError):
                clipboard.bridge_desktop('a' * 24)
            bridge.assert_not_called()
            close.assert_called_once_with(11)

    def test_only_permission_errors_reduce_the_bridge_to_text_and_images(self):
        missing = FileNotFoundError(2, 'No such file or directory')
        for mount, network in ((missing, 11), (123, missing)):
            with self.subTest(mount=mount, network=network), \
                 patch.object(clipboard, 'desktop_display', return_value=(':0', '/run/test/Xauthority')), \
                 patch.object(clipboard, 'enter_desktop_mount_namespace', side_effect=[mount]), \
                 patch.object(clipboard.os, 'open', side_effect=[network]), \
                 patch.object(clipboard, 'probe_desktop_display') as probe, \
                 patch.object(clipboard, 'bridge') as bridge:
                with self.assertRaises(FileNotFoundError):
                    clipboard.bridge_desktop('a' * 24)
                probe.assert_not_called()
                bridge.assert_not_called()

    def test_join_network_reports_only_a_permission_refusal(self):
        with patch.object(clipboard.os, 'setns', create=True) as setns:
            self.assertFalse(clipboard.join_network(None))
            setns.assert_not_called()
            self.assertTrue(clipboard.join_network(11))
            setns.assert_called_once_with(11, 0)
            setns.side_effect = PermissionError(1, 'Operation not permitted')
            self.assertFalse(clipboard.join_network(11))
            setns.side_effect = OSError(22, 'Invalid argument')
            with self.assertRaises(OSError):
                clipboard.join_network(11)

    def test_display_number_is_trusted_only_in_the_same_network_and_socket_namespace(self):
        listing = ('Num       RefCount Protocol Flags    Type St Inode Path\n'
                   '0000000000000000: 00000002 00000000 00010000 0001 01 20 @/tmp/.X11-unix/X1\n'
                   '0000000000000000: 00000002 00000000 00010000 0001 01 21 /tmp/.X11-unix/X2\n'
                   '0000000000000000: 00000003 00000000 00000000 0001 03 22\n')
        for name, same_net, same_mount, joined_network, joined_mount, expected in (
                (':1', True, False, False, False, True),
                (':1', False, False, False, False, False),
                (':1', False, False, False, True, False),
                (':1', False, False, True, False, True),
                # Only a socket file: it is the desktop's only in the same /tmp.
                (':2', True, False, False, False, False),
                (':2', True, True, False, False, True),
                (':2', True, False, False, True, True),
                # :1 must not match :11.
                (':11', True, False, False, False, False)):
            with self.subTest(name=name, same_net=same_net, same_mount=same_mount,
                              joined_network=joined_network, joined_mount=joined_mount), \
                 patch.object(clipboard.os.path, 'samefile',
                              side_effect=lambda path, _own: same_net if path == '/proc/123/ns/net' else same_mount), \
                 patch('builtins.open', side_effect=lambda *_args, **_kwargs: io.StringIO(listing)):
                self.assertIs(clipboard.local_display_reachable(123, name, joined_network, joined_mount), expected)
        with patch.object(clipboard.os.path, 'samefile', side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                clipboard.local_display_reachable(123, ':1', False, False)

    def test_probe_drops_to_the_desktop_user_and_refuses_an_uncertain_display(self):
        account = type('FakePwd', (), {'pw_name': 'cage', 'pw_uid': 1000, 'pw_gid': 1001})()
        invalid = OSError(22, 'Invalid argument')
        for joined, reachable, expected in ((True, True, True), (False, True, False),
                                            (True, False, None), (False, PermissionError(), None), (invalid, True, None)):
            dropped = []
            def check(_pid, _name, _joined, _mount):
                # Runs in the child: a wrong or late identity change fails it.
                if dropped != [('groups', 'cage', 1001), ('gid', 1001), ('uid', 1000)]:
                    raise AssertionError(dropped)
                if isinstance(reachable, Exception):
                    raise reachable
                return reachable
            with self.subTest(joined=joined, reachable=reachable), \
                 patch('pwd.getpwnam', return_value=account), \
                 patch.object(clipboard.os, 'initgroups', side_effect=lambda name, gid: dropped.append(('groups', name, gid))), \
                 patch.object(clipboard.os, 'setgid', side_effect=lambda gid: dropped.append(('gid', gid))), \
                 patch.object(clipboard.os, 'setuid', side_effect=lambda uid: dropped.append(('uid', uid))), \
                 patch.object(clipboard, 'join_network', side_effect=[joined]), \
                 patch.object(clipboard, 'local_display_reachable', side_effect=check):
                if expected is None:
                    with self.assertRaises(PermissionError):
                        clipboard.probe_desktop_display(123, ':0', 'cage', 11, False)
                else:
                    self.assertIs(clipboard.probe_desktop_display(123, ':0', 'cage', 11, False), expected)

    def test_refused_mount_namespace_closes_its_descriptor_and_keeps_tempdir(self):
        with patch.object(clipboard.tempfile, 'tempdir', '/tmp/unchanged'), \
             patch.object(clipboard, 'desktop_pid', return_value=456), \
             patch.object(clipboard.os, 'open', return_value=17), \
             patch.object(clipboard.os, 'setns', create=True, side_effect=PermissionError), \
             patch.object(clipboard.os, 'close') as close:
            with self.assertRaises(PermissionError):
                clipboard.enter_desktop_mount_namespace('c' * 24)
            close.assert_called_once_with(17)
            self.assertEqual(clipboard.tempfile.tempdir, '/tmp/unchanged')

    def test_file_transfers_still_require_the_desktop_mount_namespace(self):
        instance = 'd' * 24
        with patch.object(clipboard, 'enter_desktop_mount_namespace', side_effect=PermissionError), \
             patch.object(clipboard, 'import_files') as do_import, \
             patch.object(clipboard, 'export_files') as do_export, \
             patch.object(clipboard, 'CacheRegistry') as registry:
            for arguments in (['--import', '--session', 'sess-1', '--desktop', instance],
                              ['--export-user', 'cage', '--paths-stdin', '--desktop', instance]):
                with self.subTest(arguments=arguments), self.assertRaises(PermissionError):
                    clipboard.main(arguments)
            do_import.assert_not_called()
            do_export.assert_not_called()
            registry.assert_not_called()

    def test_enter_desktop_mount_namespace_validates_id_and_resets_tempdir(self):
        with self.assertRaises(ValueError):
            clipboard.enter_desktop_mount_namespace('../bad')
        previous_tempdir = clipboard.tempfile.tempdir
        clipboard.tempfile.tempdir = '/tmp/stale'
        try:
            with patch.object(clipboard.subprocess, 'run') as command, \
                 patch.object(clipboard.os, 'open', return_value=17) as open_ns, \
                 patch.object(clipboard.os, 'setns', create=True) as setns, \
                 patch.object(clipboard.os, 'close') as close:
                command.return_value.stdout = '456\n'
                self.assertEqual(clipboard.enter_desktop_mount_namespace('c' * 24), 456)
                open_ns.assert_called_once_with('/proc/456/ns/mnt', clipboard.os.O_RDONLY)
                setns.assert_called_once_with(17, 0)
                close.assert_called_once_with(17)
                self.assertIsNone(clipboard.tempfile.tempdir)
        finally:
            clipboard.tempfile.tempdir = previous_tempdir

    def test_import_and_export_cli_enter_desktop_mount_namespace(self):
        instance = 'd' * 24
        with patch.object(clipboard, 'enter_desktop_mount_namespace') as enter_mnt, \
             patch.object(clipboard, 'import_files', return_value=['/tmp/cage-clipboard-1/a.txt']) as do_import, \
             patch('builtins.print') as printed:
            clipboard.main(['--import', '--session', 'sess-1', '--desktop', instance])
            enter_mnt.assert_called_once_with(instance)
            do_import.assert_called_once_with(clipboard.sys.stdin.buffer, 'sess-1')
            printed.assert_called_once_with(json.dumps({'paths': ['/tmp/cage-clipboard-1/a.txt']}))

        fake_stdin = type('FakeStdin', (), {'buffer': io.BytesIO(json.dumps(['/tmp/a.txt']).encode())})()
        fake_stdout = type('FakeStdout', (), {'buffer': io.BytesIO()})()
        fake_account = type('FakePwd', (), {'pw_name': 'cage', 'pw_uid': 1000, 'pw_gid': 1000})()
        with patch.object(clipboard, 'enter_desktop_mount_namespace') as enter_mnt, \
             patch.object(clipboard.sys, 'stdin', fake_stdin), \
             patch.object(clipboard.sys, 'stdout', fake_stdout), \
             patch.object(clipboard, 'CacheRegistry') as registry_cls, \
             patch('pwd.getpwnam', return_value=fake_account), \
             patch.object(clipboard.os, 'initgroups'), \
             patch.object(clipboard.os, 'setgid'), \
             patch.object(clipboard.os, 'setuid'), \
             patch.object(clipboard, 'export_files') as do_export:
            clipboard.main(['--export-user', 'cage', '--paths-stdin', '--desktop', instance])
            enter_mnt.assert_called_once_with(instance)
            registry_cls.return_value.reading.assert_called_once_with(['/tmp/a.txt'])
            do_export.assert_called_once_with(['/tmp/a.txt'], fake_stdout.buffer)

        with self.assertRaises(ValueError):
            clipboard.main(['--import', '--unknown'])

    def test_only_requested_display_is_selected(self):
        with tempfile.TemporaryDirectory() as base:
            instance = 'a' * 24
            root = Path(base) / ('desktop-' + instance)
            root.mkdir()
            (root / 'display').write_text('0\n')
            (root / 'Xauthority').write_bytes(b'test')
            self.assertEqual(clipboard.desktop_display(instance, Path(base)), (':0', str(root / 'Xauthority')))

    def test_invalid_instance_and_display_are_rejected(self):
        with self.assertRaises(ValueError):
            clipboard.desktop_display('../cage-desktop')
        with tempfile.TemporaryDirectory() as base:
            root = Path(base) / ('desktop-' + 'b' * 24)
            root.mkdir()
            (root / 'display').write_text('remote:0')
            (root / 'Xauthority').write_bytes(b'test')
            with self.assertRaises(ValueError):
                clipboard.desktop_display('b' * 24, Path(base))


class ContentChoiceTests(unittest.TestCase):
    def test_a_rich_text_copy_with_a_rendered_picture_is_text(self):
        self.assertTrue(clipboard.copies_rich_text(['TARGETS', 'text/rtf', 'UTF8_STRING', 'image/png']))
        self.assertTrue(clipboard.copies_rich_text(['application/rtf', 'text/plain;charset=utf-8', 'image/bmp']))
        self.assertTrue(clipboard.copies_rich_text(['TARGETS', 'text/csv', 'UTF8_STRING', 'image/png']))
        self.assertTrue(clipboard.copies_rich_text(['TARGETS', 'text/tab-separated-values', 'UTF8_STRING', 'image/png']))
        self.assertTrue(clipboard.copies_rich_text(['TARGETS', 'application/x-libreoffice-tsvc', 'UTF8_STRING', 'image/png']))
        self.assertTrue(clipboard.copies_rich_text(['TARGETS', 'application/vnd.oasis.opendocument.spreadsheet', 'UTF8_STRING', 'image/png']))

    def test_pictures_and_web_images_remain_pictures(self):
        self.assertFalse(clipboard.copies_rich_text(['TARGETS', 'image/png', 'text/html', 'UTF8_STRING']))
        self.assertFalse(clipboard.copies_rich_text(['TARGETS', 'Biff12', 'UTF8_STRING', 'image/bmp']))
        self.assertFalse(clipboard.copies_rich_text(['image/png', 'text/rtf']))
        self.assertFalse(clipboard.copies_rich_text([]))

    def test_pixel_signature_ignores_row_padding_and_detects_changes(self):
        packed = clipboard.pixel_signature(2, 2, 6, 3, bytes(range(12)))
        padded = clipboard.pixel_signature(2, 2, 8, 3, bytes(range(6)) + b'\xff\xff' + bytes(range(6, 12)))
        self.assertEqual(packed, padded)
        self.assertNotEqual(packed, clipboard.pixel_signature(2, 2, 6, 3, bytes(12)))
        self.assertNotEqual(packed, clipboard.pixel_signature(1, 4, 3, 3, bytes(range(12))))


class CacheOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.registry = clipboard.CacheRegistry(self.root / 'receipts')
        self.cache = self.root / 'created'
        self.cache.mkdir()
        self.file = self.cache / 'fixture.txt'
        self.file.write_bytes(b'complete copied bytes')
        self.paths = [str(self.file)]
        self.registry.register(self.paths, 'current-session')

    def test_current_clipboard_and_reader_references_retain_retired_files(self):
        self.registry.retire(self.paths)
        self.registry.collect(self.paths, 'current-session')
        self.assertTrue(self.file.exists())
        with self.registry.reading(self.paths):
            self.registry.collect([], 'current-session')
            self.assertEqual(self.file.read_bytes(), b'complete copied bytes')
        self.registry.collect([], 'current-session')
        self.assertFalse(self.cache.exists())
        self.assertEqual(self.registry.records(), [])

    def test_delayed_external_path_requires_recopy_but_open_reader_finishes(self):
        self.registry.retire(self.paths)
        with self.file.open('rb') as reader:
            self.registry.collect([], 'current-session')
            self.assertEqual(reader.read(), b'complete copied bytes')
        self.assertFalse(self.file.exists())

    def test_only_created_cache_is_collected(self):
        unrelated = self.root / 'cage-clipboard-qa-test-unrelated'
        unrelated.mkdir()
        (unrelated / 'keep.txt').write_text('user content')
        self.registry.collect([], 'new-session')
        self.assertFalse(self.cache.exists())
        self.assertEqual((unrelated / 'keep.txt').read_text(), 'user content')

    def test_active_and_legacy_unpublished_selections_are_retained(self):
        self.registry.collect([], 'current-session')
        self.assertTrue(self.file.exists())
        record = self.registry.records()[0]
        record['session'] = ''
        self.registry.save(record)
        self.registry.collect([], 'new-session')
        self.assertTrue(self.file.exists())
        self.registry.retire(self.paths)
        self.registry.collect([], 'new-session')
        self.assertFalse(self.cache.exists())

    def test_changed_creation_marker_blocks_deletion(self):
        record = self.registry.records()[0]
        (self.cache / record['marker']).write_text('changed owner')
        self.registry.retire(self.paths)
        with self.assertRaises(ValueError):
            self.registry.collect([], 'current-session')
        self.assertEqual(self.file.read_bytes(), b'complete copied bytes')

    def test_directory_removal_failure_retains_proof_for_retry(self):
        self.registry.retire(self.paths)
        with patch.object(Path, 'rmdir', side_effect=PermissionError('simulated busy directory')):
            with self.assertRaises(PermissionError):
                self.registry.collect([], 'current-session')
        self.registry.collect([], 'current-session')
        self.assertFalse(self.cache.exists())

    def test_malformed_receipt_and_symlink_registry_fail_without_removing_files(self):
        record = self.registry.records()[0]
        path = self.registry.directory / (record['id'] + '.json')
        path.write_text(json.dumps({'id': None}))
        with self.assertRaises(ValueError):
            self.registry.records()
        self.assertTrue(self.file.exists())
        alias = self.root / 'alias'
        alias.symlink_to(self.registry.directory, target_is_directory=True)
        with self.assertRaises(ValueError):
            clipboard.CacheRegistry(alias).records()

    def test_import_registers_exact_owned_directory_and_keeps_original_bytes(self):
        source = io.BytesIO()
        clipboard.export_files(self.paths, source)
        source.seek(0)
        with patch.object(clipboard.tempfile, 'tempdir', str(self.root)):
            registry = clipboard.CacheRegistry()
            registry.begin_session('import-session')
            paths = clipboard.import_files(source, 'import-session')
            self.assertEqual(registry.records()[0]['paths'], paths)
            registry.retire(paths)
            registry.collect([], 'import-session')
        self.assertEqual(self.file.read_bytes(), b'complete copied bytes')
        self.assertFalse(Path(paths[0]).parent.exists())

    def test_failed_archive_is_removed_before_it_can_be_published(self):
        source = io.BytesIO()
        with tarfile.open(fileobj=source, mode='w') as archive:
            entry = tarfile.TarInfo('../outside')
            entry.size = 1
            archive.addfile(entry, io.BytesIO(b'x'))
        source.seek(0)
        with patch.object(clipboard.tempfile, 'tempdir', str(self.root)):
            clipboard.CacheRegistry().ensure_directory()
            before = set(self.root.iterdir())
            with self.assertRaises(ValueError):
                clipboard.import_files(source)
        self.assertEqual(set(self.root.iterdir()), before)

    def test_an_import_finishing_after_disconnect_releases_its_created_directory(self):
        source = io.BytesIO()
        clipboard.export_files(self.paths, source)
        source.seek(0)
        with patch.object(clipboard.tempfile, 'tempdir', str(self.root)):
            registry = clipboard.CacheRegistry()
            registry.begin_session('import-session')
            original = clipboard.extract_files
            created = []
            def disconnected(stream, root):
                created.append(root)
                paths = original(stream, root)
                registry.end_session('import-session')
                return paths
            with patch.object(clipboard, 'extract_files', side_effect=disconnected):
                with self.assertRaises(ValueError):
                    clipboard.import_files(source, 'import-session')
            self.assertFalse(created[0].exists())
            registry.collect([], 'next-session')
            self.assertEqual(registry.records(), [])
        self.assertEqual(self.file.read_bytes(), b'complete copied bytes')

    def test_an_incomplete_copy_keeps_a_live_producer_and_reclaims_a_terminated_one(self):
        record = self.registry.records()[0]
        record['pending'] = True
        self.registry.save(record)
        self.registry.collect([], 'next-session')
        self.assertTrue(self.cache.exists())
        record['producer'] = 2147483647
        self.registry.save(record)
        self.registry.collect([], 'next-session')
        self.assertFalse(self.cache.exists())


class BridgeEventLoopTests(unittest.TestCase):
    def test_wait_timeout_avoids_50ms_polling_when_idle(self):
        self.assertEqual(clipboard.bridge_wait_timeout(2, 2, True, False, 0.0, 10.0), 0.0)
        self.assertEqual(clipboard.bridge_wait_timeout(2, 2, False, False, 0.0, 10.0), 10.0)
        self.assertEqual(clipboard.bridge_wait_timeout(1, 2, False, False, 0.0, 10.0), 1.0)
        self.assertAlmostEqual(clipboard.bridge_wait_timeout(2, 2, False, True, 10.4, 10.0), 0.4, places=3)

    def test_event_driven_bridge_roundtrips_text_png_files_and_worker_eof(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            registry = clipboard.CacheRegistry(root / 'receipts')
            sample_dir = root / 'sample'
            sample_dir.mkdir()
            sample_file = sample_dir / 'hello.txt'
            sample_file.write_bytes(b'clipboard file bytes')
            sample_file_2 = sample_dir / 'guest.txt'
            sample_file_2.write_bytes(b'guest clipboard file bytes')
            registry.register([str(sample_file)], 'initial')

            stdin_r, stdin_w = os.pipe()
            stdout_r, stdout_w = os.pipe()
            stdout_file = os.fdopen(stdout_w, 'w', buffering=1)
            stdout_reader = os.fdopen(stdout_r, 'r', buffering=1)
            worker_ends = {}
            alive = {':77': True}
            display_up = {':77': True}

            class FakeProcess:
                def __init__(self, name):
                    self.name = name
                def is_alive(self):
                    return alive[self.name]
                def join(self, timeout=None):
                    pass
                def terminate(self):
                    alive[self.name] = False
                def kill(self):
                    alive[self.name] = False

            def spawn(name, _user):
                parent, child = multiprocessing.Pipe()
                worker_ends[name] = child
                return FakeProcess(name), parent

            def next_output(timeout=1.0):
                result = []
                def _read():
                    line = stdout_reader.readline()
                    if line:
                        result.append(json.loads(line))
                t = threading.Thread(target=_read, daemon=True)
                t.start()
                t.join(timeout)
                self.assertTrue(result, 'timed out waiting for bridge output')
                return result[0]

            thread = threading.Thread(
                target=clipboard.bridge,
                kwargs={
                    'displays': ((':77', 'cage-browser'),),
                    'stdin_fd': stdin_r,
                    'stdout': stdout_file,
                    'registry': registry,
                    'spawn_worker': spawn,
                    'display_exists': lambda name: display_up.get(name, False),
                    'materialize': lambda paths, _user, _session: paths,
                },
                daemon=True,
            )
            thread.start()
            try:
                hello = next_output()
                self.assertTrue(hello['hello']['available'])
                child = worker_ends[':77']

                # Text roundtrip: host -> worker -> ack, then worker -> host
                t0 = time.monotonic()
                os.write(stdin_w, (json.dumps({'text': 'host-text', 'serial': 1}) + '\n').encode())
                msg = child.recv()
                self.assertEqual(msg, {'text': 'host-text', 'serial': 1})
                child.send({'ack': 1})
                self.assertEqual(next_output(), {'ack': 1})
                child.send({'text': 'guest-text'})
                self.assertEqual(next_output(), {'text': 'guest-text'})
                self.assertLess(time.monotonic() - t0, 0.5)

                # Image (PNG) roundtrip
                t0 = time.monotonic()
                os.write(stdin_w, (json.dumps({'png': 'iVBORw0KGgo=', 'serial': 2}) + '\n').encode())
                self.assertEqual(child.recv(), {'png': 'iVBORw0KGgo=', 'serial': 2})
                child.send({'ack': 2})
                self.assertEqual(next_output(), {'ack': 2})
                child.send({'png': 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'})
                self.assertEqual(next_output()['png'], 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7')
                self.assertLess(time.monotonic() - t0, 0.5)

                # File selection roundtrip
                t0 = time.monotonic()
                os.write(stdin_w, (json.dumps({'files': [str(sample_file)], 'serial': 3}) + '\n').encode())
                self.assertTrue(child.poll(1.0))
                self.assertEqual(child.recv(), {'files': [str(sample_file)], 'serial': 3})
                child.send({'ack': 3})
                self.assertEqual(next_output(), {'ack': 3})
                child.send({'clipboard_files': []})
                child.send({'files': [str(sample_file_2)], 'source': 'cage-browser'})
                self.assertTrue(child.poll(1.0))
                reseed = child.recv()
                self.assertEqual(reseed['files'], [str(sample_file_2)])
                child.send({'ack': reseed['serial']})
                published = next_output()
                self.assertEqual(published['files'], [str(sample_file_2)])
                self.assertEqual(published['source'], 'cage')
                self.assertLess(time.monotonic() - t0, 0.5)

                # Worker pipe EOF wakes bridge immediately and announces unavailable
                t0 = time.monotonic()
                display_up[':77'] = False
                alive[':77'] = False
                child.close()
                down = next_output()
                self.assertFalse(down['hello']['available'])
                self.assertLess(time.monotonic() - t0, 0.5)
            finally:
                os.close(stdin_w)
                thread.join(timeout=2)
                self.assertFalse(thread.is_alive())
                os.close(stdin_r)
                stdout_file.close()
                stdout_reader.close()

    def test_bridge_without_files_syncs_text_and_images_and_leaves_shared_cache_alone(self):
        with tempfile.TemporaryDirectory() as td, patch.object(clipboard.tempfile, 'tempdir', td):
            # The default registry here belongs to another desktop. A bridge
            # with files would collect this record of an earlier session.
            registry = clipboard.CacheRegistry()
            cache = Path(td) / 'created'
            cache.mkdir()
            sample = cache / 'other.txt'
            sample.write_bytes(b'other desktop')
            registry.register([str(sample)], 'other-session')
            def snapshot():
                return {str(path): path.read_bytes() for path in Path(td).rglob('*') if path.is_file()}
            before = snapshot()

            stdin_r, stdin_w = os.pipe()
            stdout_r, stdout_w = os.pipe()
            stdout_file = os.fdopen(stdout_w, 'w', buffering=1)
            stdout_reader = os.fdopen(stdout_r, 'r', buffering=1)
            output = queue.Queue()
            reader = threading.Thread(target=lambda: [output.put(json.loads(line)) for line in stdout_reader], daemon=True)
            reader.start()
            parent, child = multiprocessing.Pipe()
            process = Mock()
            process.is_alive.return_value = True
            materialize = Mock()
            thread = threading.Thread(target=clipboard.bridge, kwargs={
                'displays': ((':0', 'cage'),), 'stdin_fd': stdin_r, 'stdout': stdout_file,
                'spawn_worker': lambda _name, _user: (process, parent), 'display_exists': lambda _name: True,
                'materialize': materialize, 'files': False}, daemon=True)
            thread.start()
            def host(message):
                os.write(stdin_w, (json.dumps(message) + '\n').encode())
            def worker_receives(message):
                self.assertTrue(child.poll(2), 'worker received nothing')
                self.assertEqual(child.recv(), message)
            try:
                hello = output.get(timeout=2)['hello']
                self.assertTrue(hello['available'])
                self.assertEqual(hello['formats'], ['text', 'png'])
                self.assertFalse(hello['file_release'])
                for serial, content in enumerate(({'text': 'host text'}, {'png': 'aG9zdA=='}), 1):
                    host({**content, 'serial': serial})
                    worker_receives({**content, 'serial': serial})
                    child.send({'ack': serial})
                    self.assertEqual(output.get(timeout=2), {'ack': serial})
                for content in ({'text': 'guest text'}, {'png': 'Z3Vlc3Q='}):
                    child.send(content)
                    self.assertEqual(output.get(timeout=2), content)

                # Guest files are neither checked, copied nor reported.
                child.send({'clipboard_files': [str(sample)]})
                child.send({'files': [str(sample)]})
                child.send({'text': 'after guest files'})
                self.assertEqual(output.get(timeout=2), {'text': 'after guest files'})
                materialize.assert_not_called()

                # Host files are refused before the worker; a release is ignored.
                host({'files': [str(sample)], 'serial': 3})
                self.assertIn('error', output.get(timeout=2))
                host({'release': [str(sample)]})
                host({'text': 'after host files', 'serial': 4})
                worker_receives({'text': 'after host files', 'serial': 4})
                self.assertEqual(snapshot(), before)
            finally:
                os.close(stdin_w)
                thread.join(timeout=2)
                self.assertFalse(thread.is_alive())
                os.close(stdin_r)
                stdout_file.close()
                reader.join(timeout=2)
                stdout_reader.close()
                child.close()
            self.assertTrue(parent.closed)
            self.assertEqual(snapshot(), before)


if __name__ == '__main__':
    unittest.main()
