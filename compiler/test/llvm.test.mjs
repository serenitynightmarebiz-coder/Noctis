// LLVM backend checks. These tests need clang; on machines without clang they skip cleanly.
// With clang present they build and run programs and measure the four benchmarks.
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

function firstLine(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || r.stderr || "").split("\n")[0].trim();
}

const CLANG = firstLine("clang", ["--version"]);
const SKIP = CLANG ? false : "clang is not installed on this machine";
const LLD = firstLine("ld.lld", ["--version"]);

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

test("LLVM -O3 and -O3 with ThinLTO build and match C output", { skip: SKIP }, () => {
  const dir = mkdtempSync(join(tmpdir(), "noctis-llvm-lto-"));
  try {
    // Not every example builds on LLVM yet; use a small program the LLVM path covers.
    writeFileSync(
      join(dir, "lto.noct"),
      `fn fib(n: i64) -> i64 {\n    if n < 2 {\n        return n\n    }\n    return fib(n - 1) + fib(n - 2)\n}\n\nmain {\n    let xs: [i64] = []\n    for i in 0..5 {\n        xs.push(fib(i))\n    }\n    let s = 0\n    for i in 0..len(xs) {\n        s += xs[i]\n    }\n    print(s, len(xs))\n}\n`,
    );
    const binO3 = join(dir, "o3");
    const b3 = cli(["build", "lto.noct", "--target", "llvm", "--opt", "3", "-o", binO3], { cwd: dir });
    assert.equal(b3.status, 0, `O3 build: ${b3.stderr || b3.stdout}`);
    const r3 = spawnSync(binO3, [], { encoding: "utf8" });
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(r3.stdout, "7 5\n");

    if (LLD) {
      const binThin = join(dir, "thin");
      const bt = cli(["build", "lto.noct", "--target", "llvm", "--opt", "3", "--lto", "thin", "-o", binThin], { cwd: dir });
      assert.equal(bt.status, 0, `ThinLTO build: ${bt.stderr || bt.stdout}`);
      const rt = spawnSync(binThin, [], { encoding: "utf8" });
      assert.equal(rt.status, 0, rt.stderr);
      assert.equal(rt.stdout, "7 5\n");
    }
    const bad = cli(["build", "lto.noct", "--target", "llvm", "--lto", "full", "-o", join(dir, "bad")], { cwd: dir });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--lto must be off or thin/);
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
  const CASES = [
    { key: "llvmO2", label: "LLVM -O2", args: ["--target", "llvm", "--opt", "2"], backend: /LLVM backend/ },
    { key: "llvmO3", label: "LLVM -O3", args: ["--target", "llvm", "--opt", "3"], backend: /LLVM backend/ },
    {
      key: "llvmO3Thin",
      label: "LLVM -O3 + ThinLTO",
      args: ["--target", "llvm", "--opt", "3", "--lto", "thin"],
      backend: /LLVM backend/,
      needsLld: true,
    },
    { key: "cO2", label: "C -O2", args: ["--target", "c", "--opt", "2"], backend: /C backend/ },
    { key: "cO3", label: "C -O3", args: ["--target", "c", "--opt", "3"], backend: /C backend/ },
  ];

  const results = existsSync(RESULTS_JSON)
    ? JSON.parse(readFileSync(RESULTS_JSON, "utf8"))
    : { method: {}, benchmarks: [], notes: [] };
  const now = new Date().toISOString();
  const rows = [];

  for (const b of BENCHMARKS) {
    const src = `benchmarks/src/${b.name}.noct`;
    const runCases = {};
    for (const c of CASES) {
      if (c.needsLld && !LLD) {
        runCases[c.key] = { unavailable: "ld.lld is not installed on this machine" };
        continue;
      }
      const bin = join(BUILD, `${b.name}_${c.key}`);
      const built = cli(["build", src, ...c.args, "-o", bin]);
      assert.equal(built.status, 0, `${b.name} ${c.label} build: ${built.stderr || built.stdout}`);
      assert.match(built.stdout, c.backend, `${b.name} ${c.label} backend`);
      const t = timeRuns(bin);
      assert.equal(t.error, undefined, `${b.name} ${c.label} run: ${t.error}`);
      assert.equal(t.output, b.out, `${b.name} ${c.label} output`);
      runCases[c.key] = t;
    }
    const rMin = (a, d) => (a && d && !a.unavailable && !d.unavailable ? round(a.min / d.min) : null);
    const rMed = (a, d) => (a && d && !a.unavailable && !d.unavailable ? round(a.median / d.median) : null);
    const ratios = {
      llvmO2_over_cO2_min: rMin(runCases.llvmO2, runCases.cO2),
      llvmO2_over_cO2_median: rMed(runCases.llvmO2, runCases.cO2),
      llvmO3_over_cO2_min: rMin(runCases.llvmO3, runCases.cO2),
      llvmO3_over_cO2_median: rMed(runCases.llvmO3, runCases.cO2),
      llvmO3Thin_over_cO2_min: rMin(runCases.llvmO3Thin, runCases.cO2),
      llvmO3Thin_over_cO2_median: rMed(runCases.llvmO3Thin, runCases.cO2),
    };
    rows.push({ name: b.name, output: b.out, cases: runCases, ratios });
  }

  results.llvmBackend = {
    date: now,
    clang: CLANG,
    lld: LLD,
    node: process.version,
    runs: RUNS,
    method:
      "noctis build --target llvm with --opt 2 or 3 (typed IR -> LLVM IR -> clang -O<n>; list/text operations are inline IR, helpers are alwaysinline in the same module, runtime shim is failure exits only). -O3 + ThinLTO adds --lto thin (-flto=thin, ld.lld). C: noctis build --target c with --opt 2 or 3 (generated C, gcc -O<n>). Wall clock around the whole process, one warm-up run, then 10 timed runs; min (best) and median in ms; ratios use min and median separately.",
    benchmarks: rows,
  };
  writeFileSync(RESULTS_JSON, JSON.stringify(results, null, 2) + "\n");

  const cell = (c) => (c && !c.unavailable ? `${c.min} / ${c.median}` : "not run");
  const ratio = (r) =>
    r.ratios.llvmO3_over_cO2_median == null
      ? "not run"
      : `${r.ratios.llvmO3_over_cO2_min.toFixed(2)}x / ${r.ratios.llvmO3_over_cO2_median.toFixed(2)}x`;
  const table = [
    "<!-- llvm-backend:start -->",
    "## LLVM backend",
    "",
    `Measured on ${now} with Node ${process.version}, ${CLANG}, ${LLD ?? "ld.lld not installed"}.`,
    "- LLVM: `noctis build --target llvm --opt 2|3` (typed IR -> LLVM IR -> clang -O2 or -O3). List and text operations are inline IR; runtime helpers are `alwaysinline` in the same module; the C shim holds only failure exits and `main`.",
    "- LLVM ThinLTO: same with `--lto thin` (`-flto=thin`, `ld.lld`).",
    "- C: `noctis build --target c --opt 2|3` (generated C, gcc -O2 or -O3).",
    "- Wall clock around the whole process, including startup: one warm-up run, then 10 timed runs. Values are best (min) / median in ms.",
    "- The ratio column is LLVM -O3 divided by C -O2: best ratio / median ratio. Above 1.00x means LLVM is slower; below 1.00x means LLVM is faster.",
    "",
    "| Benchmark | LLVM -O2 (min / median ms) | LLVM -O3 (min / median ms) | LLVM -O3 + ThinLTO (min / median ms) | C -O2 (min / median ms) | C -O3 (min / median ms) | LLVM -O3 / C -O2 (min / median) | Output |",
    "|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.name} | ${cell(r.cases.llvmO2)} | ${cell(r.cases.llvmO3)} | ${cell(r.cases.llvmO3Thin)} | ${cell(r.cases.cO2)} | ${cell(r.cases.cO3)} | ${ratio(r)} | \`${r.output}\` |`,
    ),
    "<!-- llvm-backend:end -->",
  ].join("\n");

  const old = existsSync(RESULTS_MD) ? readFileSync(RESULTS_MD, "utf8") : "# Benchmark results\n";
  const withoutOld = old.replace(/\n*<!-- llvm-backend:start -->[\s\S]*?<!-- llvm-backend:end -->\n*/g, "\n").trimEnd();
  writeFileSync(RESULTS_MD, `${withoutOld}\n\n${table}\n`);
});
