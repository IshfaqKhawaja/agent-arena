"""Postings and transactions."""

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import List, Optional

from .errors import LedgerError
from .money import money


@dataclass
class Posting:
    account: str
    amount: Decimal  # positive = debit, negative = credit, in `currency`
    currency: str
    base_amount: Optional[Decimal] = None  # the amount in the ledger's base currency, set on posting


@dataclass
class Transaction:
    id: int
    timestamp: datetime
    description: str
    postings: List[Posting]
    reverses: Optional[int] = None  # id of the transaction this one reverses
    reversed_by: Optional[int] = None
    meta: dict = field(default_factory=dict)


def make_postings(lines):
    """Postings from (account, amount, currency) tuples, checked."""
    postings = []
    for line in lines:
        if len(line) != 3:
            raise LedgerError(f"a posting is (account, amount, currency), got {line!r}")
        account, amount, currency = line
        amt = money(amount, currency)
        if amt == 0:
            raise LedgerError("a posting cannot be zero")
        postings.append(Posting(account, amt, currency))
    return postings


def check_balanced(postings):
    """A transaction must have two or more postings and balance in every currency."""
    if len(postings) < 2:
        raise LedgerError("a transaction needs at least two postings")
    totals = defaultdict(Decimal)
    for p in postings:
        totals[p.currency] += p.amount
    for cur, total in totals.items():
        if total != 0:
            raise LedgerError(f"transaction does not balance in {cur}: {total}")


def check_timestamp(ts):
    if not isinstance(ts, datetime):
        raise LedgerError("a transaction needs a datetime")
    if ts.tzinfo is None or ts.utcoffset() is None:
        raise LedgerError("a transaction timestamp must be timezone-aware")
