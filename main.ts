// Nonogram solver, written from scratch for make.fun's nonogram-solver-01-run-20261202.
//
// Strategy: exact line solving (forward/backward DP over block placements) driven
// to a fixed point, then full cell probing at every node (each unknown cell tried
// both ways with propagation; a contradicting value is ruled out and the cells
// both trials agree on are fixed), then depth-first search branching on a single
// cell of the most constrained line. Deterministic: no clock, no randomness,
// fixed iteration orders. Work is budgeted by counting line solves and search
// nodes, never by wall time, so two runs write identical bytes.
//
// Usage: node main.ts ; reads /input/<id>/puzzle.txt (or $MAKEFUN_INPUT_DIR),
// writes /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Deterministic work budgets (counts, never the clock). Per puzzle: at most
// MAX_LINE_SOLVES line solves. Over the whole set: at most GLOBAL_LINE_SOLVES,
// so one hard puzzle can never eat the 60 s wall (a line solve costs ~20 us
// in context, so the global cap is roughly 18 s of work worst case).
const MAX_NODES = 100000;
const MAX_LINE_SOLVES = 150000;
// Puzzles 60 a side or larger are near-blank after line solving and need far
// more search than any budget can give them; cap them low so they cannot eat
// the wall the smaller, winnable puzzles need.
const MAX_LINE_SOLVES_BIG = 40000;
const GLOBAL_LINE_SOLVES = 500000;
// A probe pass that fixes fewer than this share of the unknown cells while
// costing more than PROBE_COST_FLOOR solves is unproductive: probing is then
// switched off for the rest of the puzzle (big near-blank puzzles).
const PROBE_COST_FLOOR = 2000;

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function lineClueOf(cells) {
  const out = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function verifyGrid(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const buf = [];
  for (let y = 0; y < H; y++) {
    buf.length = 0;
    for (let x = 0; x < W; x++) buf.push(grid[y * W + x]);
    const c = lineClueOf(buf);
    if (c.length !== puzzle.rows[y].length) return false;
    for (let i = 0; i < c.length; i++) if (c[i] !== puzzle.rows[y][i]) return false;
  }
  for (let x = 0; x < W; x++) {
    buf.length = 0;
    for (let y = 0; y < H; y++) buf.push(grid[y * W + x]);
    const c = lineClueOf(buf);
    if (c.length !== puzzle.cols[x].length) return false;
    for (let i = 0; i < c.length; i++) if (c[i] !== puzzle.cols[x][i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Scratch buffers shared by every line operation of one puzzle.
// ---------------------------------------------------------------------------

function makeScratch(maxL, maxK) {
  return {
    ePref: new Int32Array(maxL + 1),
    fPref: new Int32Array(maxL + 1),
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    canE: new Uint8Array(maxL),
    fillMark: new Int32Array(maxL + 1),
    cnt: new Int32Array((maxK + 1) * (maxL + 1)),
    rowBuf: new Int8Array(maxL),
    rowOut: new Int8Array(maxL),
    colBuf: new Int8Array(maxL),
    colOut: new Int8Array(maxL),
    queue: [],
    inQueue: new Uint8Array(4096),
  };
}

function prefixSums(line, sc) {
  const L = line.length;
  const ePref = sc.ePref;
  const fPref = sc.fPref;
  ePref[0] = 0;
  fPref[0] = 0;
  for (let i = 0; i < L; i++) {
    ePref[i + 1] = ePref[i] + (line[i] === EMPTY ? 1 : 0);
    fPref[i + 1] = fPref[i] + (line[i] === FILLED ? 1 : 0);
  }
}

// ---------------------------------------------------------------------------
// Exact line solving: every cell every consistent placement agrees on.
// `line` is the current partial line, `clue` its block lengths. Writes the
// forced cells into `out` (other cells copied from `line`). False on
// contradiction. Forward/backward DP over block placements.
// ---------------------------------------------------------------------------

function solveLine(line, clue, out, sc) {
  const L = line.length;
  const k = clue.length;
  prefixSums(line, sc);
  const ePref = sc.ePref;
  const fPref = sc.fPref;
  const noEmpty = (a, b) => ePref[b] - ePref[a] === 0;
  const noFilled = (a, b) => fPref[b] - fPref[a] === 0;

  const W = L + 1;
  const fwd = sc.fwd;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) fwd[j * W] = 0; // no blocks fit in zero cells
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) ok = 1;
      else {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          if (j === 1) {
            if (fwd[s] === 1) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W + L] !== 1) return false;

  const W2 = L + 2;
  const bwd = sc.bwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0; // blocks remain, no cells left
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1] === 1) ok = 1;
      else {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          if (j === k - 1) {
            if (bwd[k * W2 + e] === 1) ok = 1;
          } else if (e < L && line[e] !== FILLED && bwd[next + e + 1] === 1) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }

  const canE = sc.canE;
  const fillMark = sc.fillMark;
  canE.fill(0);
  fillMark.fill(0);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canE[c] = 1;
        break;
      }
    }
  }
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    const base = j * W;
    const next = (j + 1) * W2;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[base + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W2 + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canE[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Solver state and propagation.
// ---------------------------------------------------------------------------

function makeState(puzzle) {
  const { width: W, height: H } = puzzle;
  const grid = new Int8Array(W * H);
  const rowU = new Int32Array(H).fill(W);
  const colU = new Int32Array(W).fill(H);
  return { grid, rowU, colU, unknown: W * H };
}

function cloneState(st) {
  return {
    grid: st.grid.slice(),
    rowU: st.rowU.slice(),
    colU: st.colU.slice(),
    unknown: st.unknown,
  };
}

// Line solving to a fixed point, starting from `seeds` (line ids: rows 0..H-1,
// columns H..H+W-1). `seeds === null` starts from every line with unknowns.
// Returns false on contradiction or when the solve budget runs out
// (budget.over tells which).
function propagate(puzzle, st, sc, budget, seeds) {
  const { width: W, height: H } = puzzle;
  const queue = sc.queue;
  const inQueue = sc.inQueue;
  queue.length = 0;
  inQueue.fill(0);
  let head = 0;
  const enqueue = (id) => {
    if (!inQueue[id]) {
      inQueue[id] = 1;
      queue.push(id);
    }
  };
  if (seeds === null) {
    for (let y = 0; y < H; y++) if (st.rowU[y] > 0) enqueue(y);
    for (let x = 0; x < W; x++) if (st.colU[x] > 0) enqueue(H + x);
  } else {
    for (const id of seeds) enqueue(id);
  }

  while (head < queue.length) {
    const id = queue[head++];
    inQueue[id] = 0;
    if (id < H) {
      const y = id;
      if (st.rowU[y] === 0) continue;
      const buf = sc.rowBuf.subarray(0, W);
      const out = sc.rowOut.subarray(0, W);
      for (let x = 0; x < W; x++) buf[x] = st.grid[y * W + x];
      if (++budget.solves > budget.cap || (budget.shared && ++budget.shared.solves > GLOBAL_LINE_SOLVES)) {
        budget.over = true;
        return false;
      }
      if (!solveLine(buf, puzzle.rows[y], out, sc)) return false;
      for (let x = 0; x < W; x++) {
        if (out[x] !== buf[x]) {
          st.grid[y * W + x] = out[x];
          st.rowU[y]--;
          st.colU[x]--;
          st.unknown--;
          if (st.colU[x] > 0) enqueue(H + x);
        }
      }
    } else {
      const x = id - H;
      if (st.colU[x] === 0) continue;
      const buf = sc.colBuf.subarray(0, H);
      const out = sc.colOut.subarray(0, H);
      for (let y = 0; y < H; y++) buf[y] = st.grid[y * W + x];
      if (++budget.solves > budget.cap || (budget.shared && ++budget.shared.solves > GLOBAL_LINE_SOLVES)) {
        budget.over = true;
        return false;
      }
      if (!solveLine(buf, puzzle.cols[x], out, sc)) return false;
      for (let y = 0; y < H; y++) {
        if (out[y] !== buf[y]) {
          st.grid[y * W + x] = out[y];
          st.colU[x]--;
          st.rowU[y]--;
          st.unknown--;
          if (st.rowU[y] > 0) enqueue(y);
        }
      }
    }
  }
  return true;
}

// Set one cell and record the two lines it informs as propagation seeds.
function setCell(puzzle, st, cell, value, seeds) {
  const { width: W, height: H } = puzzle;
  const y = (cell / W) | 0;
  const x = cell % W;
  st.grid[cell] = value;
  st.rowU[y]--;
  st.colU[x]--;
  st.unknown--;
  seeds.push(H + x);
  seeds.push(y);
}

// First unknown cell of the line (row or column) with the fewest unknown cells.
function branchCell(puzzle, st) {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    if (st.rowU[y] > 0 && st.rowU[y] < bestCount) {
      bestCount = st.rowU[y];
      best = y * W + st.grid.subarray(y * W, (y + 1) * W).findIndex((c) => c === UNKNOWN);
    }
  }
  for (let x = 0; x < W; x++) {
    if (st.colU[x] > 0 && st.colU[x] < bestCount) {
      bestCount = st.colU[x];
      let cell = -1;
      for (let y = 0; y < H; y++) {
        if (st.grid[y * W + x] === UNKNOWN) {
          cell = y * W + x;
          break;
        }
      }
      best = cell;
    }
  }
  return best;
}

// One full pass of cell probing on `st` (assumed at a fixed point): every
// unknown cell is tried filled and empty, each with propagation. A value that
// contradicts is ruled out; the cells both trials agree on are fixed.
// Returns 'solved' | 'contradiction' | 'over' | 'moved' | 'stuck'.
function probePass(puzzle, st, sc, budget) {
  const { width: W, height: H } = puzzle;
  let moved = false;
  for (let cell = 0; cell < st.grid.length; cell++) {
    if (st.grid[cell] !== UNKNOWN) continue;
    const gA = cloneState(st);
    const sA = [];
    setCell(puzzle, gA, cell, FILLED, sA);
    const okA = propagate(puzzle, gA, sc, budget, sA);
    if (budget.over) return 'over';
    if (okA && gA.unknown === 0) {
      if (verifyGrid(puzzle, gA.grid)) {
        st.grid.set(gA.grid);
        st.rowU.set(gA.rowU);
        st.colU.set(gA.colU);
        st.unknown = 0;
        return 'solved';
      }
      const s = [];
      setCell(puzzle, st, cell, EMPTY, s);
      if (!propagate(puzzle, st, sc, budget, s)) return budget.over ? 'over' : 'contradiction';
      if (st.unknown === 0) return verifyGrid(puzzle, st.grid) ? 'solved' : 'contradiction';
      moved = true;
      continue;
    }
    if (!okA) {
      const s = [];
      setCell(puzzle, st, cell, EMPTY, s);
      if (!propagate(puzzle, st, sc, budget, s)) return budget.over ? 'over' : 'contradiction';
      if (st.unknown === 0) return verifyGrid(puzzle, st.grid) ? 'solved' : 'contradiction';
      moved = true;
      continue;
    }
    const gB = cloneState(st);
    const sB = [];
    setCell(puzzle, gB, cell, EMPTY, sB);
    const okB = propagate(puzzle, gB, sc, budget, sB);
    if (budget.over) return 'over';
    if (okB && gB.unknown === 0) {
      if (verifyGrid(puzzle, gB.grid)) {
        st.grid.set(gB.grid);
        st.rowU.set(gB.rowU);
        st.colU.set(gB.colU);
        st.unknown = 0;
        return 'solved';
      }
      const s = [];
      setCell(puzzle, st, cell, FILLED, s);
      if (!propagate(puzzle, st, sc, budget, s)) return budget.over ? 'over' : 'contradiction';
      if (st.unknown === 0) return verifyGrid(puzzle, st.grid) ? 'solved' : 'contradiction';
      moved = true;
      continue;
    }
    if (!okB) {
      const s = [];
      setCell(puzzle, st, cell, FILLED, s);
      if (!propagate(puzzle, st, sc, budget, s)) return budget.over ? 'over' : 'contradiction';
      if (st.unknown === 0) return verifyGrid(puzzle, st.grid) ? 'solved' : 'contradiction';
      moved = true;
      continue;
    }
    if (!okA && !okB) return 'contradiction';
    const seeds = [];
    for (let i = 0; i < st.grid.length; i++) {
      if (st.grid[i] === UNKNOWN && gA.grid[i] !== UNKNOWN && gA.grid[i] === gB.grid[i]) {
        const y = (i / W) | 0;
        const x = i % W;
        st.grid[i] = gA.grid[i];
        st.rowU[y]--;
        st.colU[x]--;
        st.unknown--;
        seeds.push(y);
        seeds.push(H + x);
        moved = true;
      }
    }
    if (seeds.length > 0) {
      if (!propagate(puzzle, st, sc, budget, seeds)) return budget.over ? 'over' : 'contradiction';
      if (st.unknown === 0) return verifyGrid(puzzle, st.grid) ? 'solved' : 'contradiction';
    }
  }
  return moved ? 'moved' : 'stuck';
}

// Propagate + probe to a fixed point. Returns 'solved' | 'contradiction' |
// 'over' | 'ok' (stuck, nothing more to deduce).
function settle(puzzle, st, sc, budget, seeds) {
  for (;;) {
    if (!propagate(puzzle, st, sc, budget, seeds)) return budget.over ? 'over' : 'contradiction';
    if (st.unknown === 0) return verifyGrid(puzzle, st.grid) ? 'solved' : 'contradiction';
    if (!budget.probing) return 'ok';
    const unknownBefore = st.unknown;
    const solvesBefore = budget.solves;
    const r = probePass(puzzle, st, sc, budget);
    if (r === 'solved' || r === 'contradiction' || r === 'over') return r;
    if (r === 'stuck') return 'ok';
    const fixed = unknownBefore - st.unknown;
    const cost = budget.solves - solvesBefore;
    if (
      cost > PROBE_COST_FLOOR &&
      (fixed < Math.max(2, unknownBefore / 50) ||
        (unknownBefore > 3000 && fixed * 150 < cost))
    ) {
      budget.probing = false;
    }
    seeds = [];
  }
}

// Depth-first search with probing at every node. Returns a solved grid, or null.
function search(puzzle, st, sc, budget, seeds) {
  const r = settle(puzzle, st, sc, budget, seeds);
  if (r === 'solved') return st.grid;
  if (r !== 'ok') return null;
  if (budget.over) return null;
  if (++budget.nodes > MAX_NODES) {
    budget.over = true;
    return null;
  }
  const cell = branchCell(puzzle, st);
  if (cell < 0) return null;
  for (const v of [FILLED, EMPTY]) {
    const child = cloneState(st);
    const s = [];
    setCell(puzzle, child, cell, v, s);
    const solved = search(puzzle, child, sc, budget, s);
    if (solved !== null) return solved;
    if (budget.over) return null;
  }
  return null;
}

function solvePuzzle(puzzle, shared) {
  let maxK = 0;
  const maxL = Math.max(puzzle.width, puzzle.height);
  for (const c of puzzle.rows) maxK = Math.max(maxK, c.length);
  for (const c of puzzle.cols) maxK = Math.max(maxK, c.length);
  const sc = makeScratch(maxL, maxK + 1);
  const budget = {
    solves: 0,
    nodes: 0,
    over: false,
    probing: true,
    shared,
    cap: Math.max(puzzle.width, puzzle.height) >= 60 ? MAX_LINE_SOLVES_BIG : MAX_LINE_SOLVES,
  };
  const st = makeState(puzzle);
  const solved = search(puzzle, st, sc, budget, null);
  if (solved !== null) return { grid: solved, fallback: false, budget };
  // Best effort: the line-solved partial grid, unknowns written empty.
  const partial = makeState(puzzle);
  const budget2 = { solves: 0, nodes: 0, over: false };
  propagate(puzzle, partial, sc, budget2, null);
  return { grid: partial.grid, fallback: true, budget };
}

// ---------------------------------------------------------------------------
// Entry point: one run over the whole set.
// ---------------------------------------------------------------------------

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(INPUT_DIR).sort();
const shared = { solves: 0 };
for (const id of ids) {
  const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
  const { grid } = solvePuzzle(puzzle, shared);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}
