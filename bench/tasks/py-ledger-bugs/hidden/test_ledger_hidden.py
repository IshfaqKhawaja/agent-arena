import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D

from ledger import Ledger, LedgerError, income_statement, statement, trial_balance

UTC = timezone.utc
PLUS10 = timezone(timedelta(hours=10))
MINUS5 = timezone(timedelta(hours=-5))


def book(tz=UTC):
    led = Ledger("USD", tz)
    for code, name, type in [
        ("1000", "Cash", "asset"),
        ("1100", "Bank EUR", "asset"),
        ("1200", "Clearing", "asset"),
        ("4000", "Sales", "income"),
        ("4001", "Services", "income"),
        ("4002", "Fees", "income"),
        ("5000", "Rent", "expense"),
    ]:
        led.open_account(code, name, type)
    led.rates.add(date(2026, 1, 1), "EUR", "USD", "1.10")
    return led


def sale(led, ts, amount="10.00", cur="USD"):
    return led.post(ts, "sale", [("1000", amount, cur), ("4000", "-" + amount, cur)])


class AsOfDay(unittest.TestCase):
    """Bug 1: days are calendar days in the ledger's time zone."""

    def test_early_morning_next_day_east_of_utc_is_excluded(self):
        led = book(PLUS10)
        sale(led, datetime(2026, 3, 31, 9, tzinfo=PLUS10), "5.00")
        sale(led, datetime(2026, 4, 1, 1, tzinfo=PLUS10), "7.00")
        self.assertEqual(led.balance("1000", as_of=date(2026, 3, 31)), {"USD": D("5.00")})
        self.assertEqual(led.balance("1000", as_of=date(2026, 4, 1)), {"USD": D("12.00")})

    def test_late_evening_west_of_utc_is_included(self):
        led = book(MINUS5)
        sale(led, datetime(2026, 3, 31, 22, tzinfo=MINUS5), "7.00")
        self.assertEqual(led.balance("1000", as_of=date(2026, 3, 31)), {"USD": D("7.00")})
        self.assertEqual(led.base_balance("1000", as_of=date(2026, 3, 31)), D("7.00"))

    def test_timestamp_given_in_another_offset(self):
        led = book(PLUS10)
        sale(led, datetime(2026, 3, 31, 15, tzinfo=UTC), "7.00")  # 1 April 01:00 in the ledger
        self.assertEqual(led.balance("1000", as_of=date(2026, 3, 31)), {})
        self.assertEqual(led.balance("1000", as_of=date(2026, 4, 1)), {"USD": D("7.00")})

    def test_rate_of_the_ledger_day(self):
        led = book(PLUS10)
        led.rates.add(date(2026, 3, 31), "EUR", "USD", "1.10")
        led.rates.add(date(2026, 4, 1), "EUR", "USD", "1.20")
        t = led.post(datetime(2026, 3, 31, 20, tzinfo=UTC), "eur", [("1100", "100.00", "EUR"), ("4000", "-100.00", "EUR")])
        self.assertEqual([p.base_amount for p in t.postings], [D("120.00"), D("-120.00")])

    def test_rate_of_the_ledger_day_west(self):
        led = book(MINUS5)
        led.rates.add(date(2026, 3, 31), "EUR", "USD", "1.10")
        led.rates.add(date(2026, 4, 1), "EUR", "USD", "1.20")
        t = led.post(datetime(2026, 4, 1, 2, tzinfo=UTC), "eur", [("1100", "100.00", "EUR"), ("4000", "-100.00", "EUR")])
        self.assertEqual(t.postings[0].base_amount, D("110.00"))

    def test_trial_balance_as_of_uses_the_ledger_day(self):
        led = book(PLUS10)
        sale(led, datetime(2026, 3, 30, 12, tzinfo=PLUS10), "5.00")
        sale(led, datetime(2026, 3, 31, 15, tzinfo=UTC), "7.00")
        tb = trial_balance(led, date(2026, 3, 31))
        self.assertEqual([(r.code, r.debit, r.credit) for r in tb.rows], [("1000", D("5.00"), D("0.00")), ("4000", D("0.00"), D("5.00"))])

    def test_income_statement_uses_the_ledger_day(self):
        led = book(PLUS10)
        sale(led, datetime(2026, 3, 31, 15, tzinfo=UTC), "7.00")  # 1 April in the ledger
        sale(led, datetime(2026, 3, 1, 0, 30, tzinfo=PLUS10), "5.00")  # 28 Feb 14:30 UTC
        led.post(datetime(2026, 3, 10, tzinfo=PLUS10), "rent", [("5000", "2.00", "USD"), ("1000", "-2.00", "USD")])
        st = income_statement(led, date(2026, 3, 1), date(2026, 3, 31))
        self.assertEqual(st.income, [("4000", "Sales", D("5.00"))])
        self.assertEqual(st.expense, [("5000", "Rent", D("2.00"))])
        self.assertEqual(st.net, D("3.00"))
        self.assertEqual(income_statement(led, date(2026, 4, 1), date(2026, 4, 1)).total_income, D("7.00"))

    def test_income_statement_regression(self):
        led = book()
        sale(led, datetime(2026, 3, 1, 12, tzinfo=UTC), "4.00", "EUR")
        st = income_statement(led, date(2026, 3, 1), date(2026, 3, 1))
        self.assertEqual((st.total_income, st.total_expense, st.expense), (D("4.40"), D("0.00"), []))

    def test_statement_regression(self):
        led = book(PLUS10)
        sale(led, datetime(2026, 3, 31, 15, tzinfo=UTC), "7.00")
        self.assertEqual([l["day"] for l in statement(led, "1000")], [date(2026, 4, 1)])


