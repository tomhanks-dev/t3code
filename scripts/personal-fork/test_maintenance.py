"""Exercise cohort safety with simulated hosts and real read-only SQLite reads."""

import contextlib
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import patch

import host
import manage
import layout
import subprocess


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.config = {"hosts": [{"id": "mac", "transport": "local", "installed_record": str(self.root / "INSTALLED_COMMIT")},
                                 {"id": "ubuntu", "transport": "ssh"}]}
        self.target = "b" * 40
        self.old = "a" * 40
        self.operations = []
        self.busy = {}
        self.unready = set()
        self.runs = {}
        self.results = {}
        self.fail = None
        self.installed = {h["id"]: self.old for h in self.config["hosts"]}
        self.running = {h["id"]: True for h in self.config["hosts"]}
        for target, value in (("ROOT", self.root), ("STATE", self.root)):
            p = patch.object(manage, target, value)
            p.start()
            self.addCleanup(p.stop)
        for target, value in (("inventory", lambda: self.config), ("host_call", self.host_call)):
            p = patch.object(manage, target, value)
            p.start()
            self.addCleanup(p.stop)
        self.write_pending()
        host.atomic_json(self.root / "idle-observation.json", {"commit": self.target, "inventory_sha256": manage.fingerprint(self.config), "at": time.time() - 120})

    def write_pending(self, **fields):
        host.atomic_json(self.root / "pending.json", {"commit": self.target, "inventory_sha256": manage.fingerprint(self.config), **fields})

    def host_call(self, h, operation, *args):
        name = h["id"]
        self.operations.append((name, operation))
        if self.fail == (name, operation):
            raise RuntimeError("simulated host failure")
        if operation == "probe":
            return {"id": name, "busy": self.busy.get(name, {}), "installed": self.installed[name], "target_ready": name not in self.unready, "running": self.running[name]}
        if operation in ("stop", "stopped-check", "backup", "activate", "restore-before-start") and self.busy.get(name):
            self.assertEqual(args[-1], "restart")
        if operation == "stop":
            self.running[name] = False
            return self.runs.get(name, [])
        elif operation == "recovery":
            self.assertTrue(all(self.running.values()))
            self.assertEqual(json.loads(args[0]), self.runs[name])
            return self.results[name]
        elif operation == "activate":
            self.installed[name] = args[0]
        elif operation == "restore-before-start":
            self.installed[name] = args[1]
        elif operation == "start":
            self.running[name] = True
        elif operation == "verify":
            if self.installed[name] != args[0] or not self.running[name]:
                raise AssertionError("Incorrect cohort state")
            return {"installed": self.installed[name], "running": True}
        elif operation == "backup":
            return "/recovery/snapshot.sqlite"

    def deploy(self):
        with contextlib.redirect_stdout(io.StringIO()):
            manage.deploy()

    def test_bootstrap_accepts_only_the_recorded_initial_installations(self):
        self.installed['ubuntu'] = 'official:0.1.7'
        for entry in self.config['hosts']:
            entry['bootstrap'] = {'installed': self.installed[entry['id']]}
        self.write_pending()
        host.atomic_json(self.root / 'idle-observation.json', {'commit': self.target, 'inventory_sha256': manage.fingerprint(self.config), 'at': time.time() - 120})
        self.deploy()
        self.assertEqual(set(self.installed.values()), {self.target})

    def test_matching_markers_do_not_complete_an_unhealthy_deployment(self):
        self.installed = {identity: self.target for identity in self.installed}
        self.fail = ('ubuntu', 'verify')
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertTrue((self.root / 'pending.json').exists())
        self.assertFalse((self.root / 'last-deployment.json').exists())

    def test_busy_host_postpones_everyone(self):
        self.busy["ubuntu"] = {"turns": 1}
        self.deploy()
        self.assertEqual(self.operations, [("mac", "probe"), ("ubuntu", "probe")])
        self.assertFalse((self.root / "deployment.json").exists())
        self.assertFalse((self.root / "idle-observation.json").exists())

    def test_busy_deadline_retains_backups_and_reports_only_unconfirmed_runs(self):
        self.write_pending(queued_at="2026-01-01T01:00:00+01:00")
        self.busy["ubuntu"] = {"runs": 2, "turns": 1, "application_subprocesses": 4}
        active = dict(thread="one", run="active", status="running")
        queued = dict(thread="two", run="queued", status="queued")
        self.runs["ubuntu"] = [active, queued]
        self.results["ubuntu"] = [dict(active, outcome="resumed", current="running"),
                                  dict(queued, outcome="queued", current="queued")]
        with patch.object(manage.time, "time", return_value=1767225600 + 1799):
            self.deploy()
        self.assertFalse(any(op == "stop" for _, op in self.operations))
        with (patch.object(manage.time, "time", return_value=1767225600 + 1800),
              patch.object(manage, "RECOVERY_WAIT_SECONDS", 0), patch.object(manage, "report_restart")):
            self.deploy()
        report = json.loads((self.root / "recovery" / (self.target + ".json")).read_text())
        self.assertEqual(report["mode"], "restart")
        self.assertEqual(report["review"], [dict(self.results["ubuntu"][1], host="ubuntu")])
        ops = [op for _, op in self.operations]
        self.assertEqual(ops[:ops.index("activate")].count("backup"), 2)
        self.assertEqual(ops[:ops.index("recovery")].count("verify"), 2)

    def test_restart_deadline_cannot_bypass_missing_artifact_or_backup_space(self):
        self.write_pending(queued_at="2000-01-01T00:00:00Z")
        self.unready.add("ubuntu")
        self.deploy()
        self.unready.clear()
        self.fail = ("ubuntu", "check-backup-space")
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertFalse(any(op == "stop" for _, op in self.operations))
        self.assertFalse((self.root / "deployment.json").exists())

    def test_recovery_read_failure_does_not_undo_verified_install(self):
        self.write_pending(queued_at="2000-01-01T00:00:00Z")
        self.runs["mac"] = [dict(thread="one", run="active", status="running")]
        self.fail = ("mac", "recovery")
        with patch.object(manage, "RECOVERY_WAIT_SECONDS", 0), patch.object(manage, "report_restart"):
            self.deploy()
        report = json.loads((self.root / "last-deployment.json").read_text())
        self.assertEqual(report["phase"], "complete")
        self.assertEqual(report["review"][0]["current"], "unavailable")
        self.assertEqual(set(self.installed.values()), {self.target})

    def test_unreachable_host_never_stops_other_host(self):
        self.fail = ("ubuntu", "probe")
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertTrue(all(self.running.values()))
        self.assertEqual(set(self.installed.values()), {self.old})

    def test_first_idle_observation_does_not_cut_over(self):
        (self.root / "idle-observation.json").unlink()
        self.deploy()
        self.assertTrue(all(self.running.values()))
        self.assertTrue((self.root / "pending.json").exists())

    def test_all_hosts_stopped_before_any_activation_and_all_activated_before_start(self):
        self.deploy()
        ops = [operation for _, operation in self.operations]
        self.assertLess(max(i for i, op in enumerate(ops) if op == "stop"), ops.index("activate"))
        self.assertLess(max(i for i, op in enumerate(ops) if op == "activate"), ops.index("start"))
        self.assertEqual(set(self.installed.values()), {self.target})
        self.assertFalse((self.root / "pending.json").exists())
        self.assertEqual(json.loads((self.root / "last-deployment.json").read_text())["phase"], "complete")

    def test_new_queued_work_after_stop_preserves_old_binaries(self):
        self.fail = ("ubuntu", "stopped-check")
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertEqual(set(self.installed.values()), {self.old})
        self.assertTrue(all(self.running.values()))
        self.assertTrue((self.root / "deployment.json").exists())

    def test_partial_activation_restores_cohort_before_start_and_journal_blocks_retry(self):
        self.fail = ("ubuntu", "activate")
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertTrue(all(self.running.values()))
        self.assertEqual(set(self.installed.values()), {self.old})
        self.operations.clear()
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertEqual(self.operations, [])

    def test_start_failure_never_rolls_back_migratable_binaries(self):
        self.fail = ("ubuntu", "start")
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertEqual(set(self.installed.values()), {self.target})
        self.assertTrue(self.running["mac"])
        self.assertIn(("mac", "verify"), self.operations)
        self.assertEqual(json.loads((self.root / "deployment.json").read_text())["phase"], "starting")
        self.assertTrue((self.root / "pending.json").exists())

    def test_inventory_changed_after_build_cannot_cut_over(self):
        self.config["hosts"].append({"id": "new-host", "transport": "ssh"})
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertEqual(self.operations, [])

    def test_existing_split_cohort_cannot_cut_over(self):
        self.installed["ubuntu"] = "c" * 40
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.assertTrue(all(self.running.values()))


