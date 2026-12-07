"""v-distro stand-in for V's sentinel module (scripts/v-sentinel/sentinel.py).

v-self-restart (runtime/ops/v-self-restart.py, V's own script) imports `sentinel` for one thing:
feishu(text), which sends its result straight to Feishu, not through the Gateway that may be down.
V's version reads the app from openclaw.json; on v-distro that file holds env references, so the
app id and secret come from /etc/v (install.env, secrets.env) instead. ALERT_CHAT is set by
v-self-restart to --chat; without one, failures go to the owner's DM (V_OWNER_FEISHU_OPEN_ID).
Nothing here prints a secret.
"""
import json
import os
import sys
import urllib.error
import urllib.request

ETC = os.environ.get("V_ETC", "/etc/v")


def read_env(name):
    env = {}
    try:
        with open(os.path.join(ETC, name), encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                v = v.strip()
                if len(v) >= 2 and v[0] == v[-1] and v[0] in "'\"":
                    v = v[1:-1]
                env[k.strip()] = v
    except OSError:
        pass
    return env


def settings():
    env = read_env("install.env")
    env.update(read_env("secrets.env"))
    return env


ALERT_CHAT = ""
ALERT_TO = settings().get("V_OWNER_FEISHU_OPEN_ID", "")


def feishu(text):
    """Send straight to Feishu. Never routed through the Gateway."""
    env = settings()
    app_id, secret = env.get("FEISHU_APP_ID"), env.get("FEISHU_APP_SECRET")
    if not app_id or not secret:
        print("feishu: no FEISHU_APP_ID / FEISHU_APP_SECRET in %s" % ETC, file=sys.stderr)
        return False
    base = "https://open.larksuite.com" if env.get("FEISHU_DOMAIN") == "lark" else "https://open.feishu.cn"

    def call(url, data, tok=None):
        h = {"Content-Type": "application/json; charset=utf-8"}
        if tok:
            h["Authorization"] = "Bearer " + tok
        rq = urllib.request.Request(base + url, data=json.dumps(data).encode(), headers=h)
        try:
            return json.load(urllib.request.urlopen(rq, timeout=20))
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read())
            except Exception:
                return {"code": e.code}
        except Exception as e:
            return {"code": -1, "msg": str(e)}

    t = call("/open-apis/auth/v3/tenant_access_token/internal", {"app_id": app_id, "app_secret": secret})
    tok = t.get("tenant_access_token")
    if not tok:
        print("feishu: no tenant token (code %s)" % t.get("code"), file=sys.stderr)
        return False
    id_type, receive_id = ("chat_id", ALERT_CHAT) if ALERT_CHAT else ("open_id", ALERT_TO)
    if not receive_id:
        print("feishu: no chat and no owner open_id to send to", file=sys.stderr)
        return False
    r = call("/open-apis/im/v1/messages?receive_id_type=" + id_type,
             {"receive_id": receive_id, "msg_type": "text",
              "content": json.dumps({"text": text}, ensure_ascii=False)}, tok)
    ok = r.get("code") == 0
    if not ok:
        print("feishu send failed: code %s %s" % (r.get("code"), r.get("msg", "")), file=sys.stderr)
    return ok
