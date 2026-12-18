import unittest
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from ledger import Ledger, LedgerError, trial_balance

UTC = timezone.utc


def book():
    led = Ledger("USD", UTC)
    led.open_account("1000", "Cash", "asset")
    led.open_account("4000", "Sales", "income")
    led.open_account("5000", "Rent", "expense")
    return led


class LedgerBasics(unittest.TestCase):
    def test_post_and_balance(self):
        led = book()
        led.post(datetime(2026, 3, 1, 10, tzinfo=UTC), "sale", [("1000", "120.00", "USD"), ("4000", "-120.00", "USD")])
        led.post(datetime(2026, 3, 2, 10, tzinfo=UTC), "rent", [("5000", "50.00", "USD"), ("1000", "-50.00", "USD")])
        self.assertEqual(led.balance("1000"), {"USD": Decimal("70.00")})
        self.assertEqual(led.balance("1000", as_of=date(2026, 3, 1)), {"USD": Decimal("120.00")})

    def test_unbalanced_is_refused(self):
        led = book()
        with self.assertRaises(LedgerError):
            led.post(datetime(2026, 3, 1, tzinfo=UTC), "bad", [("1000", "10.00", "USD"), ("4000", "-9.00", "USD")])

    def test_trial_balance(self):
        led = book()
        led.post(datetime(2026, 3, 1, tzinfo=UTC), "sale", [("1000", "120.00", "USD"), ("4000", "-120.00", "USD")])
        tb = trial_balance(led)
        self.assertTrue(tb.balanced)
        self.assertEqual([(r.code, r.debit, r.credit) for r in tb.rows], [("1000", Decimal("120.00"), Decimal("0.00")), ("4000", Decimal("0.00"), Decimal("120.00"))])

    def test_foreign_currency_posting(self):
        led = book()
        led.rates.add(date(2026, 2, 27), "EUR", "USD", "1.10")
        t = led.post(datetime(2026, 3, 1, 12, tzinfo=UTC), "eur sale", [("1000", "100.00", "EUR"), ("4000", "-100.00", "EUR")])
        self.assertEqual([p.base_amount for p in t.postings], [Decimal("110.00"), Decimal("-110.00")])
        self.assertEqual(led.balance("1000"), {"EUR": Decimal("100.00")})


if __name__ == "__main__":
    unittest.main()
