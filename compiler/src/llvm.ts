import { Diagnostic, Loc } from "./types.ts";
import { IrModule, IrFunction, IrBlock, IrStmt, IrExpr, IrParam } from "./ir.ts";

export interface LlvmResult {
  ok: boolean;
  ll: string;
  diagnostics: Diagnostic[];
}

const LLVM_TYPE: Record<string, string> = { i64: "i64", f64: "double", bool: "i1", void: "void" };

function coreType(t: string): string | null {
  return LLVM_TYPE[t] ?? null;
}

function llName(name: string): string {
  return `@"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

interface Val {
  ty: string; // Noctis type: i64 | f64 | bool | void
  op: string; // LLVM operand or "" for void
}

class FnEmitter {
  lines: string[] = [];
  diags: Diagnostic[];
  file: string;
  tmp = 0;
  labelN = 0;
  vars = new Map<string, { ptr: string; ty: string }>();
  terminated = false;
  loops: { brk: string; cont: string }[] = [];
  moduleFns: Map<string, IrFunction>;

  constructor(fn: IrFunction, file: string, diags: Diagnostic[], moduleFns: Map<string, IrFunction>) {
    this.file = file;
    this.diags = diags;
    this.moduleFns = moduleFns;
    void fn;
  }

  fail(loc: Loc, what: string): void {
    this.diags.push({
      code: "E160",
      severity: "error",
      message: `The LLVM backend does not support ${what} yet.`,
      file: this.file,
      line: loc.line || 1,
      column: loc.col || 1,
      phase: "build",
      fix: "Build with the C backend (`--target c`) or use `--emit c`.",
    });
  }

  fresh(prefix: string): string {
    return `%${prefix}${++this.tmp}`;
  }

  label(prefix: string): string {
    return `${prefix}${++this.labelN}`;
  }

  emit(line: string): void {
    this.lines.push("  " + line);
  }

  emitLabel(l: string): void {
    this.lines.push(l + ":");
  }

  emitBlock(b: IrBlock): void {
    for (const s of b.stmts) {
      if (this.terminated) break;
      this.emitStmt(s);
    }
  }

  allocVar(name: string, ty: string): { ptr: string; ty: string } {
    const ptr = this.fresh("v_").replace(/^%/, "%v_");
    const llTy = coreType(ty);
    this.emit(`${ptr} = alloca ${llTy ?? "i64"}`);
    const v = { ptr, ty };
    this.vars.set(name, v);
    return v;
  }

  coerce(v: Val, to: string): Val {
    if (v.ty === to) return v;
    if (v.ty === "i64" && to === "f64") {
      const r = this.fresh("t");
      this.emit(`${r} = sitofp i64 ${v.op} to double`);
      return { ty: "f64", op: r };
    }
    return v;
  }

  emitStmt(s: IrStmt): void {
    switch (s.kind) {
      case "let": {
        if (!coreType(s.ty)) { this.fail(s.loc, `type \`${s.ty}\``); return; }
        const v = this.allocVar(s.name, s.ty);
        if (s.init) {
          const iv = this.emitExpr(s.init);
          if (!iv) return;
          const c = this.coerce(iv, s.ty);
          this.emit(`store ${coreType(s.ty)} ${c.op}, ptr ${v.ptr}`);
        }
        return;
      }
      case "assign": {
        if (s.target.kind !== "local") { this.fail(s.loc, `assignment to ${s.target.kind}`); return; }
        const v = this.vars.get(s.target.name);
        if (!v) { this.fail(s.loc, `assignment to unknown name \`${s.target.name}\``); return; }
        const rv = this.emitExpr(s.value);
        if (!rv) return;
        const val = this.coerce(rv, v.ty);
        if (s.op === "=") {
          this.emit(`store ${coreType(v.ty)} ${val.op}, ptr ${v.ptr}`);
          return;
        }
        const binop = s.op.endsWith("=") ? s.op.slice(0, -1) : s.op;
        if (!["+", "-", "*", "/", "%"].includes(binop)) { this.fail(s.loc, `assignment operator \`${s.op}\``); return; }
        const loaded = this.fresh("t");
        this.emit(`${loaded} = load ${coreType(v.ty)}, ptr ${v.ptr}`);
        const res = this.arith(binop, { ty: v.ty, op: loaded }, val, s.loc);
        if (!res) return;
        this.emit(`store ${coreType(v.ty)} ${res.op}, ptr ${v.ptr}`);
        return;
      }
      case "expr": {
        this.emitExpr(s.expr);
        return;
      }
      case "return": {
        return this.emitReturn(s.value, s.loc);
      }
      case "if": {
        const end = this.label("if_end");
        const thenL = this.label("if_then");
        const elseL = this.label("if_else");
        const c = this.emitExpr(s.cond);
        if (!c) return;
        this.emit(`br i1 ${c.op}, label %${thenL}, label %${elseL}`);
        this.emitLabel(thenL);
        this.terminated = false;
        this.emitBlock(s.then);
        if (!this.terminated) this.emit(`br label %${end}`);
        this.emitLabel(elseL);
        this.terminated = false;
        if (s.else) this.emitBlock(s.else);
        if (!this.terminated) this.emit(`br label %${end}`);
        this.emitLabel(end);
        this.terminated = false;
        return;
      }
      case "while": {
        const condL = this.label("while_cond");
        const bodyL = this.label("while_body");
        const endL = this.label("while_end");
        this.emit(`br label %${condL}`);
        this.emitLabel(condL);
        this.terminated = false;
        const c = this.emitExpr(s.cond);
        if (!c) return;
        this.emit(`br i1 ${c.op}, label %${bodyL}, label %${endL}`);
        this.emitLabel(bodyL);
        this.terminated = false;
        this.loops.push({ brk: endL, cont: condL });
        this.emitBlock(s.body);
        this.loops.pop();
        if (!this.terminated) this.emit(`br label %${condL}`);
        this.emitLabel(endL);
        this.terminated = false;
        return;
      }
      case "forRange": {
        const v = this.allocVar(s.name, "i64");
        const start = this.emitExpr(s.start);
        if (!start) return;
        this.emit(`store i64 ${start.op}, ptr ${v.ptr}`);
        const condL = this.label("for_cond");
        const bodyL = this.label("for_body");
        const incL = this.label("for_inc");
        const endL = this.label("for_end");
        this.emit(`br label %${condL}`);
        this.emitLabel(condL);
        this.terminated = false;
        const cur = this.fresh("t");
        this.emit(`${cur} = load i64, ptr ${v.ptr}`);
        const end = this.emitExpr(s.end);
        if (!end) return;
        const cmp = this.fresh("t");
        this.emit(`${cmp} = icmp slt i64 ${cur}, ${end.op}`);
        this.emit(`br i1 ${cmp}, label %${bodyL}, label %${endL}`);
        this.emitLabel(bodyL);
        this.terminated = false;
        this.loops.push({ brk: endL, cont: incL });
        this.emitBlock(s.body);
        this.loops.pop();
        if (!this.terminated) this.emit(`br label %${incL}`);
        this.emitLabel(incL);
        this.terminated = false;
        const inc = this.fresh("t");
        this.emit(`${inc} = load i64, ptr ${v.ptr}`);
        const next = this.fresh("t");
        this.emit(`${next} = add i64 ${inc}, 1`);
        this.emit(`store i64 ${next}, ptr ${v.ptr}`);
        this.emit(`br label %${condL}`);
        this.emitLabel(endL);
        this.terminated = false;
        return;
      }
      case "break": {
        const loop = this.loops[this.loops.length - 1];
        if (!loop) { this.fail(s.loc, "`break` outside a loop"); return; }
        this.emit(`br label %${loop.brk}`);
        this.terminated = true;
        return;
      }
      case "continue": {
        const loop = this.loops[this.loops.length - 1];
        if (!loop) { this.fail(s.loc, "`continue` outside a loop"); return; }
        this.emit(`br label %${loop.cont}`);
        this.terminated = true;
        return;
      }
      case "block":
        this.emitBlock(s.body);
        return;
      default:
        this.fail(s.loc, `statement \`${s.kind}\``);
        return;
    }
  }

  emitReturn(value: IrExpr | null, loc: Loc): void {
    // The return type is filled by the caller through this.returnType.
    const rt = this.returnType;
    if (rt === "void") {
      if (value) {
        this.emitExpr(value);
      }
      this.emit("ret void");
      this.terminated = true;
      return;
    }
    if (!value) {
      this.fail(loc, `a bare return in a function that returns \`${rt}\``);
      return;
    }
    const v = this.emitExpr(value);
    if (!v) return;
    const c = this.coerce(v, rt);
    this.emit(`ret ${coreType(rt)} ${c.op}`);
    this.terminated = true;
  }

  returnType = "void";

  arith(op: string, l: Val, r: Val, loc: Loc): Val | null {
    if (l.ty === "f64" || r.ty === "f64") {
      if (!coreType(l.ty) || !coreType(r.ty) || l.ty === "bool" || r.ty === "bool") {
        this.fail(loc, `operator \`${op}\` on these types`);
        return null;
      }
      const lv = this.coerce(l, "f64");
      const rv = this.coerce(r, "f64");
      const t = this.fresh("t");
      if (["+", "-", "*", "/", "%"].includes(op)) {
        const ins = { "+": "fadd", "-": "fsub", "*": "fmul", "/": "fdiv", "%": "frem" }[op]!;
        this.emit(`${t} = ${ins} double ${lv.op}, ${rv.op}`);
        return { ty: "f64", op: t };
      }
      if (["==", "!=", "<", "<=", ">", ">="].includes(op)) {
        const pred = { "==": "oeq", "!=": "one", "<": "olt", "<=": "ole", ">": "ogt", ">=": "oge" }[op]!;
        this.emit(`${t} = fcmp ${pred} double ${lv.op}, ${rv.op}`);
        return { ty: "bool", op: t };
      }
      this.fail(loc, `operator \`${op}\``);
      return null;
    }
    if (l.ty === "bool" || r.ty === "bool") {
      if (op === "==" || op === "!=") {
        const t = this.fresh("t");
        this.emit(`${t} = icmp ${op === "==" ? "eq" : "ne"} i1 ${l.op}, ${r.op}`);
        return { ty: "bool", op: t };
      }
      if (op === "&&" || op === "||") {
        const t = this.fresh("t");
        this.emit(`${t} = ${op === "&&" ? "and" : "or"} i1 ${l.op}, ${r.op}`);
        return { ty: "bool", op: t };
      }
      this.fail(loc, `operator \`${op}\` on bool values`);
      return null;
    }
    if (l.ty !== "i64" || r.ty !== "i64") {
      this.fail(loc, `operator \`${op}\` on these types`);
      return null;
    }
    const t = this.fresh("t");
    if (["+", "-", "*", "/", "%"].includes(op)) {
      const ins = { "+": "add", "-": "sub", "*": "mul", "/": "sdiv", "%": "srem" }[op]!;
      this.emit(`${t} = ${ins} i64 ${l.op}, ${r.op}`);
      return { ty: "i64", op: t };
    }
    if (["==", "!=", "<", "<=", ">", ">="].includes(op)) {
      const pred = { "==": "eq", "!=": "ne", "<": "slt", "<=": "sle", ">": "sgt", ">=": "sge" }[op]!;
      this.emit(`${t} = icmp ${pred} i64 ${l.op}, ${r.op}`);
      return { ty: "bool", op: t };
    }
    this.fail(loc, `operator \`${op}\``);
    return null;
  }

  emitExpr(e: IrExpr): Val | null {
    switch (e.kind) {
      case "int":
        return { ty: "i64", op: e.value };
      case "float":
        return { ty: "f64", op: e.value.includes(".") || e.value.includes("e") || e.value.includes("E") ? e.value : e.value + ".0" };
      case "bool":
        return { ty: "bool", op: e.value ? "true" : "false" };
      case "local": {
        const v = this.vars.get(e.name);
        if (!v) { this.fail(e.loc, `reference to \`${e.name}\``); return null; }
        const t = this.fresh("t");
        this.emit(`${t} = load ${coreType(v.ty)}, ptr ${v.ptr}`);
        return { ty: v.ty, op: t };
      }
      case "binary": {
        const l = this.emitExpr(e.left);
        if (!l) return null;
        const r = this.emitExpr(e.right);
        if (!r) return null;
        return this.arith(e.op, l, r, e.loc);
      }
      case "unary": {
        const v = this.emitExpr(e.expr);
        if (!v) return null;
        if (e.op === "-") {
          if (v.ty === "i64") {
            const t = this.fresh("t");
            this.emit(`${t} = sub i64 0, ${v.op}`);
            return { ty: "i64", op: t };
          }
          if (v.ty === "f64") {
            const t = this.fresh("t");
            this.emit(`${t} = fneg double ${v.op}`);
            return { ty: "f64", op: t };
          }
          this.fail(e.loc, `unary \`-\` on \`${v.ty}\``);
          return null;
        }
        if (e.op === "!") {
          if (v.ty !== "bool") { this.fail(e.loc, `unary \`!\` on \`${v.ty}\``); return null; }
          const t = this.fresh("t");
          this.emit(`${t} = xor i1 ${v.op}, true`);
          return { ty: "bool", op: t };
        }
        this.fail(e.loc, `unary operator \`${e.op}\``);
        return null;
      }
      case "call": {
        if (e.resolved !== "func") { this.fail(e.loc, `call \`${e.name}\``); return null; }
        const callee = this.moduleFns.get(e.name);
        if (!callee) { this.fail(e.loc, `call \`${e.name}\``); return null; }
        if (!coreType(callee.returnType)) { this.fail(e.loc, `return type \`${callee.returnType}\``); return null; }
        const argOps: string[] = [];
        const argTys: string[] = [];
        for (let i = 0; i < e.args.length; i++) {
          const a = this.emitExpr(e.args[i]!);
          if (!a) return null;
          const p = callee.params[i];
          const want = p?.ty ?? a.ty;
          if (!coreType(want)) { this.fail(e.loc, `parameter type \`${want}\``); return null; }
          const c = this.coerce(a, want);
          argOps.push(`${coreType(want)} ${c.op}`);
          argTys.push(coreType(want)!);
        }
        const argList = argOps.join(", ");
        const retTy = coreType(callee.returnType)!;
        if (callee.returnType === "void") {
          this.emit(`call void ${llName(callee.name)}(${argList})`);
          return { ty: "void", op: "" };
        }
        const t = this.fresh("t");
        this.emit(`${t} = call ${retTy} ${llName(callee.name)}(${argList})`);
        return { ty: callee.returnType, op: t };
      }
      default:
        this.fail(e.loc, `expression \`${e.kind}\``);
        return null;
    }
  }
}

