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
  const bytes = new TextEncoder().encode(s);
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
  /** Proved non-negative i64 value (for `for i in 0..n` counters the body never assigns, literals). */
  nonneg?: boolean;
}

function isNonNegIntLit(value: string): boolean {
  const t = value.trim().replace(/_/g, "");
  try {
    return BigInt(t) >= 0n;
  } catch {
    return false;
  }
}

/**
 * Whether `e` contains a call that could change a list's length: any user function,
 * method, list method, or std call. Builtins (`print`, `len`, `str`, ...) cannot.
 */
function exprHasCall(e: IrExpr): boolean {
  switch (e.kind) {
    case "call":
      if (e.resolved !== "builtin") return true;
      return e.args.some(exprHasCall);
    case "unary":
      return exprHasCall(e.expr);
    case "binary":
      return exprHasCall(e.left) || exprHasCall(e.right);
    case "index":
      return exprHasCall(e.object) || exprHasCall(e.index);
    case "member":
      return exprHasCall(e.object);
    case "array":
      return e.items.some(exprHasCall);
    default:
      return false;
  }
}

/** If `e` is `len(xs)` or `xs.len` on a local list `xs`, return `xs`. */
function lenOfLocal(e: IrExpr): string | null {
  if (e.kind === "call" && e.name === "len" && e.args.length === 1 && e.args[0]!.kind === "local") return e.args[0]!.name;
  if (e.kind === "member" && e.resolved === "len" && e.object.kind === "local") return e.object.name;
  return null;
}

function stmtExprs(s: IrStmt): IrExpr[] {
  switch (s.kind) {
    case "let": return s.init ? [s.init] : [];
    case "assign": return [s.target, s.value];
    case "expr": return [s.expr];
    case "return": return s.value ? [s.value] : [];
    case "if": return [s.cond];
    case "while": return [s.cond];
    case "forRange": return [s.start, s.end];
    case "forEach": return [s.iterable];
    case "fail": return s.value ? [s.value] : [];
    case "defer": return stmtExprs(s.stmt);
    default: return [];
  }
}

/** Sound check for `for i in 0..len(xs)`: the body has no call and never assigns `i` or `xs`. */
function blockKeepsListLength(b: IrBlock, counter: string, list: string): boolean {
  for (const s of b.stmts) {
    if (stmtExprs(s).some(exprHasCall)) return false;
    if (s.kind === "assign") {
      if (s.target.kind === "local" && (s.target.name === counter || s.target.name === list)) return false;
      if (s.target.kind === "index" && s.target.object.kind === "local" && s.target.object.name === counter) return false;
    }
    if (s.kind === "if") {
      if (!blockKeepsListLength(s.then, counter, list)) return false;
      if (s.else && !blockKeepsListLength(s.else, counter, list)) return false;
    } else if (s.kind === "while" || s.kind === "forEach" || s.kind === "block" || s.kind === "unchecked" || s.kind === "arena") {
      if (!blockKeepsListLength(s.body, counter, list)) return false;
    } else if (s.kind === "forRange") {
      if (!blockKeepsListLength(s.body, counter, list)) return false;
    } else if (s.kind === "defer") {
      if (s.stmt.kind === "assign" && s.stmt.target.kind === "local" && (s.stmt.target.name === counter || s.stmt.target.name === list)) return false;
    }
  }
  return true;
}

/** Whether `body` (including nested blocks) assigns the local `name`. */
function blockAssignsName(b: IrBlock, name: string): boolean {
  for (const s of b.stmts) {
    if (s.kind === "assign" && s.target.kind === "local" && s.target.name === name) return true;
    if (s.kind === "if") {
      if (blockAssignsName(s.then, name)) return true;
      if (s.else && blockAssignsName(s.else, name)) return true;
    } else if (s.kind === "while" || s.kind === "forEach" || s.kind === "block" || s.kind === "unchecked" || s.kind === "arena") {
      if (blockAssignsName(s.body, name)) return true;
    } else if (s.kind === "forRange") {
      if (s.name !== name && blockAssignsName(s.body, name)) return true;
    } else if (s.kind === "defer") {
      const inner = s.stmt;
      if (inner.kind === "assign" && inner.target.kind === "local" && inner.target.name === name) return true;
    }
  }
  return false;
}