class Reversal(unittest.TestCase):
    """Bug 2: a reversal undoes the original exactly, in the base currency too."""

    def test_reversal_uses_the_original_base_amounts(self):
        led = book()
        led.rates.add(date(2026, 3, 10), "EUR", "USD", "1.20")
        t = led.post(datetime(2026, 3, 1, tzinfo=UTC), "eur", [("1100", "100.00", "EUR"), ("4000", "-100.00", "EUR")])
        r = led.reverse(t.id, datetime(2026, 3, 15, tzinfo=UTC))
        self.assertEqual([(p.account, p.amount, p.currency, p.base_amount) for p in r.postings], [
            ("1100", D("-100.00"), "EUR", D("-110.00")),
            ("4000", D("100.00"), "EUR", D("110.00")),
        ])
        self.assertEqual(led.base_balance("1100"), D("0.00"))
        self.assertEqual(led.base_balance("4000"), D("0.00"))
        self.assertEqual(trial_balance(led).rows, [])

    def test_reversal_without_a_rate_on_its_day(self):
        led = Ledger("USD", UTC)
        led.open_account("1100", "Bank EUR", "asset")
        led.open_account("4000", "Sales", "income")
        led.rates.add(date(2026, 3, 1), "EUR", "USD", "1.10")
        t = led.post(datetime(2026, 3, 1, tzinfo=UTC), "eur", [("1100", "10.00", "EUR"), ("4000", "-10.00", "EUR")])
        led.rates = type(led.rates)()  # rates table replaced; the original's base amounts still stand
        r = led.reverse(t.id, datetime(2026, 3, 2, tzinfo=UTC))
        self.assertEqual([p.base_amount for p in r.postings], [D("-11.00"), D("11.00")])

    def test_reversal_links_and_once_only(self):
        led = book()
        t = sale(led, datetime(2026, 3, 1, tzinfo=UTC))
        r = led.reverse(t.id, datetime(2026, 3, 2, tzinfo=UTC))
        self.assertEqual((r.reverses, t.reversed_by), (t.id, r.id))
        self.assertEqual(r.description, f"Reversal of #{t.id}")
        with self.assertRaises(LedgerError):
            led.reverse(t.id, datetime(2026, 3, 3, tzinfo=UTC))
        self.assertEqual(led.balance("1000"), {})

    def test_reversal_shows_on_its_own_day(self):
        led = book()
        t = sale(led, datetime(2026, 3, 1, tzinfo=UTC))
        led.reverse(t.id, datetime(2026, 3, 5, tzinfo=UTC))
        self.assertEqual(led.balance("1000", as_of=date(2026, 3, 4)), {"USD": D("10.00")})


