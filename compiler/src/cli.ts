import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { compile, buildTypedIr, formatIr, lowerToLlvm } from "./index.ts";
import { parse } from "./parser.ts";
import { analyze } from "./sema.ts";
import { generateC } from "./codegen_c.ts";
import { generateWasm } from "./codegen_wasm.ts";
import { LLVM_RUNTIME_C } from "./runtime_llvm.ts";
import { migrateSource, MIGRATE_EDITIONS } from "./migrate.ts";
import type { MigrateReport } from "./migrate.ts";
import { loadProject, projectHash, sha256 } from "./project.ts";
import { LANGUAGE, VERSION, EDITION, FILE_EXT, CLI_NAME } from "./brand.ts";
import { GUIDE } from "./guide.ts";
import { Diagnostic, Program, TestDecl, TopDecl } from "./types.ts";

const SKIP_DIRS = new Set([".noctis", "node_modules", ".git", "dist", "target", "coverage", "site", "compiler", ".vite"]);

function hasErrors(diags: Diagnostic[]): boolean {
  return diags.some((d) => d.severity === "error");
}

function formatDiag(d: Diagnostic): string {
  const file = d.file ?? "<input>";
  const col = d.column ?? 1;
  let s = `${file}:${d.line}:${col}: ${d.severity} ${d.code}: ${d.message}`;
  if (d.fix) s += `\n  help: ${d.fix}`;
  return s;
}

function printDiags(diags: Diagnostic[]): void {
  for (const d of diags) process.stderr.write(formatDiag(d) + "\n");
}

function walkNoct(dir: string, acc: string[] = []): string[] {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return acc; }
  entries.sort();
  for (const e of entries) {
    if (SKIP_DIRS.has(e)) continue;
    const p = dir === "." ? e : join(dir, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walkNoct(p, acc);
    else if (e.endsWith(FILE_EXT)) acc.push(p);
  }
  return acc;
}

function discoverTargets(args: string[]): string[] {
  if (args.length) {
    const out: string[] = [];
    for (const a of args) {
      if (existsSync(a) && statSync(a).isDirectory()) out.push(...walkNoct(a));
      else out.push(a);
    }
    return out;
  }
  for (const cand of ["main.noct", "src/main.noct"]) if (existsSync(cand)) return [cand];
  return walkNoct(".");
}

// ---------- toolchain ----------

function runTool(cmd: string, args: string[], inherit = false): { status: number; stdout: string; stderr: string; missing: boolean } {
  const r = spawnSync(cmd, args, inherit ? { stdio: "inherit" } : { encoding: "utf8" });
  const missing = !!(r.error && (r.error as NodeJS.ErrnoException).code === "ENOENT");
  return {
    status: r.status ?? -1,
    stdout: typeof r.stdout === "string" ? r.stdout : "",
    stderr: typeof r.stderr === "string" ? r.stderr : "",
    missing,
  };
}

function buildNative(cCode: string, outPath: string, linkFiles: string[], opt = 2): { ok: boolean; error: string } {
  const dir = mkdtempSync(join(tmpdir(), "noctis-"));
  try {
    const cfile = join(dir, "main.c");
    writeFileSync(cfile, cCode);
    const mainObj = join(dir, "main.o");
    let r = runTool("gcc", [`-O${opt}`, "-fno-strict-aliasing", "-std=gnu11", "-w", "-c", cfile, "-o", mainObj]);
    if (r.missing) return { ok: false, error: "gcc was not found. Install gcc to build native programs." };
    if (r.status !== 0) return { ok: false, error: r.stderr || "gcc failed to compile the generated C" };
    const objs = [mainObj];
    let cxx = false;
    for (let i = 0; i < linkFiles.length; i++) {
      const abs = resolve(linkFiles[i]!);
      if (!existsSync(abs)) return { ok: false, error: `Link file not found: ${linkFiles[i]}` };
      const isCxx = /\.(cpp|cc|cxx)$/i.test(abs);
      if (isCxx) cxx = true;
      const obj = join(dir, `extra${i}.o`);
      const tool = isCxx ? "g++" : "gcc";
      const flags = isCxx ? [`-O${opt}`, "-std=gnu++17", "-w", "-c"] : [`-O${opt}`, "-std=gnu11", "-w", "-c"];
      const rr = runTool(tool, [...flags, abs, "-o", obj]);
      if (rr.missing) return { ok: false, error: `${tool} was not found.` };
      if (rr.status !== 0) return { ok: false, error: rr.stderr || `${tool} failed on ${linkFiles[i]}` };
      objs.push(obj);
    }
    const linker = cxx ? "g++" : "gcc";
    r = runTool(linker, [...objs, "-o", outPath, "-lm"]);
    if (r.status !== 0) return { ok: false, error: r.stderr || `${linker} failed to link` };
    return { ok: true, error: "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------- cache ----------

interface CheckCacheEntry { hash: string; ok: boolean; diagnostics: Diagnostic[]; files?: string[]; }

function hashFilesWith(absFiles: string[], lintFlag: boolean): string | null {
  const sorted = [...absFiles].sort();
  const parts: string[] = [];
  for (const f of sorted) {
    try { parts.push(resolve(f) + "\0" + readFileSync(f, "utf8")); } catch { return null; }
  }
  return sha256(parts.join("\0")) + (lintFlag ? "|lint" : "");
}
interface TestCacheEntry { hash: string; ok: boolean; }
interface Cache {
  check: Record<string, CheckCacheEntry>;
  tests: Record<string, TestCacheEntry>;
}

function loadCache(): Cache {
  try {
    const parsed = JSON.parse(readFileSync(".noctis/cache.json", "utf8")) as Partial<Cache>;
    return { check: parsed.check ?? {}, tests: parsed.tests ?? {} };
  } catch {
    return { check: {}, tests: {} };
  }
}

function saveCache(c: Cache): void {
  mkdirSync(".noctis", { recursive: true });
  writeFileSync(".noctis/cache.json", JSON.stringify(c, null, 2) + "\n");
}

// ---------- check / lint ----------

function cmdCheck(args: string[], lint: boolean): number {
  let json = false, noCache = false;
  const files: string[] = [];
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--no-cache") noCache = true;
    else if (a === "--lint") lint = true;
    else if (a.startsWith("-")) { process.stderr.write(`${CLI_NAME}: unknown flag ${a}\n`); return 2; }
    else files.push(a);
  }
  const targets = discoverTargets(files);
  if (targets.length === 0) {
    process.stderr.write(`${CLI_NAME}: no ${FILE_EXT} files found\n`);
    return 1;
  }
  const cache = loadCache();
  const results: { file: string; ok: boolean; cached: boolean; timeMs: number; diagnostics: Diagnostic[] }[] = [];
  let anyFail = false, changed = false;
  for (const target of targets) {
    const t0 = performance.now();
    const key = target + (lint ? "|lint" : "");
    const cachedEntry = !noCache ? cache.check[key] : undefined;
    // Fast path: hash the files this target used last time, without parsing them.
    if (cachedEntry && cachedEntry.files) {
      const h = hashFilesWith(cachedEntry.files, lint);
      if (h !== null && h === cachedEntry.hash) {
        const dt = performance.now() - t0;
        results.push({ file: target, ok: cachedEntry.ok, cached: true, timeMs: dt, diagnostics: cachedEntry.diagnostics });
        if (!cachedEntry.ok) anyFail = true;
        if (!json) {
          process.stdout.write(`${cachedEntry.ok ? "ok  " : "fail"} ${target} (up to date, ${dt.toFixed(1)} ms)\n`);
          printDiags(cachedEntry.diagnostics);
        }
        continue;
      }
    }
    const project = loadProject(target);
    const absFiles = [...new Set([...project.files.map((f) => f.abs), resolve(target)])].sort();
    const hash = hashFilesWith(absFiles, lint) ?? sha256(projectHash(project) + (lint ? "|lint" : ""));
    if (cachedEntry && cachedEntry.hash === hash) {
      const dt = performance.now() - t0;
      results.push({ file: target, ok: cachedEntry.ok, cached: true, timeMs: dt, diagnostics: cachedEntry.diagnostics });
      if (!cachedEntry.ok) anyFail = true;
      if (!json) {
        process.stdout.write(`${cachedEntry.ok ? "ok  " : "fail"} ${target} (up to date, ${dt.toFixed(1)} ms)\n`);
        printDiags(cachedEntry.diagnostics);
      }
      continue;
    }
    const diags: Diagnostic[] = [...project.diagnostics];
    if (!hasErrors(diags)) {
      const sema = analyze(project.program, { lint });
      diags.push(...sema.diags);
    }
    const ok = !hasErrors(diags);
    const dt = performance.now() - t0;
    if (!noCache) {
      cache.check[key] = { hash, ok, diagnostics: diags, files: absFiles };
      changed = true;
    }
    results.push({ file: target, ok, cached: false, timeMs: dt, diagnostics: diags });
    if (!ok) anyFail = true;
    if (!json) {
      const errs = diags.filter((d) => d.severity === "error").length;
      process.stdout.write(`${ok ? "ok  " : "fail"} ${target} (${dt.toFixed(1)} ms${ok ? "" : `, ${errs} error${errs === 1 ? "" : "s"}`})\n`);
      printDiags(diags);
    }
  }
  if (changed && !noCache) saveCache(cache);
  if (json) process.stdout.write(JSON.stringify({ ok: !anyFail, files: results }, null, 2) + "\n");
  return anyFail ? 1 : 0;
}

function cmdLint(args: string[]): number {
  return cmdCheck(args, true);
}

// ---------- selective test runner ----------

function declName(d: TopDecl): string | null {
  if (d.kind === "func" || d.kind === "struct" || d.kind === "class" || d.kind === "enum") return d.name;
  return null;
}

function collectNames(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const x of node) collectNames(x, out);
    return;
  }
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (typeof obj.name === "string") out.add(obj.name);
    for (const k of Object.keys(obj)) {
      if (k === "loc" || k === "nameLoc" || k === "file") continue;
      collectNames(obj[k], out);
    }
  }
}