function sig(fn: IrFunction): string {
  const ret = coreType(fn.returnType) ?? "i64";
  const ps = fn.params.map((p, i) => `${coreType(p.ty) ?? "i64"} %a${i}`);
  return `${ret} ${llName(fn.name)}(${ps.join(", ")})`;
}

/** Lower the typed IR to LLVM IR text for the core scalar subset. */
export function lowerToLlvm(mod: IrModule, opts: { file?: string } = {}): LlvmResult {
  const file = opts.file ?? "<input>";
  const diags: Diagnostic[] = [];
  const out: string[] = [];
  const byName = new Map<string, IrFunction>();
  for (const f of mod.functions) if (!byName.has(f.name)) byName.set(f.name, f);

  out.push(`; Noctis typed IR -> LLVM IR (edition ${mod.edition}, memory ${mod.memoryMode})`);
  out.push(`; Backend: experimental core scalar subset`);
  out.push("");

  const declared = new Set<string>();
  for (const fn of mod.functions) {
    if (!coreType(fn.returnType)) {
      diags.push({
        code: "E160", severity: "error",
        message: `The LLVM backend does not support return type \`${fn.returnType}\` yet.`,
        file, line: fn.loc.line || 1, column: fn.loc.col || 1, phase: "build",
        fix: "Build with the C backend (`--target c`) or use `--emit c`.",
      });
      continue;
    }
    for (const p of fn.params) {
      if (!coreType(p.ty)) {
        diags.push({
          code: "E160", severity: "error",
          message: `The LLVM backend does not support parameter type \`${p.ty}\` yet.`,
          file, line: fn.loc.line || 1, column: fn.loc.col || 1, phase: "build",
          fix: "Build with the C backend (`--target c`) or use `--emit c`.",
        });
      }
    }
    if (fn.isExtern) {
      if (!declared.has(fn.name)) {
        declared.add(fn.name);
        const ret = coreType(fn.returnType) ?? "i64";
        const ps = fn.params.map((p) => coreType(p.ty) ?? "i64").join(", ");
        out.push(`declare ${ret} ${llName(fn.name)}(${ps})`);
      }
      continue;
    }
    const em = new FnEmitter(fn, file, diags, byName);
    em.returnType = fn.returnType;
    const argLines: string[] = [];
    for (let i = 0; i < fn.params.length; i++) {
      const p: IrParam = fn.params[i]!;
      const ptr = `%v_a${i}`;
      em.emit(`${ptr} = alloca ${coreType(p.ty) ?? "i64"}`);
      em.emit(`store ${coreType(p.ty) ?? "i64"} %a${i}, ptr ${ptr}`);
      em.vars.set(p.name, { ptr, ty: p.ty });
      void argLines;
    }
    em.emitBlock(fn.body);
    if (!em.terminated) {
      if (fn.returnType === "void") em.emit("ret void");
      else em.emit("unreachable");
    }
    out.push(`define ${sig(fn)} {`);
    out.push("entry:");
    out.push(...em.lines);
    out.push("}");
    out.push("");
  }

  return { ok: diags.length === 0, ll: out.join("\n"), diagnostics: diags };
}
