// Nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026".
//
// Method: exact per-line dynamic programming (enumerate every placement of a
// line's blocks that fits the known cells, intersect them to force cells),
// constraint propagation over rows and columns to a fixed point, probing at
// the root (try each unknown cell both ways; a contradiction rules one value
// out, and cells both trials agree on are forced), then backtracking search
// with propagation at every node.
//
// Determinism: every budget counts work (line solves, probes, search nodes),
// never the wall clock. No Date, no performance.now, no Math.random, no
// environment-dependent branching, so two runs write byte-identical output.
//
// Usage: node main.ts (no arguments). Reads MAKEFUN_INPUT_DIR (default
// /input) and writes MAKEFUN_OUTPUT_DIR (default /output), one
// /output/<id>/solution.txt per instance, '#' filled, '.' empty.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

// Work budgets, counted in operations, not seconds. A puzzle that exhausts
// its budget is answered with its best partial grid (still valid format).
// Larger puzzles get smaller search budgets: their lines are loose, so
// deep search rarely pays, and the whole set shares one 60 s wall.
const MAX_PROBE_ROUNDS = 4;

function budgetsFor(cells: number): { nodes: number; probes: number } {
  if (cells <= 900) return { nodes: 20000, probes: 20000 };
  if (cells <= 2500) return { nodes: 10000, probes: 20000 };
  // Loose 60-70 lines: probing and search almost never crack these, so cap
  // them hard and keep the set's total wall far inside the 60 s budget even
  // on a slower grader machine.
  return { nodes: 800, probes: 12000 };
}

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    const t = raw.trim();
    if (t.length > 0) lines.push(t);
  }
  const parts = lines[0].split(/\s+/);
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const clue = (s: string): number[] => (s === '0' ? [] : s.split(/\s+/).map(Number));
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let r = 0; r < height; r++) rows.push(clue(lines[1 + r]));
  for (let c = 0; c < width; c++) cols.push(clue(lines[1 + height + c]));
  return { width, height, rows, cols };
}

/**
 * Exact solver for a single line. Given a clue (block lengths) and the
 * line's current cells (-1 unknown, 0 empty, 1 filled), it works out which
 * cells are filled in every consistent placement and which are empty in
 * every one, and writes those forced values into `forced`.
 *
 * Two DP tables: A[j][i] says the first j blocks fit inside cells [0, i),
 * B[j][i] says blocks j.. fit inside cells [i, n). Both respect known
 * cells: a block never covers a known-empty cell, and a known-filled cell
 * is never left uncovered. A cell can be filled exactly when some block
 * placement covers it with a feasible prefix and suffix; it can be empty
 * exactly when some split of the blocks leaves it as the gap.
 *
 * Returns -1 on contradiction (no placement fits), 0 when nothing new is
 * forced, 1 when `forced` holds new values.
 */
class LineWork {
  private stride: number;
  private aTab: Int8Array;
  private bTab: Int8Array;
  private fillPref: Int32Array;
  private emptyPref: Int32Array;
  private diff: Int32Array;
  private possFill: Uint8Array;
  private possEmpty: Uint8Array;

  constructor(maxN: number) {
    const s = maxN + 1;
    this.stride = s;
    this.aTab = new Int8Array(s * s);
    this.bTab = new Int8Array(s * s);
    this.fillPref = new Int32Array(s);
    this.emptyPref = new Int32Array(s);
    this.diff = new Int32Array(s + 1);
    this.possFill = new Uint8Array(maxN);
    this.possEmpty = new Uint8Array(maxN);
  }