function testDependencyHash(program: Program, test: TestDecl): string {
  const byName = new Map<string, TopDecl>();
  for (const d of program.decls) {
    const n = declName(d);
    if (n && !byName.has(n)) byName.set(n, d);
  }
  const included = new Map<string, TopDecl>();
  const queue: string[] = [];
  const seen = new Set<string>();
  const first = new Set<string>();
  collectNames(test.body, first);
  for (const n of first) queue.push(n);
  while (queue.length) {
    const n = queue.pop()!;
    if (seen.has(n)) continue;
    seen.add(n);
    const d = byName.get(n);
    if (!d) continue;
    included.set(n, d);
    const more = new Set<string>();
    collectNames(d, more);
    for (const m of more) if (!seen.has(m)) queue.push(m);
  }
  const parts = [...included.keys()].sort().map((k) => k + ":" + JSON.stringify(included.get(k)));
  return sha256(JSON.stringify(test) + "\0" + parts.join("\0"));
}

function cmdTest(args: string[]): number {
  let json = false, noCache = false, force = false;
  const files: string[] = [];
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--no-cache") noCache = true;
    else if (a === "--force") force = true;
    else if (a.startsWith("-")) { process.stderr.write(`${CLI_NAME}: unknown flag ${a}\n`); return 2; }
    else files.push(a);
  }
  const targets = discoverTargets(files);
  const cache = loadCache();
  type TestResult = { file: string; name: string; status: "pass" | "fail" | "skip"; timeMs: number; message?: string };
  const results: TestResult[] = [];
  const compileErrors: Diagnostic[] = [];
  let anyFail = false, dirty = false, buildMs = 0;
  const totalStart = performance.now();

  for (const target of targets) {
    const project = loadProject(target);
    const tests = project.program.decls.filter((d): d is TestDecl => d.kind === "test");
    if (tests.length === 0) {
      if (hasErrors(project.diagnostics)) {
        anyFail = true;
        compileErrors.push(...project.diagnostics);
        if (!json) printDiags(project.diagnostics);
      } else if (!json) {
        process.stdout.write(`no tests in ${target}\n`);
      }
      continue;
    }
    const sema = analyze(project.program, {});
    const diags = [...project.diagnostics, ...sema.diags];
    if (hasErrors(diags)) {
      anyFail = true;
      compileErrors.push(...diags);
      for (const t of tests) results.push({ file: target, name: t.name, status: "fail", timeMs: 0, message: "compile error" });
      if (!json) {
        process.stdout.write(`fail ${target}: compile errors\n`);
        printDiags(diags);
      }
      continue;
    }
    const depHashes = new Map<string, string>();
    for (const t of tests) depHashes.set(t.name, testDependencyHash(project.program, t));
    const selected = tests.filter((t) => {
      if (force || noCache) return true;
      const c = cache.tests[`${target}::${t.name}`];
      return !(c && c.hash === depHashes.get(t.name));
    });
    if (selected.length === 0) {
      for (const t of tests) {
        const c = cache.tests[`${target}::${t.name}`]!;
        if (!c.ok) anyFail = true;
        results.push({ file: target, name: t.name, status: c.ok ? "skip" : "fail", timeMs: 0 });
        if (!json) {
          process.stdout.write(c.ok ? `skip - ${t.name} (unchanged)\n` : `fail - ${t.name} (unchanged, failed before)\n`);
        }
      }
      continue;
    }
    const ph = sha256(projectHash(project) + "|tests|" + target).slice(0, 16);
    const binDir = ".noctis/bin";
    const binPath = join(binDir, `tests-${ph}`);
    if (!existsSync(binPath)) {
      mkdirSync(binDir, { recursive: true });
      const cgen = generateC(project.program, sema, { file: project.entry, testMode: true });
      const all = [...diags, ...cgen.diagnostics];
      if (hasErrors(all)) {
        anyFail = true;
        compileErrors.push(...all);
        for (const t of tests) results.push({ file: target, name: t.name, status: "fail", timeMs: 0, message: "compile error" });
        if (!json) { printDiags(all); }
        continue;
      }
      const b0 = performance.now();
      const built = buildNative(cgen.code, binPath, []);
      buildMs += performance.now() - b0;
      if (!built.ok) {
        anyFail = true;
        if (!json) process.stderr.write(`${CLI_NAME}: ${built.error}\n`);
        for (const t of tests) results.push({ file: target, name: t.name, status: "fail", timeMs: 0, message: "build error" });
        continue;
      }
    }
    for (const t of tests) {
      const cacheKey = `${target}::${t.name}`;
      if (!selected.includes(t)) {
        const c = cache.tests[cacheKey];
        const prevOk = !!c?.ok;
        if (!prevOk) anyFail = true;
        results.push({ file: target, name: t.name, status: prevOk ? "skip" : "fail", timeMs: 0 });
        if (!json) {
          process.stdout.write(prevOk ? `skip - ${t.name} (unchanged)\n` : `fail - ${t.name} (unchanged, failed before)\n`);
        }
        continue;
      }
      const t0 = performance.now();
      const r = spawnSync(binPath, [t.name], { encoding: "utf8" });
      const dt = performance.now() - t0;
      const ok = r.status === 0;
      if (!ok) anyFail = true;
      cache.tests[cacheKey] = { hash: depHashes.get(t.name)!, ok };
      dirty = true;
      const err = ok ? "" : ((r.stderr || "").trim() || `exit code ${r.status}`);
      results.push({ file: target, name: t.name, status: ok ? "pass" : "fail", timeMs: dt, message: ok ? undefined : err });
      if (!json) {
        process.stdout.write(`${ok ? "pass" : "fail"} - ${t.name} (${dt.toFixed(1)} ms)\n`);
        if (!ok && err) process.stderr.write(err + "\n");
      }
    }
  }
  if (dirty && !noCache) saveCache(cache);
  const totalMs = performance.now() - totalStart;
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  const skipped = results.filter((r) => r.status === "skip").length;
  if (json) {
    process.stdout.write(JSON.stringify({ ok: !anyFail, passed, failed, skipped, timeMs: Math.round(totalMs * 10) / 10, buildMs: Math.round(buildMs * 10) / 10, tests: results, diagnostics: compileErrors }, null, 2) + "\n");
  } else {
    const buildNote = buildMs > 0 ? ` (test binary built in ${buildMs.toFixed(1)} ms)` : "";
    process.stdout.write(`\n${passed} passed, ${failed} failed, ${skipped} skipped in ${totalMs.toFixed(1)} ms${buildNote}\n`);
  }
  return anyFail ? 1 : 0;
}

