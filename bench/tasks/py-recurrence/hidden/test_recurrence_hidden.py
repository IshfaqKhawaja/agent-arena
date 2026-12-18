import unittest
from datetime import date, datetime, timedelta, timezone

from events import Calendar, Event, occurrences, parse_rule

H = timedelta(hours=1)
WIDE = (datetime(1990, 1, 1), datetime(2040, 1, 1))


def occ(rule, start, *, window=WIDE, duration=H, exdates=(), rdates=(), overrides=None):
    return occurrences(Event("e", start, duration, rule, list(exdates), list(rdates), dict(overrides or {})), *window)


def days(dts):
    return [d.date().isoformat() for d in dts]


class Rules(unittest.TestCase):
    def test_invalid_rules(self):
        for bad in [
            "COUNT=3", "FREQ=SECONDLY", "FREQ=HOURLY", "FREQ=DAILY;INTERVAL=0", "FREQ=DAILY;INTERVAL=-1",
            "FREQ=DAILY;COUNT=0", "FREQ=DAILY;COUNT=2;UNTIL=20260601", "FREQ=WEEKLY;BYDAY=1MO",
            "FREQ=DAILY;BYDAY=-1FR", "FREQ=MONTHLY;BYDAY=6MO", "FREQ=MONTHLY;BYDAY=0MO", "FREQ=WEEKLY;BYDAY=XX",
            "FREQ=MONTHLY;BYMONTHDAY=0", "FREQ=MONTHLY;BYMONTHDAY=32", "FREQ=MONTHLY;BYMONTHDAY=-32",
            "FREQ=DAILY;BYMONTHDAY=1", "FREQ=WEEKLY;BYMONTHDAY=1", "FREQ=DAILY;FOO=1", "FREQ=WEEKLY;WKST=XX",
            "FREQ=DAILY;UNTIL=2026-06-01", "FREQ=YEARLY;BYMONTH=13", "FREQ=YEARLY;BYMONTH=0", "FREQ=YEARLY;BYDAY=54MO",
            "FREQ=YEARLY;BYMONTH=3;BYDAY=6MO", "FREQ=MONTHLY;BYDAY=MO;BYSETPOS=0", "FREQ=MONTHLY;BYSETPOS=1",
            "FREQ=DAILY;BYDAY=MO;BYSETPOS=1", "FREQ=WEEKLY;BYDAY=MO;BYSETPOS=367",
        ]:
            with self.assertRaises(ValueError, msg=bad):
                parse_rule(bad)
            with self.assertRaises(ValueError, msg=bad):
                Event("e", datetime(2026, 5, 4, 9), H, bad)

    def test_case_and_prefix(self):
        got = occ("rrule:freq=daily;interval=2;count=2", datetime(2026, 5, 4, 9))
        self.assertEqual(got, [datetime(2026, 5, 4, 9), datetime(2026, 5, 6, 9)])

    def test_aware_datetimes_are_refused(self):
        utc = timezone.utc
        with self.assertRaises(ValueError):
            Event("e", datetime(2026, 5, 4, 9, tzinfo=utc), H, "FREQ=DAILY")
        ev = Event("e", datetime(2026, 5, 4, 9), H, "FREQ=DAILY")
        with self.assertRaises(ValueError):
            occurrences(ev, datetime(2026, 5, 1, tzinfo=utc), datetime(2026, 6, 1, tzinfo=utc))


class Daily(unittest.TestCase):
    def test_interval(self):
        self.assertEqual(days(occ("FREQ=DAILY;INTERVAL=3;COUNT=4", datetime(2026, 5, 30, 9))),
                         ["2026-05-30", "2026-06-02", "2026-06-05", "2026-06-08"])

    def test_byday_filters_days(self):
        got = occ("FREQ=DAILY;BYDAY=MO,WE,FR", datetime(2026, 5, 4, 9), window=(datetime(2026, 5, 4), datetime(2026, 5, 12)))
        self.assertEqual(days(got), ["2026-05-04", "2026-05-06", "2026-05-08", "2026-05-11"])

    def test_interval_with_byday(self):
        # every other day from Mon 4 May, keeping only Mondays and Fridays
        got = occ("FREQ=DAILY;INTERVAL=2;BYDAY=MO,FR;COUNT=4", datetime(2026, 5, 4, 9))
        self.assertEqual(days(got), ["2026-05-04", "2026-05-08", "2026-05-18", "2026-05-22"])

    def test_until_is_inclusive(self):
        got = occ("FREQ=DAILY;UNTIL=20260507T090000", datetime(2026, 5, 4, 9))
        self.assertEqual(days(got), ["2026-05-04", "2026-05-05", "2026-05-06", "2026-05-07"])
        got = occ("FREQ=DAILY;UNTIL=20260507T085959", datetime(2026, 5, 4, 9))
        self.assertEqual(days(got), ["2026-05-04", "2026-05-05", "2026-05-06"])

    def test_until_date_covers_the_whole_day(self):
        got = occ("FREQ=DAILY;UNTIL=20260506", datetime(2026, 5, 4, 23, 30))
        self.assertEqual(got, [datetime(2026, 5, d, 23, 30) for d in (4, 5, 6)])