  solve(clue: number[], cells: Int8Array, n: number, forced: Int8Array): number {
    const k = clue.length;
    const S = this.stride;
    const A = this.aTab;
    const B = this.bTab;
    const fp = this.fillPref;
    const ep = this.emptyPref;
    fp[0] = 0;
    ep[0] = 0;
    for (let i = 0; i < n; i++) {
      fp[i + 1] = fp[i] + (cells[i] === FILLED ? 1 : 0);
      ep[i + 1] = ep[i] + (cells[i] === EMPTY ? 1 : 0);
    }
    // A[j][i]: first j blocks fit in [0, i).
    A[0] = 1;
    for (let i = 1; i <= n; i++) A[i] = A[i - 1] && cells[i - 1] !== FILLED ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const base = j * S;
      const prev = (j - 1) * S;
      const b = clue[j - 1];
      A[base] = 0;
      for (let i = 1; i <= n; i++) {
        let v = 0;
        if (A[base + i - 1] && cells[i - 1] !== FILLED) {
          v = 1;
        } else if (i >= b && ep[i] - ep[i - b] === 0) {
          const s = i - b;
          const pv = s === 0 ? (j === 1 ? 1 : 0) : A[prev + s - 1];
          if (pv && (s === 0 || cells[s - 1] !== FILLED)) v = 1;
        }
        A[base + i] = v;
      }
    }
    // B[j][i]: blocks j..k-1 fit in [i, n).
    for (let i = 0; i <= n; i++) B[k * S + i] = fp[n] - fp[i] === 0 ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const base = j * S;
      const next = (j + 1) * S;
      const b = clue[j];
      B[base + n] = 0;
      for (let i = n - 1; i >= 0; i--) {
        let v = 0;
        if (B[base + i + 1] && cells[i] !== FILLED) {
          v = 1;
        } else if (i + b <= n && ep[i + b] - ep[i] === 0) {
          const e = i + b;
          const nx = e === n ? (j === k - 1 ? 1 : 0) : B[next + e + 1];
          if (nx && (e === n || cells[e] !== FILLED)) v = 1;
        }
        B[base + i] = v;
      }
    }
    if (!A[k * S + n]) return -1;

    // Cells that some consistent placement fills (difference array).
    const diff = this.diff;
    for (let i = 0; i <= n; i++) diff[i] = 0;
    for (let j = 0; j < k; j++) {
      const b = clue[j];
      const prevBase = j * S;
      const nextBase = (j + 1) * S;
      for (let s = 0; s + b <= n; s++) {
        let pv: number;
        if (s === 0) pv = j === 0 ? 1 : 0;
        else pv = A[prevBase + s - 1] && cells[s - 1] !== FILLED ? 1 : 0;
        if (!pv) continue;
        if (ep[s + b] - ep[s] !== 0) continue;
        const e = s + b;
        let nx: number;
        if (e === n) nx = j === k - 1 ? 1 : 0;
        else nx = cells[e] !== FILLED && B[nextBase + e + 1] ? 1 : 0;
        if (!nx) continue;
        diff[s] += 1;
        diff[e] -= 1;
      }
    }
    let run = 0;
    for (let p = 0; p < n; p++) {
      run += diff[p];
      this.possFill[p] = run > 0 ? 1 : 0;
    }
    // Cells that some consistent placement leaves empty.
    for (let p = 0; p < n; p++) {
      if (cells[p] === FILLED) {
        this.possEmpty[p] = 0;
        continue;
      }
      let ok = 0;
      for (let j = 0; j <= k; j++) {
        if (A[j * S + p] && B[j * S + p + 1]) {
          ok = 1;
          break;
        }
      }
      this.possEmpty[p] = ok;
    }
    let changed = 0;
    for (let p = 0; p < n; p++) {
      if (cells[p] === UNKNOWN) {
        if (!this.possFill[p]) {
          forced[p] = EMPTY;
          changed = 1;
        } else if (!this.possEmpty[p]) {
          forced[p] = FILLED;
          changed = 1;
        } else {
          forced[p] = UNKNOWN;
        }
      } else {
        forced[p] = cells[p];
      }
    }
    return changed;
  }
}

/** Whether a fully known line's cells match its clue, read straight off. */
function lineMatches(clue: number[], cells: Int8Array, n: number): boolean {
  let bi = 0;
  let runLen = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] === FILLED) {
      runLen++;
    } else if (runLen > 0) {
      if (bi >= clue.length || clue[bi] !== runLen) return false;
      bi++;
      runLen = 0;
    }
  }
  if (runLen > 0) {
    if (bi >= clue.length || clue[bi] !== runLen) return false;
    bi++;
  }
  return bi === clue.length;
}