// ---------- build / run ----------

function findLlvmTool(): { clang: string | null; llc: string | null } {
  const ok = (cmd: string): boolean => {
    const r = spawnSync(cmd, ["--version"], { stdio: "ignore" });
    return r.status === 0;
  };
  return { clang: ok("clang") ? "clang" : null, llc: ok("llc") ? "llc" : null };
}

function toolVersion(cmd: string): string {
  const r = spawnSync(cmd, ["--version"], { encoding: "utf8" });
  if (r.status !== 0) return "unknown";
  return (r.stdout || r.stderr || "").split("\n")[0].trim();
}

function buildWithLlvm(llSrc: string, outPath: string, linkFiles: string[], opt: number, lto: "off" | "thin" = "off"): { ok: boolean; error: string; tool: string } {
  const tools = findLlvmTool();
  const dir = mkdtempSync(join(tmpdir(), "noctis-llvm-"));
  try {
    const llPath = join(dir, "module.ll");
    const rtPath = join(dir, "runtime_llvm.c");
    writeFileSync(llPath, llSrc);
    writeFileSync(rtPath, LLVM_RUNTIME_C);
    // Only link libm when the module declares an extern function (user `extern fn`).
    const libm = /\ndeclare\s+[^\n]*@"/.test(llSrc) ? ["-lm"] : [];
    if (tools.clang) {
      const ltoArgs = lto === "thin" ? ["-flto=thin", "-fuse-ld=lld"] : [];
      const r = spawnSync(
        tools.clang,
        ["-x", "ir", llPath, "-x", "c", rtPath, `-O${opt}`, ...ltoArgs, ...linkFiles, "-o", outPath, ...libm],
        { encoding: "utf8" },
      );
      if (r.status !== 0) return { ok: false, error: (r.stderr || "clang failed").trim(), tool: "clang" };
      return { ok: true, error: "", tool: "clang" };
    }
    if (tools.llc) {
      if (lto === "thin") return { ok: false, error: "ThinLTO needs clang and ld.lld.", tool: "llc" };
      const objPath = join(dir, "module.o");
      const r1 = spawnSync(tools.llc, ["-filetype=obj", `-O${opt}`, llPath, "-o", objPath], { encoding: "utf8" });
      if (r1.status !== 0) return { ok: false, error: (r1.stderr || "llc failed").trim(), tool: "llc" };
      const r2 = spawnSync("gcc", [objPath, rtPath, `-O${opt}`, ...linkFiles, "-o", outPath, ...libm], { encoding: "utf8" });
      if (r2.status !== 0) return { ok: false, error: (r2.stderr || "gcc failed").trim(), tool: "llc" };
      return { ok: true, error: "", tool: "llc" };
    }
    return { ok: false, error: "LLVM tools (clang or llc) are not installed.", tool: "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function buildOrRun(args: string[], runAfter: boolean): number {
  let out = "";
  let emit: "c" | "llvm" | "ir" | null = null;
  let target: "c" | "wasm" | "llvm" | null = null;
  let testMode = false;
  let lib = false;
  let json = false;
  let opt: number | null = null;
  let lto: "off" | "thin" = "off";
  const linkFiles: string[] = [];
  const positional: string[] = [];
  const programArgs: string[] = [];
  let sawDashDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (sawDashDash) { programArgs.push(a); continue; }
    if (a === "--") { sawDashDash = true; continue; }
    if (a === "-o" || a === "--out") { out = args[++i] ?? ""; continue; }
    if (a === "--emit") {
      const v = args[++i] ?? "";
      if (v === "c" || v === "llvm" || v === "ir") emit = v;
      else { process.stderr.write(`${CLI_NAME}: --emit must be c, llvm, or ir\n`); return 2; }
      continue;
    }
    if (a === "--target") {
      const t = args[++i];
      if (t !== "c" && t !== "wasm" && t !== "llvm") { process.stderr.write(`${CLI_NAME}: --target must be c, wasm, or llvm\n`); return 2; }
      target = t;
      continue;
    }
    if (a === "--test") { testMode = true; continue; }
    if (a === "--opt") {
      const v = args[++i] ?? "";
      if (!["0", "1", "2", "3"].includes(v)) { process.stderr.write(`${CLI_NAME}: --opt takes 0, 1, 2, or 3\n`); return 2; }
      opt = Number(v);
      continue;
    }
    if (a === "--lto") {
      const v = args[++i] ?? "";
      if (v !== "off" && v !== "thin") { process.stderr.write(`${CLI_NAME}: --lto must be off or thin\n`); return 2; }
      lto = v;
      continue;
    }
    if (a === "--lib") { lib = true; continue; }
    if (a === "--json") { json = true; continue; }
    if (a === "--link") {
      const f = args[++i];
      if (!f) { process.stderr.write(`${CLI_NAME}: --link needs a file\n`); return 2; }
      linkFiles.push(f);
      continue;
    }
    if (a.startsWith("-") && a !== "-") { process.stderr.write(`${CLI_NAME}: unknown flag ${a}\n`); return 2; }
    positional.push(a);
  }
  const entry = positional[0];
  if (!entry) { process.stderr.write(`${CLI_NAME}: give a ${FILE_EXT} file to ${runAfter ? "run" : "build"}\n`); return 2; }

  const project = loadProject(entry);
  const sema = analyze(project.program, {});
  const diagnostics = [...project.diagnostics, ...sema.diags];
  if (hasErrors(diagnostics)) {
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics }, null, 2) + "\n");
    else printDiags(diagnostics);
    return 1;
  }

  if (target === "wasm") {
    const wgen = generateWasm(project.program, sema, { file: project.entry });
    const all = [...diagnostics, ...wgen.diagnostics];
    if (hasErrors(all) || !wgen.wasm) {
      if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: all }, null, 2) + "\n");
      else printDiags(all);
      return 1;
    }
    const dest = out || basename(entry).replace(/\.noct$/, ".wasm");
    writeFileSync(dest, wgen.wasm);
    if (json) process.stdout.write(JSON.stringify({ ok: true, out: dest, bytes: wgen.wasm.length }) + "\n");
    else process.stdout.write(`built ${dest} (${wgen.wasm.length} bytes)\n`);
    return 0;
  }

  const ir = buildTypedIr(project.program, sema);
  const lower = lowerToLlvm(ir, { file: project.entry });
  const llvmTools = findLlvmTool();
  const llvmAvailable = !!(llvmTools.clang || llvmTools.llc);

  if (emit === "ir") {
    process.stdout.write(formatIr(ir));
    return 0;
  }
  if (emit === "llvm") {
    if (!lower.ok) {
      if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: lower.diagnostics }, null, 2) + "\n");
      else printDiags(lower.diagnostics);
      return 1;
    }
    process.stdout.write(lower.ll);
    return 0;
  }
  if (target === "llvm" && !llvmAvailable) {
    process.stderr.write(`${CLI_NAME}: LLVM tools (clang or llc) are not installed; the LLVM path needs one of them\n`);
    return 1;
  }
  if (emit === "c") {
    const cgen = generateC(project.program, sema, { file: project.entry, testMode });
    const all = [...diagnostics, ...cgen.diagnostics];
    if (hasErrors(all)) {
      if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: all }, null, 2) + "\n");
      else printDiags(all);
      return 1;
    }
    process.stdout.write(cgen.code);
    return 0;
  }
  if (!testMode && !lib && !sema.funcs.has("main")) {
    const d: Diagnostic = {
      code: "E037", severity: "error", message: "No `main` function found.", file: project.entry, line: 1, column: 1, phase: "type",
      fix: "Add `main { ... }`, or build a library with `--lib`.",
    };
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: [d] }, null, 2) + "\n");
    else { printDiags([d]); process.stderr.write(`\n${CLI_NAME}: no \`main\` function found in ${entry}\n`); }
    return 1;
  }

  // Defaults: C path uses gcc -O2; LLVM path uses clang -O3. --opt overrides both.
  const cOpt = opt ?? 2;
  const llvmOpt = opt ?? 3;
  const useLlvm = target === "llvm" ? lower.ok : target !== "c" && llvmAvailable && lower.ok && !testMode && !lib;

  // `noctis run` keeps built binaries in .noctis/run-cache, keyed by source content,
  // flags, backend and compiler version. A hit runs the cached binary directly.
  let runCachePath: string | null = null;
  if (runAfter) {
    try {
      const llvmToolName = findLlvmTool().clang ?? "llc";
      const tool = useLlvm
        ? `${llvmToolName} ${toolVersion(llvmToolName)}; gcc ${toolVersion("gcc")}`
        : `gcc ${toolVersion("gcc")}`;
      const flags = useLlvm ? `llvm|opt=${llvmOpt}|lto=${lto}` : `c|opt=${cOpt}`;
      const links = linkFiles.map((f) => {
        const abs = resolve(f);
        return `${abs}\0${existsSync(abs) ? sha256(readFileSync(abs).toString("base64")) : "missing"}`;
      });
      const key = sha256([`noctis ${VERSION}`, projectHash(project), project.entry, flags, tool, ...links].join("\0"));
      const cached = join(process.cwd(), ".noctis", "run-cache", key);
      if (existsSync(cached)) {
        const r = spawnSync(cached, programArgs, { stdio: "inherit", env: process.env });
        return r.status ?? 1;
      }
      runCachePath = cached;
    } catch {
      runCachePath = null;
    }
  }

  let tempDir: string | null = null;
  let dest = out;
  if (runAfter) {
    tempDir = mkdtempSync(join(tmpdir(), "noctis-run-"));
    dest = join(tempDir, basename(entry).replace(/\.noct$/, "") || "app");
  } else if (!dest) {
    dest = basename(entry).replace(/\.noct$/, "") || "a.out";
  }
  if (dest.includes("/") || dest.includes("\\")) mkdirSync(dirname(dest), { recursive: true });

  if (useLlvm) {
    const lb = buildWithLlvm(lower.ll, dest, linkFiles, llvmOpt, lto);
    if (!lb.ok) {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      process.stderr.write(`${CLI_NAME}: ${lb.error}\n`);
      return 1;
    }
    if (runAfter) {
      if (runCachePath) {
        try {
          mkdirSync(dirname(runCachePath), { recursive: true });
          renameSync(dest, runCachePath);
          dest = runCachePath;
        } catch { /* cache is best effort; run the temp binary */ }
      }
      const r = spawnSync(dest, programArgs, { stdio: "inherit", env: process.env });
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      return r.status ?? 1;
    }
    if (json) process.stdout.write(JSON.stringify({ ok: true, out: dest, backend: "llvm", tool: lb.tool }) + "\n");
    else process.stdout.write(`built ${dest} (LLVM backend)\n`);
    return 0;
  }
  if (target === "llvm") {
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: lower.diagnostics }, null, 2) + "\n");
    else printDiags(lower.diagnostics);
    return 1;
  }

  const cgen = generateC(project.program, sema, { file: project.entry, testMode });
  const all = [...diagnostics, ...cgen.diagnostics];
  if (hasErrors(all)) {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: all }, null, 2) + "\n");
    else printDiags(all);
    return 1;
  }
  const built = buildNative(cgen.code, dest, linkFiles, cOpt);
  if (!built.ok) {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    process.stderr.write(`${CLI_NAME}: ${built.error}\n`);
    return 1;
  }
  if (runAfter) {
    if (runCachePath) {
      try {
        mkdirSync(dirname(runCachePath), { recursive: true });
        renameSync(dest, runCachePath);
        dest = runCachePath;
      } catch { /* cache is best effort; run the temp binary */ }
    }
    const r = spawnSync(dest, programArgs, { stdio: "inherit", env: process.env });
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    return r.status ?? 1;
  }
  if (json) process.stdout.write(JSON.stringify({ ok: true, out: dest, backend: "c" }) + "\n");
  else process.stdout.write(`built ${dest} (C backend)\n`);
  return 0;
}