class Weekly(unittest.TestCase):
    def test_rfc_example_wkst_mo(self):
        got = occ("FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO", datetime(1997, 8, 5, 9))
        self.assertEqual(days(got), ["1997-08-05", "1997-08-10", "1997-08-19", "1997-08-24"])

    def test_rfc_example_wkst_su(self):
        got = occ("FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU", datetime(1997, 8, 5, 9))
        self.assertEqual(days(got), ["1997-08-05", "1997-08-17", "1997-08-19", "1997-08-31"])

    def test_wkst_defaults_to_monday(self):
        got = occ("FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU", datetime(1997, 8, 5, 9))
        self.assertEqual(days(got), ["1997-08-05", "1997-08-10", "1997-08-19", "1997-08-24"])

    def test_interval_without_byday(self):
        got = occ("FREQ=WEEKLY;INTERVAL=2;COUNT=3", datetime(2026, 5, 6, 18))
        self.assertEqual(days(got), ["2026-05-06", "2026-05-20", "2026-06-03"])

    def test_start_not_matching_is_not_an_occurrence(self):
        got = occ("FREQ=WEEKLY;BYDAY=MO;COUNT=2", datetime(2026, 5, 6, 18))
        self.assertEqual(days(got), ["2026-05-11", "2026-05-18"])


class Monthly(unittest.TestCase):
    def test_missing_days_are_skipped_not_clamped(self):
        got = occ("FREQ=MONTHLY;COUNT=5", datetime(2026, 1, 31, 10))
        self.assertEqual(days(got), ["2026-01-31", "2026-03-31", "2026-05-31", "2026-07-31", "2026-08-31"])

    def test_interval_from_the_30th(self):
        got = occ("FREQ=MONTHLY;INTERVAL=3;COUNT=4", datetime(2027, 11, 30, 10))
        self.assertEqual(days(got), ["2027-11-30", "2028-05-30", "2028-08-30", "2028-11-30"])

    def test_last_day_of_month(self):
        got = occ("FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4", datetime(2028, 1, 10, 8))
        self.assertEqual(days(got), ["2028-01-31", "2028-02-29", "2028-03-31", "2028-04-30"])

    def test_several_month_days_sorted_and_once(self):
        got = occ("FREQ=MONTHLY;BYMONTHDAY=-1,15,1,30", datetime(2026, 4, 1, 8), window=(datetime(2026, 4, 1), datetime(2026, 6, 1)))
        self.assertEqual(days(got), ["2026-04-01", "2026-04-15", "2026-04-30", "2026-05-01", "2026-05-15", "2026-05-30", "2026-05-31"])

    def test_minus_31(self):
        got = occ("FREQ=MONTHLY;BYMONTHDAY=-31;COUNT=3", datetime(2026, 1, 1, 8))
        self.assertEqual(days(got), ["2026-01-01", "2026-03-01", "2026-05-01"])

    def test_nth_weekday(self):
        self.assertEqual(days(occ("FREQ=MONTHLY;BYDAY=2TU;COUNT=3", datetime(2026, 5, 1, 9))),
                         ["2026-05-12", "2026-06-09", "2026-07-14"])
        self.assertEqual(days(occ("FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", datetime(2026, 5, 1, 9))),
                         ["2026-05-29", "2026-06-26", "2026-07-31"])
        self.assertEqual(days(occ("FREQ=MONTHLY;BYDAY=+1MO,-1MO;COUNT=4", datetime(2026, 5, 1, 9))),
                         ["2026-05-04", "2026-05-25", "2026-06-01", "2026-06-29"])

    def test_fifth_weekday_only_when_it_exists(self):
        got = occ("FREQ=MONTHLY;BYDAY=5TU;COUNT=3", datetime(2026, 1, 1, 9))
        self.assertEqual(days(got), ["2026-03-31", "2026-06-30", "2026-09-29"])

    def test_same_day_from_two_ordinals_once(self):
        got = occ("FREQ=MONTHLY;BYDAY=1FR,-5FR", datetime(2026, 5, 1, 9), window=(datetime(2026, 5, 1), datetime(2026, 6, 1)))
        self.assertEqual(days(got), ["2026-05-01"])

    def test_every_weekday_of_the_month(self):
        got = occ("FREQ=MONTHLY;BYDAY=TU", datetime(2026, 5, 1, 9), window=(datetime(2026, 5, 1), datetime(2026, 6, 10)))
        self.assertEqual(days(got), ["2026-05-05", "2026-05-12", "2026-05-19", "2026-05-26", "2026-06-02", "2026-06-09"])

    def test_friday_the_13th(self):
        got = occ("FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=13;COUNT=3", datetime(2026, 1, 1, 0))
        self.assertEqual(days(got), ["2026-02-13", "2026-03-13", "2026-11-13"])

    def test_interval_with_ordinal(self):
        got = occ("FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR;UNTIL=20261231", datetime(2026, 1, 15, 9))
        self.assertEqual(days(got), ["2026-01-30", "2026-03-27", "2026-05-29", "2026-07-31", "2026-09-25", "2026-11-27"])

    def test_start_mid_month(self):
        got = occ("FREQ=MONTHLY;BYMONTHDAY=1,20;COUNT=3", datetime(2026, 5, 10, 9))
        self.assertEqual(days(got), ["2026-05-20", "2026-06-01", "2026-06-20"])


