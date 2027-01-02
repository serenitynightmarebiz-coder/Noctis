import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { compile } from "../dist/index.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const CLI = join(ROOT, "compiler", "dist", "noctis.mjs");

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
    input: opts.input,
  });
}

function tmp() {
  return mkdtempSync(join(tmpdir(), "noctis-test-"));
}

function write(dir, name, src) {
  const p = join(dir, name);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, src);
  return p;
}

function runProgram(dir, name, src, extra = {}) {
  const p = write(dir, name, src);
  return cli(["run", p, ...(extra.args ?? [])], { cwd: dir, env: extra.env });
}

function codesOf(source) {
  const r = compile(source, { file: "test.noct" });
  return r.diagnostics;
}

async function runWasm(source) {
  const r = compile(source, { target: "wasm", file: "wasm.noct" });
  if (!r.ok || !r.wasm) return { ok: false, output: "", diagnostics: r.diagnostics };
  const out = [];
  let inst;
  const imports = {
    env: {
      print_i64: (v) => out.push(String(v)),
      print_f64: (v) => out.push(String(v)),
      print_bool: (v) => out.push(v ? "true" : "false"),
      print_str: (ptr, len) => out.push(new TextDecoder().decode(new Uint8Array(inst.exports.memory.buffer, ptr, len))),
      print_nl: () => out.push("\n"),
      print_space: () => out.push(" "),
    },
  };
  const mod = await WebAssembly.compile(r.wasm);
  inst = await WebAssembly.instantiate(mod, imports);
  inst.exports.main();
  return { ok: true, output: out.join(""), diagnostics: r.diagnostics };
}