class ServiceTest(unittest.TestCase):
    def test_only_upgrade_the_managed_unit_and_keep_custom_settings(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(Path, "home", return_value=Path(directory)):
            settings = dict(service="personal.service", install_root="/app", home="/data")
            with patch.object(host, "run", return_value="mixed") as run:
                unit = host.configure_service(settings)
                expected = unit.read_text()
                self.assertIn("KillMode=mixed\n", expected)
                unit.write_text(expected.replace("KillMode=mixed\n", ""))
                host.configure_service(settings)
                self.assertEqual(unit.read_text(), expected)
                self.assertFalse(any("stop" in call.args or "restart" in call.args for call in run.call_args_list))
                custom = expected + "# other changes\n"
                unit.write_text(custom)
                with self.assertRaisesRegex(RuntimeError, "Existing service differs"):
                    host.configure_service(settings)
                self.assertEqual(unit.read_text(), custom)


class DatabaseGuardTest(unittest.TestCase):
    def test_restart_preserves_busy_database_and_matches_only_exact_continuations(self):
        with tempfile.TemporaryDirectory() as directory:
            settings = {"home": directory}
            database = Path(directory) / "userdata/statev2.sqlite"
            database.parent.mkdir()
            with contextlib.closing(sqlite3.connect(database)) as db:
                db.executescript("""
                    CREATE TABLE orchestration_v2_projection_runs
                        (thread_id, run_id, status, completed_at, ordinal, payload_json);
                    CREATE TABLE orchestration_v2_projection_provider_turns (completed_at);
                    CREATE TABLE orchestration_v2_effect_outbox (status);
                    CREATE TABLE orchestration_v2_projection_runtime_requests (resolved_at, status);
                    CREATE TABLE scheduled_task_webhook_pending (state);
                    INSERT INTO orchestration_v2_projection_runs VALUES
                        ('a','one','running',NULL,1,'{}'), ('b','two','running',NULL,1,'{}'),
                        ('c','three','queued',NULL,1,'{}');
                """)
            before = database.read_bytes()
            with patch.object(host, "runtime", return_value=(1, 1, {})):
                with self.assertRaisesRegex(RuntimeError, "must be stopped"):
                    host.backup(settings, "new", "restart")
            with patch.object(host, "runtime", return_value=(None, None, {})):
                with self.assertRaisesRegex(RuntimeError, "Queued work"):
                    host.stopped_check(settings)
                runs = host.stopped_check(settings, "restart")
                snapshot = host.backup(settings, "new", "restart")
            self.assertEqual(database.read_bytes(), before)
            with contextlib.closing(sqlite3.connect(snapshot)) as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM orchestration_v2_projection_runs").fetchone()[0], 3)
            with contextlib.closing(sqlite3.connect(database)) as db:
                db.executescript("""
                    INSERT INTO orchestration_v2_projection_runs VALUES
                        ('a','retry','running',NULL,2,'{"restartContinuationOfRunId":"one"}'),
                        ('b','other','completed',3,2,'{"restartContinuationOfRunId":"different"}');
                """)
            outcomes = host.recovery(settings, json.dumps(runs))
            self.assertEqual([r["outcome"] for r in outcomes], ["resumed", "unconfirmed", "queued"])

    def test_real_database_detects_queued_work_and_imminent_schedules(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "state.sqlite"
            c = sqlite3.connect(database)
            try:
                for table in ["orchestration_v2_projection_runs", "orchestration_v2_projection_provider_turns"]:
                    c.execute(f"CREATE TABLE {table} (completed_at TEXT)")
                c.executescript("""
                    CREATE TABLE orchestration_v2_effect_outbox (status TEXT);
                    CREATE TABLE orchestration_v2_projection_runtime_requests (resolved_at TEXT, status TEXT);
                    CREATE TABLE scheduled_task_webhook_pending (state TEXT);
                    CREATE TABLE scheduled_tasks (enabled INTEGER, last_run_status TEXT, next_run_at TEXT);
                    INSERT INTO orchestration_v2_projection_runs VALUES (NULL);
                    INSERT INTO orchestration_v2_effect_outbox VALUES ('pending');
                    INSERT INTO scheduled_tasks VALUES (1,'succeeded',datetime('now','+1 minute'));
                """)
                c.commit()
                self.assertEqual(host.database_busy(database), {"runs": 1, "effects": 1, "schedules": 1})
                self.assertEqual(host.database_busy(database, include_schedules=False), {"runs": 1, "effects": 1})
            finally:
                c.close()

    def test_unknown_schema_fails_closed_and_reader_never_changes_data(self):
        with tempfile.TemporaryDirectory() as directory:
            database = Path(directory) / "state.sqlite"
            with sqlite3.connect(database) as c:
                c.execute("CREATE TABLE sentinel (value TEXT)")
                c.execute("INSERT INTO sentinel VALUES ('preserve')")
            c.close()
            before = database.read_bytes()
            with self.assertRaises(sqlite3.OperationalError):
                host.database_busy(database)
            self.assertEqual(database.read_bytes(), before)


class InfrastructureTest(unittest.TestCase):
    def linux_busy(self, proc, rows):
        settings = dict(id='linux', home='/t3', platform='linux', health_url='local', environment_id='test')
        response = io.BytesIO(b'{"environmentId":"test"}')
        response.status = 200
        with (
            patch.object(host, 'PROC', proc),
            patch.object(host, 'runtime', return_value=(1, 1, rows)),
            patch.object(host, 'database_busy', return_value={}),
            patch.object(host, 'installed', return_value='old'),
            patch.object(host.urllib.request, 'urlopen', return_value=response),
        ):
            return host.probe(settings)['busy']

    def test_linux_process_launcher_does_not_hide_work_or_other_executables(self):
        with tempfile.TemporaryDirectory() as directory:
            proc = Path(directory)
            binary = '/t3/releases/verified/t3'
            command = f'{binary}\0__process-launcher\0'
            rows = {1: (0, binary), 2: (1, binary)}
            for pid in (1, 2, 3):
                process = proc / str(pid)
                process.mkdir()
                (process / 'exe').symlink_to(binary)
                (process / 'cmdline').write_text(command)
            busy = {'application_subprocesses': 1}
            self.assertEqual(self.linux_busy(proc, rows), {})
            rows[3] = (2, '/bin/sh')
            self.assertEqual(self.linux_busy(proc, rows), busy)
            rows[3] = (2, binary)
            self.assertEqual(self.linux_busy(proc, rows), busy)
            del rows[3]
            for args in (command + '--extra\0', command + '\0', f'{binary}\0serve\0'):
                (proc / '2/cmdline').write_text(args)
                self.assertEqual(self.linux_busy(proc, rows), busy)
            (proc / '2/cmdline').unlink()
            self.assertEqual(self.linux_busy(proc, rows), busy)
            (proc / '2/cmdline').write_text(command)
            (proc / '2/exe').unlink()
            (proc / '2/exe').symlink_to('/other/t3')
            self.assertEqual(self.linux_busy(proc, rows), busy)
            rows[2] = (1, '/other/t3')
            (proc / '2/cmdline').write_text('/other/t3\0__process-launcher\0')
            self.assertEqual(self.linux_busy(proc, rows), busy)

    def test_only_an_empty_offline_t3_preview_can_stay_resident(self):
        for version in ('157.0.8103.38', '158.0.8127.88', '158.0.8127.89', '159.0.8154.112', '159.0.8154.113'):
            with self.subTest(version=version):
                self.check_preview(version)

    def check_preview(self, version):
        with tempfile.TemporaryDirectory() as directory:
            proc = Path(directory)
            chrome = f'/t3/tools/chrome-headless-shell/linux64/{version}/chrome-headless-shell'
            launch = ('--headless --disable-gpu --force-device-scale-factor=2 '
                      '--disable-blink-features=AutomationControlled '
                      '--user-data-dir=/t3/userdata/server-browser/profiles/default '
                      '--remote-debugging-pipe about:blank')
            if version.startswith(('158.', '159.')):
                launch = f'--user-agent=Mozilla/5.0 Chrome/{version.split(".")[0]}.0.0.0 ' + launch
            rows = {1: (0, '/t3/server'), 2: (1, chrome), 3: (2, chrome), 4: (3, chrome), 5: (2, chrome)}
            (proc / 'net').mkdir()
            (proc / 'net/unix').write_text('header\n0 0 0 0 0 0 123\n')
            (proc / 'net/netlink').write_text('header\n')
            for pid, args in [(2, launch), (3, '--type=zygote'), (4, '--type=gpu-process'),
                              (5, '--type=utility --utility-sub-type=network.mojom.NetworkService')]:
                process = proc / str(pid)
                (process / 'fd').mkdir(parents=True)
                (process / 'fd/0').symlink_to('socket:[123]')
                (process / 'cmdline').write_text(f'{chrome} {args}\0')

            def busy():
                return self.linux_busy(proc, rows)

            if version not in ('158.0.8127.88', '159.0.8154.112'):
                self.assertTrue(busy())
                return
            self.assertEqual(busy(), {})
            for target in ('socket:[456]', '/tmp/playwright-artifacts/transfer',
                           '/t3/userdata/server-browser/profiles/default/Default/file.crdownload'):
                (proc / '4/fd/1').symlink_to(target)
                self.assertTrue(busy(), target)
                (proc / '4/fd/1').unlink()
            rows[6] = (3, chrome)
            (proc / '6/fd').mkdir(parents=True)
            (proc / '6/fd/0').symlink_to('socket:[123]')
            for role in ('renderer', 'unknown', 'utility --utility-sub-type=unknown'):
                (proc / '6/cmdline').write_text(f'{chrome} --type={role}\0')
                self.assertTrue(busy(), role)
            (proc / '6/cmdline').write_text(f'{chrome} --type=utility --utility-sub-type=audio.mojom.AudioService\0')
            self.assertEqual(busy(), {})
            rows[6] = (3, '/bin/sh')
            self.assertTrue(busy())
            del rows[6]
            (proc / '2/cmdline').write_text(f"{chrome} {launch.replace('default', 'other')}\0")
            self.assertTrue(busy())
            (proc / '2/cmdline').write_text(f'{chrome} {launch}\0')
            (proc / 'net/unix').unlink()
            self.assertTrue(busy())

    def test_configured_mcp_script_is_allowed_but_other_node_work_still_blocks(self):
        value = {'infrastructure_commands': [{'executable': '/opt/node', 'arguments': ['/tools/mcp.js']}]}
        with patch.object(host.sys, 'platform', 'darwin'), patch.object(host, 'run', return_value='/opt/node /tools/mcp.js'):
            self.assertTrue(host.infrastructure(value, 100, '/opt/node'))
        with patch.object(host.sys, 'platform', 'darwin'), patch.object(host, 'run', return_value='/opt/node /projects/dev-server.js'):
            self.assertFalse(host.infrastructure(value, 100, '/opt/node'))
        self.assertFalse(host.infrastructure(value, 100, '/bin/zsh'))


class BootstrapHostTest(unittest.TestCase):
    def test_initial_mac_activation_and_prestart_restore_preserve_the_dev_app(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            commit = 'b' * 40
            app = root / 'Applications/Personal.app'
            staging = root / 'staging'
            target = staging / commit / 'T3 Code (Personal).app'
            target.mkdir(parents=True)
            (target / 'binary').write_text('new')
            host.atomic_json(host.manifest_path(target), host.artifact_manifest(target))
            value = {'platform': 'mac', 'app': str(app), 'home': str(root / 'home'),
                     'stage_root': str(staging), 'bootstrap': {'installed': 'development'}}
            with patch.object(host, 'stopped_check'), patch.object(host, 'target_ready', return_value=True):
                host.activate(value, commit)
                self.assertTrue(app.exists())
                self.assertTrue(host.artifact_valid(app))
                host.restore_before_start(value, commit, 'development')
            self.assertFalse(app.exists())
            self.assertTrue((staging / commit / 'failed.app').exists())
            self.assertEqual(host.installed(value), 'development')


class ArtifactTest(unittest.TestCase):
    def test_seal_detects_modified_added_and_retargeted_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 't3').write_text('immutable binary')
            (root / 'current').symlink_to('t3')
            host.atomic_json(root / 'MAINTENANCE_MANIFEST.json', host.artifact_manifest(root))
            self.assertTrue(host.artifact_valid(root))
            (root / 't3').write_text('modified')
            self.assertFalse(host.artifact_valid(root))


class LayoutTest(unittest.TestCase):
    def test_worktree_resolves_the_same_canonical_local_state(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            repo, worktree = base / "canonical", base / "feature"
            def git(*args):
                return subprocess.run(["git", *args], check=True, capture_output=True, text=True)
            git("init", "-b", "personal", str(repo))
            git("-C", str(repo), "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture")
            git("-C", str(repo), "worktree", "add", "--detach", str(worktree))
            self.assertEqual(layout.shared_root(repo), repo.resolve())
            self.assertEqual(layout.shared_root(worktree), repo.resolve())

    def test_missing_inventory_blocks_release_instead_of_assuming_local_only(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(manage, "LOCAL", Path(directory)):
            with self.assertRaisesRegex(RuntimeError, "Host inventory missing"):
                manage.inventory()


if __name__ == "__main__":
    unittest.main()
