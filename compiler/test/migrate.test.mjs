import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { REWRITE_RULE_TABLE } from "../dist/index.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const CLI = join(ROOT, "compiler", "dist", "noctis.mjs");

function cli(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: opts.cwd ?? ROOT,
    env: opts.env ?? process.env,
  });
}

function tmp() {
  return mkdtempSync(join(tmpdir(), "noctis-migrate-"));
}

function runSource(dir, name, src, target = "c") {
  const p = join(dir, name);
  writeFileSync(p, src);
  const bin = join(dir, name.replace(/\.noct$/, ""));
  const b = cli(["build", p, "--target", target, "-o", bin], { cwd: dir });
  assert.equal(b.status, 0, b.stderr || b.stdout);
  return spawnSync(bin, [], { encoding: "utf8" });
}

test("rewrite rules live in one tested table per edition pair", () => {
  for (const pair of ["0.1->0.1", "0.1->0.2", "0.2->0.1", "0.2->0.2"]) {
    assert.ok(Array.isArray(REWRITE_RULE_TABLE[pair]), `missing rules for ${pair}`);
    assert.ok(REWRITE_RULE_TABLE[pair].length >= 1);
    for (const rule of REWRITE_RULE_TABLE[pair]) {
      assert.equal(typeof rule.id, "string");
      assert.equal(typeof rule.description, "string");
    }
  }
  const down = REWRITE_RULE_TABLE["0.2->0.1"].map((r) => r.id);
  assert.ok(down.includes("property-methods"));
  assert.ok(down.includes("operator-calls"));
  const up = REWRITE_RULE_TABLE["0.1->0.2"].map((r) => r.id);
  assert.ok(up.includes("fail-named"));
});