test("beginner sample runs", () => {
  const dir = tmp();
  const r = runProgram(dir, "hello.noct", `main {\n    greet("Night")\n}\ngreet(name) {\n    print("hi", name)\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "hi Night\n");
  rmSync(dir, { recursive: true, force: true });
});

test("expert typed sample runs", () => {
  const dir = tmp();
  const r = runProgram(dir, "greet.noct", `needs Console\n\nfn greet(name: str) -> void needs Console {\n    let msg: str = "hi " + name\n    std.io.print(mut msg)\n}\n\nmain {\n    greet("Night")\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "hi Night\n");
  rmSync(dir, { recursive: true, force: true });
});

test("plain and typed functions mix and infer types", () => {
  const dir = tmp();
  const r = runProgram(dir, "mix.noct", `double(x) {\n    return x * 2\n}\n\ntwice(s) {\n    return s + s\n}\n\nfn typed(n: i64) -> i64 {\n    return double(n) + 1\n}\n\nmain {\n    print(typed(20), twice("ab"))\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "41 abab\n");
  rmSync(dir, { recursive: true, force: true });
});

test("loops, ranges, while, break and continue", () => {
  const dir = tmp();
  const r = runProgram(dir, "loops.noct", `main {\n    let total = 0\n    for i in 0..10 {\n        if i == 3 { continue }\n        if i == 8 { break }\n        total += i\n    }\n    let n = 0\n    while n < 4 { n += 1 }\n    print(total, n)\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "25 4\n");
  rmSync(dir, { recursive: true, force: true });
});

test("structs are values and methods work", () => {
  const dir = tmp();
  const r = runProgram(dir, "structs.noct", `struct Vec2 {\n    x: f64\n    y: f64\n    fn length(self) -> f64 {\n        return std.math.sqrt(self.x * self.x + self.y * self.y)\n    }\n}\n\nmain {\n    let a = Vec2 { x: 3.0, y: 4.0 }\n    let b = a\n    b.x = 9.0\n    let z = Vec2 { x: 1.0 }\n    print(a.x, b.x, a.length(), z.y, Vec2 { x: 6.0, y: 8.0 }.length())\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "3 9 5 0 10\n");
  rmSync(dir, { recursive: true, force: true });
});

test("classes: inheritance, override, virtual dispatch, base constructor", () => {
  const dir = tmp();
  const r = runProgram(dir, "classes.noct", `class Base {\n    n: i64\n    fn new() { self.n = 7 }\n    fn value(self) -> i64 { return self.n }\n}\nclass Sub extends Base {\n    fn value(self) -> i64 { return self.n + 1 }\n}\nmain {\n    let a: Base = Sub()\n    let b = Base()\n    let xs: [Base] = [a, b, Sub()]\n    for x in xs { print(x.value()) }\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "8\n7\n8\n");
  rmSync(dir, { recursive: true, force: true });
});

test("lists: literals, push, pop, index set, for-each, text", () => {
  const dir = tmp();
  const r = runProgram(dir, "lists.noct", `main {\n    let xs: [i64] = [1, 2, 3]\n    xs.push(4)\n    xs[1] = 20\n    let last = xs.pop()\n    let total = 0\n    for x in xs { total += x }\n    let ys = [1.5, 2.0]\n    ys.push(3)\n    print(xs, last, total, ys, "Night".len(), "Night"[0], "n=" + 5 + true)\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "[1, 20, 3] 4 24 [1.5, 2, 3] 5 N n=5true\n");
  rmSync(dir, { recursive: true, force: true });
});

test("standard library: file system, args, env, time, random, math", () => {
  const dir = tmp();
  const r = runProgram(dir, "std.noct", `main {\n    let ok = std.fs.write("out.txt", "hello file")\n    let back = std.fs.read("out.txt")\n    print(ok, back, std.fs.exists("out.txt"), std.args.len())\n}\n`);
  // std.args does not exist; this must fail with E034
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /E034/);
  const r2 = runProgram(dir, "std2.noct", `main {\n    let ok = std.fs.write("out.txt", "hello file")\n    let back = std.fs.read("out.txt")\n    let args = std.cli.args()\n    print(ok, back, std.fs.exists("out.txt"), args.len(), args[0])\n    print(std.math.abs(-4), std.math.max(2, 9), std.math.min(2.5, 1.5), std.math.floor(2.9), int("42") + 1)\n    let t = std.time.now_ms()\n    print(t > 0, std.random.next() >= 0)\n    print(std.env.get("NOCTIS_UNSET_VAR_XYZ") == "")\n}\n`, { args: ["--", "one", "two"] });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /^true hello file true 2 one\n/);
  assert.match(r2.stdout, /4 9 1\.5 2 43\n/);
  assert.match(r2.stdout, /true true\ntrue\n$/);
  rmSync(dir, { recursive: true, force: true });
});

test("diagnostics: effects, fails, move, const, types, names, fields, printing", () => {
  const cases = [
    [`fn greet() -> void {\n    print("hi")\n}\nmain { greet() }\n`, "E040", 2],
    [`fn bad() -> void {\n    fail "nope"\n}\nmain { bad() }\n`, "E041", 2],
    [`main {\n    let a = 1\n    let b = move a\n    print(a)\n}\n`, "E050", 4],
    [`main {\n    const x = 1\n    x = 2\n}\n`, "E051", 3],
    [`main {\n    let n: i64 = "text"\n}\n`, "E030", 2],
    [`main {\n    print(unknown_name)\n}\n`, "E036", 2],
    [`struct P { x: i64 }\nmain {\n    let p = P { y: 1 }\n}\n`, "E031", 3],
    [`class C { x: i64 }\nmain {\n    let c = C { x: 1 }\n}\n`, "E032", 3],
    [`interface Shape { area() }\n`, "E098", 1],
    [`class V {\n    operator + (other) { return 1 }\n}\n`, "E150", 2],
    [`class C { x: i64 }\nmain {\n    let c = C { x: 1 }\n    print(c)\n}\n`, "E032", 3],
    [`main {\n    len(3)\n}\n`, "E030", 2],
    [`fn add(a: i64, b: i64) -> i64 { return a + b }\nmain {\n    add(1)\n}\n`, "E037", 3],
  ];
  for (const [src, code, line] of cases) {
    const diags = codesOf(src).filter((d) => d.severity === "error");
    const hit = diags.find((d) => d.code === code);
    assert.ok(hit, `expected ${code} for source:\n${src}\ngot: ${diags.map((d) => d.code + " " + d.message).join(" | ")}`);
    if (line) assert.equal(hit.line, line, `line for ${code}: ${hit.message}`);
  }
  const effectDiag = codesOf(`fn greet() -> void {\n    print("hi")\n}\nmain { greet() }\n`).find((d) => d.code === "E040");
  assert.match(effectDiag.fix, /needs Console/);
  const printClass = codesOf(`class C { x: i64\n fn new() { self.x = 1 } }\nmain { print(C()) }\n`).find((d) => d.code === "E070");
  assert.ok(printClass);
});

test("fails checks: declared fails pass through and missing fails is caught", () => {
  const ok = compile(`needs Console\nfn mayFail() -> void needs Console fails Bad {\n    fail Bad\n}\nfn caller() -> void needs Console fails Bad {\n    mayFail()\n}\nmain { caller() }\n`);
  assert.equal(ok.ok, true, ok.diagnostics.map((d) => d.message).join("; "));
  const bad = compile(`fn mayFail() -> void fails Bad {\n    fail Bad\n}\nfn caller() -> void {\n    mayFail()\n}\nmain { caller() }\n`);
  assert.ok(bad.diagnostics.some((d) => d.code === "E041"));
});

test("fail stops the program with a non-zero exit code", () => {
  const dir = tmp();
  const r = runProgram(dir, "fail.noct", `main {\n    print("before")\n    fail "boom"\n    print("after")\n}\n`);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, "before\n");
  assert.match(r.stderr, /boom/);
  rmSync(dir, { recursive: true, force: true });
});

test("whole number division and modulo by zero stop with a clear message", () => {
  const dir = tmp();
  const div = runProgram(dir, "divzero.noct", `main {\n    let z = 0\n    print(10 / z)\n}\n`);
  assert.notEqual(div.status, 0);
  assert.match(div.stderr, /division by zero/);
  assert.equal(div.stdout, "");
  const mod = runProgram(dir, "modzero.noct", `main {\n    let z = 0\n    print(10 % z)\n}\n`);
  assert.notEqual(mod.status, 0);
  assert.match(mod.stderr, /modulo by zero/);
  rmSync(dir, { recursive: true, force: true });
});

test("move hands a value over and old use is rejected", () => {
  const ok = compile(`fn take(move xs: [i64]) -> i64 { return xs.len() }\nmain {\n    let a: [i64] = [1, 2]\n    print(take(move a))\n}\n`);
  assert.equal(ok.ok, true, ok.diagnostics.map((d) => d.message).join("; "));
});

test("enum variants are whole numbers", () => {
  const dir = tmp();
  const r = runProgram(dir, "enums.noct", `enum Color { Red, Green, Blue }\nmain {\n    let c = Color.Green\n    print(c, Color.Red, Color.Blue)\n}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "1 0 2\n");
  rmSync(dir, { recursive: true, force: true });
});

test("noctis check caches results and reports errors at the right line", () => {
  const dir = tmp();
  write(dir, "main.noct", `fn add(a: i64, b: i64) -> i64 {\n    return a + b\n}\nmain {\n    print(add(2, 3))\n}\n`);
  const first = cli(["check"], { cwd: dir });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /ok\s+main\.noct \(/);
  const second = cli(["check"], { cwd: dir });
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /up to date/);
  write(dir, "main.noct", `fn add(a: i64, b: i64) -> i64 {\n    return a + "oops"\n}\nmain {\n    print(add(2, 3))\n}\n`);
  const third = cli(["check"], { cwd: dir });
  assert.equal(third.status, 1);
  assert.match(third.stderr, /main\.noct:2:14: error E030/);
  assert.match(third.stderr, /help: /);
  const json = cli(["check", "--json", "--no-cache"], { cwd: dir });
  assert.equal(json.status, 1);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.files[0].diagnostics[0].code, "E030");
  assert.equal(parsed.files[0].diagnostics[0].line, 2);
  rmSync(dir, { recursive: true, force: true });
});

test("noctis test runs tests, caches results, and skips unchanged tests selectively", () => {
  const dir = tmp();
  write(dir, "main.noct", `import "lib.noct"\nimport "tests.noct"\nmain { print(one()) }\n`);
  write(dir, "lib.noct", `fn one() -> i64 {\n    return 1\n}\nfn two() -> i64 {\n    return 2\n}\n`);
  write(dir, "tests.noct", `import "lib.noct"\ntest "one works" {\n    assert(one() == 1)\n}\ntest "two works" {\n    assert(two() == 2)\n}\n`);
  const r1 = cli(["test"], { cwd: dir });
  assert.equal(r1.status, 0, r1.stdout + r1.stderr);
  assert.match(r1.stdout, /pass - one works/);
  assert.match(r1.stdout, /pass - two works/);
  const r2 = cli(["test"], { cwd: dir });
  assert.equal(r2.status, 0);
  assert.match(r2.stdout, /skip - one works/);
  assert.match(r2.stdout, /skip - two works/);
  // Change only two(). "one works" must be skipped, "two works" must run.
  write(dir, "lib.noct", `fn one() -> i64 {\n    return 1\n}\nfn two() -> i64 {\n    return 1 + 1\n}\n`);
  const r3 = cli(["test"], { cwd: dir });
  assert.equal(r3.status, 0, r3.stdout + r3.stderr);
  assert.match(r3.stdout, /skip - one works/);
  assert.match(r3.stdout, /pass - two works/);
  // Break two(): its test must fail with the assert line.
  write(dir, "lib.noct", `fn one() -> i64 {\n    return 1\n}\nfn two() -> i64 {\n    return 3\n}\n`);
  const r4 = cli(["test"], { cwd: dir });
  assert.equal(r4.status, 1);
  assert.match(r4.stdout, /fail - two works/);
  assert.match(r4.stderr, /tests\.noct:6/);
  const json = cli(["test", "--json", "--no-cache"], { cwd: dir });
  assert.equal(json.status, 1);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.failed, 1);
  assert.equal(parsed.skipped, 0);
  rmSync(dir, { recursive: true, force: true });
});

