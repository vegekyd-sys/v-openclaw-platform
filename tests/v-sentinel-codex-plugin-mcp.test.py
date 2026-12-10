#!/usr/bin/env python3
"""The sentinel moves a Codex plugin that brings its own MCP server out of the cache.

On 2026-12-10 makaron's Codex home again held build-ios-apps (xcodebuildmcp)
and openai-developers. The ChatGPT account sync had put build-ios-apps back on
11-29 after it was moved out on 11-26, and nothing noticed for 11 days while
deepseek-flash misfired into these MCP namespaces (Night Shift cards drove
Tianyi's TV) and 85 copies of xcodebuildmcp held 19 GB. The account keeps the
plugins (Tianyi's Mac uses them), so the sentinel moves each return out of V's
cache, ends the processes it started, and says so once a day per plugin.
"""
import importlib.util
import json
import os
import tempfile
import unittest
from unittest import mock

spec = importlib.util.spec_from_file_location(
    "v_sentinel",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "v-sentinel", "sentinel.py"),
)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

XCODE_MCP = {"mcpServers": {"xcodebuildmcp": {
    "command": "npx", "args": ["-y", "xcodebuildmcp@latest", "mcp"],
    "env": {"XCODEBUILDMCP_ENABLED_WORKFLOWS": "simulator"}}}}
DEV_MCP = {"mcpServers": {"openai-api-key-local-confirmation": {
    "cwd": ".", "command": "node", "args": ["./mcp/server.mjs"]}}}
URL_MCP = {"canva": {"type": "http", "url": "https://mcp.canva.com/mcp"}}
UID = os.getuid()


def plugin(root, agent, market, name, version, mcp):
    d = os.path.join(root, agent, "agent", "codex-home", "plugins", "cache", market, name, version)
    os.makedirs(d)
    with open(os.path.join(d, "plugin.json"), "w") as f:
        f.write("{}")
    if mcp is not None:
        with open(os.path.join(d, ".mcp.json"), "w") as f:
            json.dump(mcp, f)
    return os.path.dirname(d)


def proc(pid, ppid, comm, argv, cwd="/home/openclaw/makaron-openclaw/.openclaw-local/workspace", uid=UID):
    return {"pid": pid, "ppid": ppid, "uid": uid, "comm": comm, "argv": argv, "cwd": cwd}


class Detect(unittest.TestCase):
    def test_flags_plugins_with_mcp_only(self):
        with tempfile.TemporaryDirectory() as root:
            plugin(root, "makaron", "openai-curated-remote", "build-ios-apps", "0.1.2", XCODE_MCP)
            plugin(root, "makaron", "openai-curated-remote", "canva", "17.0.3", None)
            plugin(root, "makaron", "openai-curated", "openai-developers", "535d6314", DEV_MCP)
            plugin(root, "v-codex", "openai-curated", "google-drive", "1", None)
            os.makedirs(os.path.join(root, "main", "agent"))  # agent without a Codex home
            self.assertEqual(mod.codex_plugin_mcp(root, frozenset()), [
                "makaron: openai-curated/openai-developers",
                "makaron: openai-curated-remote/build-ios-apps",
            ])

    def test_default_allowlist_is_per_agent(self):
        # v-codex enables canva/google-drive on purpose; the same plugin under makaron is flagged.
        with tempfile.TemporaryDirectory() as root:
            plugin(root, "v-codex", "openai-curated", "canva", "1", URL_MCP)
            plugin(root, "makaron", "openai-curated", "canva", "1", URL_MCP)
            self.assertEqual(mod.codex_plugin_mcp(root), ["makaron: openai-curated/canva"])

    def test_unreadable_agents_dir(self):
        self.assertIsNone(mod.codex_plugin_mcp("/nonexistent/agents", frozenset()))
        self.assertIn("没有运行", mod.codex_plugin_mcp_message(None))
        self.assertEqual(mod.codex_plugin_mcp_message([]), "")


class Processes(unittest.TestCase):
    def table(self, dev_cwd):
        return [
            proc(100, 1, "node", ["node", "gateway"]),
            proc(200, 100, "codex", ["codex", "app-server"]),
            # npx rewrites its title into one string.
            proc(301, 200, "npm exec xcodeb", ["npm exec xcodebuildmcp@latest mcp"]),
            proc(302, 301, "sh", ["sh", "-c", "xcodebuildmcp mcp"]),
            proc(303, 302, "node", ["node", "/home/openclaw/.npm/_npx/x/node_modules/.bin/xcodebuildmcp", "mcp"]),
            proc(401, 200, "node", ["node", "./mcp/server.mjs"], cwd=dev_cwd),
            # Not Codex's: v-map's own MCP server, same script name, under a node host.
            proc(500, 1, "node", ["/opt/node/bin/node", "/opt/v-map/mcp/server.mjs"], cwd="/home/openclaw/.openclaw/node-map"),
            # An agent shell command that mentions "mcp" but not the plugin's package.
            proc(600, 200, "bash", ["bash", "-lc", "echo mcp"]),
            # Another user's process with the same command line.
            proc(700, 200, "npm exec xcodeb", ["npm exec xcodebuildmcp@latest mcp"], uid=UID + 1),
        ]

    def test_matches_by_args_or_cwd_and_takes_the_children(self):
        with tempfile.TemporaryDirectory() as root:
            xdir = plugin(root, "makaron", "openai-curated-remote", "build-ios-apps", "0.1.2", XCODE_MCP)
            ddir = plugin(root, "makaron", "openai-curated", "openai-developers", "535d6314", DEV_MCP)
            table = self.table(os.path.join(ddir, "535d6314"))
            self.assertEqual(mod.plugin_mcp_pids(mod.plugin_mcp_servers(xdir), table, UID), [301, 302, 303])
            self.assertEqual(mod.plugin_mcp_pids(mod.plugin_mcp_servers(ddir), table, UID), [401])

    def test_url_server_matches_nothing(self):
        with tempfile.TemporaryDirectory() as root:
            cdir = plugin(root, "makaron", "openai-curated", "canva", "1", URL_MCP)
            self.assertEqual(mod.plugin_mcp_servers(cdir), [])
            self.assertEqual(mod.plugin_mcp_pids([], self.table("/x"), UID), [])