class CountExdateWindow(unittest.TestCase):
    def test_excluded_occurrences_still_count(self):
        got = occ("FREQ=DAILY;COUNT=5", datetime(2026, 5, 4, 9), exdates=[datetime(2026, 5, 5, 9)])
        self.assertEqual(days(got), ["2026-05-04", "2026-05-06", "2026-05-07", "2026-05-08"])

    def test_exdate_must_match_the_time_or_be_a_date(self):
        got = occ("FREQ=DAILY;COUNT=4", datetime(2026, 5, 4, 9), exdates=[datetime(2026, 5, 5, 10), date(2026, 5, 6)])
        self.assertEqual(days(got), ["2026-05-04", "2026-05-05", "2026-05-07"])

    def test_count_starts_at_the_event_not_the_window(self):
        got = occ("FREQ=DAILY;COUNT=10", datetime(2026, 5, 1, 9), window=(datetime(2026, 5, 8), datetime(2026, 6, 1)))
        self.assertEqual(days(got), ["2026-05-08", "2026-05-09", "2026-05-10"])

    def test_window_is_half_open(self):
        ev = Event("e", datetime(2026, 5, 4, 9), timedelta(0), "FREQ=DAILY")
        self.assertEqual(occurrences(ev, datetime(2026, 5, 5, 9), datetime(2026, 5, 7, 9)), [datetime(2026, 5, 5, 9), datetime(2026, 5, 6, 9)])
        self.assertEqual(occurrences(ev, datetime(2026, 5, 5, 9), datetime(2026, 5, 5, 9)), [])

    def test_running_occurrence_overlaps_the_window(self):
        ev = Event("e", datetime(2026, 5, 4, 22), timedelta(hours=3), "FREQ=DAILY;COUNT=3")
        self.assertEqual(occurrences(ev, datetime(2026, 5, 5), datetime(2026, 5, 6)), [datetime(2026, 5, 4, 22), datetime(2026, 5, 5, 22)])
        self.assertEqual(occurrences(ev, datetime(2026, 5, 5, 1), datetime(2026, 5, 5, 2)), [])
        single = Event("s", datetime(2026, 5, 4, 22), timedelta(hours=3))
        self.assertEqual(occurrences(single, datetime(2026, 5, 5), datetime(2026, 5, 6)), [datetime(2026, 5, 4, 22)])

    def test_window_backwards_is_an_error(self):
        ev = Event("e", datetime(2026, 5, 4, 9), H, "FREQ=DAILY")
        with self.assertRaises(ValueError):
            occurrences(ev, datetime(2026, 6, 1), datetime(2026, 5, 1))

    def test_far_window_open_ended(self):
        got = occ("FREQ=DAILY;INTERVAL=7", datetime(2026, 5, 4, 9), window=(datetime(2035, 1, 1), datetime(2035, 1, 15)))
        self.assertEqual(days(got), ["2035-01-01", "2035-01-08"])

    def test_agenda_and_busy_days(self):
        cal = Calendar([
            Event("rent", datetime(2026, 1, 31, 8), timedelta(0), "FREQ=MONTHLY;BYMONTHDAY=-1"),
            Event("club", datetime(2026, 1, 1, 19), H, "FREQ=MONTHLY;BYDAY=-1FR"),
        ])
        got = cal.agenda(datetime(2026, 2, 1), datetime(2026, 4, 1))
        self.assertEqual(got, [
            (datetime(2026, 2, 27, 19), "club"), (datetime(2026, 2, 28, 8), "rent"),
            (datetime(2026, 3, 27, 19), "club"), (datetime(2026, 3, 31, 8), "rent"),
        ])
        self.assertEqual(cal.busy_days(datetime(2026, 2, 1), datetime(2026, 3, 1)), [date(2026, 2, 27), date(2026, 2, 28)])



