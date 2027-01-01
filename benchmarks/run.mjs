// Measured benchmarks: Noctis (generated C) vs C vs Rust if available.
// Every number written to results.json comes from a real timed run on this machine.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = join(ROOT, "compiler", "dist", "noctis.mjs");
const SRC = join(ROOT, "benchmarks", "src");
const BUILD = join(ROOT, "benchmarks", "build");
mkdirSync(BUILD, { recursive: true });

const RUNS = 10;
const BENCHMARKS = [
  { name: "fib", description: "Recursive fibonacci(30), whole numbers", runs: RUNS },
  { name: "sum", description: "Loop over 50,000,000 whole numbers", runs: RUNS },
  { name: "sieve", description: "Sieve of Eratosthenes up to 1,000,000 (growable list of bool in Noctis, malloc'd bool array in C)", runs: RUNS },
  {
    name: "sieve_prealloc",
    description: "Fairness note: 10 sieve rounds on storage allocated once (Noctis fills the list before the rounds; C uses one malloc'd array)",
    runs: RUNS,
    noRust: true,
  },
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

function round(n) {
  return Math.round(n * 100) / 100;
}

function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function timeRuns(bin, runs, label) {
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
  // Separate in-process runs: the program reports its own time inside main, so startup is excluded.
  const internalTimes = [];
  let internalError;
  for (let i = 0; i < runs; i++) {
    const r = spawnSync(bin, [], { encoding: "utf8", env: { ...process.env, NOCTIS_TIME_REPORT: "1" } });
    if (r.error || r.status !== 0) { internalError = r.error ? r.error.message : (r.stderr || "run failed"); break; }
    const m = /\[(?:noctis|c) time\] (\d+)/.exec(r.stderr || "");
    if (!m) { internalError = "no in-process time line"; break; }
    if (r.stdout !== output) { internalError = "output changed in timed run"; break; }
    internalTimes.push(Number(m[1]) / 1e6);
  }
  const result = {
    min: round(Math.min(...times)),
    median: round(medianOf(times)),
    times: times.map(round),
    output: output.trim(),
  };
  if (!internalError && internalTimes.length === runs) {
    result.internalMin = round(Math.min(...internalTimes));
    result.internalMedian = round(medianOf(internalTimes));
    result.internalTimes = internalTimes.map(round);
  } else if (label !== "rust") {
    result.internalError = internalError;
  }
  return result;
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
    noctis: "noctis build (Noctis compiler emits C, gcc -O2 by default; -fno-strict-aliasing for the exact root slots)",
    c: "gcc -O2 -std=gnu11",
    rust: "rustc -O (only when rustc is installed)",
    timing: "wall clock around the whole process (includes startup); one warm-up run, then 10 timed runs; min and median in ms. A separate 10-run in-process time is reported to stderr by the program (NOCTIS_TIME_REPORT=1, measured inside main), stored as internalMin and internalMedian in ms; it excludes process startup",
  },
  benchmarks: [],
  notes: [],
};