test("migrate without --to reports features and builtins", () => {
  const dir = tmp();
  const p = join(dir, "report.noct");
  writeFileSync(p, readFileSync(join(ROOT, "examples", "properties.noct"), "utf8"));
  const r = cli(["migrate", p]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Edition: no directive; default edition 0\.2/);
  assert.match(r.stdout, /properties: 1 \(needs Noctis 0\.1\.0/);
  assert.match(r.stdout, /Builtin and stdlib calls: print/);
  assert.match(r.stdout, /--to 0\.1/);
  rmSync(dir, { recursive: true, force: true });
});

test("migrate --to 0.1 lowers properties and operators and keeps the output", () => {
  const dir = tmp();
  const props = readFileSync(join(ROOT, "examples", "properties.noct"), "utf8");
  const ops = readFileSync(join(ROOT, "examples", "operators.noct"), "utf8");
  const beforeProps = runSource(dir, "props_old.noct", props);
  const beforeOps = runSource(dir, "ops_old.noct", ops);
  assert.equal(beforeProps.stdout, "5 5\n");
  assert.equal(beforeOps.stdout, "2 4\n");

  const p = join(dir, "props.noct");
  writeFileSync(p, props);
  const pr = cli(["migrate", p, "--to", "0.1"]);
  assert.equal(pr.status, 0, pr.stderr + pr.stdout);
  assert.match(pr.stdout, /WARNING: migrated code may not be trusted/);
  assert.match(pr.stdout, /Review the diff/);
  assert.match(pr.stdout, /check: ok/);
  assert.match(pr.stdout, /test: ok/);
  assert.match(pr.stdout, /a pass is not proof/);
  const migrated = readFileSync(p, "utf8");
  assert.match(migrated, /^edition 0\.1/);
  assert.ok(!migrated.includes("property "));
  assert.ok(!migrated.includes("operator +"));
  assert.match(migrated, /fn get_value\(self\) -> i64/);
  assert.match(migrated, /fn set_value\(self, v: i64\)/);
  assert.match(migrated, /c\.set_value\(5\)/);
  assert.match(migrated, /c\.get_value\(\)/);
  assert.equal(readFileSync(`${p}.bak`, "utf8"), props);
  // Report lists reads, writes, declaration, and the edition change, sorted by line.
  assert.match(pr.stdout, /line 1: edition directive added/);
  assert.match(pr.stdout, /property `value` on `Counter`/);
  assert.match(pr.stdout, /property read `value` to `get_value` call/);
  assert.match(pr.stdout, /property write `value` to `set_value` call/);
  const afterProps = runSource(dir, "props_new.noct", migrated);
  assert.equal(afterProps.stdout, beforeProps.stdout);

  const o = join(dir, "ops.noct");
  writeFileSync(o, ops);
  const or = cli(["migrate", o, "--to", "0.1"]);
  assert.equal(or.status, 0, or.stderr + or.stdout);
  assert.match(or.stdout, /check: ok/);
  const mOps = readFileSync(o, "utf8");
  assert.match(mOps, /^edition 0\.1/);
  assert.ok(!mOps.includes("operator +"));
  assert.match(mOps, /fn op_add\(self, other: Vec2\) -> Vec2/);
  assert.match(mOps, /a\.op_add\(a\)/);
  assert.match(or.stdout, /operator `\+` on `Vec2` to method `op_add`/);
  assert.match(or.stdout, /operator `\+` to plain call `op_add`/);
  const afterOps = runSource(dir, "ops_new.noct", mOps);
  assert.equal(afterOps.stdout, beforeOps.stdout);
  rmSync(dir, { recursive: true, force: true });
});

test("migrate --to 0.1 lowers class properties and operators", () => {
  const dir = tmp();
  const src = `class P {\n    n: i64\n    property label: i64 { get { return self.n } set(v) { self.n = v } }\n    operator + (other: P) -> P { return P(self.n + other.n) }\n    fn new(n: i64) { self.n = n }\n}\nmain {\n    let p = P(3)\n    print(p.label)\n    p.label = 7\n    let q = p + p\n    print(q.n)\n}\n`;
  const before = runSource(dir, "cls_old.noct", src);
  assert.equal(before.stdout, "3\n14\n");
  const p = join(dir, "cls.noct");
  writeFileSync(p, src);
  const r = cli(["migrate", p, "--to", "0.1"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const migrated = readFileSync(p, "utf8");
  assert.match(migrated, /fn get_label\(self\) -> i64/);
  assert.match(migrated, /fn set_label\(self, v: i64\)/);
  assert.match(migrated, /fn op_add\(self, other: P\) -> P/);
  assert.match(migrated, /p\.set_label\(7\)/);
  assert.match(migrated, /p\.op_add\(p\)/);
  const after = runSource(dir, "cls_new.noct", migrated);
  assert.equal(after.stdout, before.stdout);
  assert.match(r.stdout, /test: ok/);
  rmSync(dir, { recursive: true, force: true });
});

test("migrate --to 0.2 rewrites string fail to a named failure, flags unsure spots, and keeps tests green", () => {
  const dir = tmp();
  const src = `edition 0.1\n\nfn positive(n: i64) -> i64 fails Bad {\n    if n < 0 {\n        fail Bad\n    }\n    return n\n}\n\ntest "positive works" {\n    assert(positive(2) == 2)\n}\n\nmain {\n    print("before")\n    fail "boom"\n}\n`;
  const p = join(dir, "fail01.noct");
  writeFileSync(p, src);
  const r = cli(["migrate", p, "--to", "0.2"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /WARNING: migrated code may not be trusted/);
  assert.match(r.stdout, /Unsure spots \(1\): the migration is not sure/);
  assert.match(r.stdout, /failure name `Boom` was derived from the message text/);
  assert.match(r.stdout, /stderr message changes from "boom" to "fail: Boom"/);
  assert.match(r.stdout, /check: ok/);
  assert.match(r.stdout, /test: ok/);
  assert.match(r.stdout, /1 passed, 0 failed/);
  const migrated = readFileSync(p, "utf8");
  assert.match(migrated, /^edition 0\.2/);
  assert.match(migrated, /main fails Boom \{/);
  assert.match(migrated, /\/\/ migrate \(unsure\): failure name `Boom` was derived/);
  assert.match(migrated, /fail Boom/);
  assert.ok(!migrated.includes('fail "boom"'));
  assert.ok(migrated.includes("fn positive(n: i64) -> i64 fails Bad"));
  assert.equal(readFileSync(`${p}.bak`, "utf8"), src);
  const oldRun = runSource(dir, "old.noct", src);
  const newRun = runSource(dir, "new.noct", migrated);
  assert.equal(newRun.stdout, oldRun.stdout);
  assert.notEqual(oldRun.status, 0);
  assert.notEqual(newRun.status, 0);
  assert.match(oldRun.stderr, /boom/);
  assert.match(newRun.stderr, /fail: Boom/);
  rmSync(dir, { recursive: true, force: true });
});

test("a feature that cannot be lowered is left as is and listed with its line", () => {
  const dir = tmp();
  const src = `edition 0.1\n\nmain {\n    let msg = "bo" + "om"\n    fail msg + ""\n}\n`;
  const p = join(dir, "dyn.noct");
  writeFileSync(p, src);
  const r = cli(["migrate", p, "--to", "0.2"]);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /Cannot be lowered \(1\); left as is, change by hand:/);
  assert.match(r.stdout, /line 5: dynamic fail/);
  const migrated = readFileSync(p, "utf8");
  assert.ok(migrated.includes('fail msg + ""'));
  assert.match(migrated, /^edition 0\.2/);
  rmSync(dir, { recursive: true, force: true });
});

test("migrate rejects unknown targets and does not rewrite files with errors", () => {
  const dir = tmp();
  const p = join(dir, "bad.noct");
  writeFileSync(p, "main {\n    print(nope)\n}\n");
  const target = cli(["migrate", p, "--to", "9.9"]);
  assert.equal(target.status, 2);
  assert.match(target.stderr, /--to must be 0\.1 or 0\.2/);
  const err = cli(["migrate", p, "--to", "0.1"]);
  assert.equal(err.status, 1);
  assert.match(err.stderr, /E036/);
  assert.match(err.stderr, /did not rewrite/);
  assert.equal(readFileSync(p, "utf8"), "main {\n    print(nope)\n}\n");
  assert.ok(!existsSync(`${p}.bak`));
  rmSync(dir, { recursive: true, force: true });
});
