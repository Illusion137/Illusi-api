"""python3 -m unittest agent/test_illusi_agent.py (the socket tests need Linux)."""

import http.client
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import illusi_agent as A  # noqa: E402

KEY = bytes(range(32))
ADMIN = "d808d087-67ef-4791-8d71-53bd07a27c76"


def make_agent(tmp: Path, runner=None) -> A.Agent:
    (tmp / "app" / "data" / "backups").mkdir(parents=True)
    config = A.Config(KEY, tmp / "agent.sock", {os.getuid()}, tmp / "state", tmp / "app")
    return A.Agent(config, runner or (lambda cmds, cwd, sink: (sink(json.dumps(cmds).encode()), 0)[1]))


class ValidationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.agent = make_agent(self.tmp)

    def test_signature_covers_every_part(self):
        base = A.sign(KEY, "1", "POST", "/runs", b"{}")
        self.assertNotEqual(base, A.sign(KEY, "2", "POST", "/runs", b"{}"))
        self.assertNotEqual(base, A.sign(KEY, "1", "GET", "/runs", b"{}"))
        self.assertNotEqual(base, A.sign(KEY, "1", "POST", "/ops", b"{}"))
        self.assertNotEqual(base, A.sign(KEY, "1", "POST", "/runs", b'{"a":1}'))

    def test_replay_is_refused(self):
        r = A.Replay()
        self.assertTrue(r.first_use("x", 0))
        self.assertFalse(r.first_use("x", 1))
        self.assertTrue(r.first_use("x", 1000))

    def test_unknown_op_and_bad_args(self):
        with self.assertRaises(A.BadArgs):
            self.agent.start("rm", {}, ADMIN)
        for args in ({"tag": "../../etc"}, {"tag": "a b"}, {"tag": "-rf"}, {"tag": "x", "extra": 1}, {}):
            with self.assertRaises(A.BadArgs, msg=args):
                self.agent.start("deploy", args, ADMIN)
        with self.assertRaises(A.BadArgs):
            self.agent.start("container-restart", {"service": "db"}, ADMIN)
        with self.assertRaises(A.BadArgs):
            self.agent.start("dump-inspect", {"file": "../illusi-x.dump"}, ADMIN)
        with self.assertRaises(A.BadArgs):
            self.agent.start("dump-inspect", {"file": "illusi-missing.dump"}, ADMIN)
        with self.assertRaises(A.BadArgs):
            self.agent.start("docker-ps", {"x": 1}, ADMIN)

    def test_commands_are_argument_lists_under_app_dir(self):
        run = self.agent.start("deploy", {"tag": "abc1234"}, ADMIN)
        run.done.wait(5)
        cmds = json.loads(run.output)
        self.assertEqual(cmds, [[str(self.tmp / "app" / "scripts" / "deploy.sh"), "abc1234"]])
        (self.tmp / "app" / "data" / "backups" / "illusi-2026.dump.gpg").write_bytes(b"x")
        run = self.agent.start("dump-inspect", {"file": "illusi-2026.dump.gpg"}, ADMIN)
        run.done.wait(5)
        cmds = json.loads(run.output)
        self.assertEqual(cmds[0][-2:], ["decrypt", str(self.tmp / "app" / "data" / "backups" / "illusi-2026.dump.gpg")])
        self.assertEqual(cmds[1][-3:], ["db", "pg_restore", "--list"])

    def test_changes_run_one_at_a_time(self):
        release = threading.Event()
        agent = make_agent(Path(tempfile.mkdtemp()), lambda c, cwd, sink: (release.wait(5), 0)[1])
        first = agent.start("backup", {}, ADMIN)
        with self.assertRaises(A.Busy):
            agent.start("deploy", {"tag": "v1"}, ADMIN)
        agent.start("docker-ps", {}, ADMIN)  # reads still run
        release.set()
        first.done.wait(5)
        agent.start("deploy", {"tag": "v1"}, ADMIN).done.wait(5)

    def test_rollback_goes_to_the_previous_good_tag(self):
        (self.tmp / "app" / ".env.deploy").write_text("API_TAG=v3\n")
        for tag, ok in (("v1", 0), ("v2", 0), ("v9", 1), ("v3", 0)):
            agent = self.agent
            agent.runner = lambda c, cwd, sink, ok=ok: ok
            agent.start("deploy", {"tag": tag}, ADMIN).done.wait(5)
        self.assertEqual(self.agent.previous_tag(), "v2")
        run = self.agent.start("rollback", {}, ADMIN)
        self.assertEqual(run.args["_tag"], "v2")
        run.done.wait(5)

    def test_history_survives_a_restart(self):
        self.agent.start("backup", {}, ADMIN).done.wait(5)
        again = A.Agent(self.agent.config, self.agent.runner)
        self.assertEqual([again.runs[i].op for i in again.order], ["backup"])
        self.assertTrue(again.output_of(again.runs[again.order[0]]))

    def test_pipeline_pipes_and_reports_the_failing_exit(self):
        out = bytearray()
        code = A.run_pipeline([["printf", "a\\nb\\n"], ["grep", "b"]], Path("/"), out.extend)
        self.assertEqual((code, bytes(out)), (0, b"b\n"))
        out = bytearray()
        code = A.run_pipeline([["sh", "-c", "echo oops >&2; exit 3"]], Path("/"), out.extend)
        self.assertEqual((code, bytes(out)), (3, b"oops\n"))


class UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__("localhost")
        self.path_ = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(self.path_)


@unittest.skipUnless(sys.platform == "linux", "SO_PEERCRED is Linux-only")
class SocketTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.agent = make_agent(self.tmp)
        A.Handler.agent = self.agent
        self.server = A.Server(str(self.agent.config.socket_path), A.Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def call(self, method, path, body=b"", ts=None, sig=None, admin=ADMIN):
        ts = ts or str(time.time())
        conn = UnixHTTPConnection(str(self.agent.config.socket_path))
        conn.request(method, path, body=body, headers={
            "x-agent-timestamp": ts, "x-agent-admin": admin,
            "x-agent-signature": sig or A.sign(KEY, ts, method, path, body), "content-type": "application/json",
        })
        res = conn.getresponse()
        return res.status, json.loads(res.read())

    def test_signed_request_runs(self):
        status, body = self.call("POST", "/runs", json.dumps({"op": "docker-ps"}).encode())
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "ok")
        self.assertEqual(self.call("GET", f"/runs/{body['id']}")[0], 404)  # quick reads aren't kept
        status, body = self.call("POST", "/runs", json.dumps({"op": "backup"}).encode())
        self.assertIn(status, (200, 202))
        self.agent.runs[body["id"]].done.wait(5)
        status, body = self.call("GET", f"/runs/{body['id']}?offset=0")
        self.assertEqual((status, body["status"]), (200, "ok"))
        self.assertEqual([r["op"] for r in self.call("GET", "/runs")[1]["runs"]], ["backup"])

    def test_refusals(self):
        self.assertEqual(self.call("GET", "/ops", sig="0" * 64)[0], 401)
        self.assertEqual(self.call("GET", "/ops", ts=str(time.time() - 120))[0], 401)
        ts = str(time.time())
        sig = A.sign(KEY, ts, "GET", "/ops", b"")
        self.assertEqual(self.call("GET", "/ops", ts=ts, sig=sig)[0], 200)
        self.assertEqual(self.call("GET", "/ops", ts=ts, sig=sig)[0], 401)  # replay
        self.assertEqual(self.call("GET", "/ops", admin="root")[0], 400)
        self.assertEqual(self.call("POST", "/runs", json.dumps({"op": "deploy", "args": {"tag": "$(id)"}}).encode())[0], 400)

    def test_peer_uid_is_checked(self):
        self.agent.config.allowed_uids = {os.getuid() + 12345}
        self.assertEqual(self.call("GET", "/ops")[0], 403)


if __name__ == "__main__":
    unittest.main()
