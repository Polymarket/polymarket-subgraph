# Replay the cost basis of two 2024 Polygon wallets

Run from this directory with Python 3.11 or newer. The replay uses only the standard library. Each compressed input retains the ordered share and collateral amounts, token IDs, public data sources and reported position values. One USDC.e is 1,000,000 collateral units.

```sh
python3 replay.py theo4-popular-vote.json.gz
python3 replay.py fredi9999-election.json.gz
python3 replay.py theo4-wallet.json.gz
```

| Input | Events | Published profit | Profit using actual acquisition cost |
| --- | ---: | ---: | ---: |
| Theo4, Trump winning the popular vote | 5,839 | $8,302,051.6216 | $8,296,787.095084 |
| Fredi9999, Trump winning the presidential election | 10,179 | $9,717,053.8842 | $9,680,067.966976 |
| Theo4, entire wallet at its profile block | 16,081 | $22,053,933.752321 | $22,029,972.635797 |

For the two individual markets, both outcomes had zero shares at the start and end. Read `totals.exact.net_cash_micro` for their net collateral movements. The legacy calculation matches all four reported position profits to the precision returned by the endpoint. The whole-wallet example includes 0.009435 winning shares that had yet to be redeemed. Read `terminal_mark.exact.realized_with_terminal_mark_micro` and the matching `legacy` entry for the like-for-like comparison. The cash result before that final inventory mark is $22,029,972.626362. A result written as a fraction represents an exact fraction of the smallest collateral unit.

The examples cover two distinct wallets and different markets within one trader’s 2024 election activity. They establish the size of the effect in these histories. The replay models their populated operations and the per-outcome half allocation for a complete-set merge. The current hosted indexer’s implementation and the frequency of this error across other users remain unknown. [Trader interview](https://www.tovima.com/wsj/the-trump-betting-whale-speaks-out-i-have-absolutely-no-political-agenda/) · [Published legacy mappings](https://github.com/Polymarket/polymarket-subgraph/tree/7a92ba026a9466c07381e0d245a323ba23ee8701/pnl-subgraph/src)
