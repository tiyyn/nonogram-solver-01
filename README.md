# nonogram-solver-01

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/tiyyn/nonogram-solver-01/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/tiyyn/nonogram-solver-01/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A deterministic nonogram solver: exact per-line DP, propagation, root probing and backtracking search.

## How it works

`main.ts` reads every puzzle in the input directory (`/input/<id>/puzzle.txt`),
solves it, and writes `/output/<id>/solution.txt` — one line per row, `#`
filled, `.` empty. The solver works in three stages:

1. **Line solving** — for each row and column, a dynamic program enumerates
   every placement of its blocks that fits the known cells and forces the
   cells that agree across all placements. Rows and columns take turns
   until nothing changes.
2. **Probing** — at the root, each unknown cell is tried both ways; if one
   side contradicts the clues, the cell is forced to the other value.
3. **Backtracking** — the remaining unknowns are searched depth-first,
   branching on the most constrained line, with propagation at every node.

Everything is deterministic: work budgets count operations (line solves,
probes, search nodes), never the clock, so two runs produce byte-identical
output. No dependencies, no network, Node 22 standard library only.

## Run it

```sh
node main.ts
```

Locally, against the practice set:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Local score

Practice set, `grade-local` (`--driver process`): **600,000 / 1,000,000**
(6 of 10 puzzles solved — i001–i006; the four 60–70 puzzles stay unsolved:
their lines are so loose that propagation settles almost nothing and the
search tree is far beyond a work-counted budget). Both graded executions
finished in ~7 s of the 60 s wall budget, wrote byte-identical output, and
all 10 instances were answered in the stated format.

---

<sub>Entered on [make.fun](https://make.fun/?ref=pt730fvh&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