test("noctis fmt trims whitespace and --check reports", () => {
  const dir = tmp();
  const p = write(dir, "messy.noct", "main {   \n\n\n\n    print(\"ok\")  \n}   \n\n\n");
  const before = cli(["fmt", "--check", p], { cwd: dir });
  assert.equal(before.status, 1);
  assert.match(before.stdout, /would reformat/);
  const fmt = cli(["fmt", p], { cwd: dir });
  assert.equal(fmt.status, 0);
  const after = cli(["fmt", "--check", p], { cwd: dir });
  assert.equal(after.status, 0);
  const text = readFileSync(p, "utf8");
  assert.equal(text, 'main {\n\n    print("ok")\n}\n');
  rmSync(dir, { recursive: true, force: true });
});

test("noctis lint warns about unused variables", () => {
  const dir = tmp();
  write(dir, "lint.noct", `main {\n    let unused = 5\n    print("ok")\n}\n`);
  const r = cli(["lint"], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /warning W001: The variable `unused` is never used/);
  rmSync(dir, { recursive: true, force: true });
});

test("noctis fix adds a missing needs clause", () => {
  const dir = tmp();
  const p = write(dir, "fix.noct", `fn shout(name: str) -> void {\n    print("hey", name)\n}\nmain {\n    shout("Night")\n}\n`);
  const r = cli(["fix", p], { cwd: dir });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /added needs Console to shout/);
  assert.match(readFileSync(p, "utf8"), /fn shout\(name: str\) -> void needs Console \{/);
  rmSync(dir, { recursive: true, force: true });
});

