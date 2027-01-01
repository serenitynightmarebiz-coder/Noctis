import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../dist/index.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const CLI = join(ROOT, "compiler", "dist", "noctis.mjs");

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: opts.cwd ?? ROOT,
  });
}

function hasLlvm() {
  for (const tool of ["clang", "llc"]) {
    const r = spawnSync(tool, ["--version"], { stdio: "ignore" });
    if (r.status === 0) return true;
  }
  return false;
}

const SCALAR = `fn fib(n: i64) -> i64 {
    if n < 2 { return n }
    return fib(n - 1) + fib(n - 2)
}

fn addmul(a: i64, b: i64) -> i64 {
    let t = a * 3 + b
    return t - 1
}

main {
    let i = 0
    while i < 3 {
        i += 1
    }
    for j in 0..4 {
        i += j
    }
    fib(5)
    addmul(i, 2)
}
`;

test("typed IR carries types, effects, memory mode, and declarations", () => {
  const src = `needs Console

class Point {
    x: i64
    fn new(x: i64) { self.x = x }
    fn value(self) -> i64 { return self.x }
}

enum Color { Red, Green }

fn mayFail() -> void needs Console fails Bad {
    fail Bad
}

fn add(a: i64, b: i64) -> i64 {
    return a + b
}

main {
    let p = Point(3)
    let total = add(p.value(), 4)
}
`;
  const r = compile(src, { file: "ir.noct", target: "ir" });
  assert.equal(r.ok, true, r.diagnostics.map((d) => d.message).join("; "));
  const ir = r.ir;
  assert.equal(ir.memoryMode, "gc");
  assert.equal(ir.classes.length, 1);
  assert.equal(ir.classes[0].name, "Point");
  assert.equal(ir.enums.length, 1);
  const add = ir.functions.find((f) => f.name === "add");
  assert.deepEqual(add.params.map((p) => p.ty), ["i64", "i64"]);
  assert.equal(add.returnType, "i64");
  const mayFail = ir.functions.find((f) => f.name === "mayFail");
  assert.deepEqual(mayFail.needs, ["Console"]);
  assert.deepEqual(mayFail.fails, ["Bad"]);
  const main = ir.functions.find((f) => f.name === "main");
  const let0 = main.body.stmts[0];
  assert.equal(let0.kind, "let");
  assert.equal(let0.ty, "Point");
  assert.equal(let0.init.kind, "call");
  assert.equal(let0.init.resolved, "ctor");
});

test("typed IR memory mode follows settings gc", () => {
  const r = compile(`settings gc {\n    allocator: frame\n}\nmain {\n    let x = [1, 2, 3]\n}\n`, { file: "mem.noct", target: "ir" });
  assert.equal(r.ok, true, r.diagnostics.map((d) => d.message).join("; "));
  assert.equal(r.ir.memoryMode, "frame");
});

test("LLVM text is emitted for the scalar core subset", () => {
  const r = compile(SCALAR, { file: "scalar.noct", target: "llvm" });
  assert.equal(r.ok, true, r.diagnostics.map((d) => d.message).join("; "));
  assert.match(r.llvm, /define i64 @"fib"\(i64 %a0\)/);
  assert.match(r.llvm, /icmp slt i64/);
  assert.match(r.llvm, /call i64 @"fib"/);
  assert.match(r.llvm, /add i64|sub i64/);
  assert.match(r.llvm, /define void @"__noctis_main"\(\)/);
});

test("LLVM lowering reports unsupported features clearly", () => {
  const r = compile(`main {\n    assert(1 == 1)\n}\n`, { file: "assert.noct", target: "llvm" });
  assert.equal(r.ok, false);
  assert.ok(r.diagnostics.some((d) => d.code === "E160"));
});

