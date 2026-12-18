"""The ledger: accounts, posted transactions, balances."""

from collections import defaultdict
from decimal import Decimal

from .accounts import ChartOfAccounts
from .errors import LedgerError
from .money import decimals, round_half_up
from .rates import RateTable
from .transactions import Posting, Transaction, check_balanced, check_timestamp, make_postings


class Ledger:
    """A double-entry ledger.

    base_currency: the currency balances and reports are totalled in.
    tz: the ledger's own time zone (a tzinfo). Business days ("as of March 31", the day whose
        exchange rate applies) are calendar days in this time zone.
    """

    def __init__(self, base_currency, tz, rates=None):
        decimals(base_currency)
        self.base = base_currency
        self.tz = tz
        self.rates = rates if rates is not None else RateTable()
        self.accounts = ChartOfAccounts()
        self.transactions = []
        self._next_id = 1

    # --- accounts ---

    def open_account(self, code, name, type):
        return self.accounts.open(code, name, type)

    def close_account(self, code, at):
        """Close an account. Only an account with nothing left in it can be closed."""
        acct = self.accounts.get(code)
        if not acct.is_open:
            raise LedgerError(f"account {code} is already closed")
        check_timestamp(at)
        left = self.balance(code)
        if left:
            raise LedgerError(f"account {code} still has a balance: {left}")
        acct.closed_at = at
        return acct

    # --- time ---

    def local_date(self, ts):
        """The calendar day of a timestamp in the ledger's time zone."""
        return ts.astimezone(self.tz).date()

    def _included(self, txn, as_of):
        return as_of is None or self.local_date(txn.timestamp) <= as_of

    # --- posting ---

    def post(self, timestamp, description, lines):
        """Record a transaction. `lines` are (account, amount, currency) tuples; amounts are
        strings or Decimals, positive for a debit and negative for a credit."""
        check_timestamp(timestamp)
        postings = make_postings(lines)
        check_balanced(postings)
        self._check_open(postings)
        self._convert(postings, self.local_date(timestamp))
        return self._record(timestamp, description, postings)

    def _check_open(self, postings):
        for p in postings:
            acct = self.accounts.get(p.account)
            if not acct.is_open:
                raise LedgerError(f"account {p.account} is closed")

    def _record(self, timestamp, description, postings):
        txn = Transaction(self._next_id, timestamp, description, postings)
        self._next_id += 1
        self.transactions.append(txn)
        return txn

    def _convert(self, postings, day):
        """Set each posting's amount in the base currency, at the day's rate. Within each currency
        the base amounts add up to exactly zero: the rounding difference goes to the posting with
        the largest absolute amount in that currency (the first one on a tie)."""
        by_currency = defaultdict(list)
        for p in postings:
            p.base_amount = round_half_up(self.rates.convert(p.amount, day, p.currency, self.base), self.base)
            by_currency[p.currency].append(p)
        for group in by_currency.values():
            diff = -sum((p.base_amount for p in group), Decimal(0))
            if diff:
                biggest = max(group, key=lambda p: abs(p.amount))
                biggest.base_amount += diff

    def get(self, txn_id):
        for t in self.transactions:
            if t.id == txn_id:
                return t
        raise LedgerError(f"no transaction {txn_id}")

    def reverse(self, txn_id, timestamp, description=None):
        """Cancel a transaction with a new one that undoes it exactly."""
        orig = self.get(txn_id)
        if orig.reversed_by is not None:
            raise LedgerError(f"transaction {txn_id} is already reversed")
        check_timestamp(timestamp)
        postings = [Posting(p.account, -p.amount, p.currency, -p.base_amount) for p in orig.postings]
        self._check_open(postings)
        rev = self._record(timestamp, description or f"Reversal of #{txn_id}", postings)
        rev.reverses = orig.id
        orig.reversed_by = rev.id
        return rev

    # --- balances ---

    def _postings(self, code, as_of=None):
        self.accounts.get(code)
        for t in self.transactions:
            if not self._included(t, as_of):
                continue
            for p in t.postings:
                if p.account == code:
                    yield t, p

    def balance(self, code, as_of=None):
        """{currency: amount} for an account, up to and including the day `as_of` (a date, in the
        ledger's time zone; None = everything). Currencies whose balance is zero are left out."""
        totals = defaultdict(Decimal)
        for _, p in self._postings(code, as_of):
            totals[p.currency] += p.amount
        return {c: v for c, v in sorted(totals.items()) if v != 0}

    def base_balance(self, code, as_of=None):
        """The account's balance in the base currency (sum of its postings' base amounts)."""
        total = Decimal(0)
        for _, p in self._postings(code, as_of):
            total += p.base_amount
        return round_half_up(total, self.base)