// ---------- new ----------

function cliTemplate(name: string): string {
  return `main {
    print("hello from ${name}")
}

test "arithmetic works" {
    assert(2 + 2 == 4)
}
`;
}

function gameTemplate(name: string): string {
  return `// ${name}: a small moving ball. Build it, then run it.
class Ball {
    x: f64
    dx: f64

    fn new(x: f64, dx: f64) {
        self.x = x
        self.dx = dx
    }

    fn step(self) {
        self.x = self.x + self.dx
        if self.x > 10.0 {
            self.dx = -self.dx
        }
    }
}

main {
    let b = Ball(0.0, 2.5)
    for frame in 0..6 {
        b.step()
        print("frame", frame, "x", b.x)
    }
}

test "ball starts where it is made" {
    let b = Ball(3.0, 1.0)
    assert(b.x == 3.0)
}
`;
}

function webTemplate(name: string): string {
  return `// ${name}: writes a static index.html file. The HTTP server library is on the roadmap.
main {
    let page = "<!doctype html>\\n<html lang='en'>\\n<head>\\n<meta charset='utf-8'>\\n<title>${name}</title>\\n<style>body{font-family:system-ui,sans-serif;margin:3rem;max-width:40rem;line-height:1.5}</style>\\n</head>\\n<body>\\n<h1>${name}</h1>\\n<p>Built with Noctis.</p>\\n</body>\\n</html>\\n"
    if std.fs.write("index.html", page) {
        print("wrote index.html")
    } else {
        fail "could not write index.html"
    }
}
`;
}