class PuzzleSolver {
  private width: number;
  private height: number;
  private rows: number[][];
  private cols: number[][];
  private work: LineWork;
  private lineBuf: Int8Array;
  private forcedBuf: Int8Array;
  private rowQueue: number[];
  private colQueue: number[];
  private inRowQ: Uint8Array;
  private inColQ: Uint8Array;
  private nodeBudget: number;
  private probeBudget: number;
  lineSolves = 0;
  probes = 0;
  nodes = 0;

  constructor(p: Puzzle) {
    this.width = p.width;
    this.height = p.height;
    this.rows = p.rows;
    this.cols = p.cols;
    const maxN = Math.max(p.width, p.height);
    this.work = new LineWork(maxN);
    this.lineBuf = new Int8Array(maxN);
    this.forcedBuf = new Int8Array(maxN);
    this.rowQueue = [];
    this.colQueue = [];
    this.inRowQ = new Uint8Array(p.height);
    this.inColQ = new Uint8Array(p.width);
    const b = budgetsFor(p.width * p.height);
    this.nodeBudget = b.nodes;
    this.probeBudget = b.probes;
  }

  private pushRow(r: number): void {
    if (!this.inRowQ[r]) {
      this.inRowQ[r] = 1;
      this.rowQueue.push(r);
    }
  }

  private pushCol(c: number): void {
    if (!this.inColQ[c]) {
      this.inColQ[c] = 1;
      this.colQueue.push(c);
    }
  }

  /**
   * Propagate forced cells to a fixed point. seedRows/seedCols name the
   * lines to start from (null = every line, [] = none, so the grid is
   * already settled). A line with no unknown cells is checked against its
   * clue directly instead of running the DP. Returns -1 on contradiction,
   * else the number of cells it settled.
   */
  propagate(grid: Int8Array, seedRows: number[] | null, seedCols: number[] | null): number {
    const W = this.width;
    const H = this.height;
    this.rowQueue.length = 0;
    this.colQueue.length = 0;
    this.inRowQ.fill(0);
    this.inColQ.fill(0);
    if (seedRows === null) {
      for (let r = 0; r < H; r++) this.pushRow(r);
    } else {
      for (const r of seedRows) this.pushRow(r);
    }
    if (seedCols === null) {
      for (let c = 0; c < W; c++) this.pushCol(c);
    } else {
      for (const c of seedCols) this.pushCol(c);
    }
    let settled = 0;
    while (this.rowQueue.length > 0 || this.colQueue.length > 0) {
      while (this.rowQueue.length > 0) {
        const r = this.rowQueue.pop() as number;
        this.inRowQ[r] = 0;
        const base = r * W;
        let unk = 0;
        for (let c = 0; c < W; c++) {
          this.lineBuf[c] = grid[base + c];
          if (grid[base + c] === UNKNOWN) unk++;
        }
        if (unk === 0) {
          if (!lineMatches(this.rows[r], this.lineBuf, W)) return -1;
          continue;
        }
        this.lineSolves++;
        const res = this.work.solve(this.rows[r], this.lineBuf, W, this.forcedBuf);
        if (res < 0) return -1;
        if (res > 0) {
          for (let c = 0; c < W; c++) {
            if (this.forcedBuf[c] !== this.lineBuf[c]) {
              grid[base + c] = this.forcedBuf[c];
              settled++;
              this.pushCol(c);
            }
          }
        }
      }
      while (this.colQueue.length > 0) {
        const c = this.colQueue.pop() as number;
        this.inColQ[c] = 0;
        let unk = 0;
        for (let r = 0; r < H; r++) {
          this.lineBuf[r] = grid[r * W + c];
          if (grid[r * W + c] === UNKNOWN) unk++;
        }
        if (unk === 0) {
          if (!lineMatches(this.cols[c], this.lineBuf, H)) return -1;
          continue;
        }
        this.lineSolves++;
        const res = this.work.solve(this.cols[c], this.lineBuf, H, this.forcedBuf);
        if (res < 0) return -1;
        if (res > 0) {
          for (let r = 0; r < H; r++) {
            if (this.forcedBuf[r] !== this.lineBuf[r]) {
              grid[r * W + c] = this.forcedBuf[r];
              settled++;
              this.pushRow(r);
            }
          }
        }
      }
    }
    return settled;
  }