class Yearly(unittest.TestCase):
    def test_leap_day(self):
        self.assertEqual(days(occ("FREQ=YEARLY;COUNT=3", datetime(2024, 2, 29, 8))), ["2024-02-29", "2028-02-29", "2032-02-29"])

    def test_nth_weekday_of_a_month(self):
        got = occ("FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=3", datetime(2026, 1, 1, 12))
        self.assertEqual(days(got), ["2026-11-26", "2027-11-25", "2028-11-23"])

    def test_nth_weekday_of_the_year(self):
        self.assertEqual(days(occ("FREQ=YEARLY;BYDAY=20MO;COUNT=2", datetime(2026, 1, 1, 12))), ["2026-05-18", "2027-05-17"])
        self.assertEqual(days(occ("FREQ=YEARLY;BYDAY=-1FR;COUNT=2", datetime(2026, 1, 1, 12))), ["2026-12-25", "2027-12-31"])
        self.assertEqual(days(occ("FREQ=YEARLY;BYDAY=53TH;COUNT=1", datetime(2026, 1, 1, 12))), ["2026-12-31"])

    def test_month_days(self):
        self.assertEqual(days(occ("FREQ=YEARLY;BYMONTH=1,7;BYMONTHDAY=1;COUNT=3", datetime(2026, 1, 1, 0))), ["2026-01-01", "2026-07-01", "2027-01-01"])
        self.assertEqual(days(occ("FREQ=YEARLY;BYMONTHDAY=-1;COUNT=3", datetime(2026, 1, 15, 0))), ["2026-01-31", "2026-02-28", "2026-03-31"])
        self.assertEqual(days(occ("FREQ=YEARLY;BYMONTH=6,2;COUNT=3", datetime(2026, 1, 30, 0))), ["2026-06-30", "2027-06-30", "2028-06-30"])

    def test_interval(self):
        self.assertEqual(days(occ("FREQ=YEARLY;INTERVAL=2;BYMONTH=3;BYDAY=-1SU;COUNT=2", datetime(2026, 1, 1, 2))), ["2026-03-29", "2028-03-26"])


class SetPos(unittest.TestCase):
    def test_last_weekday_of_the_month(self):
        got = occ("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;COUNT=3", datetime(2026, 1, 1, 17))
        self.assertEqual(days(got), ["2026-01-30", "2026-02-27", "2026-03-31"])

    def test_first_and_last(self):
        got = occ("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1,-1;COUNT=4", datetime(2026, 5, 1, 9))
        self.assertEqual(days(got), ["2026-05-01", "2026-05-29", "2026-06-01", "2026-06-30"])

    def test_weekly_and_out_of_range(self):
        self.assertEqual(days(occ("FREQ=WEEKLY;BYDAY=MO,WE,FR;BYSETPOS=2,10;COUNT=2", datetime(2026, 5, 4, 9))), ["2026-05-06", "2026-05-13"])

    def test_chosen_before_the_start_is_not_replaced(self):
        got = occ("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1;COUNT=2", datetime(2026, 5, 10, 9))
        self.assertEqual(days(got), ["2026-06-01", "2026-07-01"])

    def test_yearly(self):
        got = occ("FREQ=YEARLY;BYMONTH=1,2;BYMONTHDAY=1,-1;BYSETPOS=2,-2;COUNT=4", datetime(2026, 1, 1, 9))
        self.assertEqual(days(got), ["2026-01-31", "2026-02-01", "2027-01-31", "2027-02-01"])


