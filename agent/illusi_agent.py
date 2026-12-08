#!/usr/bin/env python3
"""illusi-agent: the host operations the admin dashboard may ask for, and nothing else.

Runs on the VPS as the app user under systemd (scripts/preinstall.sh installs it). The API and dashboard containers
never get the Docker socket; the dashboard talks to this instead, over a Unix socket in a directory mounted into the
dashboard container alone.

Every request must pass all of:
  - peer credentials (SO_PEERCRED): the connecting process's uid is in AGENT_ALLOWED_UIDS
  - an HMAC-SHA256 signature with AGENT_KEY over timestamp, method, path and body; at most 60 s old, never reused
  - a rate limit (60 requests a minute, 6 operations that change something)
Operations come from a fixed table with validated arguments. Commands run as argument lists (never a shell string),
from APP_DIR, with paths built here (never taken from a request). Operations that change something run one at a
time. Every request is logged to stdout (journald) with the admin's id.

Standard library only: the host has Python 3 and nothing else of ours.

Environment (/etc/illusi-agent.env):
  AGENT_KEY            hex, at least 32 bytes; the dashboard's AGENT_KEY
  AGENT_SOCKET         /run/illusi-agent/agent.sock
  AGENT_ALLOWED_UIDS   comma-separated uids allowed to connect (the dashboard container's user: 1000)
  AGENT_STATE_DIR      /var/lib/illusi-agent (run history and output)
  APP_DIR              /opt/illusi
  DATA_DIR             the app's DATA_DIR (backups are under it)
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import signal
import socket
import socketserver
import struct
import subprocess
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qs, urlsplit

MAX_SKEW_S = 60
MAX_BODY = 16 * 1024
MAX_OUTPUT = 2 * 1024 * 1024
KEEP_RUNS = 200
QUICK_WAIT_S = 30

TAG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
DUMP_RE = re.compile(r"^illusi-[A-Za-z0-9._-]{1,100}\.dump(\.gpg)?$")
SERVICE_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
RUN_ID_RE = re.compile(r"^[0-9a-f]{16}$")
ADMIN_RE = re.compile(r"^[0-9a-fA-F-]{36}$")

# Compose services an admin may restart from the dashboard (not db: restarting it drops every connection).
RESTARTABLE = {"api", "worker", "analyzer", "dashboard", "nginx"}


def log(event: str, **fields: object) -> None:
    print(json.dumps({"time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, **fields}), flush=True)


@dataclass
class Config:
    key: bytes
    socket_path: Path
    allowed_uids: set[int]
    state_dir: Path
    app_dir: Path

    @staticmethod
    def from_env(env: dict[str, str] | None = None) -> "Config":
        env = dict(os.environ) if env is None else env
        key = bytes.fromhex(env.get("AGENT_KEY", ""))
        if len(key) < 32:
            raise SystemExit("AGENT_KEY must be at least 32 bytes of hex")
        uids = {int(u) for u in env.get("AGENT_ALLOWED_UIDS", "1000").split(",") if u.strip()}
        return Config(
            key=key,
            socket_path=Path(env.get("AGENT_SOCKET", "/run/illusi-agent/agent.sock")),
            allowed_uids=uids,
            state_dir=Path(env.get("AGENT_STATE_DIR", "/var/lib/illusi-agent")),
            app_dir=Path(env.get("APP_DIR", "/opt/illusi")),
        )


def sign(key: bytes, timestamp: str, method: str, path: str, body: bytes) -> str:
    message = b"\n".join([timestamp.encode(), method.encode(), path.encode(), body])
    return hmac.new(key, message, hashlib.sha256).hexdigest()


class Replay:
    """Signatures seen in the last few minutes: each one works once."""

    def __init__(self, ttl_s: int = 2 * MAX_SKEW_S + 10):
        self.ttl = ttl_s
        self.seen: dict[str, float] = {}
        self.lock = threading.Lock()

    def first_use(self, sig: str, now: float) -> bool:
        with self.lock:
            for k in [k for k, t in self.seen.items() if now - t > self.ttl]:
                del self.seen[k]
            if sig in self.seen:
                return False
            self.seen[sig] = now
            return True


class RateLimit:
    def __init__(self, per_minute: int):
        self.per_minute = per_minute
        self.hits: deque[float] = deque()
        self.lock = threading.Lock()

    def allow(self, now: float) -> bool:
        with self.lock:
            while self.hits and now - self.hits[0] > 60:
                self.hits.popleft()
            if len(self.hits) >= self.per_minute:
                return False
            self.hits.append(now)
            return True


# --- operations -------------------------------------------------------------------------------------------------


class BadArgs(Exception):
    pass


@dataclass
class Op:
    name: str
    description: str
    mutates: bool
    # Validates the request's args and returns the commands to run, piped one into the next.
    build: Callable[["Agent", dict], list[list[str]]]
    args: dict[str, str] = field(default_factory=dict)
    quick: bool = False


def no_args(args: dict) -> None:
    if args:
        raise BadArgs("takes no arguments")


def string_arg(args: dict, name: str, pattern: re.Pattern[str]) -> str:
    extra = set(args) - {name}
    if extra:
        raise BadArgs(f"unexpected arguments: {sorted(extra)}")
    value = args.get(name)
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise BadArgs(f"{name} is missing or invalid")
    return value


def script(agent: "Agent", name: str, *args: str) -> list[str]:
    return [str(agent.config.app_dir / "scripts" / name), *args]


def op_docker_ps(agent: "Agent", args: dict) -> list[list[str]]:
    no_args(args)
    return [["docker", "ps", "-a", "--filter", f"label=com.docker.compose.project={agent.compose_project()}", "--format", "{{json .}}"]]


def op_docker_stats(agent: "Agent", args: dict) -> list[list[str]]:
    no_args(args)
    return [["docker", "stats", "--no-stream", "--format", "{{json .}}"]]


def op_container_logs(agent: "Agent", args: dict) -> list[list[str]]:
    service = string_arg(args, "service", SERVICE_RE)
    return [script(agent, "compose.sh", "logs", "--no-color", "--timestamps", "--tail", "300", service)]


def op_container_restart(agent: "Agent", args: dict) -> list[list[str]]:
    service = string_arg(args, "service", SERVICE_RE)
    if service not in RESTARTABLE:
        raise BadArgs(f"{service} can't be restarted from here")
    return [script(agent, "compose.sh", "restart", service)]


def op_backup(agent: "Agent", args: dict) -> list[list[str]]:
    no_args(args)
    return [script(agent, "backup.sh")]


def op_backup_list(agent: "Agent", args: dict) -> list[list[str]]:
    no_args(args)
    return [script(agent, "backup.sh", "list")]


def op_restore_test(agent: "Agent", args: dict) -> list[list[str]]:
    no_args(args)
    return [script(agent, "restore-test.sh", "--local")]


def op_dump_inspect(agent: "Agent", args: dict) -> list[list[str]]:
    file = string_arg(args, "file", DUMP_RE)
    path = agent.backups_dir() / file
    if not path.is_file():
        raise BadArgs("no such dump")
    restore = script(agent, "compose.sh", "exec", "-T", "db", "pg_restore", "--list")
    if file.endswith(".gpg"):
        return [script(agent, "backup.sh", "decrypt", str(path)), restore]
    return [["cat", str(path)], restore]


def op_deploy(agent: "Agent", args: dict) -> list[list[str]]:
    tag = string_arg(args, "tag", TAG_RE)
    return [script(agent, "deploy.sh", tag)]


def op_rollback(agent: "Agent", args: dict) -> list[list[str]]:
    no_args(args)
    previous = agent.previous_tag()
    if not previous:
        raise BadArgs("no earlier successful deploy to roll back to")
    return [script(agent, "deploy.sh", previous)]


OPS: dict[str, Op] = {op.name: op for op in [
    Op("docker-ps", "Containers of this app", False, op_docker_ps, quick=True),
    Op("docker-stats", "CPU, memory and I/O per container", False, op_docker_stats, quick=True),
    Op("container-logs", "The last 300 lines of a service's container logs", False, op_container_logs, {"service": "compose service"}, quick=True),
    Op("container-restart", "Restart one service's containers", True, op_container_restart, {"service": "compose service"}),
    Op("backup", "Back up the database now (scripts/backup.sh)", True, op_backup),
    Op("backup-list", "Dumps here and in the bucket", False, op_backup_list, quick=True),
    Op("restore-test", "Restore the newest local dump into a throwaway Postgres and compare", True, op_restore_test),
    Op("dump-inspect", "A dump's table of contents (pg_restore --list)", False, op_dump_inspect, {"file": "dump file name"}),
    Op("deploy", "Deploy an image tag (scripts/deploy.sh)", True, op_deploy, {"tag": "image tag"}),
    Op("rollback", "Deploy the previous successfully deployed tag", True, op_rollback),
]}


# --- runs --------------------------------------------------------------------------------------------------------


@dataclass
class Run:
    id: str
    op: str
    args: dict
    admin: str
    started_at: float
    status: str = "running"  # running, ok, failed
    code: int | None = None
    finished_at: float | None = None
    output: bytearray = field(default_factory=bytearray)
    truncated: bool = False
    recorded: bool = True
    done: threading.Event = field(default_factory=threading.Event)

    def meta(self) -> dict:
        return {
            "id": self.id, "op": self.op, "args": self.args, "admin": self.admin, "status": self.status, "code": self.code,
            "started_at": self.started_at, "finished_at": self.finished_at, "bytes": len(self.output), "truncated": self.truncated,
        }

    def append(self, chunk: bytes) -> None:
        room = MAX_OUTPUT - len(self.output)
        if room <= 0:
            self.truncated = True
            return
        self.output += chunk[:room]
        if len(chunk) > room:
            self.truncated = True


class Agent:
    def __init__(self, config: Config, runner: Callable[[list[list[str]], Path, Callable[[bytes], None]], int] | None = None):
        self.config = config
        self.runs: dict[str, Run] = {}
        self.order: deque[str] = deque()
        self.lock = threading.Lock()
        self.mutating: Run | None = None
        self.runner = runner or run_pipeline
        self.replay = Replay()
        self.requests = RateLimit(60)
        self.changes = RateLimit(6)
        (config.state_dir / "runs").mkdir(parents=True, exist_ok=True)
        self.load_history()

    # paths and state

    def compose_project(self) -> str:
        return os.environ.get("COMPOSE_PROJECT_NAME") or "illusi"  # compose.yaml's `name:`

    def backups_dir(self) -> Path:
        data = os.environ.get("DATA_DIR") or str(self.config.app_dir / "data")
        return Path(data if os.path.isabs(data) else self.config.app_dir / data) / "backups"

    def history_file(self) -> Path:
        return self.config.state_dir / "runs.jsonl"

    def load_history(self) -> None:
        try:
            lines = self.history_file().read_text().splitlines()[-KEEP_RUNS:]
        except FileNotFoundError:
            return
        for line in lines:
            try:
                m = json.loads(line)
            except ValueError:
                continue
            run = Run(m["id"], m["op"], m.get("args", {}), m.get("admin", ""), m["started_at"], m["status"], m.get("code"), m.get("finished_at"))
            run.done.set()
            if run.status == "running":
                run.status = "failed"  # the agent stopped while it ran
            self.runs[run.id] = run
            self.order.append(run.id)

    def save(self, run: Run) -> None:
        with self.history_file().open("a") as f:
            f.write(json.dumps(run.meta()) + "\n")
        (self.config.state_dir / "runs" / f"{run.id}.log").write_bytes(bytes(run.output))
        # Keep the history file and output folder bounded.
        lines = self.history_file().read_text().splitlines()
        if len(lines) > KEEP_RUNS * 2:
            self.history_file().write_text("\n".join(lines[-KEEP_RUNS:]) + "\n")
        logs = sorted((self.config.state_dir / "runs").glob("*.log"), key=lambda p: p.stat().st_mtime)
        for old in logs[:-KEEP_RUNS]:
            old.unlink(missing_ok=True)

    def output_of(self, run: Run) -> bytes:
        if run.output or run.status == "running":
            return bytes(run.output)
        try:
            return (self.config.state_dir / "runs" / f"{run.id}.log").read_bytes()
        except FileNotFoundError:
            return b""

    def previous_tag(self) -> str | None:
        """The tag of the last successful deploy before the current one."""
        tags = [r.args.get("tag") or r.args.get("_tag") for r in (self.runs[i] for i in self.order)
                if r.op in ("deploy", "rollback") and r.status == "ok"]
        tags = [t for t in tags if t]
        current = self.current_tag()
        for tag in reversed(tags):
            if tag != current:
                return tag
        return None

    def current_tag(self) -> str | None:
        try:
            for line in (self.config.app_dir / ".env.deploy").read_text().splitlines():
                if line.startswith("API_TAG="):
                    return line.split("=", 1)[1].strip().strip("\"'") or None
        except FileNotFoundError:
            pass
        return None

    # running

    def start(self, op_name: str, args: dict, admin: str) -> Run:
        op = OPS.get(op_name)
        if not op:
            raise BadArgs("unknown operation")
        if not isinstance(args, dict):
            raise BadArgs("args must be an object")
        commands = op.build(self, args)
        run = Run(secrets.token_hex(8), op_name, dict(args), admin, time.time())
        if op_name == "rollback":
            run.args["_tag"] = commands[0][-1]
        # Quick reads (container lists, stats) answer inline and stay out of the history.
        recorded = op.mutates or not op.quick
        run.recorded = recorded
        with self.lock:
            if op.mutates:
                if self.mutating and self.mutating.status == "running":
                    raise Busy(self.mutating)
                self.mutating = run
            if recorded:
                self.runs[run.id] = run
                self.order.append(run.id)
                while len(self.order) > KEEP_RUNS:
                    self.runs.pop(self.order.popleft(), None)
        log("run_start", run=run.id, op=op_name, args=run.args, admin=admin)
        threading.Thread(target=self.execute, args=(run, commands), daemon=True).start()
        if op.quick:
            run.done.wait(QUICK_WAIT_S)
        return run

    def execute(self, run: Run, commands: list[list[str]]) -> None:
        try:
            code = self.runner(commands, self.config.app_dir, run.append)
        except Exception as err:  # noqa: BLE001 - any failure to start is the run's failure
            run.append(f"\n[agent] could not run: {err}\n".encode())
            code = -1
        run.code = code
        run.status = "ok" if code == 0 else "failed"
        run.finished_at = time.time()
        log("run_end", run=run.id, op=run.op, status=run.status, code=code, seconds=round(run.finished_at - run.started_at, 1))
        try:
            if run.recorded:
                self.save(run)
        except OSError as err:
            log("save_failed", run=run.id, error=str(err))
        run.done.set()


class Busy(Exception):
    def __init__(self, run: Run):
        super().__init__(f"{run.op} is running ({run.id})")
        self.run = run


def run_pipeline(commands: list[list[str]], cwd: Path, sink: Callable[[bytes], None]) -> int:
    """Runs commands piped one into the next (stdout to stdin); the last one's stdout and every stderr go to `sink`."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("AGENT_")}
    procs: list[subprocess.Popen[bytes]] = []
    previous_stdout = subprocess.DEVNULL
    read_fd, write_fd = os.pipe()  # every stderr, merged
    try:
        for i, argv in enumerate(commands):
            last = i == len(commands) - 1
            p = subprocess.Popen(argv, cwd=cwd, env=env, stdin=previous_stdout, stdout=write_fd if last else subprocess.PIPE,
                                 stderr=write_fd, start_new_session=True)
            if previous_stdout not in (subprocess.DEVNULL, None) and hasattr(previous_stdout, "close"):
                previous_stdout.close()  # type: ignore[union-attr]
            previous_stdout = p.stdout if not last else None  # type: ignore[assignment]
            procs.append(p)
    finally:
        os.close(write_fd)
    with os.fdopen(read_fd, "rb", buffering=0) as out:
        while chunk := out.read(4096):
            sink(chunk)
    codes = [p.wait() for p in procs]
    return next((c for c in codes if c != 0), 0)


