import { Diagnostic, diag, Program, Expr, Stmt, Ty, tyIsList } from "./types.ts";
import { Sema, FuncInfo, UNKNOWN } from "./sema.ts";

export interface WasmGenOptions {
  file?: string;
}

export interface WasmGenResult {
  wasm?: Uint8Array;
  diagnostics: Diagnostic[];
}

const I32 = 0x7f;
const I64 = 0x7e;
const F64 = 0x7c;

const IMP_PRINT_I64 = 0;
const IMP_PRINT_F64 = 1;
const IMP_PRINT_BOOL = 2;
const IMP_PRINT_STR = 3;
const IMP_PRINT_NL = 4;
const IMP_PRINT_SPACE = 5;
const NUM_IMPORTS = 6;
const DATA_START = 1024;

function uleb(n: number | bigint): number[] {
  let v = BigInt(n);
  const out: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) b |= 0x80;
    out.push(b);
  } while (v !== 0n);
  return out;
}

function sleb(n: bigint): number[] {
  const out: number[] = [];
  let v = n;
  let more = true;
  while (more) {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) more = false;
    else b |= 0x80;
    out.push(b);
  }
  return out;
}

function f64Bytes(v: number): number[] {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, v, true);
  return [...new Uint8Array(buf)];
}

function section(id: number, content: number[]): number[] {
  return [id, ...uleb(content.length), ...content];
}

function vec(items: number[][]): number[] {
  const out: number[] = [...uleb(items.length)];
  for (const it of items) out.push(...it);
  return out;
}

function nameBytes(s: string): number[] {
  const b = [...new TextEncoder().encode(s)];
  return [...uleb(b.length), ...b];
}

interface FuncBody {
  typeIdx: number;
  locals: number[];
  code: number[];
}

class WasmGen {
  private diags: Diagnostic[] = [];
  private types: { params: number[]; result: number[] }[] = [];
  private typeMap = new Map<string, number>();
  private fnIdx = new Map<string, number>();
  private funcs: { fn: FuncInfo; typeIdx: number }[] = [];
  private strings = new Map<string, { addr: number; len: number }>();
  private dataBytes: number[] = [];
  private nextAddr = DATA_START;
  private importedTypes: number[] = [];

  private code: number[] = [];
  private locals: number[] = [];
  private scopes: Map<string, { idx: number; ty: Ty }>[] = [];
  private ctrl: ("if" | "breakBlock" | "continueLoop")[] = [];
  private retTy: Ty = "void";
  private paramCount = 0;
  private scratch = -1;
  private curName = "";
  private curFile: string;

  constructor(private program: Program, private sema: Sema, private opts: WasmGenOptions = {}) {
    this.curFile = opts.file ?? "<input>";
  }

  private unsupported(loc: { line: number; col: number; endCol: number; file?: string }, what: string): void {
    this.diags.push(diag("E090", `${what} is not supported in the browser playground.`, loc, "Run this program with the native compiler: `noctis run file.noct`.", "type"));
  }

  private tyIdx(params: number[], result: number[]): number {
    const key = params.join(",") + "->" + result.join(",");
    const found = this.typeMap.get(key);
    if (found !== undefined) return found;
    const idx = this.types.length;
    this.types.push({ params, result });
    this.typeMap.set(key, idx);
    return idx;
  }

  private valtype(t: Ty): number | null {
    if (t === "i64") return I64;
    if (t === "f64") return F64;
    if (t === "bool" || t === "str" || t === "cstr") return I32;
    if (this.sema.enums.has(t)) return I64;
    return null;
  }