class Rounding(unittest.TestCase):
    """Bug 3: the base amounts of every transaction add up to exactly zero."""

    def split(self, led, cash_first=True):
        led.rates.add(date(2026, 3, 1), "EUR", "USD", "1.0857")
        lines = [("4000", "-33.33", "EUR"), ("4001", "-33.33", "EUR"), ("4002", "-33.34", "EUR")]
        lines = [("1100", "100.00", "EUR")] + lines if cash_first else lines + [("1100", "100.00", "EUR")]
        return led.post(datetime(2026, 3, 1, tzinfo=UTC), "split", lines)

    def test_difference_goes_to_the_largest_posting(self):
        led = book()
        t = self.split(led)
        self.assertEqual([p.base_amount for p in t.postings], [D("108.58"), D("-36.19"), D("-36.19"), D("-36.20")])

    def test_difference_on_a_credit(self):
        led = book()
        led.rates.add(date(2026, 3, 1), "EUR", "USD", "1.0857")
        t = led.post(datetime(2026, 3, 1, tzinfo=UTC), "x", [
            ("5000", "33.33", "EUR"), ("1000", "33.33", "EUR"), ("1200", "33.34", "EUR"), ("1100", "-100.00", "EUR"),
        ])
        self.assertEqual([p.base_amount for p in t.postings], [D("36.19"), D("36.19"), D("36.20"), D("-108.58")])

    def test_largest_posting_unique(self):
        led = book()
        led.rates.add(date(2026, 3, 1), "EUR", "USD", "1.0857")
        t = led.post(datetime(2026, 3, 1, tzinfo=UTC), "y", [
            ("5000", "-0.10", "EUR"), ("1000", "-0.10", "EUR"), ("1100", "0.05", "EUR"), ("1200", "0.15", "EUR"),
        ])
        # -0.10857 -> -0.11, -0.11, 0.054285 -> 0.05, 0.162855 -> 0.16: sum -0.01, the largest is 1200
        self.assertEqual([p.base_amount for p in t.postings], [D("-0.11"), D("-0.11"), D("0.05"), D("0.17")])

    def test_tie_goes_to_the_first(self):
        led = book()
        led.rates.add(date(2026, 3, 1), "EUR", "USD", "1.0857")
        # 0.11 + 0.11 - 0.08 - 0.08 - 0.07 = -0.01; 5000 and 1000 tie for the largest amount
        t = led.post(datetime(2026, 3, 1, tzinfo=UTC), "x", [
            ("5000", "0.10", "EUR"), ("1000", "0.10", "EUR"), ("1100", "-0.07", "EUR"), ("1200", "-0.07", "EUR"), ("4000", "-0.06", "EUR"),
        ])
        self.assertEqual([p.base_amount for p in t.postings], [D("0.12"), D("0.11"), D("-0.08"), D("-0.08"), D("-0.07")])

    def test_trial_balance_balances(self):
        led = book()
        self.split(led)
        self.split(led, cash_first=False)
        led.rates.add(date(2026, 3, 2), "GBP", "USD", "1.2713")
        led.post(datetime(2026, 3, 2, tzinfo=UTC), "gbp", [
            ("1200", "10.01", "GBP"), ("1200", "10.01", "GBP"), ("4000", "-20.02", "GBP"),
        ])
        tb = trial_balance(led)
        self.assertTrue(tb.balanced)
        self.assertEqual(tb.total_debit, tb.total_credit)
        self.assertEqual(tb.total_debit, D("242.62"))

    def test_mixed_currency_transaction(self):
        led = book()
        led.rates.add(date(2026, 3, 1), "EUR", "USD", "1.0857")
        t = led.post(datetime(2026, 3, 1, tzinfo=UTC), "fx", [
            ("1100", "33.33", "EUR"), ("1200", "-33.33", "EUR"), ("1200", "36.19", "USD"), ("1000", "-36.19", "USD"),
        ])
        self.assertEqual([p.base_amount for p in t.postings], [D("36.19"), D("-36.19"), D("36.19"), D("-36.19")])

    def test_reversal_of_an_adjusted_transaction(self):
        led = book()
        t = self.split(led)
        r = led.reverse(t.id, datetime(2026, 3, 9, tzinfo=UTC))
        self.assertEqual([p.base_amount for p in r.postings], [D("-108.58"), D("36.19"), D("36.19"), D("36.20")])