function cmdNew(args: string[]): number {
  let template = "cli";
  let name = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--template" || a === "-t") { template = args[++i] ?? ""; continue; }
    if (a.startsWith("-")) { process.stderr.write(`${CLI_NAME}: unknown flag ${a}\n`); return 2; }
    if (!name) name = a;
  }
  if (!name) { process.stderr.write(`${CLI_NAME}: usage: ${CLI_NAME} new <name> [--template cli|game|web]\n`); return 2; }
  if (!["cli", "game", "web"].includes(template)) {
    process.stderr.write(`${CLI_NAME}: unknown template \`${template}\`. Use cli, game, or web.\n`);
    return 2;
  }
  if (existsSync(name) && statSync(name).isDirectory() && readdirSync(name).length > 0) {
    process.stderr.write(`${CLI_NAME}: \`${name}\` already exists and is not empty.\n`);
    return 1;
  }
  const modules = basename(resolve(name)).replace(/[^A-Za-z0-9_]/g, "_");
  mkdirSync(name, { recursive: true });
  const src = template === "game" ? gameTemplate(modules) : template === "web" ? webTemplate(modules) : cliTemplate(modules);
  writeFileSync(join(name, "main.noct"), src);
  writeFileSync(join(name, ".gitignore"), ".noctis/\n");
  writeFileSync(join(name, "README.md"), `# ${modules}\n\nA ${LANGUAGE} project.\n\n    ${CLI_NAME} run main.noct\n\nTemplate: ${template}.\n`);
  process.stdout.write(`created ${name}/main.noct (${template} template)\nrun it with: cd ${name} && ${CLI_NAME} run main.noct\n`);
  return 0;
}

// ---------- fmt ----------

function minimalFormat(src: string): string {
  const lines = src.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, ""));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const out: string[] = [];
  let blank = 0;
  for (const l of lines) {
    if (l === "") { blank++; if (blank <= 1) out.push(l); }
    else { blank = 0; out.push(l); }
  }
  return out.join("\n") + "\n";
}

function cmdFmt(args: string[]): number {
  let check = false;
  const files: string[] = [];
  for (const a of args) {
    if (a === "--check") check = true;
    else if (a.startsWith("-")) { process.stderr.write(`${CLI_NAME}: unknown flag ${a}\n`); return 2; }
    else files.push(a);
  }
  const targets = discoverTargets(files);
  let changed = 0;
  for (const f of targets) {
    let src: string;
    try { src = readFileSync(f, "utf8"); } catch { process.stderr.write(`${CLI_NAME}: cannot read ${f}\n`); return 1; }
    const next = minimalFormat(src);
    if (next !== src) {
      changed++;
      if (check) process.stdout.write(`would reformat ${f}\n`);
      else { writeFileSync(f, next); process.stdout.write(`formatted ${f}\n`); }
    }
  }
  if (check) {
    if (changed === 0) process.stdout.write("all files are formatted\n");
    return changed === 0 ? 0 : 1;
  }
  if (changed === 0) process.stdout.write("all files are formatted\n");
  return 0;
}

// ---------- fix ----------

function addHeaderItem(header: string, kind: string, effect: string): string {
  const listRe = new RegExp(`(\\b${kind}\\s+)([A-Za-z0-9_.]+(?:\\s*,\\s*[A-Za-z0-9_.]+)*)`);
  if (listRe.test(header)) return header.replace(listRe, `$1$2, ${effect}`);
  if (kind === "needs" && /\bfails\b/.test(header)) return header.replace(/\bfails\b/, `needs ${effect} fails`);
  return header.replace(/[ \t]+$/, "") + ` ${kind} ${effect}`;
}

function insertEffect(source: string, fnName: string, kind: string, effect: string): string | null {
  const lines = source.split("\n");
  const startRe = new RegExp(`^[ \\t]*(?:pub[ \\t]+|export[ \\t]+)?(?:fn[ \\t]+)?${fnName}[ \\t]*\\(`);
  for (let i = 0; i < lines.length; i++) {
    if (!startRe.test(lines[i]!)) continue;
    for (let j = i; j < lines.length && j < i + 6; j++) {
      const idx = lines[j]!.indexOf("{");
      if (idx < 0) continue;
      const joined = lines.slice(i, j + 1).join("\n");
      const brace = joined.indexOf("{");
      const header = joined.slice(0, brace).replace(/[ \t]+$/, "");
      const rest = joined.slice(brace);
      const nextHeader = addHeaderItem(header, kind, effect);
      const newJoined = nextHeader + " " + rest;
      return [...lines.slice(0, i), ...newJoined.split("\n"), ...lines.slice(j + 1)].join("\n");
    }
  }
  return null;
}

function cmdFix(args: string[]): number {
  const files = args.filter((a) => !a.startsWith("-"));
  const targets = discoverTargets(files);
  let applied = 0;
  for (const target of targets) {
    const project = loadProject(target);
    const sema = analyze(project.program, {});
    const diags = [...project.diagnostics, ...sema.diags].filter((d) => d.severity === "error" && d.fix);
    const absByDisplay = new Map<string, string>();
    for (const f of project.files) absByDisplay.set(f.path, f.abs);
    for (const d of diags) {
      const m = /Add `(needs|fails) ([A-Za-z0-9_]+)` to the header of `([A-Za-z0-9_]+)`/.exec(d.fix ?? "");
      if (!m) continue;
      const kind = m[1]!, effect = m[2]!, fnName = m[3]!;
      let real: string | null = null;
      if (d.file) {
        const mapped = absByDisplay.get(d.file);
        if (mapped && existsSync(mapped)) real = mapped;
        else if (existsSync(d.file)) real = d.file;
      }
      if (!real) continue;
      const src = readFileSync(real, "utf8");
      const updated = insertEffect(src, fnName, kind, effect);
      if (updated !== null && updated !== src) {
        writeFileSync(real, updated);
        applied++;
        process.stdout.write(`fixed ${d.file ?? real}: added ${kind} ${effect} to ${fnName}\n`);
      }
    }
  }
  if (applied === 0) {
    process.stdout.write("no automatic fixes found\n");
    return 0;
  }
  process.stdout.write(`\n${applied} fix${applied === 1 ? "" : "es"} applied. Checking again:\n`);
  return cmdCheck(files, false);
}

// ---------- doc ----------

function parseTypeParams(params: { name: string; ty: string | null }[]): string {
  return params.map((p) => `${p.name}${p.ty ? ": " + p.ty : ""}`).join(", ");
}