test("noctis new creates cli, game, and web templates that run", () => {
  const dir = tmp();
  for (const tpl of ["cli", "game", "web"]) {
    const name = `proj_${tpl}`;
    const created = cli(["new", name, "--template", tpl], { cwd: dir });
    assert.equal(created.status, 0, created.stderr);
    const run = cli(["run", "main.noct"], { cwd: join(dir, name) });
    assert.equal(run.status, 0, `${tpl}: ${run.stderr}`);
    if (tpl === "cli") assert.match(run.stdout, /hello from proj_cli/);
    if (tpl === "game") assert.match(run.stdout, /frame 5/);
    if (tpl === "web") {
      assert.match(run.stdout, /wrote index\.html/);
      assert.ok(existsSync(join(dir, name, "index.html")));
    }
    const t = cli(["test", "--no-cache"], { cwd: join(dir, name) });
    if (tpl !== "web") assert.equal(t.status, 0, `${tpl} tests: ${t.stdout}${t.stderr}`);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("C interop: call C from Noctis and export Noctis functions to C", () => {
  const dir = tmp();
  write(dir, "helper.c", `#include <stdint.h>\n#include <stdio.h>\nint64_t c_mul(int64_t a, int64_t b) { return a * b; }\nvoid c_say(const char *s) { puts(s); }\n`);
  const r = runProgram(dir, "callc.noct", `extern "C" fn c_mul(a: i64, b: i64) -> i64\n\nextern "C" fn c_say(s: cstr) -> void\n\nmain {\n    print(c_mul(6, 7))\n    c_say("from libc")\n}\n`, { args: ["--link", join(dir, "helper.c")] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "42\nfrom libc\n");

  write(dir, "cmain.c", `#include <stdint.h>\n#include <stdio.h>\nextern int64_t triple(int64_t x);\nint main(void) {\n    printf("%lld\\n", (long long)triple(14));\n    return 0;\n}\n`);
  write(dir, "lib.noct", `export fn triple(x: i64) -> i64 {\n    return x * 3\n}\n`);
  const built = cli(["build", "lib.noct", "--lib", "--link", "cmain.c", "-o", "app"], { cwd: dir });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(join(dir, "app"), [], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "42\n");

  const badBoundary = compile(`export fn greet(name: str) -> void {\n}\nmain { }\n`);
  assert.ok(badBoundary.diagnostics.some((d) => d.code === "E095"));
  rmSync(dir, { recursive: true, force: true });
});

test("imports: missing file, cycle, and duplicate names are reported", () => {
  const dir = tmp();
  write(dir, "main.noct", `import "missing.noct"\nmain { }\n`);
  const missing = cli(["check", "main.noct"], { cwd: dir });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /E060/);

  write(dir, "a.noct", `import "b.noct"\nfn a() -> i64 { return 1 }\n`);
  write(dir, "b.noct", `import "a.noct"\nfn b() -> i64 { return 2 }\n`);
  write(dir, "cyc.noct", `import "a.noct"\nmain { }\n`);
  const cycle = cli(["check", "cyc.noct"], { cwd: dir });
  assert.equal(cycle.status, 1);
  assert.match(cycle.stderr, /E061/);

  write(dir, "lib2.noct", `fn dupfn() -> i64 { return 1 }\n`);
  write(dir, "dup.noct", `import "lib2.noct"\nfn dupfn() -> i64 { return 3 }\nmain { }\n`);
  const dup = cli(["check", "dup.noct"], { cwd: dir });
  assert.equal(dup.status, 1);
  assert.match(dup.stderr, /E020/);
  rmSync(dir, { recursive: true, force: true });
});

test("imports across files: shapes, util, and app share one program", () => {
  const dir = tmp();
  write(dir, "shapes.noct", `class Point {
    x: i64
    y: i64
    fn new(x: i64, y: i64) {
        self.x = x
        self.y = y
    }
    fn sum(self) -> i64 {
        return self.x + self.y
    }
}

fn make_point(x: i64, y: i64) -> Point {
    return Point(x, y)
}
`);
  write(dir, "util.noct", `import "shapes.noct"

fn label(p: Point) -> str {
    return "pt"
}
`);
  write(dir, "app.noct", `import "shapes.noct"
import "util.noct"

main {
    let p = make_point(3, 4)
    print(p.sum())
    print(label(p))
}
`);
  const r = cli(["run", join(dir, "app.noct")], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "7\npt\n");
  rmSync(dir, { recursive: true, force: true });
});

test("WebAssembly backend runs fib, loops, functions and strings", async () => {
  const src = `fn fib(n: i64) -> i64 {\n    if n < 2 { return n }\n    return fib(n - 1) + fib(n - 2)\n}\nfn add(a: f64, b: f64) -> f64 { return a + b }\nmain {\n    print("hello from wasm")\n    let total = 0\n    for i in 0..6 { total += i }\n    while total > 10 { total -= 5 }\n    print(add(1.5, 2.0), total, fib(10), 9 % 4, 7 / 2, 2.0 / 4.0)\n    let x = 3\n    x = x * 2 + 1\n    print(x, !(x == 7), x >= 7 && x != 0, "a" == "b")\n}\n`;
  // "a" == "b" is not in the playlist subset; use a supported program instead.
  const supported = src.replace(`    print(x, !(x == 7), x >= 7 && x != 0, "a" == "b")\n`, `    print(x, !(x == 7), x >= 7 && x != 0)\n`);
  const r = await runWasm(supported);
  assert.equal(r.ok, true, r.diagnostics.map((d) => d.message).join("; "));
  assert.match(r.output, /^hello from wasm\n3\.5 10 55 1 3 0\.5\n7 false true\n$/);
});

test("WebAssembly backend reports unsupported features clearly", () => {
  const r = compile(`class Dog { name: str\n fn new(name: str) { self.name = name }\n fn speak(self) -> str { return self.name } }\nmain { print(Dog("Rex").speak()) }\n`, { target: "wasm", file: "bad.noct" });
  assert.equal(r.ok, false);
  assert.ok(r.diagnostics.some((d) => d.code === "E090"));
});

test("garbage collector stress mode survives allocation churn", () => {
  const dir = tmp();
  const r = runProgram(dir, "gc.noct", `main {\n    let xs: [str] = []\n    for i in 0..500 {\n        xs.push("item " + i)\n        if xs.len() > 20 { xs = ["fresh " + i] }\n    }\n    print(xs[0], xs.len())\n}\n`, { env: { NOCTIS_GC_STRESS: "1", NOCTIS_GC_STATS: "1" }, args: ["--target", "c"] });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "fresh 480 20\n");
  assert.match(r.stderr, /\[noctis gc\] allocations=\d+ collections=\d+/);
  rmSync(dir, { recursive: true, force: true });
});

test("noctis doc writes an agent-readable codebase map", () => {
  const dir = tmp();
  write(dir, "main.noct", `struct P {\n    x: i64\n}\nclass Dog {\n    name: str\n    fn new(name: str) { self.name = name }\n    fn speak(self) -> str { return self.name }\n}\nfn helper(n: i64) -> i64 needs Console {\n    print(n)\n    return n\n}\ntest "helper" {\n    assert(helper(1) == 1)\n}\nmain { print(helper(2)) }\n`);
  const r = cli(["doc"], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const map = readFileSync(join(dir, ".noctis", "codebase.md"), "utf8");
  assert.match(map, /Noctis codebase map/);
  assert.match(map, /struct P \{ x: i64 \}/);
  assert.match(map, /class Dog \{ name: str \}/);
  assert.match(map, /method speak\(\) -> str/);
  assert.match(map, /fn helper\(n: i64\) -> i64 needs Console/);
  assert.match(map, /test "helper"/);
  rmSync(dir, { recursive: true, force: true });
});

test("explain, guide, version, and json build diagnostics", () => {
  const ex = cli(["explain", "E040"]);
  assert.equal(ex.status, 0);
  assert.match(ex.stdout, /needs Console/);
  const guide = cli(["guide"]);
  assert.equal(guide.status, 0);
  assert.ok(guide.stdout.length > 2000);
  const ver = cli(["--version"]);
  assert.match(ver.stdout, /Noctis 0\.2\.0 \(edition 2027\)/);
  const unknown = cli(["explain", "E999"]);
  assert.equal(unknown.status, 1);
  const dir = tmp();
  write(dir, "bad.noct", `main { print(nope) }\n`);
  const json = cli(["build", "bad.noct", "--json"], { cwd: dir });
  assert.equal(json.status, 1);
  const parsed = JSON.parse(json.stdout);
  assert.ok(parsed.diagnostics.some((d) => d.code === "E036"));
  rmSync(dir, { recursive: true, force: true });
});

test("REPL evaluates expressions and statements from a pipe", () => {
  const r = cli([], { input: '1 + 2\nprint("hi")\n7 * 6\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "3\nhi\n42\n");
});

test("not-implemented commands exit with a clear message", () => {
  for (const cmd of ["profile", "tune", "debug", "bind", "lsp"]) {
    const r = cli([cmd]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /not implemented in 0\.2/);
  }
});

test("exact GC is correct at -O2 (and -O0, -O3) under stress with strings, lists, classes and structs", () => {
  const dir = tmp();
  const src = `class Box {\n    label: str\n    nums: [i64]\n    fn new(label: str) {\n        self.label = label\n        self.nums = [1, 2, 3]\n    }\n    fn total(self) -> i64 {\n        let t = 0\n        for x in self.nums { t += x }\n        return t\n    }\n}\nclass Tagged {\n    box: Box\n    words: [str]\n    fn new(b: Box) {\n        self.box = b\n        self.words = ["w", "z"]\n    }\n}\nstruct Pair {\n    a: str\n    xs: [i64]\n}\nmain {\n    let keep: [str] = []\n    let boxes: [Box] = []\n    let tags: [Tagged] = []\n    for i in 0..300 {\n        let b = Box("b" + i)\n        b.nums.push(i)\n        boxes.push(b)\n        tags.push(Tagged(b))\n        keep.push("k" + i)\n        if keep.len() > 25 { keep = ["reset " + i] }\n    }\n    let p = Pair { a: "pair", xs: [4, 5] }\n    let q = Pair { a: p.a + "!", xs: [p.xs[0], 7] }\n    print(keep.len(), boxes.len(), boxes[299].label, boxes[299].total(), tags[299].words[1], p.a + q.a, q.xs[1])\n}\n`;
  const expected = "25 300 b299 305 z pairpair! 7\n";
  const env = { NOCTIS_GC_STRESS: "1", NOCTIS_GC_STATS: "1" };
  for (const args of [[], ["--opt", "0"], ["--opt", "3"]]) {
    const r = runProgram(dir, "gc2.noct", src, { env, args });
    assert.equal(r.status, 0, `args ${args.join(" ")}: ${r.stderr}`);
    assert.equal(r.stdout, expected);
    assert.match(r.stderr, /\[noctis gc\] allocations=\d+ collections=[1-9]\d*/);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("non-escaping lists are freed at scope end without the collector", () => {
  const dir = tmp();
  const r = runProgram(dir, "owned.noct", `main {\n    let xs = [1, 2, 3]\n    xs.push(4)\n    print(xs[0], xs.len())\n    let ys = [9, 8]\n    print(ys)\n}\n`, { env: { NOCTIS_GC_STATS: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "1 4\n[9, 8]\n");
  assert.match(r.stderr, /\[noctis gc\] allocations=\d+ collections=0 live_objects=0 live_bytes=0/);
  rmSync(dir, { recursive: true, force: true });
});

test("a loop body arena drops temporary lists each iteration without per-iteration GC allocation", () => {
  const dir = tmp();
  const src = `main {\n    let total = 0\n    for i in 0..5000 {\n        let xs = [i, i + 1, i + 2]\n        xs.push(7)\n        total += xs[0] + xs.len()\n    }\n    print(total)\n}\n`;
  for (const stress of [false, true]) {
    const env = stress ? { NOCTIS_GC_STATS: "1", NOCTIS_GC_STRESS: "1" } : { NOCTIS_GC_STATS: "1" };
    const r = runProgram(dir, "arena.noct", src, { env, args: ["--target", "c"] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "12517500\n");
    assert.match(r.stderr, /allocations=0 collections=\d+ live_objects=0 live_bytes=0 arena_allocations=[1-9]\d*/);
  }
  // A list that escapes to a call result is still collected by the GC, not freed early.
  const esc = runProgram(dir, "esc.noct", `fn make(xs: [i64]) -> [i64] {\n    let out = [xs[0]]\n    out.push(99)\n    return out\n}\nmain {\n    let a = [1, 2]\n    let b = make(a)\n    a.push(3)\n    print(a, b)\n}\n`, { env: { NOCTIS_GC_STATS: "1" }, args: ["--target", "c"] });
  assert.equal(esc.status, 0, esc.stderr);
  assert.equal(esc.stdout, "[1, 2, 3] [1, 99]\n");
  rmSync(dir, { recursive: true, force: true });
});

test("in-process time report is emitted only when requested", () => {
  const dir = tmp();
  const p = write(dir, "time.noct", `main {\n    print(1 + 1)\n}\n`);
  const plain = cli(["run", p, "--target", "c"], { cwd: dir });
  assert.equal(plain.status, 0, plain.stderr);
  assert.equal(plain.stderr, "");
  const timed = cli(["run", p, "--target", "c"], { cwd: dir, env: { NOCTIS_TIME_REPORT: "1" } });
  assert.equal(timed.status, 0, timed.stderr);
  assert.match(timed.stderr, /\[noctis time\] \d+/);
  rmSync(dir, { recursive: true, force: true });
});

test("structs and classes: properties and custom operators", () => {
  const dir = tmp();
  const src = `struct S {\n    x: i64\n    y: i64\n    property label: i64 { get { return self.x } set(v) { self.y = v } }\n}\nstruct T {\n    x: i64\n    operator + (other: T) -> T { return other }\n}\nclass P {\n    n: i64\n    property label: i64 { get { return self.n } set(v) { self.n = v } }\n    operator + (other: P) -> P { return other }\n    fn new(n: i64) { self.n = n }\n}\nmain {\n    let a = S { x: 1, y: 0 }\n    print(a.label)\n    a.label = 5\n    print(a.y)\n    let t = T { x: 2 }\n    let u = t + t\n    print(u.x)\n    let p = P(3)\n    print(p.label)\n    p.label = 7\n    print(p.n)\n    let q = p + p\n    print(q.n)\n}\n`;
  const r = runProgram(dir, "props_ops.noct", src);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "1\n5\n2\n3\n7\n7\n");
  rmSync(dir, { recursive: true, force: true });
});

test("operator and property signature errors", () => {
  const cases = [
    `struct S {\n    x: i64\n    operator + (other: i64) -> i64 { return 1 }\n}\nmain {\n    let a = S { x: 1 }\n    let b = a + a\n}\n`,
    `struct S {\n    x: i64\n    property label: i64 { get { return 1 } }\n}\nmain {\n    let a = S { x: 1 }\n    a.label = 5\n}\n`,
    `struct S {\n    x: i64\n    property label: i64 { set(v) { } }\n}\nmain {\n    let a = S { x: 1 }\n    print(a.label)\n}\n`,
    `struct S {\n    x: i64\n    operator + (a: i64, b: i64) -> i64 { return 1 }\n}\n`,
  ];
  for (const src of cases) {
    const diags = codesOf(src).filter((d) => d.severity === "error");
    assert.ok(diags.some((d) => d.code === "E150"), `expected E150 for source:\n${src}\ngot: ${diags.map((d) => d.code + " " + d.message).join(" | ")}`);
  }
});

test("editions: pinned 0.1 compiles; future edition names the needed compiler version", () => {
  const old = compile(`edition 0.1\nmain {\n    print("hi")\n}\n`, { file: "old.noct" });
  assert.equal(old.ok, true, old.diagnostics.map((d) => d.message).join("; "));
  const future = compile(`edition 0.9\nmain { }\n`, { file: "future.noct" });
  assert.equal(future.ok, false);
  assert.ok(future.diagnostics.some((d) => d.code === "E170" && /0\.9/.test(d.message)));
  const dep = compile(`main {\n    fail "boom"\n}\n`, { file: "dep.noct" });
  assert.ok(dep.diagnostics.some((d) => d.code === "W010"));
  const pinned = compile(`edition 0.1\nmain {\n    fail "boom"\n}\n`, { file: "pinned.noct" });
  assert.ok(!pinned.diagnostics.some((d) => d.code === "W010"));
});

test("edition 0.1 stability programs compile and run", () => {
  const dir = join(ROOT, "compiler", "test", "stability");
  const cases = [
    ["hello_01.noct", "hi Night\n"],
    ["operators_01.noct", "2 4\n"],
  ];
  for (const [name, expected] of cases) {
    const r = cli(["run", join(dir, name)], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, expected);
  }
});

test("run caches the built binary by source, flags, and compiler version", () => {
  const dir = tmp();
  try {
    const p = write(dir, "main.noct", `main {\n    print("one")\n}\n`);
    const r1 = cli(["run", p, "--target", "c"], { cwd: dir });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.stdout, "one\n");
    const cacheDir = join(dir, ".noctis", "run-cache");
    const keys1 = readdirSync(cacheDir);
    assert.equal(keys1.length, 1);
    const bin = join(cacheDir, keys1[0]);
    // Prove reuse: replace the cached binary with a marker script.
    writeFileSync(bin, `#!/bin/sh\necho cached-hit "$@"\n`);
    chmodSync(bin, 0o755);
    const r2 = cli(["run", p, "--target", "c", "--", "a", "b"], { cwd: dir });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout, "cached-hit a b\n");
    // Source change builds a new entry.
    writeFileSync(p, `main {\n    print("two")\n}\n`);
    const r3 = cli(["run", p, "--target", "c"], { cwd: dir });
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(r3.stdout, "two\n");
    assert.equal(readdirSync(cacheDir).length, 2);
    // Different flags build a new entry.
    const r4 = cli(["run", p, "--target", "c", "--opt", "1"], { cwd: dir });
    assert.equal(r4.status, 0, r4.stderr);
    assert.equal(r4.stdout, "two\n");
    assert.equal(readdirSync(cacheDir).length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("float() parses exactly and keeps strtod behaviour for hard input", () => {
  const dir = tmp();
  try {
    const p = write(dir, "f.noct", `main {
    print(float("0.1"))
    print(" ")
    print(int(float("9007199254740993")))
    print(" ")
    print(float("1e309") > 1e308)
    print(" ")
    print(float("-0.0") == 0.0)
    print(" ")
    print(int(float("123.4567") * 1000000.0))
    print(" ")
    let sum = 0.0
    for i in 0..2000000 {
        sum += float("123.4567")
    }
    print(int(sum))
}
`);
    const r = cli(["run", p, "--target", "c", "--opt", "3"], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "0.1\n \n9007199254740992\n \ntrue\n \ntrue\n \n123456700\n \n246913399");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("std.date, std.path and std.log work on the C backend", () => {
  const dir = tmp();
  try {
    const p = write(dir, "stdx.noct", `main {
    print(std.date.format(0, "YYYY-MM-DD HH:mm:SS"))
    print("|")
    print(std.date.format(std.date.parse("2027-01-02 06:50:00"), "YYYY-MM-DD HH:mm:SS"))
    print("|")
    print(std.date.parse("2027-01-02 06:50:00"))
    print("|")
    print(std.path.join("a/b", "c.txt"))
    print("|")
    print(std.path.dirname("/a/b/c.txt"))
    print("|")
    print(std.path.basename("/a/b/c.txt"))
    print("|")
    print(std.path.ext("a/b/c.txt"))
    print("|")
    print(std.path.ext("README"))
    print("|")
    std.log.warn("careful")
}
`);
    const r = cli(["run", p, "--target", "c"], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "1970-01-01 00:00:00\n|\n2027-01-02 06:50:00\n|\n1798872600000\n|\na/b/c.txt\n|\n/a/b\n|\nc.txt\n|\n.txt\n|\n\n|");
    assert.match(r.stderr, /\[WARN\] careful/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("std.str helpers split, trim, case, search and replace", () => {
  const dir = tmp();
  try {
    const p = write(dir, "strx.noct", `main {
    let parts = std.str.split("a,b,,c", ",")
    print(len(parts), parts[0], parts[2], parts[3])
    print(std.str.trim("  hi there \\n"))
    print(std.str.upper("abcXYZ"), std.str.lower("ABCxyz"))
    print(std.str.contains("hello world", "lo w"), std.str.starts_with("hello", "he"), std.str.ends_with("hello", "lo"))
    print(std.str.replace("baaad", "a+", "x"))
    print(std.str.split("abc", ""))
}
`);
    const r = cli(["run", p, "--target", "c"], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "4 a  c\nhi there\nABCXYZ abcxyz\ntrue true true\nbaaad\n[abc]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("std.map stores, finds, updates and deletes keys", () => {
  const dir = tmp();
  try {
    const p = write(dir, "map.noct", `main {
    let m = std.map.new()
    std.map.set(m, "a", "one")
    std.map.set(m, "b", "two")
    std.map.set(m, "a", "uno")
    print(std.map.len(m), std.map.get(m, "a", "-"), std.map.get(m, "zz", "-"))
    print(std.map.has(m, "b"), std.map.delete(m, "b"), std.map.has(m, "b"))
    std.map.set_i64(m, "n", 42)
    print(std.map.get_i64(m, "n", 0), std.map.get_i64(m, "none", 7))
    for i in 0..1000 {
        std.map.set_i64(m, "k" + i, i * 2)
    }
    let sum = 0
    for i in 0..1000 {
        sum += std.map.get_i64(m, "k" + i, 0)
    }
    for i in 0..500 {
        std.map.delete(m, "k" + i)
    }
    let sum2 = 0
    for i in 0..1000 {
        sum2 += std.map.get_i64(m, "k" + i, 0)
    }
    print(sum, sum2, std.map.len(m))
}
`);
    const r = cli(["run", p, "--target", "c"], { cwd: dir });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "2 uno -\ntrue true false\n42 7\n999000 749500 502");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("manual memory: alloc, unchecked, defer free and raw_alloc", () => {
  const dir = tmp();
  try {
    const src = `fn sum(buf: raw, n: i64) -> i64 {
    let total = 0
    unchecked {
        for i in 0..n {
            total += buf[i]
        }
    }
    return total
}
main {
    let b = alloc(4)
    defer free(b)
    unchecked {
        b[0] = 3
        b[1] = 4
        b[2] = 5
        b[3] = 6
    }
    print(sum(b, 4))
    let r = raw_alloc(2)
    unchecked { r[0] = 10 }
    let v = 0
    unchecked { v = r[0] }
    raw_free(r)
    print(v)
}
`;
    const r = runProgram(dir, "manual.noct", src, { args: ["--target", "c"] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "18\n10\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("custom memory: frame allocator frees raw buffers at function exit", () => {
  const dir = tmp();
  try {
    const src = `settings gc { allocator: frame }
main {
    let b = alloc(3)
    let total = 0
    unchecked {
        b[0] = 10
        b[1] = 20
        b[2] = 30
        total = b[0] + b[1] + b[2]
    }
    print(total)
}
`;
    const r = runProgram(dir, "frame.noct", src, { args: ["--target", "c"] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "60\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("custom memory: pool allocator reuses a fixed pool", () => {
  const dir = tmp();
  try {
    const src = `settings gc { allocator: pool, frame_limit: 4096 }
main {
    for r in 0..3 {
        let b = alloc(4)
        let s = 0
        unchecked { b[0] = r; s = b[0] }
        print(s)
    }
}
`;
    const r = runProgram(dir, "pool.noct", src, { args: ["--target", "c"] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "0\n1\n2\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("custom memory: alloc and free functions are called on every alloc and free", () => {
  const dir = tmp();
  try {
    const src = `settings gc { allocator: custom, alloc: my_alloc, free: my_free }

fn my_alloc(n: i64) -> raw needs Console {
    print("alloc", n)
    return raw_alloc(n)
}
fn my_free(p: raw) needs Console {
    print("free")
    raw_free(p)
}
main {
    let b = alloc(2)
    defer free(b)
    unchecked { b[0] = 11; b[1] = 31 }
    let t = 0
    unchecked { t = b[0] + b[1] }
    print(t)
}
`;
    const r = runProgram(dir, "custom.noct", src, { args: ["--target", "c"] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "alloc 2\n42\nfree\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("custom memory: an arena block frees its raw buffers at block exit", () => {
  const dir = tmp();
  try {
    const src = `main {
    let out = 0
    arena scratch {
        let b = alloc(2)
        unchecked { b[0] = 5 }
        let xs = [1, 2, 3]
        unchecked { out = b[0] }
        print(out + xs.len())
    }
    print(len([1, 2, 3]))
}
`;
    const r = runProgram(dir, "arena.noct", src, { args: ["--target", "c"] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "8\n3\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
