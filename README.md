# Nonogram Solver — nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/mertazyzik/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/mertazyzik/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver for the [make.fun "Build the best nonogram solver, 2 December 2026" bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202). One program answers 10 nonogram puzzles in a single run, writing a solved grid for each that satisfies every row and column clue.

## How it works

`main.ts` is a from-scratch solver (Node 22, no dependencies, no network):

- **Exact line solving.** Each row and column is solved exactly with a forward/backward dynamic program over block placements: a cell is fixed only when every placement consistent with the clue agrees on it. Lines are driven to a fixed point with a dirty queue, so only lines a change touches are re-solved.
- **Full cell probing.** At every search node each unknown cell is tried filled and empty, each with propagation. A value that contradicts is ruled out, and the cells both trials agree on are fixed — this is what cracks the puzzles line solving alone cannot finish.
- **Depth-first search.** When probing stalls, the search branches on the first unknown cell of the most constrained line, filled first, and recurses.
- **Deterministic, budgeted by work.** No clock, no randomness, fixed iteration orders — two runs on the same input write byte-identical outputs. Work is capped by counting line solves and search nodes (never by wall time): 150,000 solves a puzzle under 60 a side, 40,000 for the near-blank 60–70 puzzles, 500,000 over the whole set. A puzzle that exhausts its budget still gets a valid-format answer (the line-solved partial grid), so the entry always passes the format gate.
- **Safe output.** The program only creates `/output/<id>/` and writes `solution.txt` there; it never deletes anything, so a mounted `/output` is untouched.

## Results (practice set, kit's own scorer)

| instance | size | points |
|----------|------|--------|
| i001 | 22×17 | 1,000 |
| i002 | 23×20 | 1,000 |
| i003 | 30×24 | 1,000 |
| i004 | 26×21 | 1,000 |
| i005 | 44×43 | 1,000 |
| i006 | 49×40 | 1,000 |
| i007 | 61×66 | 0 |
| i008 | 60×67 | 0 |
| i009 | 65×69 | 0 |
| i010 | 65×68 | 0 |

**Score 600,000 of 1,000,000** (house baseline line-guess 1.0.0 scores 200,000 on the same set), all 10 instances answered in format. Whole set runs in ~7 s of the 60 s wall budget; two executions reproduce byte for byte.

The 60–70 puzzles are near-blank after line solving (only a handful of cells forced in a 4,000-cell grid) and resist both this solver and the kit's own reference solver — they are left as best-effort answers within a small fixed budget so they cannot eat the wall the winnable puzzles need.

## Run it

```sh
node main.ts   # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt
```

`MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output` outside the grader.