class ByMonth(unittest.TestCase):
    def test_daily_and_weekly(self):
        got = occ("FREQ=DAILY;INTERVAL=10;BYMONTH=2", datetime(2026, 1, 1, 9), window=(datetime(2026, 1, 1), datetime(2027, 1, 1)))
        self.assertEqual(days(got), ["2026-02-10", "2026-02-20"])
        got = occ("FREQ=WEEKLY;BYDAY=MO;BYMONTH=6;COUNT=5", datetime(2026, 5, 1, 9))
        self.assertEqual(days(got), ["2026-06-01", "2026-06-08", "2026-06-15", "2026-06-22", "2026-06-29"])

    def test_monthly(self):
        got = occ("FREQ=MONTHLY;BYMONTH=3,9;COUNT=3", datetime(2026, 1, 31, 9))
        self.assertEqual(days(got), ["2026-03-31", "2027-03-31", "2028-03-31"])


class RDatesAndOverrides(unittest.TestCase):
    def test_rdates(self):
        start = datetime(2026, 5, 4, 9)
        got = occ("FREQ=DAILY;COUNT=2", start, rdates=[datetime(2026, 5, 20, 7), datetime(2026, 5, 5, 9), datetime(2026, 5, 1, 9)])
        self.assertEqual(got, [datetime(2026, 5, 1, 9), start, datetime(2026, 5, 5, 9), datetime(2026, 5, 20, 7)])
        got = occ("FREQ=DAILY;UNTIL=20260505", start, rdates=[datetime(2026, 6, 1, 9)], exdates=[date(2026, 6, 1)])
        self.assertEqual(days(got), ["2026-05-04", "2026-05-05"])
        self.assertEqual(occ(None, start, rdates=[datetime(2026, 5, 6, 9)]), [start, datetime(2026, 5, 6, 9)])

    def test_moved_and_cancelled(self):
        start = datetime(2026, 5, 4, 9)
        got = occ("FREQ=DAILY;COUNT=4", start, overrides={datetime(2026, 5, 5, 9): datetime(2026, 5, 5, 15), datetime(2026, 5, 6, 9): None})
        self.assertEqual(got, [start, datetime(2026, 5, 5, 15), datetime(2026, 5, 7, 9)])

    def test_moved_into_and_out_of_the_window(self):
        start = datetime(2026, 5, 4, 9)
        moves = {datetime(2026, 5, 20, 9): datetime(2026, 5, 10, 12), datetime(2026, 5, 1, 9): datetime(2026, 5, 11, 8), datetime(2026, 5, 12, 9): datetime(2026, 6, 1, 9)}
        got = occ("FREQ=DAILY", datetime(2026, 4, 25, 9), window=(datetime(2026, 5, 10), datetime(2026, 5, 13)), overrides=moves)
        self.assertEqual(got, [datetime(2026, 5, 10, 9), datetime(2026, 5, 10, 12), datetime(2026, 5, 11, 8), datetime(2026, 5, 11, 9)])

    def test_moved_occurrence_keeps_its_duration(self):
        got = occ("FREQ=WEEKLY;COUNT=2", datetime(2026, 5, 4, 9), duration=timedelta(hours=3),
                  window=(datetime(2026, 5, 20, 1), datetime(2026, 5, 21)), overrides={datetime(2026, 5, 11, 9): datetime(2026, 5, 19, 23)})
        self.assertEqual(got, [datetime(2026, 5, 19, 23)])

    def test_overrides_that_match_nothing(self):
        start = datetime(2026, 5, 4, 9)
        got = occ("FREQ=DAILY;COUNT=2", start, exdates=[datetime(2026, 5, 5, 9)], overrides={
            datetime(2026, 5, 5, 9): datetime(2026, 5, 9, 9), datetime(2026, 5, 6, 9): datetime(2026, 5, 9, 10), datetime(2026, 5, 4, 10): None,
        })
        self.assertEqual(got, [start])

    def test_two_occurrences_moved_to_the_same_time(self):
        got = occ("FREQ=DAILY;COUNT=3", datetime(2026, 5, 4, 9), overrides={datetime(2026, 5, 4, 9): datetime(2026, 5, 6, 9)})
        self.assertEqual(days(got), ["2026-05-05", "2026-05-06"])


if __name__ == "__main__":
    unittest.main()
