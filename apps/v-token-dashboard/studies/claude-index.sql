-- Optional DBA review only. The collector never runs DDL against an agent DB.
-- Keep the partial predicate identical to Ledger.read_bindings. Test with the
-- writer's SQLite build and settings before considering any separate migration.
CREATE INDEX idx_agent_usage_claude_candidates ON session_nodes(current_session_id)
WHERE entry_json LIKE '%claude-cli%' OR entry_json LIKE '%claudeCliSessionId%';
