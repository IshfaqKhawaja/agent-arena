"""Reports over a ledger."""

from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal
from typing import List, Optional


@dataclass
class TrialBalanceRow:
    code: str
    name: str
    debit: Decimal
    credit: Decimal


@dataclass
class TrialBalance:
    as_of: Optional[object]
    currency: str
    rows: List[TrialBalanceRow]
    total_debit: Decimal
    total_credit: Decimal

    @property
    def balanced(self):
        return self.total_debit == self.total_credit


def trial_balance(ledger, as_of=None):
    """Every account with a non-zero base-currency balance as of the day, sorted by code; a positive
    balance is a debit and a negative one a credit."""
    rows = []
    for acct in ledger.accounts:
        if not acct.is_open:
            continue  # closed accounts are empty and not reported
        bal = ledger.base_balance(acct.code, as_of)
        if bal == 0:
            continue
        rows.append(TrialBalanceRow(acct.code, acct.name, bal if bal > 0 else Decimal("0.00"), -bal if bal < 0 else Decimal("0.00")))
    return TrialBalance(
        as_of,
        ledger.base,
        rows,
        sum((r.debit for r in rows), Decimal("0.00")),
        sum((r.credit for r in rows), Decimal("0.00")),
    )


def statement(ledger, code, start=None, end=None):
    """The postings to one account between two days (inclusive, in the ledger's time zone), with a
    running balance per currency that starts from everything before `start`."""
    running = defaultdict(Decimal)
    out = []
    for t in ledger.transactions:
        day = ledger.local_date(t.timestamp)
        if end is not None and day > end:
            continue
        for p in t.postings:
            if p.account != code:
                continue
            running[p.currency] += p.amount
            if start is not None and day < start:
                continue
            out.append({"day": day, "txn": t.id, "description": t.description, "amount": p.amount, "currency": p.currency, "balance": running[p.currency]})
    return out


@dataclass
class IncomeStatement:
    start: object
    end: object
    currency: str
    income: list  # [(code, name, amount)], income as positive amounts
    expense: list  # [(code, name, amount)]
    total_income: Decimal
    total_expense: Decimal

    @property
    def net(self):
        return self.total_income - self.total_expense


def income_statement(ledger, start, end):
    """Income and expenses in the base currency for the days start..end (both inclusive). Accounts
    with nothing in the period are left out; each list is sorted by code."""
    sums = defaultdict(Decimal)
    for t in ledger.transactions:
        day = t.timestamp.date()
        if day < start or day > end:
            continue
        for p in t.postings:
            sums[p.account] += p.base_amount
    income, expense = [], []
    for acct in ledger.accounts:
        amount = sums.get(acct.code, Decimal(0))
        if amount == 0:
            continue
        if acct.type == "income":
            income.append((acct.code, acct.name, -amount))
        elif acct.type == "expense":
            expense.append((acct.code, acct.name, amount))
    return IncomeStatement(
        start,
        end,
        ledger.base,
        income,
        expense,
        sum((a for _, _, a in income), Decimal("0.00")),
        sum((a for _, _, a in expense), Decimal("0.00")),
    )