class FnEmitter {
  lines: string[] = [];
  allocas: string[] = [];
  tmp = 0;
  labelN = 0;
  vars = new Map<string, { ptr: string; ty: Ty }>();
  /** i64 locals currently proved non-negative (cleared when the body may assign them). */
  nonnegVars = new Set<string>();
  /** "counter|list" pairs proved in range: `for i in 0..len(list)` with a body that cannot change len. */
  safeIndex = new Set<string>();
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
      this.fail({ line: 1, col: 1, endCol: 2 }, `type \`${ty}\``);
      return null;
    }
    const ptr = `%v_${++this.tmp}`;
    this.emitAlloca(`${ptr} = alloca ${llTy}`);
    const v = { ptr, ty };
    this.vars.set(name, v);
    return v;
  }

  internStr(value: string): { g: string; len: number; nstr: string } {
    let id = this.ctx.strIds.get(value);
    const len = new TextEncoder().encode(value).length;
    if (id === undefined) {
      id = this.ctx.strIds.size;
      this.ctx.strIds.set(value, id);
      this.ctx.globals.push(cstrGlobal(`.str.${id}`, value));
      this.ctx.globals.push(
        `@.nstr.${id} = private unnamed_addr constant { i64, ptr } { i64 ${len}, ptr @.str.${id} }, align 8`,
      );
    }
    return { g: `@.str.${id}`, len, nstr: `@.nstr.${id}` };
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

  /** Length field (offset 0) of NStr / NList. Both are non-null values in the IR. */
  listLenOp(listOp: string): string {
    const t = this.fresh("t");
    this.emit(`${t} = load i64, ptr ${listOp}, align 8`);
    return t;
  }

  strLenOp(strOp: string): string {
    const t = this.fresh("t");
    this.emit(`${t} = load i64, ptr ${strOp}, align 8`);
    return t;
  }

  /** `getelementptr` to field 1 (cap), 2 (esize), or 3 (data) of NList { i64 len, i64 cap, i64 esize, ptr data }. */
  listField(listOp: string, index: number): string {
    const p = this.fresh("t");
    this.emit(`${p} = getelementptr inbounds { i64, i64, i64, ptr }, ptr ${listOp}, i32 0, i32 ${index}`);
    return p;
  }

  /** Address of element `idxOp` in the list data array (no bounds check). */
  elemAddr(listOp: string, idxOp: string, suf: string): string {
    const dp = this.listField(listOp, 3);
    const data = this.fresh("t");
    this.emit(`${data} = load ptr, ptr ${dp}, align 8`);
    let off = idxOp;
    if (suf !== "b") {
      off = this.fresh("t");
      this.emit(`${off} = shl i64 ${idxOp}, 3`);
    }
    const addr = this.fresh("t");
    this.emit(`${addr} = getelementptr inbounds i8, ptr ${data}, i64 ${off}`);
    return addr;
  }

  /** Trap unless 0 <= idxOp < len. Unsigned compare catches negative indices. */
  boundsCheck(listOp: string, idxOp: string): void {
    const len = this.listLenOp(listOp);
    const inb = this.fresh("t");
    this.emit(`${inb} = icmp ult i64 ${idxOp}, ${len}`);
    const okL = this.label("idx_ok");
    const failL = this.label("idx_fail");
    this.emit(`br i1 ${inb}, label %${okL}, label %${failL}`);
    this.emitLabel(failL);
    this.emit(`call void @n_list_oob_fail()`);
    this.emit(`unreachable`);
    this.emitLabel(okL);
  }

  /** Inline element load. `checked` is false only when the caller proved the index in range (for-in). */
  loadElem(suf: string, listOp: string, idxOp: string, checked = true): Val {
    if (checked) this.boundsCheck(listOp, idxOp);
    const addr = this.elemAddr(listOp, idxOp, suf);
    if (suf === "i") {
      const t = this.fresh("t");
      this.emit(`${t} = load i64, ptr ${addr}, align 8`);
      return { ty: "i64", op: t };
    }
    if (suf === "f") {
      const t = this.fresh("t");
      this.emit(`${t} = load double, ptr ${addr}, align 8`);
      return { ty: "f64", op: t };
    }
    if (suf === "b") {
      const b = this.fresh("t");
      this.emit(`${b} = load i8, ptr ${addr}, align 1`);
      const c = this.fresh("t");
      this.emit(`${c} = icmp ne i8 ${b}, 0`);
      return { ty: "bool", op: c };
    }
    const t = this.fresh("t");
    this.emit(`${t} = load ptr, ptr ${addr}, align 8`);
    return { ty: "str", op: t };
  }

  /** Inline push: check len < cap, grow only when full, store the element and bump len. */
  pushElem(suf: string, listOp: string, val: Val): void {
    const len = this.listLenOp(listOp);
    const cap = this.fresh("t");
    this.emit(`${cap} = load i64, ptr ${this.listField(listOp, 1)}, align 8`);
    const room = this.fresh("t");
    this.emit(`${room} = icmp slt i64 ${len}, ${cap}`);
    const storeL = this.label("push_store");
    const growL = this.label("push_grow");
    this.emit(`br i1 ${room}, label %${storeL}, label %${growL}`);
    this.emitLabel(growL);
    const need = this.fresh("t");
    this.emit(`${need} = add i64 ${len}, 1`);
    this.emit(`call void @__n_list_grow(ptr ${listOp}, i64 ${need})`);
    this.emit(`br label %${storeL}`);
    this.emitLabel(storeL);
    const addr = this.elemAddr(listOp, len, suf);
    if (suf === "i") this.emit(`store i64 ${val.op}, ptr ${addr}, align 8`);
    else if (suf === "f") this.emit(`store double ${val.op}, ptr ${addr}, align 8`);
    else if (suf === "b") {
      const b = this.fresh("t");
      this.emit(`${b} = zext i1 ${val.op} to i8`);
      this.emit(`store i8 ${b}, ptr ${addr}, align 1`);
    } else this.emit(`store ptr ${val.op}, ptr ${addr}, align 8`);
    const next = this.fresh("t");
    this.emit(`${next} = add i64 ${len}, 1`);
    this.emit(`store i64 ${next}, ptr ${listOp}, align 8`);
  }

  /** Inline element store. `checked` is false only when the loop proof showed the index in range. */
  storeElem(suf: string, listOp: string, idxOp: string, val: Val, checked = true): void {
    if (checked) this.boundsCheck(listOp, idxOp);
    const addr = this.elemAddr(listOp, idxOp, suf);
    if (suf === "i") this.emit(`store i64 ${val.op}, ptr ${addr}, align 8`);
    else if (suf === "f") this.emit(`store double ${val.op}, ptr ${addr}, align 8`);
    else if (suf === "b") {
      const b = this.fresh("t");
      this.emit(`${b} = zext i1 ${val.op} to i8`);
      this.emit(`store i8 ${b}, ptr ${addr}, align 1`);
    } else this.emit(`store ptr ${val.op}, ptr ${addr}, align 8`);
  }

  /** Inline pop: trap on empty, decrement len, load the last element. */
  popElem(suf: string, listOp: string): Val {
    const len = this.listLenOp(listOp);
    const nonempty = this.fresh("t");
    this.emit(`${nonempty} = icmp sgt i64 ${len}, 0`);
    const okL = this.label("pop_ok");
    const failL = this.label("pop_fail");
    this.emit(`br i1 ${nonempty}, label %${okL}, label %${failL}`);
    this.emitLabel(failL);
    this.emit(`call void @n_list_pop_fail()`);
    this.emit(`unreachable`);
    this.emitLabel(okL);
    const newlen = this.fresh("t");
    this.emit(`${newlen} = sub i64 ${len}, 1`);
    this.emit(`store i64 ${newlen}, ptr ${listOp}, align 8`);
    const addr = this.elemAddr(listOp, newlen, suf);
    if (suf === "i") {
      const t = this.fresh("t");
      this.emit(`${t} = load i64, ptr ${addr}, align 8`);
      return { ty: "i64", op: t };
    }
    if (suf === "f") {
      const t = this.fresh("t");
      this.emit(`${t} = load double, ptr ${addr}, align 8`);
      return { ty: "f64", op: t };
    }
    if (suf === "b") {
      const b = this.fresh("t");
      this.emit(`${b} = load i8, ptr ${addr}, align 1`);
      const c = this.fresh("t");
      this.emit(`${c} = icmp ne i8 ${b}, 0`);
      return { ty: "bool", op: c };
    }
    const t = this.fresh("t");
    this.emit(`${t} = load ptr, ptr ${addr}, align 8`);
    return { ty: "str", op: t };
  }

  emitStmt(s: IrStmt): void {
    switch (s.kind) {
      case "let": {
        const llTy = llvmType(s.ty);
        if (!llTy) { this.fail(s.loc, `type \`${s.ty}\``); return; }
        const v = this.allocVar(s.name, s.ty);
        if (!v) return;
        this.nonnegVars.delete(s.name);
        if (s.init) {
          const iv = this.emitExpr(s.init);
          if (!iv) return;
          const c = this.coerce(iv, s.ty);
          this.emit(`store ${llTy} ${c.op}, ptr ${v.ptr}`);
          if (s.ty === "i64" && c.nonneg) this.nonnegVars.add(s.name);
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
          const safe =
            s.target.object.kind === "local" && s.target.index.kind === "local" &&
            this.safeIndex.has(`${s.target.index.name}|${s.target.object.name}`);
          this.storeElem(suf, obj.op, idx.op, val, !safe);
          return;
        }
        if (s.target.kind !== "local") { this.fail(s.loc, `assignment to ${s.target.kind}`); return; }
        const v = this.vars.get(s.target.name);
        if (!v) { this.fail(s.loc, `assignment to unknown name \`${s.target.name}\``); return; }
        this.nonnegVars.delete(s.target.name);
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
        this.nonnegVars.delete(s.name);
        const start = this.emitExpr(s.start);
        if (!start) return;
        this.emit(`store i64 ${start.op}, ptr ${v.ptr}`);
        // Proof for the loop body: a counter that starts at a non-negative literal and is
        // never assigned in the body stays >= 0 while the signed `i < end` condition holds.
        const counterNonneg = start.nonneg === true && !blockAssignsName(s.body, s.name);
        const lenList = lenOfLocal(s.end);
        const rangeSafe = counterNonneg && lenList !== null && blockKeepsListLength(s.body, s.name, lenList);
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
        const hadNonneg = this.nonnegVars.has(s.name);
        const safeKey = rangeSafe ? `${s.name}|${lenList}` : "";
        const hadSafe = safeKey !== "" && this.safeIndex.has(safeKey);
        if (counterNonneg) this.nonnegVars.add(s.name);
        if (safeKey !== "") this.safeIndex.add(safeKey);
        this.emitBlock(s.body);
        if (safeKey !== "" && !hadSafe) this.safeIndex.delete(safeKey);
        this.nonnegVars.delete(s.name);
        if (hadNonneg && !counterNonneg) this.nonnegVars.add(s.name);
        this.loops.pop();
        if (!this.terminated) this.emit(`br label %${incL}`);
        this.emitLabel(incL);
        this.terminated = false;
        const inc = this.fresh("t");
        this.emit(`${inc} = load i64, ptr ${v.ptr}`);
        const next = this.fresh("t");
        this.emit(`${next} = add nsw i64 ${inc}, 1`);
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
        const len = this.listLenOp(it.op);
        const cmp = this.fresh("t");
        this.emit(`${cmp} = icmp slt i64 ${cur}, ${len}`);
        this.emit(`br i1 ${cmp}, label %${bodyL}, label %${endL}`);
        this.emitLabel(bodyL);
        this.terminated = false;
        const idx = this.fresh("t");
        this.emit(`${idx} = load i64, ptr ${iptr}`);
        // The condition proved 0 <= idx < len; no bounds check is needed here.
        const elem = this.loadElem(suf, it.op, idx, false);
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
        this.emit(`${next} = add nsw i64 ${inc}, 1`);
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
      // When both operands are proved non-negative, unsigned div/rem gives the same answer and
      // lets LLVM use the shorter unsigned magic multiply.
      const zero = this.fresh("t");
      const unsigned = l.nonneg === true && r.nonneg === true;
      this.emit(`${zero} = icmp eq i64 ${r.op}, 0`);
      const failL = this.label(op === "/" ? "div_zero" : "mod_zero");
      const okL = this.label("div_ok");
      this.emit(`br i1 ${zero}, label %${failL}, label %${okL}`);
      this.emitLabel(failL);
      this.emit(`call void @${op === "/" ? "n_div_fail" : "n_mod_fail"}()`);
      this.emit("unreachable");
      this.emitLabel(okL);
      this.terminated = false;
      const instr = op === "/" ? (unsigned ? "udiv" : "sdiv") : unsigned ? "urem" : "srem";
      this.emit(`${t} = ${instr} i64 ${l.op}, ${r.op}`);
      return { ty: "i64", op: t, nonneg: true };
    }
    if (["+", "-", "*"].includes(op)) {
      // `nsw` matches the C backend (signed int64_t arithmetic, overflow is undefined),
      // and lets LLVM prove loop indices non-negative and fold range checks.
      const ins = { "+": "add", "-": "sub", "*": "mul" }[op]!;
      this.emit(`${t} = ${ins} nsw i64 ${l.op}, ${r.op}`);
      const nonneg = op === "-" ? false : l.nonneg === true && r.nonneg === true;
      return { ty: "i64", op: t, nonneg };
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
      if (a.ty === "str") return { ty: "i64", op: this.strLenOp(a.op) };
      if (tyIsList(a.ty)) return { ty: "i64", op: this.listLenOp(a.op) };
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
    if (method === "len") return { ty: "i64", op: this.listLenOp(obj.op) };
    if (method === "push") {
      const a = this.emitExpr(e.args[0]!);
      if (!a) return null;
      const val = this.coerce(a, tyListElem(objTy));
      this.pushElem(suf, obj.op, val);
      return { ty: "void", op: "" };
    }
    if (method === "pop") return this.popElem(suf, obj.op);
    this.fail(e.loc, `list method \`${method}\``);
    return null;
  }

  emitExpr(e: IrExpr): Val | null {
    switch (e.kind) {
      case "int":
        return { ty: "i64", op: e.value, nonneg: isNonNegIntLit(e.value) };
      case "float":
        return { ty: "f64", op: e.value.includes(".") || e.value.includes("e") || e.value.includes("E") ? e.value : e.value + ".0" };
      case "bool":
        return { ty: "bool", op: e.value ? "true" : "false" };
      case "str": {
        const { nstr } = this.internStr(e.value);
        return { ty: "str", op: nstr };
      }
      case "local": {
        const v = this.vars.get(e.name);
        if (!v) { this.fail(e.loc, `reference to \`${e.name}\``); return null; }
        const llTy = llvmType(v.ty);
        if (!llTy) { this.fail(e.loc, `reference to type \`${v.ty}\``); return null; }
        const t = this.fresh("t");
        this.emit(`${t} = load ${llTy}, ptr ${v.ptr}`);
        return { ty: v.ty, op: t, nonneg: v.ty === "i64" && this.nonnegVars.has(e.name) };
      }
      case "member": {
        if (e.resolved === "len") {
          const obj = this.emitExpr(e.object);
          if (!obj) return null;
          if (obj.ty === "str") return { ty: "i64", op: this.strLenOp(obj.op) };
          if (tyIsList(obj.ty)) return { ty: "i64", op: this.listLenOp(obj.op) };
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
            this.emit(`${t} = sub nsw i64 0, ${v.op}`);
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
        const safe =
          e.object.kind === "local" && e.index.kind === "local" &&
          this.safeIndex.has(`${e.index.name}|${e.object.name}`);
        return this.loadElem(suf, obj.op, idx.op, !safe);
      }
      case "array": {
        const suf = elemSuffix(e.ty);
        if (!suf) { this.fail(e.loc, `list type \`${e.ty}\``); return null; }
        const listOp = this.callRet("ptr", "__n_list_new", [`i64 ${elemSize(e.ty)}`]);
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
  "declare ptr @malloc(i64)",
  "declare ptr @realloc(ptr, i64)",
  "declare ptr @memcpy(ptr, ptr, i64)",
  "declare i32 @memcmp(ptr, ptr, i64)",
  "declare i32 @snprintf(ptr, i64, ptr, ...)",
  "declare void @n_div_fail() #1",
  "declare void @n_mod_fail() #1",
  "declare void @n_oom() #1",
  "declare void @n_list_oob_fail() #1",
  "declare void @n_list_pop_fail() #1",
];

/**
 * Runtime helpers defined in the same LLVM module as the program and marked
 * `alwaysinline`, so clang inlines them at -O1..-O3. List layout is
 * { i64 len, i64 cap, i64 esize, ptr data }; text layout is { i64 len, ptr data }.
 * Only failures (div/mod by zero, out of range, empty pop, out of memory) call
 * the C shim.
 */
const RT_HELPERS = `
; ---- runtime helpers (same module, alwaysinline) ----
define internal ptr @__n_str_new(ptr %data, i64 %len) #0 {
entry:
  %s = call ptr @malloc(i64 16)
  %snull = icmp eq ptr %s, null
  br i1 %snull, label %oom, label %ok

oom:
  call void @n_oom()
  unreachable

ok:
  %n1 = add i64 %len, 1
  %d = call ptr @malloc(i64 %n1)
  %dnull = icmp eq ptr %d, null
  br i1 %dnull, label %oom2, label %copy

oom2:
  call void @n_oom()
  unreachable

copy:
  %has = icmp sgt i64 %len, 0
  br i1 %has, label %do_copy, label %after_copy

do_copy:
  %m = call ptr @memcpy(ptr %d, ptr %data, i64 %len)
  br label %after_copy

after_copy:
  %nulp = getelementptr inbounds i8, ptr %d, i64 %len
  store i8 0, ptr %nulp, align 1
  store i64 %len, ptr %s, align 8
  %dp = getelementptr inbounds { i64, ptr }, ptr %s, i32 0, i32 1
  store ptr %d, ptr %dp, align 8
  ret ptr %s
}

define internal ptr @n_str_concat(ptr %a, ptr %b) #0 {
entry:
  %al = load i64, ptr %a, align 8
  %bl = load i64, ptr %b, align 8
  %adp = getelementptr inbounds { i64, ptr }, ptr %a, i32 0, i32 1
  %ad = load ptr, ptr %adp, align 8
  %bdp = getelementptr inbounds { i64, ptr }, ptr %b, i32 0, i32 1
  %bd = load ptr, ptr %bdp, align 8
  %total = add i64 %al, %bl
  %s = call ptr @malloc(i64 16)
  %snull = icmp eq ptr %s, null
  br i1 %snull, label %oom, label %ok

oom:
  call void @n_oom()
  unreachable

ok:
  %n1 = add i64 %total, 1
  %d = call ptr @malloc(i64 %n1)
  %dnull = icmp eq ptr %d, null
  br i1 %dnull, label %oom2, label %copy

oom2:
  call void @n_oom()
  unreachable

copy:
  %ha = icmp sgt i64 %al, 0
  br i1 %ha, label %copya, label %after_a

copya:
  %m1 = call ptr @memcpy(ptr %d, ptr %ad, i64 %al)
  br label %after_a

after_a:
  %doff = getelementptr inbounds i8, ptr %d, i64 %al
  %hb = icmp sgt i64 %bl, 0
  br i1 %hb, label %copyb, label %after_b

copyb:
  %m2 = call ptr @memcpy(ptr %doff, ptr %bd, i64 %bl)
  br label %after_b

after_b:
  %nulp = getelementptr inbounds i8, ptr %d, i64 %total
  store i8 0, ptr %nulp, align 1
  store i64 %total, ptr %s, align 8
  %dp = getelementptr inbounds { i64, ptr }, ptr %s, i32 0, i32 1
  store ptr %d, ptr %dp, align 8
  ret ptr %s
}

define internal ptr @n_from_i64(i64 %v) #0 {
entry:
  %buf = alloca [32 x i8], align 1
  %bp = getelementptr inbounds [32 x i8], ptr %buf, i32 0, i32 0
  %n = call i32 (ptr, i64, ptr, ...) @snprintf(ptr %bp, i64 32, ptr @.fmt_i64, i64 %v)
  %n64 = sext i32 %n to i64
  %r = call ptr @__n_str_new(ptr %bp, i64 %n64)
  ret ptr %r
}

define internal ptr @n_from_f64(double %v) #0 {
entry:
  %buf = alloca [64 x i8], align 1
  %bp = getelementptr inbounds [64 x i8], ptr %buf, i32 0, i32 0
  %n = call i32 (ptr, i64, ptr, ...) @snprintf(ptr %bp, i64 64, ptr @.fmt_f64, double %v)
  %n64 = sext i32 %n to i64
  %r = call ptr @__n_str_new(ptr %bp, i64 %n64)
  ret ptr %r
}

define internal ptr @n_from_bool(i64 %v) #0 {
entry:
  %c = icmp ne i64 %v, 0
  %p = select i1 %c, ptr @.lit_true, ptr @.lit_false
  %len = select i1 %c, i64 4, i64 5
  %r = call ptr @__n_str_new(ptr %p, i64 %len)
  ret ptr %r
}

define internal i64 @n_str_eq(ptr %a, ptr %b) #0 {
entry:
  %al = load i64, ptr %a, align 8
  %bl = load i64, ptr %b, align 8
  %ne = icmp ne i64 %al, %bl
  br i1 %ne, label %ret0, label %same

ret0:
  ret i64 0

same:
  %zero = icmp eq i64 %al, 0
  br i1 %zero, label %ret1, label %cmp

ret1:
  ret i64 1

cmp:
  %adp = getelementptr inbounds { i64, ptr }, ptr %a, i32 0, i32 1
  %ad = load ptr, ptr %adp, align 8
  %bdp = getelementptr inbounds { i64, ptr }, ptr %b, i32 0, i32 1
  %bd = load ptr, ptr %bdp, align 8
  %r = call i32 @memcmp(ptr %ad, ptr %bd, i64 %al)
  %eq = icmp eq i32 %r, 0
  %res = zext i1 %eq to i64
  ret i64 %res
}

define internal ptr @__n_list_new(i64 %esize) #0 {
entry:
  %l = call ptr @malloc(i64 32)
  %null = icmp eq ptr %l, null
  br i1 %null, label %oom, label %ok

oom:
  call void @n_oom()
  unreachable

ok:
  store i64 0, ptr %l, align 8
  %capp = getelementptr inbounds { i64, i64, i64, ptr }, ptr %l, i32 0, i32 1
  store i64 0, ptr %capp, align 8
  %eszp = getelementptr inbounds { i64, i64, i64, ptr }, ptr %l, i32 0, i32 2
  store i64 %esize, ptr %eszp, align 8
  %dp = getelementptr inbounds { i64, i64, i64, ptr }, ptr %l, i32 0, i32 3
  store ptr null, ptr %dp, align 8
  ret ptr %l
}

define internal void @__n_list_grow(ptr %l, i64 %need) #0 {
entry:
  %capp = getelementptr inbounds { i64, i64, i64, ptr }, ptr %l, i32 0, i32 1
  %cap0 = load i64, ptr %capp, align 8
  %is0 = icmp eq i64 %cap0, 0
  %dbl = mul i64 %cap0, 2
  %cap1 = select i1 %is0, i64 8, i64 %dbl
  br label %loop

loop:
  %cap = phi i64 [ %cap1, %entry ], [ %capn, %loop ]
  %lt = icmp slt i64 %cap, %need
  %capn = mul i64 %cap, 2
  br i1 %lt, label %loop, label %done

done:
  %dp = getelementptr inbounds { i64, i64, i64, ptr }, ptr %l, i32 0, i32 3
  %old = load ptr, ptr %dp, align 8
  %eszp = getelementptr inbounds { i64, i64, i64, ptr }, ptr %l, i32 0, i32 2
  %esz = load i64, ptr %eszp, align 8
  %bytes = mul i64 %cap, %esz
  %newd = call ptr @realloc(ptr %old, i64 %bytes)
  %dnull = icmp eq ptr %newd, null
  br i1 %dnull, label %oom, label %ok

oom:
  call void @n_oom()
  unreachable

ok:
  store ptr %newd, ptr %dp, align 8
  store i64 %cap, ptr %capp, align 8
  ret void
}

attributes #0 = { alwaysinline }
attributes #1 = { noreturn noinline cold }
`;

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
  out.push(RT_HELPERS);
  if (externDecls.length) {
    out.push("");
    out.push(...externDecls);
  }
  out.push("");
  out.push(...body);
  return { ok: ctx.diags.length === 0, ll: out.join("\n"), diagnostics: ctx.diags };
}
