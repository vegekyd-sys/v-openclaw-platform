import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from people import enrich, feishu_app


class PeopleTest(unittest.TestCase):
    def test_only_same_app_exact_ids_are_enriched(self):
        def key(account, actor):
            return json.dumps(["feishu", account, actor])

        first = key("default","ou_first")
        second = key("default","ou_second")
        other_app = key("another","ou_first")
        snapshot = dict(rows=[["day","feishu",id_, "agent/session"] for id_ in (first,second,other_app)],
                        names={first:"ou_first",second:"ou_second",other_app:"ou_first"})
        def fake(path, token=None, payload=None, base=None):
            if path.startswith("auth/"):
                return {"tenant_access_token":"test"}
            if path.startswith("contact/"):
                return {"data":{"items":[{"open_id":"ou_first","name":"同名"}]}}
            members = [{"member_id":"ou_never_in_snapshot","name":"无关"}]
            if "page_token=" not in path:
                return {"data":{"items":members,"has_more":True,"page_token":"more"}}
            return {"data":{"items":[{"member_id":"ou_second","name":"同名"}]}}

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root/"openclaw.json").write_text(json.dumps({"channels":{"feishu":{"appId":"fake","appSecret":"fake"}}}))
            with patch("people.session_labels", return_value=({},{"oc_test":set()})), patch("people.api",side_effect=fake):
                result = enrich(snapshot,root)
        self.assertEqual(result["names"],{first:"同名",second:"同名"})
        self.assertEqual(result["nameSources"],{first:"飞书通讯录",second:"飞书群成员"})

    def test_installed_mirror_reads_the_app_from_the_environment_and_its_domain(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ref = {"source": "env", "provider": "default", "id": "FEISHU_APP_SECRET"}
            (root/"openclaw.json").write_text(json.dumps({"channels":{"feishu":{
                "appId": {"source": "env", "id": "FEISHU_APP_ID"}, "appSecret": ref, "domain": "lark"}}}))
            self.assertIsNone(feishu_app(root, {}))
            env = {"LARKSUITE_CLI_APP_ID": "cli_x", "LARKSUITE_CLI_APP_SECRET": "s"}
            self.assertEqual(feishu_app(root, env), ("cli_x", "s", "https://open.larksuite.com"))
            env.update(V_USAGE_FEISHU_DOMAIN="feishu")
            self.assertEqual(feishu_app(root, env)[2], "https://open.feishu.cn")

    def test_names_resolved_last_time_are_not_looked_up_again(self):
        known_key, new_key = json.dumps(["feishu", "default", "ou_known"]), json.dumps(["feishu", "default", "ou_new"])
        unnamed = json.dumps(["feishu", "default", "ou_unnamed"])
        snapshot = dict(rows=[["day", "feishu", k, "a/" + k[-5:]] for k in (known_key, new_key, unnamed)],
                        names={known_key: "ou_known", new_key: "ou_new", unnamed: "ou_unnamed"})
        asked = []
        def fake(path, token=None, payload=None, base=None):
            if path.startswith("auth/"):
                return {"tenant_access_token": "t"}
            asked.append(path)
            return {"data": {"items": [{"open_id": "ou_new", "name": "新人"}]}}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root/"openclaw.json").write_text(json.dumps({"channels":{"feishu":{"appId":"a","appSecret":"b"}}}))
            with patch("people.session_labels", return_value=({}, {})), patch("people.api", side_effect=fake):
                result = enrich(snapshot, root, known={known_key: ["老人", "飞书通讯录"], "gone": ["x", "飞书通讯录"],
                                                       unnamed: ["ou_unnamed", None]})
        self.assertEqual(result["names"], {known_key: "老人", new_key: "新人"})
        self.assertEqual(len(asked), 1)  # only the new identity; the one Feishu could not name waits for the full run
        self.assertIn("ou_new", asked[0])
        self.assertNotIn("ou_known", asked[0])
        self.assertNotIn("ou_unnamed", asked[0])

