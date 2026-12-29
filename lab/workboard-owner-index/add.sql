-- Offline only, after confirming the deployed store and backing up the database.
-- Keep this predicate identical to SLOT_SUPERSET_SQL in patch-workboard-dispatch-slots.mjs.
-- Fail on a name collision. One SQLite statement, atomic even without a wrapper.
CREATE INDEX workboard_cards_owner_slots_v1
  ON workboard_cards(created_at, id)
  WHERE (archived_at IS NULL OR archived_at = 0)
    AND (status = 'running' OR execution_status = 'running' OR (status <> 'done' AND claim_json IS NOT NULL));
