# cli-yield-echo — a /vcc turn sent "Turn yielded." to a Feishu group

## Symptom (production V, 2026-12-14 10:41:48 CST)

Feishu group `oc_78ba435bbe58c60b8263991f65fc4cee`, Agent V × Makaron, `/vcc` (provider anthropic,
model `claude-opus-5-5`, runtime `claude-cli`): the reply card said only `Turn yielded.` with
"后台任务已结束" under it. Tianyi asked "怎么了？" at 10:41; at 10:44 V apologised that an internal status
had leaked into the group.

## Evidence

Gateway (`journalctl -u openclaw-gateway`, run `3ae74705-be31-4d2b-a165-d6ff25463719`):

| time | event |
|---|---|
| 10:40:04.021 | group message in `oc_78ba435b` ("放开20k限制…") |
| 10:40:05.584 | `cli exec: provider=claude-cli model=claude-opus-5-5 … useResume=true` |
| 10:40:57.214 | config reload `tools.web.fetch.maxCharsCap` (the turn's own `openclaw config set`) |
| 10:41:48.618 | `cli turn: provider=claude-cli model=claude-opus-5-5 durationMs=103038 outBytes=13` — 13 bytes = `Turn yielded.` |
| 10:41:49.267–.759 | card `7718983963315358721` `final-body` |
| 10:41:50.515 | `dispatch complete (queuedFinal=true, replies=1)` |

Claude Code transcript of that session
(`/home/openclaw/.claude/projects/-home-openclaw-makaron-openclaw--openclaw-local-workspace/a9612fa1-….jsonl`):

```
02:41:43.779Z tool_use  mcp__openclaw__sessions_spawn  (web_fetch cap check in a child session)
02:41:44.511Z tool_result {"status": "accepted", … "expectsCompletionMessage": true}
02:41:46.852Z tool_use  mcp__openclaw__sessions_yield {"message": "等 web_fetch 上限实测子会话返回 …"}
02:41:46.905Z tool_result {"status": "yielded", "message": "等 web_fetch 上限实测子会话返回 …"}
02:41:48.543Z text      "Turn yielded."
```

The model wrote `Turn yielded.` itself, after the tool result. Its own `message` was a different, private
string; "Turn yielded." is the tool's default message (`openclaw-tools-BODVdJQD.js:13261`,
`readToolStringParam(params, "message") || "Turn yielded."`), which the model reproduced as an end-of-turn
line.

## Cause (V's bytes, `db91-release-v2026.9.1-db91.6/core/dist`)

`sessions_yield` ends the turn. The **embedded** runner aborts the run at the yield
(`isSessionsYieldAbortError`, `attempt-prompt-submit`), so its model never writes after it. A **claude-cli**
turn keeps going after the MCP tool result: the loopback capture's `onYield` only sets `yielded = true`
(`execute.runtime-DRmvah87.js:2304`), Claude Code asks the model for one more message, and
`buildCliRunResult` (`cli-runner-CQZaLUVE.js:417`) turns that final text into the reply payload unchanged.
The auto-reply layer only treats a yielded turn specially when it has an `acknowledgment`, so the text went
to the chat.

## Scope

- **claude-cli (/vcc)** — this incident. All 8 `sessions_yield` calls in V's Claude Code transcripts
  (2026-11-15 … 2026-12-14): 5 followed by `NO_REPLY` (correct), 2 by a real waiting reply to the user
  (2026-11-15 "我起了一个临时子会话…结果回来我再告诉你", 2026-12-07 a reply to 小明), 1 by `Turn yielded.`
  (this one). First and only occurrence; DM and group take the same path.
- **worker / embedded runtimes** — not affected: the run is aborted at the yield.
- **codex (/vcodex, /vds)** — same shape (`onYieldDetected` records the yield, the turn continues) in the
  `@openclaw/codex` plugin layer; no occurrence seen, not changed here.
- /neon (`antigravity-cli`, v-antigravity plugin, ACP) was not examined here.

## Change (marker `cli-yield-echo`)

Source: openclaw-versa `versa/port-cli-yield-echo-20261214` @ `4fc83409b05` (on `bfcb8cbe429`, V's
execute.runtime). New `src/agents/tools/sessions-yield-status.ts`; the new reliability tests fail on the
old code (3 of 5) and pass with the change.

- `execute.runtime-DRmvah87.js`: `onYield` keeps the private yield message; `withExecutionEvidence` returns
  it as `yieldMessage` (only when the turn yielded).
- `cli-runner-CQZaLUVE.js`: in `buildCliRunResult`, a yielded turn whose final text is only the yield
  status (`Turn yielded.`) or the private yield message — quotes, markdown emphasis and trailing
  punctuation aside — becomes `NO_REPLY` (`SILENT_REPLY_TOKEN`), exactly as if the model had written
  `NO_REPLY` (the 5 correct cases above). A real waiting reply after the yield, and the text of a turn
  that did not yield, are unchanged.

Files: `lab/cli-yield-echo.plan.json`. A Gateway restart is needed for the new bytes.

## Candidate

`lab/candidate/cli-yield-echo.mjs` (plans `cli-yield-echo-{baseline,fixed}.plan.json`). Shared VLab has no
Claude login, so `claude` is `lab/candidate/fake-claude.mjs`, which calls `sessions_spawn` and
`sessions_yield` over the Gateway's real MCP loopback and then writes the final text the prompt names
(`FAKECC final …`). Turns go through `chat.send` (the dispatch path channels use); the chat events of the
run are what a channel would get.

Results (shared VLab runtime `gpt63-billing-20261212` = V, 2026-12-14, owner `vcc-turn-yielded-leak`):

| arm | receipt | echo turn (spawn + yield + "Turn yielded.") | wait turn (spawn + yield + waiting reply) | plain turn |
|---|---|---|---|---|
| baseline (V bytes `2cb9b0e9…`, `014de572…`) | `candidate-edece717-be09-453e-a6c1-2e9f3e10c1ce` | chat delta + final **"Turn yielded."** | delivered | delivered |
| fixed (`cc425ab5…`, `bb6aa754…`) | `candidate-5c2b59a4-3d64-44d0-9b63-5635e008d42d` | chat final with no text, no delta: silent | delivered (delta + final) | delivered |

In both arms `sessions_spawn` was accepted and `sessions_yield` returned `{"status": "yielded", …}`. The
baseline Gateway logged `cli turn: provider=claude-cli model=claude-opus-5-5 … outBytes=13
outHash=b3e16264e7c3` for the echo turn — the same hash V logged at 10:41:48, i.e. the same 13 bytes.
(The per-turn `cliTurn` field takes the first `cli turn` line after the turn started; for the wait turn it
is the echo session's completion wake, whose history still carries the `FAKECC final` directive. The wake
turn is not yielded and is not part of any assertion.)
