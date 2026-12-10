#!/usr/bin/env python3
"""The sentinel must notice a Codex plugin that brings its own MCP server.

On 2026-12-10 makaron's Codex home again held build-ios-apps (xcodebuildmcp)
and openai-developers. The ChatGPT account sync had put build-ios-apps back on
11-29 after it was moved out on 11-26, and nothing noticed for 11 days while
deepseek-flash misfired into these MCP namespaces and 85 copies of
xcodebuildmcp held 19 GB.
"""
import importlib.util
import os
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "v_sentinel",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "v-sentinel", "sentinel.py"),
)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def plugin(root, agent, market, name, version, mcp):
    d = os.path.join(root, agent, "agent", "codex-home", "plugins", "cache", market, name, version)
    os.makedirs(d)
    with open(os.path.join(d, "plugin.json"), "w") as f:
        f.write("{}")
    if mcp:
        with open(os.path.join(d, ".mcp.json"), "w") as f:
            f.write('{"mcpServers":{"x":{"command":"npx"}}}')


class CodexPluginMcp(unittest.TestCase):
    def test_flags_plugins_with_mcp_only(self):
        with tempfile.TemporaryDirectory() as root:
            plugin(root, "makaron", "openai-curated-remote", "build-ios-apps", "0.1.2", True)
            plugin(root, "makaron", "openai-curated-remote", "canva", "17.0.3", False)
            plugin(root, "makaron", "openai-curated", "openai-developers", "535d6314", True)
            plugin(root, "v-codex", "openai-curated", "google-drive", "1", False)
            os.makedirs(os.path.join(root, "main", "agent"))  # agent without a Codex home
            found = mod.codex_plugin_mcp(root, frozenset())
            self.assertEqual(found, [
                "makaron: openai-curated/openai-developers",
                "makaron: openai-curated-remote/build-ios-apps",
            ])
            msg = mod.codex_plugin_mcp_message(found)
            self.assertIn("build-ios-apps", msg)
            self.assertIn("enabled=false 挡不住", msg)

    def test_allowlist_and_clean_state(self):
        with tempfile.TemporaryDirectory() as root:
            plugin(root, "makaron", "openai-curated", "openai-developers", "535d6314", True)
            self.assertEqual(mod.codex_plugin_mcp(root, frozenset({"makaron: openai-curated/openai-developers"})), [])
            self.assertEqual(mod.codex_plugin_mcp_message([]), "")

    def test_moved_out_plugin_is_not_flagged(self):
        # What P0 did on 12-10: the plugin directory is moved out of the cache.
        with tempfile.TemporaryDirectory() as root:
            plugin(root, "makaron", "openai-curated-remote", "build-ios-apps", "0.1.2", True)
            cache = os.path.join(root, "makaron", "agent", "codex-home", "plugins", "cache", "openai-curated-remote")
            os.rename(os.path.join(cache, "build-ios-apps"), os.path.join(root, "disabled-build-ios-apps"))
            self.assertEqual(mod.codex_plugin_mcp(root, frozenset()), [])

    def test_default_allowlist_is_per_agent(self):
        # v-codex enables canva/google-drive on purpose; the same plugin under makaron is flagged.
        with tempfile.TemporaryDirectory() as root:
            plugin(root, "v-codex", "openai-curated", "canva", "1", True)
            plugin(root, "makaron", "openai-curated", "canva", "1", True)
            self.assertEqual(mod.codex_plugin_mcp(root), ["makaron: openai-curated/canva"])

    def test_unreadable_agents_dir(self):
        self.assertIsNone(mod.codex_plugin_mcp("/nonexistent/agents", frozenset()))
        self.assertIn("没有运行", mod.codex_plugin_mcp_message(None))


if __name__ == "__main__":
    unittest.main()