class Closing(unittest.TestCase):
    """Bug 4: an account can be closed only when it is empty in every currency."""

    def test_zero_in_base_but_not_in_each_currency(self):
        led = book()
        led.post(datetime(2026, 3, 1, tzinfo=UTC), "buy eur", [
            ("1200", "100.00", "EUR"), ("1100", "-100.00", "EUR"), ("1200", "-110.00", "USD"), ("1000", "110.00", "USD"),
        ])
        self.assertEqual(led.base_balance("1200"), D("0.00"))
        with self.assertRaises(LedgerError):
            led.close_account("1200", datetime(2026, 3, 2, tzinfo=UTC))
        self.assertTrue(led.accounts.get("1200").is_open)

    def test_empty_in_every_currency_but_not_in_base(self):
        led = book()
        led.rates.add(date(2026, 3, 5), "EUR", "USD", "1.20")
        led.post(datetime(2026, 3, 1, tzinfo=UTC), "in", [("1100", "100.00", "EUR"), ("4000", "-100.00", "EUR")])
        led.post(datetime(2026, 3, 6, tzinfo=UTC), "out", [("5000", "100.00", "EUR"), ("1100", "-100.00", "EUR")])
        self.assertEqual(led.balance("1100"), {})
        self.assertEqual(led.base_balance("1100"), D("-10.00"))
        at = datetime(2026, 3, 7, tzinfo=UTC)
        led.close_account("1100", at)
        self.assertEqual(led.accounts.get("1100").closed_at, at)

    def test_one_currency_left(self):
        led = book()
        led.post(datetime(2026, 3, 1, tzinfo=UTC), "a", [("1200", "50.00", "EUR"), ("4000", "-50.00", "EUR")])
        with self.assertRaises(LedgerError):
            led.close_account("1200", datetime(2026, 3, 2, tzinfo=UTC))

    def test_closed_account_takes_no_postings(self):
        led = book()
        led.close_account("5000", datetime(2026, 3, 1, tzinfo=UTC))
        with self.assertRaises(LedgerError):
            led.post(datetime(2026, 3, 2, tzinfo=UTC), "rent", [("5000", "1.00", "USD"), ("1000", "-1.00", "USD")])
        with self.assertRaises(LedgerError):
            led.close_account("5000", datetime(2026, 3, 3, tzinfo=UTC))

    def test_balance_in_base_currency_blocks_closing(self):
        led = book()
        sale(led, datetime(2026, 3, 1, tzinfo=UTC))
        with self.assertRaises(LedgerError):
            led.close_account("1000", datetime(2026, 3, 2, tzinfo=UTC))


