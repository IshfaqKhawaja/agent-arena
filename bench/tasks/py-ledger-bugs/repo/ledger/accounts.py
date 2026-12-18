"""The chart of accounts."""

from dataclasses import dataclass, field
from typing import Optional

from .errors import LedgerError

TYPES = ("asset", "liability", "equity", "income", "expense")


@dataclass
class Account:
    code: str
    name: str
    type: str
    closed_at: Optional[object] = None  # the datetime it was closed, or None
    tags: set = field(default_factory=set)

    @property
    def is_open(self):
        return self.closed_at is None


class ChartOfAccounts:
    def __init__(self):
        self._accounts = {}

    def open(self, code, name, type):
        if type not in TYPES:
            raise LedgerError(f"unknown account type {type}")
        if code in self._accounts:
            raise LedgerError(f"account {code} already exists")
        acct = Account(code, name, type)
        self._accounts[code] = acct
        return acct

    def get(self, code):
        try:
            return self._accounts[code]
        except KeyError:
            raise LedgerError(f"no account {code}") from None

    def __iter__(self):
        return iter(sorted(self._accounts.values(), key=lambda a: a.code))

    def __contains__(self, code):
        return code in self._accounts
