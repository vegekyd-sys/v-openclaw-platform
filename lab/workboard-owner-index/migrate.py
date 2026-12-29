"""One explicit Workboard index migration. No service launch or automatic retries."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sqlite3
import time

HERE = Path(__file__).resolve().parent
NAMES = ('workboard_cards_owner_slots_v1', 'workboard_cards_recent_done_v1')
BASE = {'workboard_cards_board_agg_idx', 'workboard_cards_lifecycle_link_idx',
        'workboard_cards_board_status_idx', 'workboard_cards_session_idx'}
ADD = [s.strip() for s in (HERE / 'add.sql').read_text().split(';') if s.strip()]
DROP = [s.strip() for s in (HERE / 'rollback.sql').read_text().split(';') if s.strip()]
SLOTS = ADD[0].split('WHERE ')[1]
RECENT = "FROM workboard_cards WHERE board_id = ? AND agent_id = ? AND status = 'done' AND id <> ?"
QUERIES = [
    ('SELECT * FROM workboard_cards WHERE ' + SLOTS + ' ORDER BY created_at ASC, id ASC', ()),
    ('SELECT * FROM workboard_cards WHERE id <> ? AND ' + SLOTS, ('x',)),
    ('SELECT updated_at ' + RECENT + ' ORDER BY updated_at DESC LIMIT 1 OFFSET ?', ('b', 'a', 'x', 4)),
    ('SELECT * ' + RECENT + ' AND updated_at >= ?', ('b', 'a', 'x', 1)),
    ('SELECT * ' + RECENT, ('b', 'a', 'x')),
]


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def definitions(db):
    return dict(db.execute("SELECT name, sql FROM sqlite_schema WHERE type='index' AND tbl_name='workboard_cards'"))


def plans(db):
    return [' '.join(row[3] for row in db.execute('EXPLAIN QUERY PLAN ' + q, args)) for q, args in QUERIES]


def migrate(db, action, expected, budget=1.5):
    check(action in ('apply', 'rollback'), 'unknown action')
    check(db.execute('PRAGMA journal_mode').fetchone()[0] == 'wal', 'WAL required')
    db.execute('PRAGMA busy_timeout=0')
    db.execute('PRAGMA wal_autocheckpoint=0')
    db.execute('PRAGMA temp_store=MEMORY')
    db.execute('PRAGMA cache_size=-32768')
    target = dict(expected)
    target.update(zip(NAMES, ADD))
    check(BASE <= expected.keys() and not expected.keys() & set(NAMES), 'unexpected backup indexes')
    installing = action == 'apply'
    start = time.monotonic()
    deadline = start + budget
    db.execute('BEGIN IMMEDIATE')
    try:
        db.set_progress_handler(lambda: int(time.monotonic() >= deadline), 500)
        check(definitions(db) == (expected if installing else target), 'unexpected live indexes')
        for ddl in (ADD if installing else DROP):
            db.execute(ddl)
        check(definitions(db) == (target if installing else expected), 'index definition mismatch')
        after = plans(db)
        if installing:
            for plan, name in zip(after, [NAMES[0]] * 2 + [NAMES[1]] * 3):
                check(name in plan and 'TEMP B-TREE' not in plan, 'unexpected plan: ' + plan)
        check(time.monotonic() < deadline, 'DDL budget exceeded')
        db.commit()
    finally:
        db.set_progress_handler(None, 0)
        if db.in_transaction:
            db.rollback()
    return {'action': action, 'elapsedMs': round((time.monotonic() - start) * 1000), 'plans': after}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['apply', 'rollback'])
    parser.add_argument('database', type=Path)
    parser.add_argument('backup', type=Path, help='independent pre-change SQLite backup')
    args = parser.parse_args()
    path, backup = args.database.resolve(strict=True), args.backup.resolve(strict=True)
    check(not path.samefile(backup), 'independent backup required')
    check(path.stat().st_uid == os.geteuid(), 'run as the database owner')
    check(shutil.disk_usage(path.parent).free >= 512 * 1024**2, 'insufficient headroom')
    before = sqlite3.connect(backup.as_uri() + '?mode=ro', uri=True, timeout=0)
    try:
        expected = definitions(before)
        table = before.execute("SELECT sql FROM sqlite_schema WHERE name='workboard_cards'").fetchone()
    finally:
        before.close()
    db = sqlite3.connect(path.as_uri() + '?mode=rw', uri=True, timeout=0)
    try:
        check(table and db.execute("SELECT sql FROM sqlite_schema WHERE name='workboard_cards'").fetchone() == table,
              'table mismatch')
        print(json.dumps(migrate(db, args.action, expected)))
    finally:
        db.close()


if __name__ == '__main__':
    main()
