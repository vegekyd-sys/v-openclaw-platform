import fs from "node:fs"; import path from "node:path"; import {createHash} from "node:crypto";
import {openNodeSqliteDatabase,withOpenClawAgentDatabaseReadOnly} from "openclaw/plugin-sdk/sqlite-runtime";
import {resolveStateDir} from "openclaw/plugin-sdk/state-paths";
import {Jt as readCodexSessionMeta, Et as isCodexAppServerLiveThreadClaimed, _ as retainSharedCodexAppServerClientByInstanceId, wt as hasCodexAppServerLiveThread} from "./shared-client-DxcfF9KX.js";
import {o as withCodexAppServerThreadMutation} from "./thread-ownership-zGokd8i1.js";
import {f as sessionBinding} from "./session-binding-BHuTCRZQ.js";
const {readStoredCodexAppServerBinding}=sessionBinding;
import {n as CODEX_APP_SERVER_BINDING_NAMESPACE} from "./session-binding-meta-B7aEMU7g.js";
import {q as CODEX_MANAGED_THREAD_NAMESPACE} from "./thread-lifecycle-DAcEJ_Om.js";
function managedThreadStoreKey(sourceHomeId, threadId) {
    return `sha256:${createHash("sha256").update("openclaw:codex-managed-thread:v1\0").update(sourceHomeId).update("\0").update(threadId).digest("hex")}`;
}
function stableBindingKey(agentId, sessionKey) {
    const digest = createHash("sha256").update(sessionKey).digest("base64url");
    return `session-key:${agentId}:${digest}`;
}
function settledCard(board, rowid, cutoff) {
    const card = board.prepare(`SELECT id, board_id, agent_id, session_key, run_id FROM workboard_cards
  WHERE rowid=? AND status='done' AND completed_at BETWEEN 1 AND ? AND updated_at BETWEEN 1 AND ?
  AND claim_json IS NULL AND stale_json IS NULL AND execution_status IN ('done','review')
  AND execution_session_key=session_key AND execution_run_id=run_id AND run_id <> ''
  AND COALESCE(execution_updated_at,0)<=? AND execution_mode='autonomous'`).get(rowid, cutoff, cutoff, cutoff);
    if (!card || typeof card.id !== "string" || typeof card.board_id !== "string" || typeof card.session_key !== "string" || typeof card.agent_id !== "string" || typeof card.run_id !== "string") {
        return;
    }
    const { id, board_id, agent_id, session_key, run_id } = card;
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agent_id) || ![
        board_id,
        id
    ].every((v)=>/^[a-zA-Z0-9_-]{1,96}$/.test(v) && !/^-|--|-$/.test(v)) || session_key !== `agent:${agent_id}:subagent:workboard-${board_id}-${id}` || !run_id.startsWith(`workboard:${id}:`)) {
        return;
    }
    if (board.prepare("SELECT 1 FROM workboard_cards WHERE session_key=? AND rowid<>? LIMIT 1").get(session_key, rowid)) {
        return;
    }
    const attempts = board.prepare("SELECT status,ended_at,session_key,run_id FROM workboard_card_attempts WHERE card_id=? ORDER BY ordinal DESC LIMIT 17").all(id);
    if (attempts.length > 16 || attempts.length && (attempts[0].status !== "succeeded" || attempts[0].session_key !== session_key || attempts[0].run_id !== run_id || attempts.some((a)=>typeof a.ended_at !== "number" || a.ended_at <= 0 || a.ended_at > cutoff || ![
            "succeeded",
            "failed"
        ].includes(String(a.status))))) {
        return;
    }
    return {
        id,
        board_id,
        agent_id,
        session_key,
        run_id
    };
}
function unowned(state, key) {
    return !state.prepare(`SELECT 1 FROM subagent_runs WHERE child_session_key=?
 UNION ALL SELECT 1 FROM subagent_runs WHERE requester_session_key=?
 UNION ALL SELECT 1 FROM subagent_runs WHERE controller_session_key=?
 UNION ALL SELECT 1 FROM task_runs WHERE child_session_key=?
 UNION ALL SELECT 1 FROM current_conversation_bindings WHERE target_session_key=? LIMIT 1`).get(key, key, key, key, key);
}
function terminalSession(db, card, sessionId, cutoff) {
    const row = db.prepare(`SELECT n.entry_json FROM session_nodes n JOIN session_windows w
 ON n.current_session_id=w.session_id AND n.session_key=w.session_key
 WHERE n.session_key=? AND n.current_session_id=? AND n.entry_valid=1 AND n.status='done'
 AND n.updated_at BETWEEN 1 AND ? AND n.pinned_at IS NULL AND COALESCE(n.last_activity_at,0)<=?
 AND w.updated_at<=? AND COALESCE(w.transcript_updated_at,0)<=? AND w.acp_owned=0
 AND w.primary_conversation_id IS NULL AND (w.status IS NULL OR w.status='done')
 AND EXISTS (SELECT 1 FROM session_transcript_index_state i WHERE i.session_id=w.session_id
 AND i.needs_rebuild=0 AND i.active_message_count>=2 AND i.leaf_event_id IS NOT NULL
 AND i.indexed_seq=(SELECT max(seq) FROM transcript_events WHERE session_id=w.session_id)
 AND EXISTS (SELECT 1 FROM session_transcript_active_events a WHERE a.session_id=w.session_id
 AND a.message_position IS NOT NULL))`).get(card.session_key, sessionId, cutoff, cutoff, cutoff, cutoff);
    if (typeof row?.entry_json !== "string") {
        return false;
    }
    const entry = JSON.parse(row.entry_json);
    return entry?.sessionId === sessionId && entry.status === "done" && entry.lastRunId === card.run_id && (!entry.activeWriterRunId || entry.activeWriterRunId === entry.lastRunId) && !entry.abortedLastRun && !entry.lifecycleRunId && !entry.subagentRecovery && !entry.quotaSuspension && !entry.goal && !entry.mainRestartRecovery && !Object.keys(entry).some((k)=>/^(pending|restartRecovery)/.test(k));
}
function ownerOf(raw) {
    const value = JSON.parse(raw);
    const stored = readStoredCodexAppServerBinding(value);
    if (stored?.state !== "active" || !stored.sessionId || Object.keys(value).some((k)=>![
            "version",
            "state",
            "binding",
            "sessionId"
        ].includes(k))) {
        return;
    }
    if (Object.keys(value.binding).some((k)=>!Object.hasOwn(stored.binding, k))) {
        return;
    }
    const b = stored.binding;
    if (b.connectionScope || b.preserveNativeModel || b.pendingSupervisionBranch || b.pendingResumeConfiguration || b.supervisionSourceThreadId || b.conversationStartId || b.conversationSourceTransferComplete || b.nativeToolPolicyRestricted) {
        return;
    }
    return {
        sessionId: stored.sessionId,
        threadId: b.threadId,
        clientId: b.clientId
    };
}
export async function releaseSettledCard(params) {
    const { state, board, rowid, cutoff } = params;
    const card = settledCard(board, rowid, cutoff);
    if (!card) {
        return false;
    }
    const key = stableBindingKey(card.agent_id, card.session_key);
    const read = ()=>state.prepare(`SELECT value_json,created_at FROM plugin_state_entries WHERE plugin_id='codex'
 AND namespace=? AND entry_key=? AND expires_at IS NULL AND created_at BETWEEN 1 AND ?`).get(CODEX_APP_SERVER_BINDING_NAMESPACE, key, cutoff);
    const observed = read();
    if (typeof observed?.value_json !== "string" || !unowned(state, card.session_key)) {
        return false;
    }
    const owner = ownerOf(observed.value_json);
    if (!owner) {
        return false;
    }
    return withCodexAppServerThreadMutation(owner.threadId, async ()=>{
        if (params.stopped()) {
            return false;
        }
        const client = retainSharedCodexAppServerClientByInstanceId(owner.clientId);
        try {
            if (client && (hasCodexAppServerLiveThread(client.client, owner.threadId) || isCodexAppServerLiveThreadClaimed(client.client, owner.threadId))) {
                return false;
            }
            const result = withOpenClawAgentDatabaseReadOnly(({ db })=>{
                const valid = ()=>terminalSession(db, card, owner.sessionId, cutoff);
                if (!valid()) {
                    return false;
                }
                return params.bindings.deleteIf?.(key, (current)=>{
                    const latest = read();
                    return !params.stopped() && latest?.created_at === observed.created_at && latest?.value_json === observed.value_json && JSON.stringify(current) === observed.value_json && unowned(state, card.session_key) && JSON.stringify(settledCard(board, rowid, cutoff)) === JSON.stringify(card) && valid();
                }, {
                    noWait: true
                }) ?? false;
            }, {
                agentId: card.agent_id
            }, {
                noWait: true,
                throwOnMissingTable: true
            });
            return result.found && result.value;
        } finally{
            client?.release();
        }
    });
}
function openExisting(root, ...parts) {
    const file = path.join(root, ...parts);
    if (!fs.existsSync(file)) {
        return;
    }
    if (fs.realpathSync(file) !== path.join(fs.realpathSync(root), ...parts) || !fs.lstatSync(file).isFile()) {
        throw new Error("Unexpected state path");
    }
    return openNodeSqliteDatabase(file, {
        readOnly: true,
        timeout: 0
    });
}
async function pruneMarkers(state, options, cursor, cutoff) {
    const page = state.prepare(`SELECT entry_key,value_json,created_at,expires_at FROM plugin_state_entries
 WHERE plugin_id='codex' AND namespace=? AND (created_at,entry_key)>(?,?) AND created_at<=?
 ORDER BY created_at,entry_key LIMIT 8`).all(CODEX_MANAGED_THREAD_NAMESPACE, cursor.markerTime, cursor.markerKey, cutoff);
    let freed = 0, errors = 0;
    const roots = page.length ? options.roots() : undefined;
    for (const row of page){
        if (options.stopped()) {
            break;
        }
        cursor.markerKey = String(row.entry_key);
        cursor.markerTime = Number(row.created_at);
        if (row.expires_at !== null || typeof row.value_json !== "string") {
            continue;
        }
        try {
            const m = JSON.parse(row.value_json);
            if (m?.version !== 1 || m.kind !== "managed-thread" || Object.keys(m).length !== 5 || typeof m.threadId !== "string" || !m.threadId.trim() || typeof m.rolloutPath !== "string" || !path.isAbsolute(m.rolloutPath)) {
                continue;
            }
            const root = roots?.get(m.sourceHomeId);
            if (!root || managedThreadStoreKey(m.sourceHomeId, m.threadId) !== row.entry_key) {
                continue;
            }
            const proof = await readCodexSessionMeta(root, m.rolloutPath, m.threadId);
            if (proof?.originator !== "openclaw" || options.stopped()) {
                continue;
            }
            if (options.markers().deleteIf?.(String(row.entry_key), (current)=>{
                if (JSON.stringify(current) !== row.value_json) {
                    return false;
                }
                const fresh = state.prepare(`SELECT created_at,expires_at FROM plugin_state_entries WHERE plugin_id='codex' AND namespace=? AND entry_key=?`).get(CODEX_MANAGED_THREAD_NAMESPACE, String(row.entry_key));
                return fresh?.created_at === row.created_at && fresh?.expires_at === null;
            }, {
                noWait: true
            })) {
                freed++;
            }
        } catch  {
            errors++;
        }
    }
    if (page.length < 8) {
        cursor.markerTime = 0;
        cursor.markerKey = "";
    }
    return {
        freed,
        errors
    };
}
export async function retainCodexState(options, cursor, now = Date.now()) {
    const raw = process.env.OPENCLAW_V_PLUGIN_RUN_RETENTION_HOURS?.trim();
    const hours = raw ? Number(raw) : 24;
    if (!Number.isFinite(hours) || hours <= 0 || options.stopped()) {
        return;
    }
    const cutoff = now - Math.max(hours, 24) * 3600000;
    if (path.resolve(options.stateDir) !== path.resolve(resolveStateDir())) {
        throw new Error("State directory mismatch");
    }
    const state = openExisting(options.stateDir, "state", "openclaw.sqlite");
    if (!state) {
        return;
    }
    let bindings = 0, markers = 0, errors = 0;
    try {
        const counts = state.prepare(`SELECT namespace,count(*) AS n FROM plugin_state_entries WHERE plugin_id='codex' GROUP BY namespace`).all();
        const total = counts.reduce((sum, r)=>sum + Number(r.n), 0);
        const managed = Number(counts.find((r)=>r.namespace === CODEX_MANAGED_THREAD_NAMESPACE)?.n ?? 0);
        const pressure = total >= 48000 || managed >= 19000;
        if (pressure && managed > 0) {
            try {
                const result = await pruneMarkers(state, options, cursor, cutoff);
                markers = result.freed;
                errors += result.errors;
            } catch  {
                errors++;
            }
        }
        if (options.stopped()) {
            return;
        }
        const board = openExisting(options.stateDir, "plugins", "workboard", "workboard.sqlite");
        if (board) {
            try {
                if (!cursor.card && !cursor.ranges?.length) {
                    const end = Number(board.prepare("SELECT max(rowid) AS last FROM workboard_cards").get()?.last);
                    if (Number.isSafeInteger(end) && end > 1024) {
                        cursor.ranges = [
                            3,
                            2,
                            1,
                            0
                        ].map((i)=>({
                                after: Math.floor(end * i / 4),
                                through: Math.floor(end * (i + 1) / 4)
                            }));
                    }
                }
                const range = cursor.ranges?.shift();
                const page = range ? board.prepare("SELECT rowid FROM workboard_cards WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 128").all(range.after, range.through) : board.prepare("SELECT rowid FROM workboard_cards WHERE rowid>? ORDER BY rowid LIMIT 128").all(cursor.card);
                const started = performance.now();
                if (!page.length) {
                    cursor.card = 0;
                }
                for (const row of page){
                    if (options.stopped()) {
                        break;
                    }
                    cursor.card = Number(row.rowid);
                    try {
                        if (await releaseSettledCard({
                            state,
                            board,
                            rowid: cursor.card,
                            cutoff,
                            bindings: options.bindings(),
                            stopped: options.stopped
                        })) {
                            bindings++;
                        }
                    } catch  {
                        errors++;
                    }
                    if (bindings >= 16 || performance.now() - started >= 25) {
                        break;
                    }
                }
                if (range) {
                    if (page.length && cursor.card < range.through) {
                        cursor.ranges?.push({
                            after: cursor.card,
                            through: range.through
                        });
                    }
                    cursor.card = 0;
                }
            } finally{
                board.close();
            }
        }
        return {
            total,
            managed,
            bindings,
            markers,
            errors,
            pressure
        };
    } finally{
        state.close();
    }
}