# --- HTTP over the Unix socket ----------------------------------------------------------------------------------


def peer_uid(sock: socket.socket) -> int | None:
    try:
        creds = sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("3i"))
        _pid, uid, _gid = struct.unpack("3i", creds)
        return uid
    except (AttributeError, OSError):
        return None


class Handler(BaseHTTPRequestHandler):
    server_version = "illusi-agent"
    agent: Agent  # set on the server class

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002 - BaseHTTPRequestHandler's name
        pass  # requests are logged by `log` with more context

    def reply(self, status: int, body: object) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorized(self, body: bytes) -> str | None:
        """The admin's id when the request may proceed; otherwise replies and returns None."""
        agent = self.agent
        now = time.time()
        uid = peer_uid(self.request)
        if uid is None or uid not in agent.config.allowed_uids:
            log("refused", reason="peer uid", uid=uid)
            self.reply(403, {"error": "forbidden"})
            return None
        ts = self.headers.get("x-agent-timestamp", "")
        sig = self.headers.get("x-agent-signature", "")
        admin = self.headers.get("x-agent-admin", "")
        try:
            fresh = abs(now - float(ts)) <= MAX_SKEW_S
        except ValueError:
            fresh = False
        expected = sign(agent.config.key, ts, self.command, self.path, body)
        if not fresh or not hmac.compare_digest(expected, sig):
            log("refused", reason="signature", uid=uid)
            self.reply(401, {"error": "bad signature"})
            return None
        if not agent.replay.first_use(sig, now):
            log("refused", reason="replay", uid=uid)
            self.reply(401, {"error": "replayed request"})
            return None
        if not ADMIN_RE.fullmatch(admin):
            self.reply(400, {"error": "x-agent-admin must be the admin's user id"})
            return None
        if not agent.requests.allow(now):
            self.reply(429, {"error": "too many requests"})
            return None
        return admin

    def do_GET(self) -> None:  # noqa: N802 - http.server naming
        admin = self.authorized(b"")
        if admin is None:
            return
        url = urlsplit(self.path)
        agent = self.agent
        if url.path == "/ops":
            self.reply(200, {"ops": [{"name": o.name, "description": o.description, "mutates": o.mutates, "args": o.args} for o in OPS.values()],
                             "current_tag": agent.current_tag(), "previous_tag": agent.previous_tag()})
            return
        if url.path == "/runs":
            runs = [agent.runs[i].meta() for i in reversed(agent.order)]
            self.reply(200, {"runs": runs[:100]})
            return
        m = re.fullmatch(r"/runs/([0-9a-f]{16})", url.path)
        if m:
            run = agent.runs.get(m.group(1))
            if not run:
                self.reply(404, {"error": "no such run"})
                return
            try:
                offset = max(0, int(parse_qs(url.query).get("offset", ["0"])[0]))
            except ValueError:
                offset = 0
            output = agent.output_of(run)
            self.reply(200, {**run.meta(), "output": output[offset:].decode("utf-8", "replace"), "next_offset": len(output)})
            return
        self.reply(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("content-length") or 0)
        if length > MAX_BODY:
            self.reply(413, {"error": "body too large"})
            return
        body = self.rfile.read(length)
        admin = self.authorized(body)
        if admin is None:
            return
        if self.path != "/runs":
            self.reply(404, {"error": "not found"})
            return
        try:
            request = json.loads(body or b"{}")
            name = request.get("op")
            op = OPS.get(name) if isinstance(name, str) else None
            if op and op.mutates and not self.agent.changes.allow(time.time()):
                self.reply(429, {"error": "too many changes; wait a minute"})
                return
            run = self.agent.start(name, request.get("args") or {}, admin)
        except (ValueError, AttributeError):
            self.reply(400, {"error": "body must be JSON {op, args}"})
            return
        except BadArgs as err:
            self.reply(400, {"error": str(err)})
            return
        except Busy as err:
            self.reply(409, {"error": str(err), "running": err.run.meta()})
            return
        output = self.agent.output_of(run)
        self.reply(202 if run.status == "running" else 200, {**run.meta(), "output": output.decode("utf-8", "replace"), "next_offset": len(output)})


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def serve(config: Config) -> None:
    agent = Agent(config)
    Handler.agent = agent
    config.socket_path.parent.mkdir(parents=True, exist_ok=True)
    config.socket_path.unlink(missing_ok=True)
    server = Server(str(config.socket_path), Handler)
    # Anyone may connect; only allowed uids with the key get past `authorized`.
    os.chmod(config.socket_path, 0o666)
    log("listening", socket=str(config.socket_path), uids=sorted(config.allowed_uids), app_dir=str(config.app_dir))
    signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown).start())
    try:
        server.serve_forever()
    finally:
        config.socket_path.unlink(missing_ok=True)


if __name__ == "__main__":
    if sys.platform != "linux":
        raise SystemExit("illusi-agent needs Linux (SO_PEERCRED)")
    serve(Config.from_env())
