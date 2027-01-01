// LLVM backend checks. These tests need clang; on machines without clang they skip cleanly.
// With clang present they build and run programs and measure the four benchmarks both ways.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = resolve(import.meta.dirname, "..", "..");
const CLI = join(ROOT, "compiler", "dist", "noctis.mjs");
const BUILD = join(ROOT, "benchmarks", "build");
const RESULTS_JSON = join(ROOT, "benchmarks", "results.json");
const RESULTS_MD = join(ROOT, "benchmarks", "RESULTS.md");
const RUNS = 10;

function clangVersion() {
  const r = spawnSync("clang", ["--version"], { encoding: "utf8" });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || "").split("\n")[0].trim();
}

const CLANG = clangVersion();
const SKIP = CLANG ? false : "clang is not installed on this machine";

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: opts.cwd ?? ROOT,
    env: opts.env ?? process.env,
  });
}

function round(n) {
  return Math.round(n * 100) / 100;
}

function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** One warm-up run, then RUNS timed runs. Wall clock around the whole process, in ms. */
function timeRuns(bin, runs = RUNS) {
  const warm = spawnSync(bin, [], { encoding: "utf8" });
  if (warm.error || warm.status !== 0) {
    return { error: warm.error ? warm.error.message : (warm.stderr || "warm-up run failed") };
  }
  const times = [];
  let output = warm.stdout;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = spawnSync(bin, [], { encoding: "utf8" });
    const ms = performance.now() - t0;
    if (r.error || r.status !== 0) {
      return { error: r.error ? r.error.message : (r.stderr || "run failed") };
    }
    times.push(ms);
    output = r.stdout;
  }
  return {
    min: round(Math.min(...times)),
    median: round(medianOf(times)),
    times: times.map(round),
    output: output.trim(),
  };
}

test("LLVM builds and runs fib, greet, and sum with the exact output", { skip: SKIP }, () => {
  const dir = mkdtempSync(join(tmpdir(), "noctis-llvm-"));
  try {
    const cases = [
      {
        src: "examples/fib.noct",
        bin: "fib",
        out: "0 0\n1 1\n2 1\n3 2\n4 3\n5 5\n6 8\n7 13\n8 21\n9 34\n",
      },
      { src: "examples/greet.noct", bin: "greet", out: "hi Night\n" },
      { src: "benchmarks/src/sum.noct", bin: "sum", out: "3749999775000003\n" },
    ];
    for (const c of cases) {
      const bin = join(dir, c.bin);
      const b = cli(["build", c.src, "--target", "llvm", "-o", bin]);
      assert.equal(b.status, 0, `${c.src}: ${b.stderr || b.stdout}`);
      assert.match(b.stdout, /LLVM backend/);
      const r = spawnSync(bin, [], { encoding: "utf8" });
      assert.equal(r.status, 0, `${c.src}: ${r.stderr}`);
      assert.equal(r.stdout, c.out, `${c.src} output`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("LLVM and C benchmarks run and write the measured table", { skip: SKIP }, () => {
  mkdirSync(BUILD, { recursive: true });
  const BENCHMARKS = [
    { name: "fib", out: "832040" },
    { name: "sum", out: "3749999775000003" },
    { name: "sieve", out: "78498" },
    { name: "sieve_prealloc", out: "78498" },
  ];

  const results = existsSync(RESULTS_JSON)
    ? JSON.parse(readFileSync(RESULTS_JSON, "utf8"))
    : { method: {}, benchmarks: [], notes: [] };
  const now = new Date().toISOString();
  const rows = [];

  for (const b of BENCHMARKS) {
    const src = `benchmarks/src/${b.name}.noct`;
    const llvmBin = join(BUILD, `${b.name}_llvm`);
    const cBin = join(BUILD, `${b.name}_c`);

    const lb = cli(["build", src, "--target", "llvm", "-o", llvmBin]);
    assert.equal(lb.status, 0, `${b.name} LLVM build: ${lb.stderr || lb.stdout}`);
    assert.match(lb.stdout, /LLVM backend/);
    const cb = cli(["build", src, "--target", "c", "-o", cBin]);
    assert.equal(cb.status, 0, `${b.name} C build: ${cb.stderr || cb.stdout}`);
    assert.match(cb.stdout, /C backend/);

    const llvm = timeRuns(llvmBin);
    const c = timeRuns(cBin);
    assert.equal(llvm.error, undefined, `${b.name} LLVM run: ${llvm.error}`);
    assert.equal(c.error, undefined, `${b.name} C run: ${c.error}`);
    assert.equal(llvm.output, b.out, `${b.name} LLVM output`);
    assert.equal(c.output, b.out, `${b.name} C output`);

    const ratio = c.median > 0 ? round(llvm.median / c.median) : null;
    rows.push({ name: b.name, output: b.out, llvm, c, ratio });
  }

  results.llvmBackend = {
    date: now,
    clang: CLANG,
    node: process.version,
    runs: RUNS,
    method:
      "noctis build --target llvm (typed IR -> LLVM IR -> clang -O2 with the runtime shim) vs noctis build --target c (generated C, gcc -O2). Wall clock around the whole process, one warm-up run, then 10 timed runs; min, median, and ratio use the median in ms.",
    benchmarks: rows,
  };
  writeFileSync(RESULTS_JSON, JSON.stringify(results, null, 2) + "\n");

  const table = [
    "<!-- llvm-backend:start -->",
    "## LLVM backend",
    "",
    `Measured on ${now} with Node ${process.version} and ${CLANG}.`,
    "LLVM: `noctis build --target llvm` (typed IR to LLVM IR, then clang -O2 with the runtime shim). C: `noctis build --target c` (generated C, gcc -O2).",
    "Wall clock around the whole process, including startup: one warm-up run, then 10 timed runs. Min and median in ms. The ratio is LLVM median divided by C median; values above 1.00x mean LLVM is slower.",
    "",
    "| Benchmark | LLVM external (min / median ms) | C external (min / median ms) | LLVM / C | Output |",
    "|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.name} | ${r.llvm.min} / ${r.llvm.median} | ${r.c.min} / ${r.c.median} | ${r.ratio.toFixed(2)}x | \`${r.output}\` |`,
    ),
    "<!-- llvm-backend:end -->",
  ].join("\n");

  const old = existsSync(RESULTS_MD) ? readFileSync(RESULTS_MD, "utf8") : "# Benchmark results\n";
  const withoutOld = old.replace(/\n*<!-- llvm-backend:start -->[\s\S]*?<!-- llvm-backend:end -->\n*/g, "\n").trimEnd();
  writeFileSync(RESULTS_MD, `${withoutOld}\n\n${table}\n`);
});
