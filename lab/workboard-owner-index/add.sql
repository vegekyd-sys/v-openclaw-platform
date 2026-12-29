CREATE INDEX workboard_cards_owner_slots_v1
  ON workboard_cards(created_at, id)
  WHERE (archived_at IS NULL OR archived_at = 0)
    AND (status = 'running' OR execution_status = 'running' OR (status <> 'done' AND claim_json IS NOT NULL));
CREATE INDEX workboard_cards_recent_done_v1
  ON workboard_cards(board_id, status, agent_id, updated_at DESC, id)
  WHERE status = 'done';