  run(): WasmGenResult {
    // Imports get type indices 0..5 and function indices 0..5.
    this.importedTypes = [
      this.tyIdx([I64], []),
      this.tyIdx([F64], []),
      this.tyIdx([I32], []),
      this.tyIdx([I32, I32], []),
      this.tyIdx([], []),
      this.tyIdx([], []),
    ];

    for (const d of this.program.decls) {
      if (d.kind === "class" || d.kind === "struct") {
        this.unsupported(d.loc, `A ${d.kind}`);
      }
    }

    for (const fn of this.sema.funcs.values()) {
      const d = fn.decl;
      if (d.isExtern) {
        this.unsupported(d.loc, `The C function \`${d.name}\``);
        continue;
      }
      const paramVts: number[] = [];
      let ok = true;
      fn.params.forEach((p, i) => {
        const vt = this.valtype(p);
        if (vt === null) {
          this.unsupported(d.params[i]?.loc ?? d.loc, `The type \`${p}\` in \`${d.name}\``);
          ok = false;
        } else paramVts.push(vt);
      });
      let resVts: number[] = [];
      if (fn.returnType !== "void") {
        const vt = this.valtype(fn.returnType);
        if (vt === null) {
          this.unsupported(d.loc, `The return type \`${fn.returnType}\` of \`${d.name}\``);
          ok = false;
        } else resVts = [vt];
      }
      if (!ok) continue;
      if (d.name === "main" && d.params.length > 0) {
        this.unsupported(d.loc, "A `main` function with parameters");
        continue;
      }
      const typeIdx = this.tyIdx(paramVts, resVts);
      this.fnIdx.set(d.name, NUM_IMPORTS + this.funcs.length);
      this.funcs.push({ fn, typeIdx });
    }

    const bodies: FuncBody[] = this.funcs.map(({ fn, typeIdx }) => this.genFunc(fn, typeIdx));

    let mainIndex: number | undefined;
    const mainFn = this.sema.funcs.get("main");
    if (mainFn) mainIndex = this.fnIdx.get("main");
    if (this.diags.length === 0 && mainIndex === undefined) {
      this.diags.push(diag("E090", "The browser playground needs a `main` function.", { line: 1, col: 1, endCol: 1, file: this.curFile }, "Add `main { ... }` to the program.", "type"));
    }

    const wasm = this.assemble(bodies, mainIndex);
    return { wasm, diagnostics: this.diags };
  }

  private assemble(bodies: FuncBody[], mainIndex: number | undefined): Uint8Array {
    const out: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

    // Type section
    out.push(...section(1, vec(this.types.map((t) => [0x60, ...vec(t.params.map((p) => [p])), ...vec(t.result.map((r) => [r]))]))));

    // Import section
    const importNames = ["print_i64", "print_f64", "print_bool", "print_str", "print_nl", "print_space"];
    out.push(...section(2, vec(importNames.map((n, i) => [...nameBytes("env"), ...nameBytes(n), 0x00, ...uleb(this.importedTypes[i]!)]))));

    // Function section
    out.push(...section(3, vec(bodies.map((b) => uleb(b.typeIdx)))));

    // Memory section
    const endAddr = DATA_START + this.dataBytes.length;
    const pages = Math.max(1, Math.ceil(endAddr / 65536));
    out.push(...section(5, vec([[0x00, ...uleb(pages)]])));

    // Export section
    const exports: number[][] = [[...nameBytes("memory"), 0x02, ...uleb(0)]];
    if (mainIndex !== undefined) exports.push([...nameBytes("main"), 0x00, ...uleb(mainIndex)]);
    out.push(...section(7, vec(exports)));

    // Code section
    out.push(...section(10, vec(bodies.map((b) => {
      const localDecls: number[][] = [];
      for (const vt of b.locals) localDecls.push([1, vt]);
      const bodyBytes = [...vec(localDecls), ...b.code, 0x0b];
      return [...uleb(bodyBytes.length), ...bodyBytes];
    }))));

    // Data section
    if (this.dataBytes.length > 0) {
      out.push(...section(11, vec([[
        0x00,
        0x41, ...sleb(BigInt(DATA_START)),
        0x0b,
        ...uleb(this.dataBytes.length),
        ...this.dataBytes,
      ]])));
    }
    return new Uint8Array(out);
  }

  // ---------- function body ----------

  private genFunc(fn: FuncInfo, typeIdx: number): FuncBody {
    this.code = [];
    this.locals = [];
    this.scopes = [new Map()];
    this.ctrl = [];
    this.retTy = fn.returnType;
    this.curName = fn.name;
    this.paramCount = fn.decl.params.length;
    this.scratch = -1;
    fn.decl.params.forEach((p, i) => {
      const ty = fn.params[i] ?? "i64";
      this.scopes[0]!.set(p.name, { idx: i, ty });
    });
    this.genStmts(fn.decl.body.stmts);
    if (this.retTy !== "void") this.zero(this.retTy);
    return { typeIdx, locals: this.locals, code: this.code };
  }

