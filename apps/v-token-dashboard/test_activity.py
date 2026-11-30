import unittest
from datetime import datetime

from server import BEIJING, activity_history


def snapshot(first, last, rows):
    def epoch(date):
        return int(datetime.fromisoformat(date).replace(tzinfo=BEIJING).timestamp())
    return {"start": epoch(first), "end": epoch(last),
            "rows": [[day] + [None] * 9 + [total] for day, total in rows]}


class ActivityHistoryTest(unittest.TestCase):
    def test_corrected_days_replace_old_totals_and_missing_days_stay_unknown(self):
        old = snapshot("2025-11-30", "2025-12-03", [("2025-11-30", 7), ("2025-12-01", 5)])
        current = snapshot("2026-11-28", "2026-11-30T09:00", [("2026-11-29", 4), ("2026-11-29", 6)])
        history = activity_history(current, old)
        self.assertEqual(history, {"2025-12-01": 5, "2025-12-02": 0,
                                   "2026-11-28": 0, "2026-11-29": 10, "2026-11-30": 0})
        current["dailyActivity"] = history
        revised = snapshot("2026-11-29", "2026-12-01", [("2026-11-29", 8)])
        self.assertEqual(activity_history(revised, current), {**history, "2026-11-29": 8})
