import unittest
from datetime import datetime, timedelta

from events import Calendar, Event, occurrences


class Basics(unittest.TestCase):
    def test_single_event(self):
        ev = Event("dentist", datetime(2026, 5, 4, 9, 30), timedelta(hours=1))
        self.assertEqual(occurrences(ev, datetime(2026, 5, 1), datetime(2026, 6, 1)), [datetime(2026, 5, 4, 9, 30)])
        self.assertEqual(occurrences(ev, datetime(2026, 6, 1), datetime(2026, 7, 1)), [])

    def test_daily_count(self):
        ev = Event("standup", datetime(2026, 5, 4, 9), timedelta(minutes=15), "FREQ=DAILY;COUNT=3")
        self.assertEqual(occurrences(ev, datetime(2026, 5, 1), datetime(2026, 6, 1)), [datetime(2026, 5, d, 9) for d in (4, 5, 6)])

    def test_weekly_days(self):
        ev = Event("gym", datetime(2026, 5, 4, 18), timedelta(hours=1), "FREQ=WEEKLY;BYDAY=MO,WE")
        got = occurrences(ev, datetime(2026, 5, 4), datetime(2026, 5, 16))
        self.assertEqual(got, [datetime(2026, 5, d, 18) for d in (4, 6, 11, 13)])

    def test_agenda(self):
        cal = Calendar([
            Event("b", datetime(2026, 5, 5, 9), timedelta(hours=1)),
            Event("a", datetime(2026, 5, 4, 9), timedelta(hours=1), "FREQ=DAILY;COUNT=2"),
        ])
        self.assertEqual(cal.agenda(datetime(2026, 5, 1), datetime(2026, 6, 1)), [
            (datetime(2026, 5, 4, 9), "a"), (datetime(2026, 5, 5, 9), "a"), (datetime(2026, 5, 5, 9), "b"),
        ])


if __name__ == "__main__":
    unittest.main()