  private newLocal(ty: Ty): number {
    const vt = this.valtype(ty) ?? I64;
    this.locals.push(vt);
    return this.paramCount + this.locals.length - 1;
  }

  private getScratch(): number {
    if (this.scratch < 0) this.scratch = this.newLocal("bool");
    return this.scratch;
  }

  private i32c(v: number): void { this.code.push(0x41, ...sleb(BigInt(v))); }
  private i64c(v: bigint): void { this.code.push(0x42, ...sleb(v)); }
  private localGet(idx: number): void { this.code.push(0x20, ...uleb(idx)); }
  private localSet(idx: number): void { this.code.push(0x21, ...uleb(idx)); }
  private call(idx: number): void { this.code.push(0x10, ...uleb(idx)); }
  private br(depth: number): void { this.code.push(0x0c, ...uleb(depth)); }
  private brIf(depth: number): void { this.code.push(0x0d, ...uleb(depth)); }

  private zero(ty: Ty): void {
    if (ty === "f64") this.code.push(0x44, ...f64Bytes(0));
    else if (ty === "bool" || ty === "str" || ty === "cstr") this.i32c(0);
    else this.i64c(0n);
  }

  private pushScope(): void { this.scopes.push(new Map()); }
  private popScope(): void { this.scopes.pop(); }