  private unknownCount(grid: Int8Array): number {
    let n = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
    return n;
  }

  /**
   * Root probing: for every unknown cell, try it filled and empty with a
   * seeded propagation. If one side contradicts, adopt the other side's
   * whole settled grid; if a side settles the puzzle, adopt it outright;
   * otherwise force every cell both trials agree on, then re-propagate the
   * lines those cells touch. Cells in tighter lines are probed first.
   * Repeats while a round forces anything, within the probe budget.
   */
  probe(grid: Int8Array): boolean {
    const W = this.width;
    const H = this.height;
    let unk = this.unknownCount(grid);
    for (let round = 0; round < MAX_PROBE_ROUNDS; round++) {
      let forcedAny = false;
      const rowUnk = new Int32Array(H);
      const colUnk = new Int32Array(W);
      for (let r = 0; r < H; r++) {
        for (let c = 0; c < W; c++) {
          if (grid[r * W + c] === UNKNOWN) {
            rowUnk[r]++;
            colUnk[c]++;
          }
        }
      }
      const cells: number[] = [];
      for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) cells.push(i);
      cells.sort((a, b) => {
        const ka = Math.min(rowUnk[(a / W) | 0], colUnk[a % W]);
        const kb = Math.min(rowUnk[(b / W) | 0], colUnk[b % W]);
        return ka - kb || a - b;
      });
      for (const idx of cells) {
        if (grid[idx] !== UNKNOWN) continue;
        if (this.probes >= this.probeBudget) return true;
        const r = (idx / W) | 0;
        const c = idx % W;
        this.probes++;
        const g1 = grid.slice();
        g1[idx] = FILLED;
        const f1 = this.propagate(g1, [r], [c]);
        if (f1 >= 0 && unk - 1 - f1 === 0) {
          grid.set(g1);
          return true;
        }
        if (this.probes >= this.probeBudget) return true;
        this.probes++;
        const g2 = grid.slice();
        g2[idx] = EMPTY;
        const f2 = this.propagate(g2, [r], [c]);
        if (f2 >= 0 && unk - 1 - f2 === 0) {
          grid.set(g2);
          return true;
        }
        if (f1 < 0 && f2 < 0) return false;
        if (f1 < 0) {
          grid.set(g2);
          unk -= 1 + f2;
          forcedAny = true;
          if (unk === 0) return true;
          continue;
        }
        if (f2 < 0) {
          grid.set(g1);
          unk -= 1 + f1;
          forcedAny = true;
          if (unk === 0) return true;
          continue;
        }
        // Both trials consistent: keep what they agree on.
        if (f1 > 0 || f2 > 0) {
          const rowsTouched: number[] = [];
          const colsTouched: number[] = [];
          const rowSeen = new Uint8Array(H);
          const colSeen = new Uint8Array(W);
          let changed = 0;
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && g1[i] !== UNKNOWN && g1[i] === g2[i]) {
              grid[i] = g1[i];
              changed++;
              const rr = (i / W) | 0;
              const cc = i % W;
              if (!rowSeen[rr]) {
                rowSeen[rr] = 1;
                rowsTouched.push(rr);
              }
              if (!colSeen[cc]) {
                colSeen[cc] = 1;
                colsTouched.push(cc);
              }
            }
          }
          if (changed > 0) {
            unk -= changed;
            forcedAny = true;
            const f3 = this.propagate(grid, rowsTouched, colsTouched);
            if (f3 < 0) return false;
            unk -= f3;
            if (unk === 0) return true;
          }
        }
      }
      if (!forcedAny) break;
    }
    return true;
  }

  /** Pick the branch cell: first unknown cell of the row or column with the fewest unknowns. */
  private pickBranch(grid: Int8Array): number {
    const W = this.width;
    const H = this.height;
    let bestIdx = -1;
    let bestUnk = Number.POSITIVE_INFINITY;
    for (let r = 0; r < H; r++) {
      let unk = 0;
      let first = -1;
      for (let c = 0; c < W; c++) {
        if (grid[r * W + c] === UNKNOWN) {
          if (first < 0) first = r * W + c;
          unk++;
        }
      }
      if (unk > 0 && unk < bestUnk) {
        bestUnk = unk;
        bestIdx = first;
      }
    }
    for (let c = 0; c < W; c++) {
      let unk = 0;
      let first = -1;
      for (let r = 0; r < H; r++) {
        if (grid[r * W + c] === UNKNOWN) {
          if (first < 0) first = r * W + c;
          unk++;
        }
      }
      if (unk > 0 && unk < bestUnk) {
        bestUnk = unk;
        bestIdx = first;
      }
    }
    return bestIdx;
  }

  private search(grid: Int8Array, seedRows: number[], seedCols: number[]): boolean {
    const W = this.width;
    if (seedRows.length > 0 || seedCols.length > 0) {
      if (this.propagate(grid, seedRows, seedCols) < 0) return false;
    }
    if (this.unknownCount(grid) === 0) return true;
    this.nodes++;
    if (this.nodes > this.nodeBudget) return false;
    const cell = this.pickBranch(grid);
    if (cell < 0) return true;
    const r = (cell / W) | 0;
    const c = cell % W;
    for (const v of [FILLED, EMPTY]) {
      const g2 = grid.slice();
      g2[cell] = v;
      if (this.search(g2, [r], [c])) {
        grid.set(g2);
        return true;
      }
      if (this.nodes > this.nodeBudget) return false;
    }
    return false;
  }

  solve(): Int8Array {
    const grid = new Int8Array(this.width * this.height).fill(UNKNOWN);
    if (this.propagate(grid, null, null) < 0) return grid;
    if (this.unknownCount(grid) === 0) return grid;
    if (!this.probe(grid)) return grid;
    if (this.unknownCount(grid) === 0) return grid;
    this.search(grid, [], []);
    return grid;
  }
}