test("LLVM text covers print, text joins, len, and lists", () => {
  const src = `main {\n    let xs: [i64] = []\n    xs.push(1)\n    let s = "hi " + str(xs[0])\n    print(s, len(s), len(xs))\n    for x in xs {\n        print(x)\n    }\n}\n`;
  const r = compile(src, { file: "text.noct", target: "llvm" });
  assert.equal(r.ok, true, r.diagnostics.map((d) => d.message).join("; "));
  assert.match(r.llvm, /declare i32 @printf\(ptr, \.\.\.\)/);
  assert.match(r.llvm, /define internal ptr @n_str_concat\(ptr %a, ptr %b\) #0/);
  assert.match(r.llvm, /attributes #0 = \{ alwaysinline \}/);
  assert.match(r.llvm, /getelementptr inbounds \{ i64, i64, i64, ptr \}/);
  assert.match(r.llvm, /declare void @n_list_oob_fail\(\) #1/);
  assert.match(r.llvm, /icmp ult i64/);
  assert.doesNotMatch(r.llvm, /@n_str_lit|@n_str_len|@n_list_len|@n_list_get_i|@n_list_push_i/);
  assert.doesNotMatch(r.llvm, /call ptr @n_str_lit/);
  assert.match(r.llvm, /define void @"__noctis_main"\(\)/);
});

test("LLVM removes bounds checks it can prove and keeps the rest", () => {
  const safe = `main {\n    let xs: [i64] = [1, 2, 3]\n    for i in 0..len(xs) {\n        xs[i] = xs[i] * 2\n    }\n    for x in xs {\n        print(x)\n    }\n}\n`;
  const rs = compile(safe, { file: "safe.noct", target: "llvm" });
  assert.equal(rs.ok, true, rs.diagnostics.map((d) => d.message).join("; "));
  const safeMain = rs.llvm.slice(rs.llvm.indexOf('define void @"__noctis_main"'));
  assert.doesNotMatch(safeMain, /call void @n_list_oob_fail/, "proved loop needs no bounds check");

  const unsafe = `main {\n    let xs: [i64] = [1, 2, 3]\n    print(xs[1])\n}\n`;
  const ru = compile(unsafe, { file: "unsafe.noct", target: "llvm" });
  assert.equal(ru.ok, true, ru.diagnostics.map((d) => d.message).join("; "));
  const unsafeMain = ru.llvm.slice(ru.llvm.indexOf('define void @"__noctis_main"'));
  assert.match(unsafeMain, /call void @n_list_oob_fail/, "unknown index keeps its bounds check");

  const mutates = `main {\n    let xs: [i64] = [1, 2, 3]\n    for i in 0..len(xs) {\n        xs.push(0)\n        print(xs[i])\n    }\n}\n`;
  const rm = compile(mutates, { file: "mut.noct", target: "llvm" });
  assert.equal(rm.ok, true, rm.diagnostics.map((d) => d.message).join("; "));
  const mutMain = rm.llvm.slice(rm.llvm.indexOf('define void @"__noctis_main"'));
  assert.match(mutMain, /call void @n_list_oob_fail/, "a loop body that can grow the list keeps the check");
});

test("LLVM uses unsigned div/rem only for non-negative loop counters", () => {
  const pos = `main {\n    let xs: [i64] = []\n    for i in 0..5 {\n        xs.push(i % 2)\n    }\n    print(xs[4])\n}\n`;
  const rp = compile(pos, { file: "pos.noct", target: "llvm" });
  assert.equal(rp.ok, true, rp.diagnostics.map((d) => d.message).join("; "));
  assert.match(rp.llvm, /urem i64/);

  const neg = `main {\n    let a = 0 - 7\n    print(a % 3, a / 2)\n}\n`;
  const rn = compile(neg, { file: "neg.noct", target: "llvm" });
  assert.equal(rn.ok, true, rn.diagnostics.map((d) => d.message).join("; "));
  assert.match(rn.llvm, /srem i64/);
  assert.match(rn.llvm, /sdiv i64/);
  assert.doesNotMatch(rn.llvm, /urem i64|udiv i64/);
});

test("build reports the backend and falls back to C when LLVM tools are missing", () => {
  const dir = mkdtempSync(join(tmpdir(), "noctis-ir-"));
  writeFileSync(join(dir, "scalar.noct"), SCALAR);
  const b = cli(["build", "scalar.noct", "-o", "scalar_bin"], { cwd: dir });
  assert.equal(b.status, 0, b.stderr);
  if (hasLlvm()) assert.match(b.stdout, /LLVM backend/);
  else assert.match(b.stdout, /C backend/);
  const target = cli(["build", "scalar.noct", "--target", "llvm", "-o", "scalar_llvm"], { cwd: dir });
  if (hasLlvm()) assert.equal(target.status, 0, target.stderr);
  else {
    assert.equal(target.status, 1);
    assert.match(target.stderr, /LLVM tools \(clang or llc\) are not installed/);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("build --emit ir and --emit llvm print text", () => {
  const dir = mkdtempSync(join(tmpdir(), "noctis-ir-"));
  writeFileSync(join(dir, "scalar.noct"), SCALAR);
  const ir = cli(["build", "scalar.noct", "--emit", "ir"], { cwd: dir });
  assert.equal(ir.status, 0, ir.stderr);
  assert.match(ir.stdout, /module edition 0.2 memory gc/);
  assert.match(ir.stdout, /fn fib\(n: i64\) -> i64/);
  const ll = cli(["build", "scalar.noct", "--emit", "llvm"], { cwd: dir });
  assert.equal(ll.status, 0, ll.stderr);
  assert.match(ll.stdout, /define i64 @"fib"/);
  rmSync(dir, { recursive: true, force: true });
});
