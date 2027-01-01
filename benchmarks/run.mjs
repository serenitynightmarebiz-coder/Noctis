// Measured benchmarks: Noctis (generated C) vs C vs Rust if available.
// Every number written to results.json comes from a real timed run on this machine.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "compiler", "dist", "noctis.mjs");
const SRC = join(ROOT, "benchmarks", "src");
const BUILD = join(ROOT, "benchmarks", "build");
mkdirSync(BUILD, { recursive: true });

const BENCHMARKS = [
  { name: "fib", description: "Recursive fibonacci(30), whole numbers", runs: 5 },
  { name: "sum", description: "Loop over 50,000,000 whole numbers", runs: 5 },
  { name: "sieve", description: "Sieve of Eratosthenes up to 1,000,000 (list of bool in Noctis)", runs: 3 },
];

function toolVersion(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.error || r.status !== 0) return null;
  return (r.stdout || r.stderr || "").split("\n")[0].trim();
}

const gccVersion = toolVersion("gcc", ["--version"]);
const rustcVersion = toolVersion("rustc", ["--version"]);
const nodeVersion = process.version;

function sh(cmd, args) {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  const ms = performance.now() - t0;
  return { status: r.status ?? -1, stdout: r.stdout ?? "", stderr: r.stderr ?? "", ms, error: r.error };
}

function timeRuns(bin, runs) {
  // One warm-up run, then timed runs. Report min and median, in milliseconds.
  const warm = spawnSync(bin, [], { encoding: "utf8" });
  if (warm.error || warm.status !== 0) {
    return { error: warm.error ? warm.error.message : (warm.stderr || "run failed"), output: warm.stdout ?? "" };
  }
  const times = [];
  let output = warm.stdout;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    const r = spawnSync(bin, [], { encoding: "utf8" });
    const ms = performance.now() - t0;
    if (r.error || r.status !== 0) return { error: r.error ? r.error.message : (r.stderr || "run failed"), output: r.stdout ?? "" };
    times.push(ms);
    output = r.stdout;
  }
  const sorted = [...times].sort((a, b) => a - b);
  const min = sorted[0];
  const median = sorted[Math.floor(sorted.length / 2)];
  return { min: round(min), median: round(median), times: times.map(round), output: output.trim() };
}

function round(n) {
  return Math.round(n * 100) / 100;
}

const results = {
  date: new Date().toISOString(),
  machine: {
    platform: process.platform,
    arch: process.arch,
    node: nodeVersion,
    gcc: gccVersion,
    rustc: rustcVersion,
  },
  method: {
    noctis: "noctis build --opt 2 (Noctis compiler emits C, gcc -O2 compiles it)",
    c: "gcc -O2 -std=gnu11",
    rust: "rustc -O (only when rustc is installed)",
    timing: "wall clock around the whole process (includes startup); one warm-up run, then the listed runs; min and median in ms",
  },
  benchmarks: [],
  notes: [],
};

if (!gccVersion) results.notes.push("gcc was not found; C and Noctis binaries could not be built.");
if (!rustcVersion) results.notes.push("rustc was not found on this machine; Rust numbers are absent, not estimated.");