class Quarantine(unittest.TestCase):
    def test_moves_out_and_kills(self):
        with tempfile.TemporaryDirectory() as root:
            agents, dest = os.path.join(root, "agents"), os.path.join(root, "quarantine")
            xdir = plugin(agents, "makaron", "openai-curated-remote", "build-ios-apps", "0.1.2", XCODE_MCP)
            killed = []
            table = Processes().table("/nowhere")
            found = mod.codex_plugin_mcp(agents, frozenset())
            out = mod.quarantine_codex_plugins(found, agents, dest, procs=table,
                                               kill=lambda pid, sig: killed.append((pid, sig)), now=0)
            self.assertEqual(len(out), 1)
            key, moved_to, n, err = out[0]
            self.assertEqual((key, n, err), ("makaron: openai-curated-remote/build-ios-apps", 3, ""))
            self.assertFalse(os.path.exists(xdir))
            self.assertTrue(os.path.isfile(os.path.join(moved_to, "0.1.2", ".mcp.json")))
            self.assertEqual(sorted(p for p, _ in killed), [301, 302, 303])
            self.assertTrue(all(sig == 15 for _, sig in killed))
            self.assertEqual(mod.codex_plugin_mcp(agents, frozenset()), [])
            self.assertIn("已自动移走", mod.quarantine_notice(out))

    def test_failed_move_is_reported_not_killed(self):
        with tempfile.TemporaryDirectory() as root:
            agents = os.path.join(root, "agents")
            plugin(agents, "makaron", "openai-curated-remote", "build-ios-apps", "0.1.2", XCODE_MCP)
            blocker = os.path.join(root, "file")
            open(blocker, "w").close()  # quarantine root is a file: makedirs fails
            killed = []
            out = mod.quarantine_codex_plugins(["makaron: openai-curated-remote/build-ios-apps"], agents,
                                               blocker, procs=[], kill=lambda *a: killed.append(a), now=0)
            self.assertIsNone(out[0][1])
            self.assertTrue(out[0][3])
            self.assertEqual(killed, [])
            self.assertEqual(mod.quarantine_notice(out), "")


class MainTick(unittest.TestCase):
    """The rule inside main(): move, notify once a day per plugin, alert only if it stays."""

    def tick(self, state, now, found_before, results, found_after):
        sent = []
        st = {"cfg_validated_at": now, "cfg_valid": {"main": (True, ""), "worker": (True, "")}}
        st.update(state)
        sample = {"pool": 5, "active": "active", "nrestarts": "0", "gw_up_s": 9000 + now - 1_000_000, "closing": 0, "stall": 0,
                  "complete": 3, "cutoff_ids": [], "cutoff_cause": "", "compact_fail": 0, "cutoff": 0,
                  "received": 4, "worker_fail": 0, "worker_invalid": 0, "cfg_missing": {"main": [], "worker": []},
                  "crash_lines": [], "journal_cursor": "c", "disk_mb": 90000, "mem_mb": 9000,
                  "saturated": [], "freezes": [], "dispatch_fail": [], "waits": [],
                  "codex_plugin_mcp": found_before}
        with mock.patch.object(mod, "sample", return_value=sample), \
                mock.patch.object(mod, "load_state", return_value=st), \
                mock.patch.object(mod, "save_state", side_effect=lambda s: state.update(s)), \
                mock.patch.object(mod, "feishu", side_effect=lambda text: sent.append(text) or True), \
                mock.patch.object(mod, "quarantine_codex_plugins", return_value=results) as q, \
                mock.patch.object(mod, "codex_plugin_mcp", return_value=found_after), \
                mock.patch.object(mod.time, "time", return_value=now), \
                mock.patch("builtins.print"):
            mod.main()
        return sent, q.call_count

    def test_notice_once_a_day_and_no_alert_when_moved(self):
        key = "makaron: openai-curated-remote/build-ios-apps"
        moved = [(key, "/q/a", 3, "")]
        state = {}
        sent, calls = self.tick(state, 1_000_000, [key], moved, [])
        self.assertEqual(calls, 1)
        self.assertEqual(len(sent), 1)
        self.assertIn("已自动移走", sent[0])
        self.assertNotIn("线上告警", sent[0])
        # Back again an hour later: moved again, but no second message.
        sent, calls = self.tick(state, 1_003_600, [key], moved, [])
        self.assertEqual((sent, calls), ([], 1))
        # A day later it is worth saying again.
        sent, _ = self.tick(state, 1_000_000 + 86_400, [key], moved, [])
        self.assertEqual(len(sent), 1)

    def test_alert_when_it_cannot_be_moved(self):
        key = "makaron: openai-curated-remote/build-ios-apps"
        sent, _ = self.tick({}, 1_000_000, [key], [(key, None, 0, "Permission denied")], [key])
        self.assertEqual(len(sent), 1)
        self.assertIn("线上告警", sent[0])
        self.assertIn("移不走", sent[0])

    def test_clean_cache_does_nothing(self):
        sent, calls = self.tick({}, 1_000_000, [], [], [])
        self.assertEqual((sent, calls), ([], 0))


if __name__ == "__main__":
    unittest.main()