function cmdDoc(args: string[]): number {
  const files = [...new Set(discoverTargets(args))];
  if (files.length === 0) { process.stderr.write(`${CLI_NAME}: no ${FILE_EXT} files found\n`); return 1; }
  const lines: string[] = [];
  let fnCount = 0, typeCount = 0, testCount = 0;
  const sections: string[] = [];
  for (const f of files) {
    let src: string;
    try { src = readFileSync(f, "utf8"); } catch { continue; }
    const parsed = parse(src, f);
    const decls = parsed.program.decls;
    const out: string[] = [`## ${f}`, ""];
    const imports = decls.filter((d) => d.kind === "import").map((d) => `\`${(d as { path: string }).path}\``);
    if (imports.length) { out.push(`Imports: ${imports.join(", ")}`, ""); }
    const items: string[] = [];
    for (const d of decls) {
      if (d.kind === "func") {
        fnCount++;
        const ret = d.returnType ? ` -> ${d.returnType}` : "";
        const needs = d.needs.length ? ` needs ${d.needs.join(", ")}` : "";
        const fails = d.fails.length ? ` fails ${d.fails.join(", ")}` : "";
        const prefix = d.isExport ? "export " : d.isExtern ? "extern " : d.isPublic ? "pub " : "";
        items.push(`- ${prefix}fn ${d.name}(${parseTypeParams(d.params)})${ret}${needs}${fails}`);
      } else if (d.kind === "struct") {
        typeCount++;
        items.push(`- struct ${d.name} { ${d.fields.map((x) => `${x.name}: ${x.ty}`).join(", ")} }`);
        for (const m of d.methods) {
          fnCount++;
          const ps = parseTypeParams(m.params.filter((p) => p.name !== "self"));
          items.push(`  - method ${m.name}(${ps})${m.returnType ? " -> " + m.returnType : ""}`);
        }
      } else if (d.kind === "class") {
        typeCount++;
        items.push(`- class ${d.name}${d.extends ? " extends " + d.extends : ""} { ${d.fields.map((x) => `${x.name}: ${x.ty}`).join(", ")} }`);
        for (const m of d.methods) {
          fnCount++;
          const ps = parseTypeParams(m.params.filter((p) => p.name !== "self"));
          const ret = m.name !== "new" && m.returnType ? " -> " + m.returnType : "";
          items.push(`  - method ${m.name}(${ps})${ret}`);
        }
      } else if (d.kind === "enum") {
        typeCount++;
        items.push(`- enum ${d.name} { ${d.variants.join(", ")} }`);
      } else if (d.kind === "test") {
        testCount++;
        items.push(`- test "${d.name}"`);
      }
    }
    if (items.length) { out.push(...items); out.push(""); }
    sections.push(out.join("\n"));
  }
  lines.push(`# ${LANGUAGE} codebase map`, "");
  lines.push(`Generated by \`${CLI_NAME} doc\` for ${LANGUAGE} ${VERSION} (edition ${EDITION}).`, "");
  lines.push(`Files: ${files.length}. Functions and methods: ${fnCount}. Types: ${typeCount}. Tests: ${testCount}.`, "");
  lines.push(...sections);
  mkdirSync(".noctis", { recursive: true });
  writeFileSync(".noctis/codebase.md", lines.join("\n") + "\n");
  process.stdout.write(`wrote .noctis/codebase.md (${files.length} files, ${fnCount} functions, ${typeCount} types, ${testCount} tests)\n`);
  return 0;
}

// ---------- explain ----------

const EXPLAIN: Record<string, { title: string; body: string }> = {
  E000: { title: "The file has a character or comment Noctis cannot read.", body: "Example: an unclosed `/*` comment, an unclosed text string, or a stray symbol.\nFix: close the comment with `*/`, close the string with `\"`, or move the symbol inside a string." },
  E001: { title: "The syntax does not fit the grammar here.", body: "Example: `fn greet(name {` is missing `)`.\nFix: the message names the token that was expected. Add it, or remove the extra token." },
  E002: { title: "An import or test is missing its text.", body: "Example: `import other` should be `import \"other.noct\"`.\nFix: put the path or test name in double quotes." },
  E003: { title: "`mut` or `move` has no value after it.", body: "Example: `print(mut)`.\nFix: write `mut value` or `move value`." },
  E010: { title: "A variable has no value and no type.", body: "Example: `let x`.\nFix: write `let x = 0` or `let x: i64`." },
  E020: { title: "A name is declared twice at the top level.", body: "Example: two functions named `greet` in one program.\nFix: rename one of them." },
  E021: { title: "A name is declared twice in the same place.", body: "Example: two fields named `x` in one struct, or a repeated test enum variant.\nFix: rename one, or assign to the existing variable instead of declaring it again." },
  E022: { title: "A type name does not exist.", body: "Example: `struct Bad extends Missing` or `let p = Point { x: 1 }` without `struct Point`.\nFix: check the spelling, or declare the type." },
  E030: { title: "A value has the wrong type for this place.", body: "Example: `let n: i64 = \"text\"`.\nFix: the help line names a conversion when one exists, such as `int(text)` or `str(n)`." },
  E031: { title: "A field or variant does not exist.", body: "Example: `Vec2 { z: 1.0 }` when Vec2 has only x and y.\nFix: use a listed field name." },
  E032: { title: "A struct or class is used the wrong way.", body: "Example: `Vector(1, 2)` on a struct, or `Dog { name: \"Rex\" }` on a class.\nFix: write `Vector { x: 1, y: 2 }` for a struct, or `Dog(\"Rex\")` for a class." },
  E033: { title: "A type has no such member, method, or override shape.", body: "Example: `p.z` where z is not a field.\nFix: use a listed member. An override must have the same parameter count as the base method." },
  E034: { title: "An unknown standard library function.", body: "Example: `std.io.prnt(\"hi\")`.\nFix: check the name. Run `noctis guide` for the full list." },
  E035: { title: "A value is used like a function, or a function like a value.", body: "Example: `print` without parentheses, or `let f = greet`.\nFix: call functions with `name(...)`. Noctis 0.1 has no function values." },
  E036: { title: "A name is not defined.", body: "Example: `print(gretng)`.\nFix: declare the name with `let`, or fix the spelling. The help line may show a close name." },
  E037: { title: "The number of arguments is wrong.", body: "Example: `add(1)` when `add` takes two values, or `main(argc)`.\nFix: pass the expected number of arguments. Read command line values with `std.cli.args()`." },
  E040: { title: "A function is missing an effect it needs.", body: "Example: `fn greet() -> void { print(\"hi\") }`. `print` needs `Console`.\nFix: add `needs Console` to the header. `noctis fix` can do this." },
  E041: { title: "A function is missing a failure it can cause.", body: "Example: a strict function uses `fail` without `fails ErrorName` in its header, or calls a function that fails.\nFix: add the `fails` name to the header." },
  E050: { title: "A value is used after `move`.", body: "Example: `let b = move a` and then `print(a)`.\nFix: do not move the value, or declare a new variable for the copy." },
  E051: { title: "A constant is assigned again.", body: "Example: `const limit = 10` then `limit = 20`.\nFix: declare it with `let`, or use another name." },
  E053: { title: "Class inheritance forms a cycle.", body: "Example: `class A extends B` and `class B extends A`.\nFix: remove one `extends`." },
  E060: { title: "A file cannot be found or read.", body: "Example: `import \"missing.noct\"`.\nFix: check the path. Import paths are relative to the file that imports." },
  E061: { title: "Files import each other in a cycle.", body: "Example: a.noct imports b.noct and b.noct imports a.noct.\nFix: move the shared code into a third file." },
  E070: { title: "A value of this type cannot be printed.", body: "Example: `print(dog)` where `dog` is a class value.\nFix: print its fields, such as `print(dog.name)`." },
  E090: { title: "This feature is not in the browser playground subset.", body: "The playground compiles to WebAssembly and keeps a small core: numbers, text values, print, control flow, and functions.\nFix: run the program with the native compiler: `noctis run file.noct`." },
  E095: { title: "A type cannot cross the C boundary.", body: "Example: `export fn greet(name: str) -> void`.\nFix: use `cstr` in extern and export signatures. A `str` call argument converts to `cstr` automatically." },
  E097: { title: "An operator token is not supported.", body: "Example: `operator << (other: T) -> T`.\nFix: supported operators: + - * / % == != < <= > >=." },
  E150: { title: "An operator or property has the wrong shape.", body: "Example: `operator + (a: i64, b: i64)`, or `a.label = 5` when the property has no set block.\nFix: a binary operator needs exactly one typed operand; reading a property needs a get block and assigning it needs a set block." },
  E098: { title: "This keyword is not part of Noctis 0.1.", body: "Example: `interface`, `trait`, `impl`, or `namespace`.\nFix: use a struct, class, or top level function. These keywords are on the roadmap." },
  E160: { title: "The LLVM backend does not support this feature yet.", body: "Fix: build with the C backend (`--target c`) or use `--emit c`." },
  E170: { title: "This file pins an edition that this compiler does not support.", body: "Example: `edition 0.2`.\nFix: use a compiler that supports that edition, or change the directive to a supported edition." },
  E171: { title: "The `edition` directive has no version number.", body: "Example: `edition 0.1` at the top of the file." },
  W010: { title: "The string form of `fail` is deprecated in edition 0.2.", body: "Fix: add `fails Name` to the function header and write `fail Name`, or pin `edition 0.1`." },
  W001: { title: "A local variable is never used.", body: "Reported by `noctis lint`.\nFix: remove the variable, or use it. Names that start with `_` are ignored." },
};

