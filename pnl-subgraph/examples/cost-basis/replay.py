#!/usr/bin/env python3
"""Replay one ordered position history under exact and legacy basis accounting."""

import argparse
import gzip
import json
from dataclasses import dataclass
from fractions import Fraction
from math import floor
from pathlib import Path


SCALE = 1_000_000
MODES = {
    "exact": (False, False, False),
    "fill_price_only": (True, False, False),
    "running_average_only": (False, True, False),
    "legacy": (True, True, True),
}
ENTRY_ACTIONS = {"buy", "split"}
LIFECYCLE_ACTIONS = {"split", "merge", "redeem"}
EVENT_COLUMNS = ["block", "log_index", "token", "action", "shares_micro", "cash_or_price_micro"]


@dataclass(frozen=True)
class Event:
    block: int
    log_index: int
    token: int
    action: str
    shares: int
    value: int

    @property
    def key(self):
        return self.block, self.log_index, self.token

    @property
    def cash(self):
        if self.action in LIFECYCLE_ACTIONS:
            return Fraction(self.shares * self.value, SCALE)
        return Fraction(self.value)

    @property
    def price(self):
        return self.cash * SCALE / self.shares


@dataclass
class Position:
    shares: int = 0
    basis: Fraction = Fraction(0)
    realized: Fraction = Fraction(0)
    net_cash: Fraction = Fraction(0)
    latest_entry_price: Fraction | None = None

    def apply(self, event, floor_fill_price, floor_running_average, truncate_exit):
        price = event.price
        if floor_fill_price:
            price = floor(price)
        priced_cash = Fraction(price * event.shares, SCALE)

        if event.action in ENTRY_ACTIONS:
            self.net_cash -= event.cash
            self.shares += event.shares
            self.basis += priced_cash
            self.latest_entry_price = self.basis * SCALE / self.shares
            if floor_running_average:
                self.latest_entry_price = floor(self.latest_entry_price)
                self.basis = Fraction(self.latest_entry_price * self.shares, SCALE)
            return

        if event.shares > self.shares:
            raise ValueError(f"Exit exceeds tracked shares at {event.key}")
        removed_basis = self.basis * event.shares / self.shares
        pnl = priced_cash - removed_basis
        self.realized += int(pnl) if truncate_exit else pnl
        self.net_cash += event.cash
        self.shares -= event.shares
        self.basis -= removed_basis

    def summary(self):
        return {
            "ending_shares_micro": self.shares,
            "remaining_basis_micro": str(self.basis),
            "realized_pnl_micro": str(self.realized),
            "net_cash_micro": str(self.net_cash),
            "latest_entry_price_micro": (
                str(self.latest_entry_price) if self.latest_entry_price is not None else None
            ),
        }

    def terminal_adjustment(self, price, truncate):
        value = Fraction(self.shares * price, SCALE)
        adjustment = value - self.basis
        return int(adjustment) if truncate else adjustment


def parse_event(row, token_count):
    if not isinstance(row, list) or len(row) != len(EVENT_COLUMNS):
        raise ValueError("Event must contain six columns")
    event = Event(*row)
    numbers = (event.block, event.log_index, event.token, event.shares, event.value)
    if any(type(value) is not int for value in numbers):
        raise ValueError("Event amounts and indices must be integers")
    if min(numbers) < 0 or event.shares == 0 or event.token >= token_count:
        raise ValueError(f"Invalid event shares or indices at {event.key}")
    if event.action in {"buy", "sell"}:
        if event.value > event.shares:
            raise ValueError(f"Trade price exceeds one at {event.key}")
    elif event.action in {"split", "merge"}:
        if event.value != SCALE // 2:
            raise ValueError(f"Split or merge allocation must be one half per leg at {event.key}")
    elif event.action == "redeem":
        if event.value > SCALE:
            raise ValueError(f"Redemption price exceeds one at {event.key}")
    else:
        raise ValueError(f"Unknown event action {event.action!r}")
    return event


def replay(case):
    tokens = case["tokens"]
    if (
        case["event_columns"] != EVENT_COLUMNS
        or not isinstance(tokens, list)
        or not tokens
        or not all(isinstance(token, str) for token in tokens)
        or len(set(tokens)) != len(tokens)
    ):
        raise ValueError("Case must specify the replay columns and unique token labels")
    states = {mode: [Position() for _ in tokens] for mode in MODES}
    last_key = None
    for row in case["events"]:
        event = parse_event(row, len(tokens))
        if last_key is not None and event.key <= last_key:
            raise ValueError(f"Event order must strictly increase at {event.key}")
        last_key = event.key
        for mode, config in MODES.items():
            states[mode][event.token].apply(event, *config)
    for position in states["exact"]:
        if position.realized != position.net_cash + position.basis:
            raise ArithmeticError("Exact cash and basis failed to reconcile")
    result = {
        "event_count": len(case["events"]),
        "totals": {
            mode: {
                "realized_pnl_micro": str(sum(position.realized for position in positions)),
                "net_cash_micro": str(sum(position.net_cash for position in positions)),
                "remaining_basis_micro": str(sum(position.basis for position in positions)),
            }
            for mode, positions in states.items()
        },
        "by_token": {
            token: {mode: positions[index].summary() for mode, positions in states.items()}
            for index, token in enumerate(tokens)
        },
    }
    terminal_prices = case.get("terminal_prices_micro", {})
    if not isinstance(terminal_prices, dict):
        raise ValueError("Terminal prices must map token labels to micro-prices")
    if terminal_prices:
        if any(token not in tokens or type(price) is not int or not 0 <= price <= SCALE
               for token, price in terminal_prices.items()):
            raise ValueError("Terminal prices must specify known tokens and micro-prices between zero and one")
        result["terminal_mark"] = {}
        for mode, positions in states.items():
            adjustments = {
                token: position.terminal_adjustment(terminal_prices[token], MODES[mode][2])
                for token, position in zip(tokens, positions)
                if token in terminal_prices
            }
            result["terminal_mark"][mode] = {
                "adjustment_micro": str(sum(adjustments.values())),
                "realized_with_terminal_mark_micro": str(
                    sum(position.realized for position in positions) + sum(adjustments.values())
                ),
                "adjustment_by_token_micro": {token: str(value) for token, value in adjustments.items()},
            }
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", type=Path, help="JSON case containing ordered raw amounts")
    args = parser.parse_args()
    try:
        if args.case.suffix == ".gz":
            with gzip.open(args.case, "rt", encoding="utf-8") as source:
                case = json.load(source)
        else:
            case = json.loads(args.case.read_text(encoding="utf-8"))
        result = replay(case)
    except (ValueError, TypeError, KeyError) as exc:
        parser.exit(2, f"Invalid basis replay case: {exc}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