function cluesMatch(clue: number[], cells: number[]): boolean {
  const blocks: number[] = [];
  let run = 0;
  for (const v of cells) {
    if (v === FILLED) run++;
    else if (run > 0) {
      blocks.push(run);
      run = 0;
    }
  }
  if (run > 0) blocks.push(run);
  if (blocks.length !== clue.length) return false;
  for (let i = 0; i < blocks.length; i++) if (blocks[i] !== clue[i]) return false;
  return true;
}

function verify(p: Puzzle, grid: Int8Array): boolean {
  for (let r = 0; r < p.height; r++) {
    const row: number[] = [];
    for (let c = 0; c < p.width; c++) row.push(grid[r * p.width + c]);
    if (!cluesMatch(p.rows[r], row)) return false;
  }
  for (let c = 0; c < p.width; c++) {
    const col: number[] = [];
    for (let r = 0; r < p.height; r++) col.push(grid[r * p.width + c]);
    if (!cluesMatch(p.cols[c], col)) return false;
  }
  return true;
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const puzzlePath = join(INPUT_DIR, id, 'puzzle.txt');
  if (!existsSync(puzzlePath)) continue;
  const puzzle = parsePuzzle(readFileSync(puzzlePath, 'utf8'));
  const solver = new PuzzleSolver(puzzle);
  const grid = solver.solve();
  const lines: string[] = [];
  for (let r = 0; r < puzzle.height; r++) {
    let s = '';
    for (let c = 0; c < puzzle.width; c++) {
      s += grid[r * puzzle.width + c] === FILLED ? '#' : '.';
    }
    lines.push(s);
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), lines.join('\n') + '\n');
}