function cmdExplain(args: string[]): number {
  const code = (args[0] ?? "").toUpperCase();
  if (!code) {
    process.stdout.write(`usage: ${CLI_NAME} explain <code>\ncodes: ${Object.keys(EXPLAIN).join(", ")}\n`);
    return 0;
  }
  const e = EXPLAIN[code];
  if (!e) {
    process.stderr.write(`${CLI_NAME}: no explanation for ${code}\nknown codes: ${Object.keys(EXPLAIN).join(", ")}\n`);
    return 1;
  }
  process.stdout.write(`${code}: ${e.title}\n\n${e.body}\n`);
  return 0;
}

// ---------- repl ----------

function evalReplLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  const isTop = /^(fn|struct|class|test|import|needs|fails)\b/.test(trimmed);
  const wrap = (body: string): string => `main {\n${body}\n}`;
  const isStmt = /^(let|const|var|if|while|for|return|print|println|assert|fail)\b/.test(trimmed)
    || /^[A-Za-z_][A-Za-z0-9_]*\s*(?:[+\-*/%]?=)(?!=)/.test(trimmed);
  const firstSource = isTop ? trimmed : wrap(isStmt ? trimmed : `print(${trimmed})`);
  let res = compile(firstSource, { target: "c", file: "<repl>" });
  if (!res.ok && !isStmt && !isTop) {
    const alt = compile(wrap(trimmed), { target: "c", file: "<repl>" });
    if (alt.ok) res = alt;
  }
  if (!res.ok || !res.c) {
    for (const d of res.diagnostics.filter((x) => x.severity === "error")) process.stderr.write(formatDiag(d) + "\n");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "noctis-repl-"));
  try {
    const bin = join(dir, "app");
    const built = buildNative(res.c, bin, []);
    if (!built.ok) { process.stderr.write(built.error + "\n"); return; }
    const r = spawnSync(bin, [], { encoding: "utf8" });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.status !== 0 && r.stderr) process.stderr.write(r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function cmdRepl(): number {
  if (!process.stdin.isTTY) {
    const input = readFileSync(0, "utf8");
    for (const line of input.split("\n")) evalReplLine(line);
    return 0;
  }
  process.stdout.write(`${LANGUAGE} ${VERSION} REPL. Each line runs on its own. Ctrl+D exits.\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "noctis> " });
  rl.prompt();
  rl.on("line", (line) => { evalReplLine(line); rl.prompt(); });
  rl.on("close", () => { process.stdout.write("\n"); process.exit(0); });
  return 0;
}

// ---------- migrate ----------

function printMigrateFeatures(r: MigrateReport): void {
  if (r.features.length === 0) process.stdout.write("  (none found)\n");
  else for (const f of r.features) process.stdout.write(`  ${f.name}: ${f.count} (needs ${f.needs})\n`);
  if (r.builtins.length) process.stdout.write(`Builtin and stdlib calls: ${r.builtins.join(", ")}\n`);
  const sf = r.features.find((f) => f.name.startsWith("string failures"));
  const n = sf?.count ?? 0;
  if (n > 0) {
    process.stdout.write(`Compatibility: ${n} string \`fail\` statement(s). Edition 0.2 warns W010 and names the replacement (a named failure); edition 0.1 accepts them without a warning.\n`);
  } else {
    process.stdout.write("Compatibility: every feature used is available in editions 0.1 and 0.2 (Noctis 0.1.0). No unsupported future feature found.\n");
  }
}

