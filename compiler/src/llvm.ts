import { Diagnostic, Loc, Ty, tyIsList, tyListElem } from "./types.ts";
import { IrModule, IrFunction, IrBlock, IrStmt, IrExpr } from "./ir.ts";

export interface LlvmResult {
  ok: boolean;
  ll: string;
  diagnostics: Diagnostic[];
}

const SCALAR: Record<string, string> = { i64: "i64", f64: "double", bool: "i1", void: "void" };
/** List element suffix: i = i64, f = f64, b = bool, p = pointer (str). */
const ELEM_SUFFIX: Record<string, string> = { i64: "i", f64: "f", bool: "b", str: "p" };

function llvmType(t: Ty): string | null {
  if (t === "str") return "ptr";
  if (tyIsList(t)) return ELEM_SUFFIX[tyListElem(t)] ? "ptr" : null;
  return SCALAR[t] ?? null;
}

function elemSuffix(t: Ty): string | null {
  if (!tyIsList(t)) return null;
  return ELEM_SUFFIX[tyListElem(t)] ?? null;
}

function elemSize(t: Ty): string {
  return tyListElem(t) === "bool" ? "1" : "8";
}

/** User `main` becomes `__noctis_main`; the runtime shim has a C `main` that returns 0. */
function llName(name: string): string {
  const sym = name === "main" ? "__noctis_main" : name;
  return `@"${sym.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Encode text as an LLVM c-string constant body (escaped bytes, trailing NUL). */
function cstrBytes(s: string): { text: string; len: number } {
  const bytes = Buffer.from(s, "utf8");
  let out = "";
  for (const b of bytes) {
    if (b >= 0x20 && b < 0x7f && b !== 0x22 && b !== 0x5c) out += String.fromCharCode(b);
    else out += "\\" + b.toString(16).toUpperCase().padStart(2, "0");
  }
  out += "\\00";
  return { text: out, len: bytes.length };
}

function cstrGlobal(name: string, value: string): string {
  const { text, len } = cstrBytes(value);
  return `@${name} = private unnamed_addr constant [${len + 1} x i8] c"${text}", align 1`;
}

interface GlobalCtx {
  file: string;
  diags: Diagnostic[];
  moduleFns: Map<string, IrFunction>;
  strIds: Map<string, number>;
  globals: string[];
}

interface Val {
  ty: Ty;
  op: string;
}

class FnEmitter {
  lines: string[] = [];
  allocas: string[] = [];
  tmp = 0;
  labelN = 0;
  vars = new Map<string, { ptr: string; ty: Ty }>();
  terminated = false;
  loops: { brk: string; cont: string }[] = [];
  returnType = "void";
  private ctx: GlobalCtx;

  constructor(ctx: GlobalCtx) {
    this.ctx = ctx;
  }

  fail(loc: Loc, what: string): void {
    this.ctx.diags.push({
      code: "E160",
      severity: "error",
      message: `The LLVM backend does not support ${what} yet.`,
      file: this.ctx.file,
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

  /** Allocas go in the entry block so loops do not grow the stack. */
  emitAlloca(line: string): void {
    this.allocas.push("  " + line);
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

  allocVar(name: string, ty: Ty): { ptr: string; ty: Ty } | null {
    const llTy = llvmType(ty);
    if (!llTy) {
      this.fail({ line: 1, col: 1 }, `type \`${ty}\``);
      return null;
    }
    const ptr = `%v_${++this.tmp}`;
    this.emitAlloca(`${ptr} = alloca ${llTy}`);
    const v = { ptr, ty };
    this.vars.set(name, v);
    return v;
  }

  internStr(value: string): { g: string; len: number } {
    let id = this.ctx.strIds.get(value);
    const len = Buffer.byteLength(value, "utf8");
    if (id === undefined) {
      id = this.ctx.strIds.size;
      this.ctx.strIds.set(value, id);
      this.ctx.globals.push(cstrGlobal(`.str.${id}`, value));
    }
    return { g: `@.str.${id}`, len };
  }

  coerce(v: Val, to: Ty): Val {
    if (v.ty === to) return v;
    if (v.ty === "i64" && to === "f64") {
      const r = this.fresh("t");
      this.emit(`${r} = sitofp i64 ${v.op} to double`);
      return { ty: "f64", op: r };
    }
    return v;
  }

  zextToI64(v: Val): string {
    const z = this.fresh("t");
    this.emit(`${z} = zext i1 ${v.op} to i64`);
    return z;
  }

  callRet(ret: string, fn: string, args: string[]): string {
    const t = this.fresh("t");
    this.emit(`${t} = call ${ret} @${fn}(${args.join(", ")})`);
    return t;
  }

  callVoid(fn: string, args: string[]): void {
    this.emit(`call void @${fn}(${args.join(", ")})`);
  }

  /** Convert a value to text with the runtime helpers (same formatting as the C backend). */
  toStringVal(v: Val, loc: Loc): Val | null {
    if (v.ty === "str") return v;
    if (v.ty === "i64") return { ty: "str", op: this.callRet("ptr", "n_from_i64", [`i64 ${v.op}`]) };
    if (v.ty === "f64") return { ty: "str", op: this.callRet("ptr", "n_from_f64", [`double ${v.op}`]) };
    if (v.ty === "bool") {
      const z = this.zextToI64(v);
      return { ty: "str", op: this.callRet("ptr", "n_from_bool", [`i64 ${z}`]) };
    }
    this.fail(loc, `converting a value of type \`${v.ty}\` to text`);
    return null;
  }

  printValue(v: Val, loc: Loc): void {
    if (v.ty === "i64") {
      this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_i64, i64 ${v.op})`);
      return;
    }
    if (v.ty === "f64") {
      this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_f64, double ${v.op})`);
      return;
    }
    if (v.ty === "bool") {
      const p = this.fresh("t");
      this.emit(`${p} = select i1 ${v.op}, ptr @.lit_true, ptr @.lit_false`);
      this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_str, ptr ${p})`);
      return;
    }
    if (v.ty === "str") {
      const len = this.fresh("t");
      this.emit(`${len} = load i64, ptr ${v.op}`);
      const dp = this.fresh("t");
      this.emit(`${dp} = getelementptr inbounds { i64, ptr }, ptr ${v.op}, i32 0, i32 1`);
      const data = this.fresh("t");
      this.emit(`${data} = load ptr, ptr ${dp}`);
      const l32 = this.fresh("t");
      this.emit(`${l32} = trunc i64 ${len} to i32`);
      this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_slice, i32 ${l32}, ptr ${data})`);
      return;
    }
    this.fail(loc, `printing a value of type \`${v.ty}\``);
  }

  printCall(args: IrExpr[], loc: Loc): Val | null {
    for (let i = 0; i < args.length; i++) {
      const v = this.emitExpr(args[i]!);
      if (!v) return null;
      if (i > 0) this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_space)`);
      this.printValue(v, args[i]!.loc);
    }
    this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_nl)`);
    void loc;
    return { ty: "void", op: "" };
  }

  loadElem(suf: string, listOp: string, idxOp: string): Val {
    if (suf === "i") return { ty: "i64", op: this.callRet("i64", "n_list_get_i", [`ptr ${listOp}`, `i64 ${idxOp}`]) };
    if (suf === "f") return { ty: "f64", op: this.callRet("double", "n_list_get_f", [`ptr ${listOp}`, `i64 ${idxOp}`]) };
    if (suf === "b") {
      const raw = this.callRet("i64", "n_list_get_b", [`ptr ${listOp}`, `i64 ${idxOp}`]);
      const c = this.fresh("t");
      this.emit(`${c} = icmp ne i64 ${raw}, 0`);
      return { ty: "bool", op: c };
    }
    return { ty: "str", op: this.callRet("ptr", "n_list_get_p", [`ptr ${listOp}`, `i64 ${idxOp}`]) };
  }

  pushElem(suf: string, listOp: string, val: Val): void {
    if (suf === "i") this.callVoid("n_list_push_i", [`ptr ${listOp}`, `i64 ${val.op}`]);
    else if (suf === "f") this.callVoid("n_list_push_f", [`ptr ${listOp}`, `double ${val.op}`]);
    else if (suf === "b") this.callVoid("n_list_push_b", [`ptr ${listOp}`, `i64 ${this.zextToI64(val)}`]);
    else this.callVoid("n_list_push_p", [`ptr ${listOp}`, `ptr ${val.op}`]);
  }

  storeElem(suf: string, listOp: string, idxOp: string, val: Val): void {
    if (suf === "i") this.callVoid("n_list_set_i", [`ptr ${listOp}`, `i64 ${idxOp}`, `i64 ${val.op}`]);
    else if (suf === "f") this.callVoid("n_list_set_f", [`ptr ${listOp}`, `i64 ${idxOp}`, `double ${val.op}`]);
    else if (suf === "b") this.callVoid("n_list_set_b", [`ptr ${listOp}`, `i64 ${idxOp}`, `i64 ${this.zextToI64(val)}`]);
    else this.callVoid("n_list_set_p", [`ptr ${listOp}`, `i64 ${idxOp}`, `ptr ${val.op}`]);
  }

  emitStmt(s: IrStmt): void {
    switch (s.kind) {
      case "let": {
        const llTy = llvmType(s.ty);
        if (!llTy) { this.fail(s.loc, `type \`${s.ty}\``); return; }
        const v = this.allocVar(s.name, s.ty);
        if (!v) return;
        if (s.init) {
          const iv = this.emitExpr(s.init);
          if (!iv) return;
          const c = this.coerce(iv, s.ty);
          this.emit(`store ${llTy} ${c.op}, ptr ${v.ptr}`);
        }
        return;
      }
      case "assign": {
        if (s.target.kind === "index") {
          const objTy = s.target.object.ty;
          const suf = elemSuffix(objTy);
          if (!suf) { this.fail(s.loc, `index assignment to \`${objTy}\``); return; }
          if (s.op !== "=") { this.fail(s.loc, `compound assignment to an index`); return; }
          const obj = this.emitExpr(s.target.object);
          if (!obj) return;
          const idxV = this.emitExpr(s.target.index);
          if (!idxV) return;
          const idx = this.coerce(idxV, "i64");
          const rv = this.emitExpr(s.value);
          if (!rv) return;
          const val = this.coerce(rv, tyListElem(objTy));
          if (!val) return;
          this.storeElem(suf, obj.op, idx.op, val);
          return;
        }
        if (s.target.kind !== "local") { this.fail(s.loc, `assignment to ${s.target.kind}`); return; }
        const v = this.vars.get(s.target.name);
        if (!v) { this.fail(s.loc, `assignment to unknown name \`${s.target.name}\``); return; }
        const llTy = llvmType(v.ty);
        if (!llTy) { this.fail(s.loc, `assignment to type \`${v.ty}\``); return; }
        const rv = this.emitExpr(s.value);
        if (!rv) return;
        const val = this.coerce(rv, v.ty);
        if (s.op === "=") {
          this.emit(`store ${llTy} ${val.op}, ptr ${v.ptr}`);
          return;
        }
        const binop = s.op.endsWith("=") ? s.op.slice(0, -1) : s.op;
        if (!["+", "-", "*", "/", "%"].includes(binop)) { this.fail(s.loc, `assignment operator \`${s.op}\``); return; }
        if (v.ty !== "i64" && v.ty !== "f64") { this.fail(s.loc, `assignment operator \`${s.op}\` on \`${v.ty}\``); return; }
        const loaded = this.fresh("t");
        this.emit(`${loaded} = load ${llTy}, ptr ${v.ptr}`);
        const res = this.arith(binop, { ty: v.ty, op: loaded }, val, s.loc);
        if (!res) return;
        this.emit(`store ${llTy} ${res.op}, ptr ${v.ptr}`);
        return;
      }
      case "expr": {
        this.emitExpr(s.expr);
        return;
      }
      case "return": {
        this.emitReturn(s.value, s.loc);
        return;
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
        if (!v) return;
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
      case "forEach": {
        const suf = elemSuffix(s.iterable.ty);
        if (!suf) { this.fail(s.loc, `for loop over \`${s.iterable.ty}\``); return; }
        const it = this.emitExpr(s.iterable);
        if (!it) return;
        const iptr = `%v_${++this.tmp}`;
        this.emitAlloca(`${iptr} = alloca i64`);
        this.emit(`store i64 0, ptr ${iptr}`);
        const condL = this.label("each_cond");
        const bodyL = this.label("each_body");
        const incL = this.label("each_inc");
        const endL = this.label("each_end");
        this.emit(`br label %${condL}`);
        this.emitLabel(condL);
        this.terminated = false;
        const cur = this.fresh("t");
        this.emit(`${cur} = load i64, ptr ${iptr}`);
        const len = this.callRet("i64", "n_list_len", [`ptr ${it.op}`]);
        const cmp = this.fresh("t");
        this.emit(`${cmp} = icmp slt i64 ${cur}, ${len}`);
        this.emit(`br i1 ${cmp}, label %${bodyL}, label %${endL}`);
        this.emitLabel(bodyL);
        this.terminated = false;
        const idx = this.fresh("t");
        this.emit(`${idx} = load i64, ptr ${iptr}`);
        const elem = this.loadElem(suf, it.op, idx);
        const lv = this.allocVar(s.name, s.elemTy);
        if (!lv) return;
        this.emit(`store ${llvmType(s.elemTy)} ${elem.op}, ptr ${lv.ptr}`);
        this.loops.push({ brk: endL, cont: incL });
        this.emitBlock(s.body);
        this.loops.pop();
        if (!this.terminated) this.emit(`br label %${incL}`);
        this.emitLabel(incL);
        this.terminated = false;
        const inc = this.fresh("t");
        this.emit(`${inc} = load i64, ptr ${iptr}`);
        const next = this.fresh("t");
        this.emit(`${next} = add i64 ${inc}, 1`);
        this.emit(`store i64 ${next}, ptr ${iptr}`);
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
    const rt = this.returnType;
    const llRt = llvmType(rt);
    if (!llRt) { this.fail(loc, `return type \`${rt}\``); return; }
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
    this.emit(`ret ${llRt} ${c.op}`);
    this.terminated = true;
  }

  arith(op: string, l: Val, r: Val, loc: Loc): Val | null {
    if (l.ty === "str" || r.ty === "str") {
      if (op === "+") {
        const ls = this.toStringVal(l, loc);
        if (!ls) return null;
        const rs = this.toStringVal(r, loc);
        if (!rs) return null;
        return { ty: "str", op: this.callRet("ptr", "n_str_concat", [`ptr ${ls.op}`, `ptr ${rs.op}`]) };
      }
      if (op === "==" || op === "!=") {
        if (l.ty !== "str" || r.ty !== "str") { this.fail(loc, `operator \`${op}\` on text and \`${l.ty === "str" ? r.ty : l.ty}\``); return null; }
        const eq = this.callRet("i64", "n_str_eq", [`ptr ${l.op}`, `ptr ${r.op}`]);
        const t = this.fresh("t");
        this.emit(`${t} = icmp ${op === "==" ? "ne" : "eq"} i64 ${eq}, 0`);
        return { ty: "bool", op: t };
      }
      this.fail(loc, `operator \`${op}\` on text`);
      return null;
    }
    if (l.ty === "f64" || r.ty === "f64") {
      if (!llvmType(l.ty) || !llvmType(r.ty) || l.ty === "bool" || r.ty === "bool") {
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
    if (op === "/" || op === "%") {
      // Check for zero, then do the division inline so LLVM can fold constants and strength-reduce.
      const zero = this.fresh("t");
      this.emit(`${zero} = icmp eq i64 ${r.op}, 0`);
      const failL = this.label(op === "/" ? "div_zero" : "mod_zero");
      const okL = this.label("div_ok");
      this.emit(`br i1 ${zero}, label %${failL}, label %${okL}`);
      this.emitLabel(failL);
      this.emit(`call void @${op === "/" ? "n_div_fail" : "n_mod_fail"}()`);
      this.emit("unreachable");
      this.emitLabel(okL);
      this.terminated = false;
      this.emit(`${t} = ${op === "/" ? "sdiv" : "srem"} i64 ${l.op}, ${r.op}`);
      return { ty: "i64", op: t };
    }
    if (["+", "-", "*"].includes(op)) {
      const ins = { "+": "add", "-": "sub", "*": "mul" }[op]!;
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

  emitBuiltin(e: Extract<IrExpr, { kind: "call" }>): Val | null {
    if (e.name === "print" || e.name === "println" || e.name === "std.io.print" || e.name === "std.io.println") {
      return this.printCall(e.args, e.loc);
    }
    if (e.name === "len") {
      if (e.args.length !== 1) { this.fail(e.loc, `len with ${e.args.length} arguments`); return null; }
      const a = this.emitExpr(e.args[0]!);
      if (!a) return null;
      if (a.ty === "str") return { ty: "i64", op: this.callRet("i64", "n_str_len", [`ptr ${a.op}`]) };
      if (tyIsList(a.ty)) return { ty: "i64", op: this.callRet("i64", "n_list_len", [`ptr ${a.op}`]) };
      this.fail(e.loc, `len of \`${a.ty}\``);
      return null;
    }
    if (e.name === "str") {
      if (e.args.length !== 1) { this.fail(e.loc, `str with ${e.args.length} arguments`); return null; }
      const a = this.emitExpr(e.args[0]!);
      if (!a) return null;
      return this.toStringVal(a, e.loc);
    }
    this.fail(e.loc, `call \`${e.name}\``);
    return null;
  }

  emitListMethod(e: Extract<IrExpr, { kind: "call" }>): Val | null {
    const callee = e.callee;
    if (!callee || callee.kind !== "member") { this.fail(e.loc, `call \`${e.name}\``); return null; }
    const objTy = callee.object.ty;
    const suf = elemSuffix(objTy);
    if (!suf) { this.fail(e.loc, `list method \`${e.name}\` on \`${objTy}\``); return null; }
    const obj = this.emitExpr(callee.object);
    if (!obj) return null;
    const method = e.name.startsWith("list.") ? e.name.slice(5) : e.name;
    if (method === "len") return { ty: "i64", op: this.callRet("i64", "n_list_len", [`ptr ${obj.op}`]) };
    if (method === "push") {
      const a = this.emitExpr(e.args[0]!);
      if (!a) return null;
      const val = this.coerce(a, tyListElem(objTy));
      this.pushElem(suf, obj.op, val);
      return { ty: "void", op: "" };
    }
    if (method === "pop") {
      if (suf === "b") {
        const raw = this.callRet("i64", "n_list_pop_b", [`ptr ${obj.op}`]);
        const c = this.fresh("t");
        this.emit(`${c} = icmp ne i64 ${raw}, 0`);
        return { ty: "bool", op: c };
      }
      const fn = suf === "i" ? "n_list_pop_i" : suf === "f" ? "n_list_pop_f" : "n_list_pop_p";
      const ret = suf === "i" ? "i64" : suf === "f" ? "double" : "ptr";
      return { ty: tyListElem(objTy), op: this.callRet(ret, fn, [`ptr ${obj.op}`]) };
    }
    this.fail(e.loc, `list method \`${method}\``);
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
      case "str": {
        const { g, len } = this.internStr(e.value);
        return { ty: "str", op: this.callRet("ptr", "n_str_lit", [`ptr ${g}`, `i64 ${len}`]) };
      }
      case "local": {
        const v = this.vars.get(e.name);
        if (!v) { this.fail(e.loc, `reference to \`${e.name}\``); return null; }
        const llTy = llvmType(v.ty);
        if (!llTy) { this.fail(e.loc, `reference to type \`${v.ty}\``); return null; }
        const t = this.fresh("t");
        this.emit(`${t} = load ${llTy}, ptr ${v.ptr}`);
        return { ty: v.ty, op: t };
      }
      case "member": {
        if (e.resolved === "len") {
          const obj = this.emitExpr(e.object);
          if (!obj) return null;
          if (obj.ty === "str") return { ty: "i64", op: this.callRet("i64", "n_str_len", [`ptr ${obj.op}`]) };
          if (tyIsList(obj.ty)) return { ty: "i64", op: this.callRet("i64", "n_list_len", [`ptr ${obj.op}`]) };
          this.fail(e.loc, `member \`${e.name}\` on \`${obj.ty}\``);
          return null;
        }
        this.fail(e.loc, `member \`${e.name}\``);
        return null;
      }
      case "binary": {
        const l = this.emitExpr(e.left);
        if (!l) return null;
        const r = this.emitExpr(e.right);
        if (!r) return null;
        return this.arith(e.op, l, r, e.loc);
      }
      case "unary": {
        if (e.op === "mut" || e.op === "move") return this.emitExpr(e.expr);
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
        if (e.resolved === "builtin") return this.emitBuiltin(e);
        if (e.resolved === "listMethod") return this.emitListMethod(e);
        if (e.resolved === "func") {
          const callee = this.ctx.moduleFns.get(e.name);
          if (!callee) { this.fail(e.loc, `call \`${e.name}\``); return null; }
          const retTy = llvmType(callee.returnType);
          if (!retTy) { this.fail(e.loc, `return type \`${callee.returnType}\``); return null; }
          const argOps: string[] = [];
          for (let i = 0; i < e.args.length; i++) {
            const a = this.emitExpr(e.args[i]!);
            if (!a) return null;
            const p = callee.params[i];
            const want = p?.ty ?? a.ty;
            const wantLl = llvmType(want);
            if (!wantLl) { this.fail(e.loc, `parameter type \`${want}\``); return null; }
            const c = this.coerce(a, want);
            argOps.push(`${wantLl} ${c.op}`);
          }
          if (callee.returnType === "void") {
            this.emit(`call void ${llName(callee.name)}(${argOps.join(", ")})`);
            return { ty: "void", op: "" };
          }
          const t = this.fresh("t");
          this.emit(`${t} = call ${retTy} ${llName(callee.name)}(${argOps.join(", ")})`);
          return { ty: callee.returnType, op: t };
        }
        this.fail(e.loc, `call \`${e.name}\``);
        return null;
      }
      case "index": {
        const suf = elemSuffix(e.object.ty);
        if (!suf) { this.fail(e.loc, `index of \`${e.object.ty}\``); return null; }
        const obj = this.emitExpr(e.object);
        if (!obj) return null;
        const idxV = this.emitExpr(e.index);
        if (!idxV) return null;
        const idx = this.coerce(idxV, "i64");
        return this.loadElem(suf, obj.op, idx.op);
      }
      case "array": {
        const suf = elemSuffix(e.ty);
        if (!suf) { this.fail(e.loc, `list type \`${e.ty}\``); return null; }
        const listOp = this.callRet("ptr", "n_list_new", [`i64 ${elemSize(e.ty)}`]);
        for (const it of e.items) {
          const v = this.emitExpr(it);
          if (!v) return null;
          const val = this.coerce(v, tyListElem(e.ty));
          this.pushElem(suf, listOp, val);
        }
        return { ty: e.ty, op: listOp };
      }
      default:
        this.fail(e.loc, `expression \`${e.kind}\``);
        return null;
    }
  }
}

function sig(fn: IrFunction): string {
  const ret = llvmType(fn.returnType) ?? "i64";
  const ps = fn.params.map((p, i) => `${llvmType(p.ty) ?? "i64"} %a${i}`);
  return `${ret} ${llName(fn.name)}(${ps.join(", ")})`;
}

const RUNTIME_DECLS = [
  "declare i32 @printf(ptr, ...)",
  "declare void @n_div_fail()",
  "declare void @n_mod_fail()",
  "declare ptr @n_str_lit(ptr, i64)",
  "declare ptr @n_str_concat(ptr, ptr)",
  "declare ptr @n_from_i64(i64)",
  "declare ptr @n_from_f64(double)",
  "declare ptr @n_from_bool(i64)",
  "declare i64 @n_str_len(ptr)",
  "declare i64 @n_str_eq(ptr, ptr)",
  "declare ptr @n_list_new(i64)",
  "declare i64 @n_list_len(ptr)",
  "declare void @n_list_push_i(ptr, i64)",
  "declare void @n_list_push_f(ptr, double)",
  "declare void @n_list_push_b(ptr, i64)",
  "declare void @n_list_push_p(ptr, ptr)",
  "declare i64 @n_list_get_i(ptr, i64)",
  "declare double @n_list_get_f(ptr, i64)",
  "declare i64 @n_list_get_b(ptr, i64)",
  "declare ptr @n_list_get_p(ptr, i64)",
  "declare void @n_list_set_i(ptr, i64, i64)",
  "declare void @n_list_set_f(ptr, i64, double)",
  "declare void @n_list_set_b(ptr, i64, i64)",
  "declare void @n_list_set_p(ptr, i64, ptr)",
  "declare i64 @n_list_pop_i(ptr)",
  "declare double @n_list_pop_f(ptr)",
  "declare i64 @n_list_pop_b(ptr)",
  "declare ptr @n_list_pop_p(ptr)",
];

/** Lower the typed IR to LLVM IR text for the supported subset (scalars, text, lists). */
export function lowerToLlvm(mod: IrModule, opts: { file?: string } = {}): LlvmResult {
  const file = opts.file ?? "<input>";
  const ctx: GlobalCtx = { file, diags: [], moduleFns: new Map(), strIds: new Map(), globals: [] };
  const byName = ctx.moduleFns;
  for (const f of mod.functions) if (!byName.has(f.name)) byName.set(f.name, f);

  const body: string[] = [];
  const externDecls: string[] = [];
  const declared = new Set<string>();

  for (const fn of mod.functions) {
    if (!llvmType(fn.returnType)) {
      ctx.diags.push({
        code: "E160", severity: "error",
        message: `The LLVM backend does not support return type \`${fn.returnType}\` yet.`,
        file, line: fn.loc.line || 1, column: fn.loc.col || 1, phase: "build",
        fix: "Build with the C backend (`--target c`) or use `--emit c`.",
      });
      continue;
    }
    for (const p of fn.params) {
      if (!llvmType(p.ty)) {
        ctx.diags.push({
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
        const ret = llvmType(fn.returnType) ?? "i64";
        const ps = fn.params.map((p) => llvmType(p.ty) ?? "i64").join(", ");
        externDecls.push(`declare ${ret} ${llName(fn.name)}(${ps})`);
      }
      continue;
    }
    const em = new FnEmitter(ctx);
    em.returnType = fn.returnType;
    for (let i = 0; i < fn.params.length; i++) {
      const p = fn.params[i]!;
      const llTy = llvmType(p.ty) ?? "i64";
      const ptr = `%v_a${i}`;
      em.emitAlloca(`${ptr} = alloca ${llTy}`);
      em.emit(`store ${llTy} %a${i}, ptr ${ptr}`);
      em.vars.set(p.name, { ptr, ty: p.ty });
    }
    em.emitBlock(fn.body);
    if (!em.terminated) {
      if (fn.returnType === "void") em.emit("ret void");
      else em.emit("unreachable");
    }
    body.push(`define ${sig(fn)} {`);
    body.push("entry:");
    body.push(...em.allocas);
    body.push(...em.lines);
    body.push("}");
    body.push("");
  }

  const out: string[] = [];
  out.push(`; Noctis typed IR -> LLVM IR (edition ${mod.edition}, memory ${mod.memoryMode})`);
  out.push(`; Backend: LLVM (experimental) for i64, f64, bool, str, print, len, and lists of i64/f64/bool/str`);
  out.push("");
  out.push("; libc output formats");
  out.push(cstrGlobal(".fmt_i64", "%lld"));
  out.push(cstrGlobal(".fmt_f64", "%.15g"));
  out.push(cstrGlobal(".fmt_str", "%s"));
  out.push(cstrGlobal(".fmt_slice", "%.*s"));
  out.push(cstrGlobal(".fmt_space", " "));
  out.push(cstrGlobal(".fmt_nl", "\n"));
  out.push(cstrGlobal(".lit_true", "true"));
  out.push(cstrGlobal(".lit_false", "false"));
  if (ctx.globals.length) {
    out.push("");
    out.push("; text literals");
    out.push(...ctx.globals);
  }
  out.push("");
  out.push(...RUNTIME_DECLS);
  if (externDecls.length) {
    out.push("");
    out.push(...externDecls);
  }
  out.push("");
  out.push(...body);
  return { ok: ctx.diags.length === 0, ll: out.join("\n"), diagnostics: ctx.diags };
}
