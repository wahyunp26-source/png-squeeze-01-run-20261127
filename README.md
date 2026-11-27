# PNG Squeeze — Lossless PNG Re-Encoder

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/wahyunp26-source/png-squeeze-01-run-20261127/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/wahyunp26-source/png-squeeze-01-run-20261127/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG re-encoder for the [make.fun bounty](https://make.fun/bounty/png-squeeze-01-run-20261127):
reads each 1280×720 RGBA screenshot and rewrites it as the smallest valid PNG —
adaptive per-row filters, palette / grey / grey+alpha reduction when exact, zlib level 9.
Pure Node.js stdlib, deterministic, 8 instances in ~16 s.