function cmdMigrate(args: string[]): number {
  let to: string | null = null;
  let file = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--to") { to = args[++i] ?? ""; continue; }
    if (a === "--help" || a === "-h") {
      process.stdout.write(`usage: ${CLI_NAME} migrate <file> [--to 0.1|0.2]\n\nWithout --to, report the language features and stdlib calls the file uses and which edition needs them.\nWith --to, rewrite the file toward that edition, keep a backup at <file>.bak, and run check and test on the result.\n`);
      return 0;
    }
    if (a.startsWith("-")) { process.stderr.write(`${CLI_NAME}: unknown flag ${a}\n`); return 2; }
    if (file) { process.stderr.write(`${CLI_NAME}: migrate takes one file\n`); return 2; }
    file = a;
  }
  if (!file) {
    process.stdout.write(`${LANGUAGE} ${VERSION} supports editions ${MIGRATE_EDITIONS.join(" and ")}.\n`);
    process.stdout.write(`Usage: ${CLI_NAME} migrate <file> [--to 0.1|0.2]\n`);
    process.stdout.write("Without --to, it reports the features the file uses and the edition they need.\n");
    process.stdout.write("With --to, it rewrites the file and then runs check and test.\n");
    return 0;
  }
  if (to !== null && !MIGRATE_EDITIONS.includes(to)) {
    process.stderr.write(`${CLI_NAME}: --to must be ${MIGRATE_EDITIONS.join(" or ")}\n`);
    return 2;
  }
  if (!existsSync(file)) { process.stderr.write(`${CLI_NAME}: file not found: ${file}\n`); return 1; }
  const text = readFileSync(file, "utf8");

  if (to === null) {
    const r = migrateSource(text, { to: "0.2", file });
    process.stdout.write(`File: ${file}\n`);
    process.stdout.write(`Edition: ${r.fromEdition ? `edition ${r.fromEdition} (from the directive)` : `no directive; default edition ${r.fromEffective}`}\n`);
    if (r.diagnostics.some((d) => d.severity === "error")) {
      printDiags(r.diagnostics.filter((d) => d.severity === "error"));
      process.stdout.write("The file has errors; the feature report may be incomplete.\n");
      return 1;
    }
    process.stdout.write("Features used:\n");
    printMigrateFeatures(r);
    process.stdout.write(`Rewrite: run \`${CLI_NAME} migrate ${file} --to 0.1\` or \`--to 0.2\`.\n`);
    return 0;
  }

  const r = migrateSource(text, { to, file });
  if (!r.ok) {
    printDiags(r.diagnostics);
    process.stderr.write(`${CLI_NAME}: migrate did not rewrite ${file}: ${r.note}\n`);
    return 1;
  }
  process.stdout.write(`Rewriting ${file} toward edition ${to} (from ${r.fromEffective}${r.fromEdition ? "" : " default"}).\n`);
  process.stdout.write("Features used:\n");
  printMigrateFeatures(r);
  process.stdout.write(`\nChanges (${r.changes.length}):\n`);
  if (r.changes.length === 0) process.stdout.write("  none\n");
  for (const c of r.changes) {
    process.stdout.write(`  line ${c.line}: ${c.kind}: \`${c.old}\` -> \`${c.next}\`${c.unsure ? " [unsure]" : ""}\n`);
  }
  if (r.unsure.length > 0) {
    process.stdout.write(`\nUnsure spots (${r.unsure.length}): the migration is not sure about these. Each is marked in the code with a \`// migrate (unsure): ...\` comment.\n`);
    for (const u of r.unsure) process.stdout.write(`  line ${u.line}: ${u.reason}\n`);
  } else {
    process.stdout.write("\nUnsure spots: none.\n");
  }
  if (r.cannotLower.length > 0) {
    process.stdout.write(`\nCannot be lowered (${r.cannotLower.length}); left as is, change by hand:\n`);
    for (const c of r.cannotLower) process.stdout.write(`  line ${c.line}: ${c.feature}. ${c.help}\n`);
  } else {
    process.stdout.write("Cannot be lowered: none.\n");
  }

  const backup = `${file}.bak`;
  const changed = r.output !== text;
  process.stdout.write("\nWARNING: migrated code may not be trusted as it is. A rewrite changes the code itself, so the result can behave differently.\n");
  process.stdout.write(`Review the diff (git diff) or the backup (${backup}), and run your own tests and checks. Even when check and tests pass below, a pass is not proof that the program still does what it did.\n\n`);
  if (changed) {
    writeFileSync(backup, text);
    writeFileSync(file, r.output);
    process.stdout.write(`Wrote ${file}. Backup: ${backup}.\n`);
  } else {
    process.stdout.write(`No text change was needed for edition ${to}; the file is unchanged.\n`);
  }

  const cliPath = process.argv[1]!;
  const check = spawnSync(process.execPath, [cliPath, "check", file], { encoding: "utf8" });
  process.stdout.write(`check: ${check.status === 0 ? "ok" : "failed"}\n`);
  if (check.status !== 0) process.stdout.write((check.stdout || "") + (check.stderr || ""));
  const testR = spawnSync(process.execPath, [cliPath, "test", file, "--force"], { encoding: "utf8" });
  const noTests = /no tests in /.test(testR.stdout || "");
  const tm = /(\d+) passed, (\d+) failed, (\d+) skipped/.exec(testR.stdout || "");
  const testLabel = testR.status !== 0 ? "failed" : noTests ? "ok (no tests in this file)" : tm ? `ok (${tm[1]} passed, ${tm[2]} failed, ${tm[3]} skipped)` : "ok";
  process.stdout.write(`test: ${testLabel}\n`);
  if (testR.status !== 0) process.stdout.write((testR.stdout || "") + (testR.stderr || ""));
  if (changed) process.stdout.write("migrate: kept the rewritten file and the backup. A passing check or test run is not proof that the program still does what it did.\n");
  return check.status === 0 && testR.status === 0 ? 0 : 1;
}

// ---------- help ----------

function helpText(): string {
  return `${LANGUAGE} ${VERSION} (edition ${EDITION})

usage: ${CLI_NAME} <command> [options]

  new <name> [--template cli|game|web]   create a project
  check [files] [--json] [--lint]        check code; reuses .noctis/cache.json
  test [files] [--json] [--force]        run tests; skips tests that cannot have changed
  build <file> [-o out] [--emit c|llvm|ir] [--target c|wasm|llvm] [--opt 0-3] [--lto off|thin] [--lib] [--link file.c]
  run <file> [-- args...]                build and run
  fmt [files] [--check]                  trim trailing spaces and extra blank lines
  lint [files] [--json]                  check and report unused variables
  fix [files]                            add missing needs/fails from diagnostics
  doc [files]                            write .noctis/codebase.md
  explain <code>                         explain a diagnostic code
  guide                                  print the offline user guide
  migrate <file> [--to 0.1|0.2]          report features; rewrite toward an edition, then check and test
  ${CLI_NAME}                             start the REPL

Not in 0.1: debug, profile, tune, bind, lsp, packages from git, Android, iOS.
See docs/roadmap.md and \`${CLI_NAME} guide\`.
`;
}

// ---------- main ----------

const argv = process.argv.slice(2);
const cmd = argv[0] ?? "";
const rest = argv.slice(1);
let exitCode = 0;

switch (cmd) {
  case "":
    exitCode = cmdRepl();
    break;
  case "--help":
  case "-h":
  case "help":
    process.stdout.write(helpText());
    break;
  case "--version":
  case "-v":
  case "version":
    process.stdout.write(`${LANGUAGE} ${VERSION} (edition ${EDITION})\n`);
    break;
  case "new":
    exitCode = cmdNew(rest);
    break;
  case "check":
    exitCode = cmdCheck(rest, false);
    break;
  case "lint":
    exitCode = cmdLint(rest);
    break;
  case "test":
    exitCode = cmdTest(rest);
    break;
  case "build":
    exitCode = buildOrRun(rest, false);
    break;
  case "run":
    exitCode = buildOrRun(rest, true);
    break;
  case "fmt":
    exitCode = cmdFmt(rest);
    break;
  case "fix":
    exitCode = cmdFix(rest);
    break;
  case "doc":
    exitCode = cmdDoc(rest);
    break;
  case "explain":
    exitCode = cmdExplain(rest);
    break;
  case "guide":
    process.stdout.write(GUIDE);
    break;
  case "migrate":
    exitCode = cmdMigrate(rest);
    break;
  case "debug":
  case "profile":
  case "tune":
  case "bind":
  case "lsp":
    process.stderr.write(`${CLI_NAME}: \`${cmd}\` is not implemented in 0.1. See docs/roadmap.md.\n`);
    exitCode = 2;
    break;
  default:
    process.stderr.write(`${CLI_NAME}: unknown command \`${cmd}\`. Run \`${CLI_NAME} --help\`.\n`);
    exitCode = 2;
}

if (exitCode !== 0) process.exitCode = exitCode;