class SpecElsewhere(unittest.TestCase):
    """Parts of the specification that no bug report mentions."""

    def test_quote_of_the_same_day(self):
        led = book()
        led.rates.add(date(2026, 3, 10), "EUR", "USD", "1.20")
        t = led.post(datetime(2026, 3, 10, 12, tzinfo=UTC), "eur", [("1100", "10.00", "EUR"), ("4000", "-10.00", "EUR")])
        self.assertEqual(t.postings[0].base_amount, D("12.00"))
        self.assertEqual(led.rates.convert(D("1"), date(2026, 3, 9), "EUR", "USD"), D("1.10"))

    def test_direct_quote_wins_over_a_newer_reverse_quote(self):
        led = book()
        led.rates.add(date(2026, 3, 1), "USD", "EUR", "0.5")
        t = led.post(datetime(2026, 3, 5, tzinfo=UTC), "eur", [("1100", "10.00", "EUR"), ("4000", "-10.00", "EUR")])
        self.assertEqual(t.postings[0].base_amount, D("11.00"))
        led.rates.add(date(2026, 3, 1), "USD", "GBP", "0.8")
        t = led.post(datetime(2026, 3, 5, tzinfo=UTC), "gbp", [("1000", "10.00", "GBP"), ("4000", "-10.00", "GBP")])
        self.assertEqual(t.postings[0].base_amount, D("12.50"))

    def test_trial_balance_includes_closed_accounts(self):
        led = book()
        led.rates.add(date(2026, 3, 5), "EUR", "USD", "1.20")
        led.post(datetime(2026, 3, 1, tzinfo=UTC), "in", [("1100", "100.00", "EUR"), ("4000", "-100.00", "EUR")])
        led.post(datetime(2026, 3, 6, tzinfo=UTC), "out", [("5000", "100.00", "EUR"), ("1100", "-100.00", "EUR")])
        led.close_account("1100", datetime(2026, 3, 7, tzinfo=UTC))
        tb = trial_balance(led)
        self.assertTrue(tb.balanced)
        self.assertEqual([(r.code, r.debit, r.credit) for r in tb.rows], [
            ("1100", D("0.00"), D("10.00")), ("4000", D("0.00"), D("110.00")), ("5000", D("120.00"), D("0.00")),
        ])

    def test_no_backdated_postings_to_a_closed_account(self):
        led = book()
        led.close_account("5000", datetime(2026, 3, 10, tzinfo=UTC))
        with self.assertRaises(LedgerError):
            led.post(datetime(2026, 3, 1, tzinfo=UTC), "old rent", [("5000", "1.00", "USD"), ("1000", "-1.00", "USD")])
        self.assertEqual(led.transactions, [])


class Regressions(unittest.TestCase):
    def test_inverse_rate(self):
        led = book()
        led.rates.add(date(2026, 3, 1), "USD", "JPY", "150")
        t = led.post(datetime(2026, 3, 2, tzinfo=UTC), "yen", [("1000", "3000", "JPY"), ("4000", "-3000", "JPY")])
        self.assertEqual(t.postings[0].base_amount, D("20.00"))

    def test_no_rate_is_an_error(self):
        led = book()
        with self.assertRaises(LedgerError):
            led.post(datetime(2026, 3, 2, tzinfo=UTC), "chf", [("1000", "1.00", "CHF"), ("4000", "-1.00", "CHF")])
        self.assertEqual(led.transactions, [])

    def test_naive_timestamp_is_an_error(self):
        led = book()
        with self.assertRaises(LedgerError):
            sale(led, datetime(2026, 3, 1))

    def test_balance_by_currency(self):
        led = book()
        sale(led, datetime(2026, 3, 1, tzinfo=UTC), "3.00")
        sale(led, datetime(2026, 3, 1, tzinfo=UTC), "4.00", "EUR")
        self.assertEqual(led.balance("1000"), {"EUR": D("4.00"), "USD": D("3.00")})
        self.assertEqual(led.base_balance("1000"), D("7.40"))


if __name__ == "__main__":
    unittest.main()