if (!gccVersion) results.notes.push("gcc was not found; C and Noctis binaries could not be built.");
if (!rustcVersion) results.notes.push("rustc was not found on this machine; Rust numbers are absent, not estimated.");
results.notes.push("sieve_prealloc is a fairness note: it runs the sieve 10 times on storage allocated once before the rounds. Noctis has no reserve, so it fills the list once before the rounds and reinitialises it each round; C allocates one malloc'd array. It isolates sieve work from list growth cost.");
results.notes.push("In-process timing covers code inside main; in Noctis it starts after runtime init. It is not comparable to the external column for very short runs because timer overhead is included.");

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

  // Noctis: default optimization is gcc -O2 now.
  const nb = sh(process.execPath, [CLI, "build", join(SRC, `${b.name}.noct`), "-o", noctisBin]);
  entry.builds.noctis = { ok: nb.status === 0, ms: round(nb.ms), stderr: nb.status === 0 ? undefined : (nb.stderr || nb.stdout).trim().slice(0, 2000) };
  if (nb.status === 0) {
    entry.implementations.noctis = timeRuns(noctisBin, b.runs, "noctis");
    entry.outputs.noctis = entry.implementations.noctis.output;
  }

  // C
  const cb = sh("gcc", ["-O2", "-std=gnu11", "-o", cBin, join(SRC, `${b.name}.c`), "-lm"]);
  entry.builds.c = { ok: cb.status === 0, ms: round(cb.ms), stderr: cb.status === 0 ? undefined : (cb.stderr || "").trim().slice(0, 2000) };
  if (cb.status === 0) {
    entry.implementations.c = timeRuns(cBin, b.runs, "c");
    entry.outputs.c = entry.implementations.c.output;
  }

  // Rust
  if (b.noRust) {
    entry.builds.rust = { ok: false, skipped: true, reason: "fairness variant is measured in Noctis and C only" };
  } else if (rustcVersion) {
    const rb = sh("rustc", ["-O", "-o", rustBin, join(SRC, `${b.name}.rs`)]);
    entry.builds.rust = { ok: rb.status === 0, ms: round(rb.ms), stderr: rb.status === 0 ? undefined : (rb.stderr || "").trim().slice(0, 2000) };
    if (rb.status === 0) {
      entry.implementations.rust = timeRuns(rustBin, b.runs, "rust");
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
md.push("| Benchmark | Noctis external (min / median ms) | C external (min / median ms) | Rust external (min / median ms) | Noctis / C | Noctis in-process (min / median ms) | C in-process (min / median ms) | Output |");
md.push("|---|---|---|---|---|---|---|---|");
for (const b of results.benchmarks) {
  const cell = (key) => {
    const r = b.implementations[key];
    if (!r) return "not run";
    if (r.error) return "error: " + r.error;
    return `${r.min} / ${r.median}`;
  };
  const inner = (key) => {
    const r = b.implementations[key];
    if (!r || r.internalMin === undefined) return "n/a";
    return `${r.internalMin} / ${r.internalMedian}`;
  };
  const ratio = b.implementations.noctis?.min && b.implementations.c?.min
    ? (b.implementations.noctis.min / b.implementations.c.min).toFixed(2) + "x"
    : "n/a";
  const out = b.outputs.noctis ?? b.outputs.c ?? "";
  md.push(`| ${b.name} | ${cell("noctis")} | ${cell("c")} | ${cell("rust")} | ${ratio} | ${inner("noctis")} | ${inner("c")} | \`${out}\` |`);
}
md.push("");
md.push("Method:");
md.push("");
md.push(`- Noctis 0.1 compiles to C, then gcc compiles that C. The Noctis row uses \`noctis build\` with the default \`-O2\`, so both rows use gcc -O2. Generated code is compiled with \`-fno-strict-aliasing\` for the exact root slots.`);
md.push(`- External timing is wall-clock time for the whole process, including startup. One warm-up run is not counted. Runs per benchmark: ${RUNS}.`);
md.push(`- In-process timing is reported by the program itself (env NOCTIS_TIME_REPORT=1, inside main), 10 runs, min and median. It excludes process startup. Noctis starts its timer after runtime init. Rust in-process timing is not implemented.`);
md.push(`- The sieve uses a growable list of bools in Noctis and a malloc'd bool array in C. That difference is part of what is measured. sieve_prealloc is a fairness note: 10 sieve rounds on storage allocated once before the rounds (Noctis fills the list once; C mallocs once).`);
md.push(`- Rust is measured only when \`rustc\` exists on the machine. Missing numbers are not estimated.`);
md.push("");
for (const n of results.notes) md.push(`- Note: ${n}`);
md.push("");
writeFileSync(join(ROOT, "benchmarks", "RESULTS.md"), md.join("\n"));

// Print a short summary.
console.log("Benchmark results written to benchmarks/results.json and benchmarks/RESULTS.md");
for (const b of results.benchmarks) {
  const line = (key) => {
    const r = b.implementations[key];
    if (!r) return "not run";
    if (r.error) return `error: ${r.error}`;
    const inner = r.internalMin !== undefined ? `, in-process ${r.internalMin}/${r.internalMedian}` : "";
    return `${r.min} ms (median ${r.median}${inner})`;
  };
  console.log(`${b.name}: noctis ${line("noctis")} | c ${line("c")} | rust ${line("rust")} | outputs match: ${b.outputsMatch}`);
  if (!b.builds.noctis?.ok) console.log("  noctis build error:", b.builds.noctis?.stderr);
}