for (const b of BENCHMARKS) {
  const noctisBin = join(BUILD, `${b.name}_noctis`);
  const cBin = join(BUILD, `${b.name}_c`);
  const rustBin = join(BUILD, `${b.name}_rust`);
  const entry = {
    name: b.name,
    description: b.description,
    builds: {},
    runs: {},
    implementations: {},
    outputs: {},
  };

  // Noctis
  const nb = sh(process.execPath, [CLI, "build", join(SRC, `${b.name}.noct`), "-o", noctisBin, "--opt", "2"]);
  entry.builds.noctis = { ok: nb.status === 0, ms: round(nb.ms), stderr: nb.status === 0 ? undefined : (nb.stderr || nb.stdout).trim().slice(0, 2000) };
  if (nb.status === 0) {
    entry.implementations.noctis = timeRuns(noctisBin, b.runs);
    entry.outputs.noctis = entry.implementations.noctis.output;
  }

  // C
  const cb = sh("gcc", ["-O2", "-std=gnu11", "-o", cBin, join(SRC, `${b.name}.c`), "-lm"]);
  entry.builds.c = { ok: cb.status === 0, ms: round(cb.ms), stderr: cb.status === 0 ? undefined : (cb.stderr || "").trim().slice(0, 2000) };
  if (cb.status === 0) {
    entry.implementations.c = timeRuns(cBin, b.runs);
    entry.outputs.c = entry.implementations.c.output;
  }

  // Rust
  if (rustcVersion) {
    const rb = sh("rustc", ["-O", "-o", rustBin, join(SRC, `${b.name}.rs`)]);
    entry.builds.rust = { ok: rb.status === 0, ms: round(rb.ms), stderr: rb.status === 0 ? undefined : (rb.stderr || "").trim().slice(0, 2000) };
    if (rb.status === 0) {
      entry.implementations.rust = timeRuns(rustBin, b.runs);
      entry.outputs.rust = entry.implementations.rust.output;
    }
  } else {
    entry.builds.rust = { ok: false, skipped: true, reason: "rustc was not found on this machine" };
  }

  // Output must agree between implementations that ran.
  const outs = Object.values(entry.outputs);
  const same = outs.length > 0 && outs.every((o) => o === outs[0]);
  entry.outputsMatch = same;
  if (outs.length > 0 && !same) entry.outputs = outs;

  results.benchmarks.push(entry);
}

writeFileSync(join(ROOT, "benchmarks", "results.json"), JSON.stringify(results, null, 2) + "\n");

// Markdown table
const md = [];
md.push("# Benchmark results");
md.push("");
md.push(`Measured on ${results.date} with Node ${nodeVersion}, ${gccVersion ?? "gcc not found"}${rustcVersion ? ", " + rustcVersion : ", rustc not found"}.`);
md.push("");
md.push("| Benchmark | Noctis (min / median ms) | C (min / median ms) | Rust (min / median ms) | Noctis / C | Output |");
md.push("|---|---|---|---|---|---|");
for (const b of results.benchmarks) {
  const cell = (key) => {
    const r = b.implementations[key];
    if (!r) return "not run";
    if (r.error) return "error: " + r.error;
    return `${r.min} / ${r.median}`;
  };
  const ratio = b.implementations.noctis?.min && b.implementations.c?.min
    ? (b.implementations.noctis.min / b.implementations.c.min).toFixed(2) + "x"
    : "n/a";
  const out = b.outputs.noctis ?? b.outputs.c ?? "";
  md.push(`| ${b.name} | ${cell("noctis")} | ${cell("c")} | ${cell("rust")} | ${ratio} | \`${out}\` |`);
}
md.push("");
md.push("Method:");
md.push("");
md.push("- Noctis 0.1 compiles to C, then gcc compiles that C. The Noctis row uses `noctis build --opt 2`, so both rows use gcc -O2.");
md.push("- Each timing is wall-clock time for the whole process, including startup. One warm-up run is not counted.");
md.push("- Runs per benchmark: " + BENCHMARKS.map((b) => `${b.name} ${b.runs}`).join(", ") + ".");
md.push("- The sieve uses a growable list of bools in Noctis and a malloc'd bool array in C. That difference is part of what is measured.");
md.push("- Rust is measured only when `rustc` exists on the machine. Missing numbers are not estimated.");
md.push("");
for (const n of results.notes) md.push(`- Note: ${n}`);
md.push("");
writeFileSync(join(ROOT, "benchmarks", "RESULTS.md"), md.join("\n"));

// Print a short summary.
console.log("Benchmark results written to benchmarks/results.json and benchmarks/RESULTS.md");
for (const b of results.benchmarks) {
  const line = (key) => {
    const r = b.implementations[key];
    return r && !r.error ? `${r.min} ms (median ${r.median})` : (r?.error ? `error: ${r.error}` : "not run");
  };
  console.log(`${b.name}: noctis ${line("noctis")} | c ${line("c")} | rust ${line("rust")} | outputs match: ${b.outputsMatch}`);
  if (!b.builds.noctis?.ok) console.log("  noctis build error:", b.builds.noctis?.stderr);
}