  private lookup(name: string): { idx: number; ty: Ty } | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const v = this.scopes[i]!.get(name);
      if (v) return v;
    }
    return undefined;
  }

  private exprTy(e: Expr): Ty {
    return this.sema.exprTy.get(e) ?? UNKNOWN;
  }

  private depthTo(kind: "if" | "breakBlock" | "continueLoop"): number {
    for (let i = this.ctrl.length - 1; i >= 0; i--) {
      if (this.ctrl[i] === kind) return this.ctrl.length - 1 - i;
    }
    return -1;
  }

  private genStmts(stmts: Stmt[]): void {
    for (const s of stmts) this.genStmt(s);
  }

  private genStmt(s: Stmt): void {
    switch (s.kind) {
      case "let": {
        let ty = s.ty ?? (s.value ? this.exprTy(s.value) : "i64");
        if (ty === "void") return;
        if (ty === UNKNOWN) ty = "i64";
        if (this.valtype(ty) === null) {
          this.unsupported(s.loc, `A variable of type \`${ty}\``);
          return;
        }
        if (s.value) this.genCoerced(s.value, ty);
        else this.zero(ty);
        const idx = this.newLocal(ty);
        this.localSet(idx);
        this.scopes[this.scopes.length - 1]!.set(s.name, { idx, ty });
        return;
      }
      case "assign": {
        if (s.target.kind !== "ident") {
          this.unsupported(s.loc, "This kind of assignment");
          return;
        }
        const v = this.lookup(s.target.name);
        if (!v) { this.unsupported(s.loc, "This assignment"); return; }
        if (s.op === "=") {
          this.genCoerced(s.value, v.ty);
          this.localSet(v.idx);
          return;
        }
        if (v.ty === "str") { this.unsupported(s.loc, "Joining text with `+=`"); return; }
        this.localGet(v.idx);
        this.genCoerced(s.value, v.ty);
        const ch = s.op[0]!;
        if (v.ty === "f64") {
          const op = ch === "+" ? 0xa0 : ch === "-" ? 0xa1 : ch === "*" ? 0xa2 : 0xa3;
          this.code.push(op);
        } else {
          if (ch === "%") this.unsupported(s.loc, "`%=` in the browser playground");
          const op = ch === "+" ? 0x7c : ch === "-" ? 0x7d : ch === "*" ? 0x7e : 0x7f;
          this.code.push(op);
        }
        this.localSet(v.idx);
        return;
      }
      case "expr": {
        const ty = this.exprTy(s.expr);
        this.genExpr(s.expr);
        if (ty !== "void") this.code.push(0x1a);
        return;
      }
      case "return": {
        if (s.value && this.retTy !== "void") this.genCoerced(s.value, this.retTy);
        else if (s.value) { this.genExpr(s.value); this.code.push(0x1a); }
        this.code.push(0x0f);
        return;
      }
      case "if": {
        this.genCoerced(s.cond, "bool");
        this.code.push(0x04, 0x40);
        this.ctrl.push("if");
        this.pushScope();
        this.genStmts(s.then.stmts);
        this.popScope();
        if (s.else) {
          this.code.push(0x05);
          if (s.else.kind === "block") {
            this.pushScope();
            this.genStmts(s.else.stmts);
            this.popScope();
          } else {
            this.genStmt(s.else);
          }
        }
        this.code.push(0x0b);
        this.ctrl.pop();
        return;
      }
      case "while": {
        this.code.push(0x02, 0x40);
        this.ctrl.push("breakBlock");
        this.code.push(0x03, 0x40);
        this.ctrl.push("continueLoop");
        this.genCoerced(s.cond, "bool");
        this.code.push(0x45);
        this.brIf(this.depthTo("breakBlock"));
        this.pushScope();
        this.genStmts(s.body.stmts);
        this.popScope();
        this.br(this.depthTo("continueLoop"));
        this.code.push(0x0b);
        this.ctrl.pop();
        this.code.push(0x0b);
        this.ctrl.pop();
        return;
      }
      case "forRange": {
        const idx = this.newLocal("i64");
        const endL = this.newLocal("i64");
        this.genCoerced(s.start, "i64");
        this.localSet(idx);
        this.genCoerced(s.end, "i64");
        this.localSet(endL);
        this.code.push(0x02, 0x40);
        this.ctrl.push("breakBlock");
        this.code.push(0x03, 0x40);
        this.ctrl.push("continueLoop");
        this.localGet(idx);
        this.localGet(endL);
        this.code.push(0x53);
        this.code.push(0x45);
        this.brIf(this.depthTo("breakBlock"));
        this.pushScope();
        this.scopes[this.scopes.length - 1]!.set(s.varName, { idx, ty: "i64" });
        this.genStmts(s.body.stmts);
        this.popScope();
        this.localGet(idx);
        this.i64c(1n);
        this.code.push(0x7c);
        this.localSet(idx);
        this.br(this.depthTo("continueLoop"));
        this.code.push(0x0b);
        this.ctrl.pop();
        this.code.push(0x0b);
        this.ctrl.pop();
        return;
      }
      case "forEach":
        this.unsupported(s.loc, "A `for ... in` loop over a list");
        return;
      case "break": {
        const d = this.depthTo("breakBlock");
        if (d < 0) this.unsupported(s.loc, "`break` outside a loop");
        else this.br(d);
        return;
      }
      case "continue": {
        const d = this.depthTo("continueLoop");
        if (d < 0) this.unsupported(s.loc, "`continue` outside a loop");
        else this.br(d);
        return;
      }
      case "fail": {
        this.code.push(0x00);
        return;
      }
      case "block": {
        this.pushScope();
        this.genStmts(s.body.stmts);
        this.popScope();
        return;
      }
    }
  }

  private genCoerced(e: Expr, expected: Ty): void {
    const actual = this.exprTy(e);
    if (expected === "f64" && actual === "i64") {
      this.genExpr(e);
      this.code.push(0xb9);
      return;
    }
    if (expected === "i64" && actual === "enum") {
      this.genExpr(e);
      return;
    }
    if (expected === "void") {
      this.genExpr(e);
      if (actual !== "void") this.code.push(0x1a);
      return;
    }
    if (expected === "f64" && (actual === UNKNOWN)) {
      this.genExpr(e);
      return;
    }
    this.genExpr(e);
  }

  private intern(s: string): { addr: number; len: number } {
    const existing = this.strings.get(s);
    if (existing) return existing;
    const bytes = [...new TextEncoder().encode(s)];
    this.nextAddr = (this.nextAddr + 3) & ~3;
    const addr = this.nextAddr;
    while (this.dataBytes.length < addr - DATA_START) this.dataBytes.push(0);
    this.dataBytes.push(bytes.length & 0xff, (bytes.length >> 8) & 0xff, (bytes.length >> 16) & 0xff, (bytes.length >> 24) & 0xff);
    this.dataBytes.push(...bytes);
    this.nextAddr = addr + 4 + bytes.length;
    const entry = { addr, len: bytes.length };
    this.strings.set(s, entry);
    return entry;
  }

  private genExpr(e: Expr): void {
    switch (e.kind) {
      case "int": {
        const raw = e.value.replace(/_/g, "");
        let v: bigint;
        try {
          v = BigInt.asIntN(64, raw.startsWith("0x") || raw.startsWith("0X") ? BigInt(raw) : BigInt(raw));
        } catch {
          v = 0n;
        }
        this.i64c(v);
        return;
      }
      case "float":
        this.code.push(0x44, ...f64Bytes(Number(e.value.replace(/_/g, "")) || 0));
        return;
      case "bool":
        this.i32c(e.value ? 1 : 0);
        return;
      case "str": {
        const s = this.intern(e.value);
        this.i32c(s.addr);
        return;
      }
      case "ident": {
        const res = this.sema.identRes.get(e);
        const v = this.lookup(e.name);
        if (v) { this.localGet(v.idx); return; }
        if (res?.kind === "local") { this.zero(res.ty); return; }
        this.unsupported(e.loc, `The name \`${e.name}\``);
        this.zero(this.exprTy(e));
        return;
      }
      case "member": {
        const res = this.sema.memberRes.get(e);
        if (res?.kind === "enumVariant") { this.i64c(BigInt(res.index)); return; }
        this.unsupported(e.loc, "Field access or member names");
        this.zero(this.exprTy(e));
        return;
      }
      case "index":
        this.unsupported(e.loc, "Indexing");
        this.zero(this.exprTy(e));
        return;
      case "structInit":
        this.unsupported(e.loc, "A struct literal");
        this.zero(this.exprTy(e));
        return;
      case "array":
        this.unsupported(e.loc, "A list literal");
        this.zero(this.exprTy(e));
        return;
      case "unary": {
        if (e.op === "mut" || e.op === "move") { this.genExpr(e.expr); return; }
        if (e.op === "!") { this.genExpr(e.expr); this.code.push(0x45); return; }
        const t = this.exprTy(e);
        if (t === "f64") { this.genExpr(e.expr); this.code.push(0x9a); return; }
        this.i64c(0n);
        this.genExpr(e.expr);
        this.code.push(0x7d);
        return;
      }
      case "binary": this.genBinary(e); return;
      case "call": this.genCall(e); return;
    }
  }

  private genBinary(e: Extract<Expr, { kind: "binary" }>): void {
    const op = e.op;
    const lt = this.exprTy(e.left);
    const rt = this.exprTy(e.right);
    const resultTy = this.exprTy(e);

    if (op === "&&" || op === "||") {
      this.genCoerced(e.left, "bool");
      this.code.push(0x04, I32);
      if (op === "&&") {
        this.genCoerced(e.right, "bool");
        this.code.push(0x05);
        this.i32c(0);
      } else {
        this.i32c(1);
        this.code.push(0x05);
        this.genCoerced(e.right, "bool");
      }
      this.code.push(0x0b);
      return;
    }

    if (op === "+" && resultTy === "str") {
      this.unsupported(e.loc, "Joining text with `+`");
      this.i32c(0);
      return;
    }

    if (op === "==" || op === "!=") {
      if (lt === "str" || rt === "str") {
        this.unsupported(e.loc, "Comparing text");
        this.i32c(0);
        return;
      }
      if (lt === "bool" || rt === "bool") {
        this.genCoerced(e.left, "bool");
        this.genCoerced(e.right, "bool");
        this.code.push(op === "==" ? 0x46 : 0x47);
        return;
      }
      const useF = lt === "f64" || rt === "f64";
      this.genCoerced(e.left, useF ? "f64" : "i64");
      this.genCoerced(e.right, useF ? "f64" : "i64");
      if (useF) this.code.push(op === "==" ? 0x61 : 0x62);
      else this.code.push(op === "==" ? 0x51 : 0x52);
      return;
    }

    if (["<", "<=", ">", ">="].includes(op)) {
      const useF = lt === "f64" || rt === "f64";
      this.genCoerced(e.left, useF ? "f64" : "i64");
      this.genCoerced(e.right, useF ? "f64" : "i64");
      if (useF) {
        this.code.push(op === "<" ? 0x63 : op === ">" ? 0x64 : op === "<=" ? 0x65 : 0x66);
      } else {
        this.code.push(op === "<" ? 0x53 : op === ">" ? 0x55 : op === "<=" ? 0x57 : 0x59);
      }
      return;
    }

    const useF = resultTy === "f64";
    if (op === "%" && useF) {
      this.unsupported(e.loc, "`%` on a float");
      this.i64c(0n);
      return;
    }
    this.genCoerced(e.left, useF ? "f64" : "i64");
    this.genCoerced(e.right, useF ? "f64" : "i64");
    if (useF) {
      this.code.push(op === "+" ? 0xa0 : op === "-" ? 0xa1 : op === "*" ? 0xa2 : 0xa3);
    } else {
      this.code.push(op === "+" ? 0x7c : op === "-" ? 0x7d : op === "*" ? 0x7e : op === "/" ? 0x7f : 0x81);
    }
  }

  private genPrint(args: Expr[]): void {
    args.forEach((a, i) => {
      if (i > 0) this.call(IMP_PRINT_SPACE);
      this.printValue(a);
    });
    this.call(IMP_PRINT_NL);
  }

  private printValue(a: Expr): void {
    if (a.kind === "unary" && (a.op === "mut" || a.op === "move")) { this.printValue(a.expr); return; }
    const t = this.exprTy(a);
    if (t === "i64" || (t !== "void" && this.sema.enums.has(t))) {
      this.genExpr(a);
      this.call(IMP_PRINT_I64);
      return;
    }
    if (t === "f64") {
      this.genExpr(a);
      this.call(IMP_PRINT_F64);
      return;
    }
    if (t === "bool") {
      this.genExpr(a);
      this.call(IMP_PRINT_BOOL);
      return;
    }
    if (t === "str") {
      if (a.kind === "str") {
        const s = this.intern(a.value);
        this.i32c(s.addr + 4);
        this.i32c(s.len);
        this.call(IMP_PRINT_STR);
        return;
      }
      const sc = this.getScratch();
      this.genExpr(a);
      this.localSet(sc);
      this.localGet(sc);
      this.i32c(4);
      this.code.push(0x6a);
      this.localGet(sc);
      this.code.push(0x28, 0x02, 0x00);
      this.call(IMP_PRINT_STR);
      return;
    }
    this.unsupported(a.loc, `Printing a value of type \`${t}\``);
    this.zero(t);
  }

  private genCall(e: Extract<Expr, { kind: "call" }>): void {
    const res = this.sema.callRes.get(e);
    if (!res) { this.zero(this.exprTy(e)); return; }
    if (res.kind === "builtin") {
      if (["print", "println", "std.io.print", "std.io.println"].includes(res.name)) {
        this.genPrint(e.args);
        return;
      }
      this.unsupported(e.loc, `The built-in \`${res.name}\``);
      this.zero(this.exprTy(e));
      return;
    }
    if (res.kind === "func") {
      const fn = this.sema.funcs.get(res.name);
      const idx = this.fnIdx.get(res.name);
      if (!fn || idx === undefined) {
        this.unsupported(e.loc, `The function \`${res.name}\``);
        this.zero(this.exprTy(e));
        return;
      }
      for (let i = 0; i < fn.params.length; i++) {
        const p = fn.params[i]!;
        const a = e.args[i];
        if (!a) { this.zero(p); continue; }
        if (this.valtype(p) === null) { this.unsupported(a.loc, `A value of type \`${p}\``); continue; }
        this.genCoerced(a, p);
      }
      this.call(idx);
      return;
    }
    this.unsupported(e.loc, "Methods, constructors, lists, and standard library calls other than print");
    this.zero(this.exprTy(e));
  }
}

export function generateWasm(program: Program, sema: Sema, opts: WasmGenOptions = {}): WasmGenResult {
  return new WasmGen(program, sema, opts).run();
}
