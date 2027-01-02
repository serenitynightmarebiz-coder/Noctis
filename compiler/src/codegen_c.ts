import {
  Diagnostic, diag, Program, Expr, Stmt, Ty, FuncDecl, Block, TestDecl, tyIsList, tyListElem,
} from "./types.ts";
import {
  Sema, FuncInfo, MethodInfo, UNKNOWN,
} from "./sema.ts";
import { RUNTIME_C } from "./runtime_c.ts";

export interface CGenOptions {
  file?: string;
  testMode?: boolean;
}

export interface CGenResult {
  code: string;
  diagnostics: Diagnostic[];
}

const C_ABI_TYPES = new Set(["i64", "f64", "bool", "cstr", "void"]);

function cIdent(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_");
}
const BINARY_OPS = ["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">="];

function cStr(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\r") out += "\\r";
    else if (c < 32 || c === 127) out += "\\" + c.toString(8).padStart(3, "0");
    else out += ch;
  }
  return out + '"';
}

export function cTy(t: Ty): string {
  switch (t) {
    case "i64": return "int64_t";
    case "f64": return "double";
    case "bool": return "bool";
    case "str": return "NStr*";
    case "cstr": return "const char*";
    case "raw": return "NRaw*";
    case "void": return "void";
    case UNKNOWN: return "int64_t";
  }
  if (tyIsList(t)) return "NList*";
  if (t.startsWith("NC_") || t.startsWith("NS_")) return t;
  return t;
}

function listKind(elem: Ty, sema: Sema): number {
  if (elem === "i64" || sema.enums.has(elem)) return 0;
  if (elem === "f64") return 1;
  if (elem === "bool") return 2;
  if (elem === "str") return 3;
  return 4;
}

class CGen {
  private lines: string[] = [];
  private ind = 0;
  private tmp = 0;
  private diags: Diagnostic[] = [];
  private scopes: Map<string, { c: string; ty: Ty }>[] = [];
  private used = new Set<string>();
  private blockEligible: Map<string, { mode: "arena" | "owned"; arena: string | null }> = new Map();
  private arrayArena: string | null = null;
  private cur: { retTy: Ty; selfOwner: string | null; selfKind: "class" | "struct" | null; name: string; file: string; isTest: boolean } | null = null;
  private allocFuncs = new Set<string>();
  private curAlloc = true;
  private inUnchecked = false;

  constructor(private program: Program, private sema: Sema, private opts: CGenOptions = {}) {
    this.computeAllocFuncs();
  }

  // A statement only needs a GC safe point when it can allocate or call code that might allocate.
  // Safe points stay at statement starts, so expression temporaries never need rooting.
  private pureCallName(name: string): boolean {
    return ["abs", "min", "max", "sqrt", "floor", "ceil", "round", "pow", "sin", "cos", "tan", "log", "log2", "log10", "exp", "now_ms", "alloc", "free", "raw_alloc", "raw_free"].includes(name);
  }

  private pureMemberName(name: string): boolean {
    return ["len", "pop", "now_ms"].includes(name) || this.pureCallName(name);
  }

  private scanFnAlloc(block: Block, info: { direct: boolean; calls: Set<string> }): void {
    const scanExpr = (e: Expr): void => {
      switch (e.kind) {
        case "str": case "array": info.direct = true; return;
        case "binary":
          if (e.op === "+" && this.exprTy(e) === "str") info.direct = true;
          scanExpr(e.left); scanExpr(e.right); return;
        case "unary": scanExpr(e.expr); return;
        case "structInit": for (const f of e.fields) scanExpr(f.value); return;
        case "index": scanExpr(e.object); scanExpr(e.index); return;
        case "member": scanExpr(e.object); return;
        case "call": {
          for (const a of e.args) scanExpr(a);
          if (e.callee.kind === "ident") {
            const name = e.callee.name;
            if (this.sema.funcs.has(name)) info.calls.add(name);
            else if (this.sema.classes.has(name)) info.direct = true;
            else if (name === "print" || this.pureCallName(name)) { /* no allocation */ }
            else info.direct = true;
          } else if (e.callee.kind === "member") {
            scanExpr(e.callee.object);
            if (!this.pureMemberName(e.callee.name)) info.direct = true;
          } else { scanExpr(e.callee); info.direct = true; }
          return;
        }
        default: return;
      }
    };
    const scanStmt = (st: Stmt): void => {
      switch (st.kind) {
        case "let":
          if (st.value) scanExpr(st.value);
          else { const ty = st.ty; if (ty && (ty === "str" || tyIsList(ty))) info.direct = true; }
          return;
        case "assign":
          if (st.op === "+=" && this.exprTy(st.target) === "str") info.direct = true;
          scanExpr(st.target); scanExpr(st.value); return;
        case "expr": scanExpr(st.expr); return;
        case "return": if (st.value) scanExpr(st.value); return;
        case "fail": if (st.value) scanExpr(st.value); return;
        case "if":
          scanExpr(st.cond); scanBlock(st.then);
          if (st.else) { if (st.else.kind === "block") scanBlock(st.else); else scanStmt(st.else); }
          return;
        case "while": scanExpr(st.cond); scanBlock(st.body); return;
        case "forRange": scanExpr(st.start); scanExpr(st.end); scanBlock(st.body); return;
        case "forEach": scanExpr(st.iterable); scanBlock(st.body); return;
        case "block": scanBlock(st.body); return;
        case "unchecked": scanBlock(st.body); return;
        case "arena": scanBlock(st.body); return;
        case "defer": return;
        default: return;
      }
    };
    const scanBlock = (b: Block): void => { for (const st of b.stmts) scanStmt(st); };
    scanBlock(block);
  }

  private computeAllocFuncs(): void {
    const direct = new Map<string, boolean>();
    const calls = new Map<string, Set<string>>();
    for (const [name, fn] of this.sema.funcs) {
      if (fn.decl.isExtern) { direct.set(name, true); calls.set(name, new Set()); continue; }
      const info = { direct: false, calls: new Set<string>() };
      this.scanFnAlloc(fn.decl.body, info);
      direct.set(name, info.direct); calls.set(name, info.calls);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const [name, set] of calls) {
        if (direct.get(name)) continue;
        for (const c of set) if (direct.get(c)) { direct.set(name, true); changed = true; break; }
      }
    }
    this.allocFuncs = new Set([...direct].filter(([, v]) => v).map(([k]) => k));
  }

  private bodyHasAlloc(stmts: Stmt[]): boolean {
    const scanExpr = (e: Expr): boolean => {
      if (e.kind === "call") {
        if (e.callee.kind === "ident" && e.callee.name === "alloc") return true;
        if (e.args.some(scanExpr)) return true;
      }
      if (e.kind === "binary") return scanExpr(e.left) || scanExpr(e.right);
      if (e.kind === "unary") return scanExpr(e.expr);
      if (e.kind === "index") return scanExpr(e.object) || scanExpr(e.index);
      if (e.kind === "structInit") return e.fields.some((f) => scanExpr(f.value));
      if (e.kind === "array") return e.items.some(scanExpr);
      if (e.kind === "member") return scanExpr(e.object);
      return false;
    };
    const scanStmt = (st: Stmt): boolean => {
      switch (st.kind) {
        case "let": return !!st.value && scanExpr(st.value);
        case "assign": return scanExpr(st.target) || scanExpr(st.value);
        case "expr": return scanExpr(st.expr);
        case "return": return !!st.value && scanExpr(st.value);
        case "fail": return !!st.value && scanExpr(st.value);
        case "if": return scanExpr(st.cond) || st.then.stmts.some(scanStmt) || (st.else ? (st.else.kind === "block" ? st.else.stmts.some(scanStmt) : scanStmt(st.else)) : false);
        case "while": return scanExpr(st.cond) || st.body.stmts.some(scanStmt);
        case "forRange": return scanExpr(st.start) || scanExpr(st.end) || st.body.stmts.some(scanStmt);
        case "forEach": return scanExpr(st.iterable) || st.body.stmts.some(scanStmt);
        case "block": case "unchecked": case "arena": return st.body.stmts.some(scanStmt);
        default: return false;
      }
    };
    return stmts.some(scanStmt);
  }

  private rawMode(): number {
    switch (this.sema.settings.allocator) {
      case "frame": return 1;
      case "pool": return 2;
      case "c": return 3;
      default: return 0;
    }
  }

  private modeSetup(): string {
    return `n_set_raw_mode(${this.rawMode()}, ${this.sema.settings.frameLimit}LL);`;
  }

  private exprMayAlloc(e: Expr | null | undefined): boolean {
    if (!e) return false;
    switch (e.kind) {
      case "str": case "array": return true;
      case "binary":
        if (e.op === "+" && this.exprTy(e) === "str") return true;
        return this.exprMayAlloc(e.left) || this.exprMayAlloc(e.right);
      case "unary": return this.exprMayAlloc(e.expr);
      case "structInit": return e.fields.some((f) => this.exprMayAlloc(f.value));
      case "index": return this.exprMayAlloc(e.object) || this.exprMayAlloc(e.index);
      case "member": return this.exprMayAlloc(e.object);
      case "call": {
        if (e.args.some((a) => this.exprMayAlloc(a))) return true;
        if (e.callee.kind === "ident") {
          const name = e.callee.name;
          if (this.sema.funcs.has(name)) return this.allocFuncs.has(name);
          if (this.sema.classes.has(name)) return true;
          if (name === "print" || this.pureCallName(name)) return false;
          return true;
        }
        if (e.callee.kind === "member") {
          if (this.exprMayAlloc(e.callee.object)) return true;
          return !this.pureMemberName(e.callee.name);
        }
        return true;
      }
      default: return false;
    }
  }

  private stmtMayAlloc(s: Stmt): boolean {
    switch (s.kind) {
      case "let": {
        if (s.value) return this.exprMayAlloc(s.value);
        const ty = s.ty;
        return !!ty && (ty === "str" || tyIsList(ty));
      }
      case "assign":
        if (s.op === "+=" && this.exprTy(s.target) === "str") return true;
        return this.exprMayAlloc(s.target) || this.exprMayAlloc(s.value);
      case "expr": return this.exprMayAlloc(s.expr);
      case "return": return this.exprMayAlloc(s.value);
      case "fail": return this.exprMayAlloc(s.value);
      case "if":
        return this.exprMayAlloc(s.cond) || s.then.stmts.some((x) => this.stmtMayAlloc(x)) ||
          (s.else ? (s.else.kind === "block" ? s.else.stmts.some((x) => this.stmtMayAlloc(x)) : this.stmtMayAlloc(s.else)) : false);
      case "while": return this.exprMayAlloc(s.cond) || s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "forRange": return this.exprMayAlloc(s.start) || this.exprMayAlloc(s.end) || s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "forEach": return this.exprMayAlloc(s.iterable) || s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "block": return s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "unchecked": return s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "arena": return s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "defer": return false;
      default: return false;
    }
  }

  private emit(s: string): void {
    this.lines.push("  ".repeat(this.ind) + s);
  }

  private fresh(prefix: string): string {
    return "_" + prefix + (++this.tmp);
  }

  private unique(base: string): string {
    let n = base;
    let k = 1;
    while (this.used.has(n)) n = `${base}_${++k}`;
    this.used.add(n);
    return n;
  }

  private exprTy(e: Expr): Ty {
    return this.sema.exprTy.get(e) ?? UNKNOWN;
  }

  private structName(name: string): string { return `NS_${name}`; }
  private className(name: string): string { return `NC_${name}`; }

  private ownType(t: Ty): string {
    if (t === UNKNOWN) return "int64_t";
    if (t === "raw") return "NRaw*";
    if (t === "Map") return "NMap*";
    if (tyIsList(t)) return "NList*";
    if (this.sema.structs.has(t)) return this.structName(t);
    if (this.sema.classes.has(t)) return this.className(t) + "*";
    if (this.sema.enums.has(t)) return "int64_t";
    return cTy(t);
  }

  private classOrder(): string[] {
    const order: string[] = [];
    const seen = new Set<string>();
    const visit = (name: string): void => {
      if (seen.has(name)) return;
      seen.add(name);
      const c = this.sema.classes.get(name);
      if (c?.parent) visit(c.parent);
      order.push(name);
    };
    for (const name of this.sema.classes.keys()) visit(name);
    return order;
  }

  private structOrder(): string[] {
    const order: string[] = [];
    const state = new Map<string, number>();
    const visit = (name: string): void => {
      const st = state.get(name) ?? 0;
      if (st === 2) return;
      if (st === 1) {
        const info = this.sema.structs.get(name)!;
        this.diags.push(diag("E031", `The struct \`${name}\` contains itself by value.`, info.decl.loc, "Use a class, or store the value in a list.", "type"));
        return;
      }
      state.set(name, 1);
      const info = this.sema.structs.get(name)!;
      for (const f of info.fields) if (this.sema.structs.has(f.ty)) visit(f.ty);
      state.set(name, 2);
      order.push(name);
    };
    for (const name of this.sema.structs.keys()) visit(name);
    return order;
  }

  private ownMethods(): { kind: "class" | "struct"; owner: string; m: MethodInfo }[] {
    const out: { kind: "class" | "struct"; owner: string; m: MethodInfo }[] = [];
    const seen = new Set<MethodInfo>();
    for (const [name, s] of this.sema.structs) {
      for (const m of s.methods.values()) {
        if (m.implOwner === name && !seen.has(m)) { seen.add(m); out.push({ kind: "struct", owner: name, m }); }
      }
    }
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name)!;
      for (const m of c.methods.values()) {
        if (m.implOwner === name && !seen.has(m)) { seen.add(m); out.push({ kind: "class", owner: name, m }); }
      }
      if (c.ctorOwn && !seen.has(c.ctorOwn)) {
        seen.add(c.ctorOwn);
        out.push({ kind: "class", owner: name, m: c.ctorOwn });
      }
    }
    return out;
  }

  private methodCName(m: MethodInfo): string {
    return `nm_${m.implOwner}_${cIdent(m.name)}`;
  }

  private methodParamsC(kind: "class" | "struct", owner: string, m: MethodInfo): string[] {
    const selfC = kind === "class" ? `${this.className(owner)}*` : `${this.structName(owner)}*`;
    const out = [`${selfC} self`];
    const hasSelf = m.decl.params.length > 0 && m.decl.params[0]!.name === "self";
    const declParams = hasSelf ? m.decl.params.slice(1) : m.decl.params;
    declParams.forEach((p, i) => {
      out.push(`${this.ownType(m.params[i] ?? "i64")} p_${p.name}`);
    });
    return out;
  }

  run(): CGenResult {
    this.lines.push(RUNTIME_C);
    this.emitTypedefs();
    this.emitVtableTypes();
    this.emitStructDefs();
    this.emitClassDefs();
    this.emitClassDescs();
    this.emitPrototypes();
    if (this.sema.settings.allocator === "custom" && this.sema.settings.freeFn) {
      this.emit(`static void n_custom_free_cleanup(NRaw ***slot) { if (slot && *slot) { nf_${this.sema.settings.freeFn}(**slot); **slot = NULL; *slot = NULL; } }`);
      this.emit("");
    }
    this.emitVtables();
    this.emitFunctions();
    this.emitMakes();
    if (this.opts.testMode) this.emitTestRunner();
    else this.emitMainWrapper();
    return { code: this.lines.join("\n") + "\n", diagnostics: this.diags };
  }

  private emitTypedefs(): void {
    for (const name of this.structOrder()) this.emit(`typedef struct ${this.structName(name)} ${this.structName(name)};`);
    for (const name of this.classOrder()) this.emit(`typedef struct ${this.className(name)} ${this.className(name)};`);
    this.emit("");
  }

  private emitVtableTypes(): void {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name)!;
      if (c.vtableOrder.length === 0) {
        this.emit(`typedef struct { int _unused; } NV_${name};`);
      } else {
        const slots = c.vtableOrder.map((m) => `void (*m_${cIdent(m)})(void);`);
        this.emit(`typedef struct { ${slots.join(" ")} } NV_${name};`);
      }
    }
    this.emit("");
  }

  private emitStructDefs(): void {
    for (const name of this.structOrder()) {
      const info = this.sema.structs.get(name)!;
      if (info.fields.length === 0) { this.emit(`struct ${this.structName(name)} { int _empty; };`); continue; }
      this.emit(`struct ${this.structName(name)} {`);
      this.ind++;
      for (const f of info.fields) this.emit(`${this.ownType(f.ty)} ${f.name};`);
      this.ind--;
      this.emit("};");
    }
    this.emit("");
  }

  private emitClassDefs(): void {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name)!;
      this.emit(`struct ${this.className(name)} {`);
      this.ind++;
      this.emit("void *vt;");
      for (const f of c.fields) this.emit(`${this.ownType(f.ty)} ${f.name};`);
      this.ind--;
      this.emit("};");
    }
    this.emit("");
  }

  private fieldOffsetExprs(t: Ty, base: string): string[] {
    if (this.isGcTy(t)) return [base];
    if (this.sema.structs.has(t)) {
      const info = this.sema.structs.get(t)!;
      const out: string[] = [];
      for (const f of info.fields) out.push(...this.fieldOffsetExprs(f.ty, `${base} + offsetof(${this.structName(t)}, ${f.name})`));
      return out;
    }
    return [];
  }

  private classPointerOffsets(name: string): string[] {
    const c = this.sema.classes.get(name)!;
    const out: string[] = [];
    for (const f of c.fields) out.push(...this.fieldOffsetExprs(f.ty, `offsetof(${this.className(name)}, ${f.name})`));
    return out;
  }

  private emitClassDescs(): void {
    for (const name of this.classOrder()) {
      const offs = this.classPointerOffsets(name);
      if (offs.length > 0) this.emit(`static const uint32_t ndesc_${name}[] = { ${offs.join(", ")} };`);
    }
    this.emit("");
  }

  private fnCName(d: FuncDecl): string {
    if (d.isExport || d.isExtern) return d.name;
    return `nf_${d.name}`;
  }

  private emitPrototypes(): void {
    for (const fn of this.sema.funcs.values()) {
      const d = fn.decl;
      const ret = this.ownType(fn.returnType);
      const params = d.params.map((p, i) => `${this.ownType(fn.params[i] ?? "i64")} p_${p.name}`);
      const sig = `(${params.length ? params.join(", ") : "void"})`;
      if (d.isExtern) this.emit(`extern ${ret} ${this.fnCName(d)}${sig};`);
      else if (d.isExport) this.emit(`${ret} ${this.fnCName(d)}${sig};`);
      else this.emit(`static ${ret} ${this.fnCName(d)}${sig};`);
    }
    for (const w of this.ownMethods()) {
      const ret = w.m.name === "new" ? "void" : this.ownType(w.m.returnType);
      this.emit(`static ${ret} ${this.methodCName(w.m)}(${this.methodParamsC(w.kind, w.owner, w.m).join(", ")});`);
    }
    for (const name of this.classOrder()) {
      const ctor = this.sema.effectiveCtor(name);
      const params = (ctor?.params ?? []).map((t, i) => `${this.ownType(t)} a${i}`);
      this.emit(`static ${this.className(name)}* nm_${name}_make(${params.length ? params.join(", ") : "void"});`);
    }
    const tests = this.program.decls.filter((d): d is TestDecl => d.kind === "test");
    if (this.opts.testMode) {
      tests.forEach((_t, i) => this.emit(`static void nt_${i}(void);`));
    }
    this.emit("");
  }

  private emitVtables(): void {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name)!;
      if (c.vtableOrder.length === 0) {
        this.emit(`static const NV_${name} nvt_${name} = { 0 };`);
        continue;
      }
      const slots = c.vtableOrder.map((m) => {
        const mi = c.methods.get(m)!;
        return `(void (*)(void))${this.methodCName(mi)}`;
      });
      this.emit(`static const NV_${name} nvt_${name} = { ${slots.join(", ")} };`);
    }
    this.emit("");
  }

  private emitFunctions(): void {
    for (const fn of this.sema.funcs.values()) {
      const d = fn.decl;
      if (d.isExtern) continue;
      const isStatic = !d.isExport;
      this.scopes = [new Map()];
      this.used = new Set();
      const params: string[] = [];
      const paramRoots: { c: string; ty: Ty }[] = [];
      d.params.forEach((p, i) => {
        const ty = fn.params[i] ?? "i64";
        const c = this.unique("p_" + p.name);
        this.scopes[0]!.set(p.name, { c, ty });
        params.push(`${this.ownType(ty)} ${c}`);
        paramRoots.push({ c, ty });
      });
      this.cur = { retTy: fn.returnType, selfOwner: null, selfKind: null, name: d.name, file: this.opts.file ?? "<input>", isTest: false };
      this.curAlloc = this.allocFuncs.has(d.name);
      this.emit(`${isStatic ? "static " : ""}${this.ownType(fn.returnType)} ${this.fnCName(d)}(${params.length ? params.join(", ") : "void"}) {`);
      this.ind++;
      for (const r of paramRoots) this.emitRoots(r.c, r.ty);
      if (this.sema.settings.allocator === "frame" && this.bodyHasAlloc(d.body.stmts)) this.emit(`N_FRAME(${this.fresh("frame")});`);
      this.genStmtsWithMap(d.body.stmts);
      this.ind--;
      this.emit("}");
      this.emit("");
    }
    for (const w of this.ownMethods()) {
      this.genMethod(w.kind, w.owner, w.m);
    }
    if (this.opts.testMode) {
      const tests = this.program.decls.filter((d): d is TestDecl => d.kind === "test");
      tests.forEach((t, i) => {
        this.scopes = [new Map()];
        this.used = new Set();
        this.cur = { retTy: "void", selfOwner: null, selfKind: null, name: t.name, file: this.opts.file ?? "<input>", isTest: true };
        this.curAlloc = true;
        this.emit(`static void nt_${i}(void) {`);
        this.ind++;
        if (this.sema.settings.allocator === "frame" && this.bodyHasAlloc(t.body.stmts)) this.emit(`N_FRAME(${this.fresh("frame")});`);
        this.genStmtsWithMap(t.body.stmts);
        this.ind--;
        this.emit("}");
        this.emit("");
      });
    }
  }

  private genMethod(kind: "class" | "struct", owner: string, m: MethodInfo): void {
    this.scopes = [new Map()];
    this.used = new Set();
    const hasSelf = m.decl.params.length > 0 && m.decl.params[0]!.name === "self";
    const declParams = hasSelf ? m.decl.params.slice(1) : m.decl.params;
    const params = ['self'];
    const sig = this.methodParamsC(kind, owner, m);
    const paramRoots: { c: string; ty: Ty }[] = [];
    declParams.forEach((p, i) => {
      const ty = m.params[i] ?? "i64";
      const c = this.unique("p_" + p.name);
      this.scopes[0]!.set(p.name, { c, ty });
      params.push(c);
      paramRoots.push({ c, ty });
    });
    const retTy = m.name === "new" ? "void" : m.returnType;
    this.cur = { retTy, selfOwner: owner, selfKind: kind, name: m.name, file: this.opts.file ?? "<input>", isTest: false };
    this.curAlloc = true;
    this.emit(`static ${this.ownType(retTy)} ${this.methodCName(m)}(${sig.join(", ")}) {`);
    this.ind++;
    if (kind === "class") this.emit(`N_ROOT(${this.fresh("root")}, self);`);
    else for (const p of this.gcLeafPaths(owner, "self", "->")) this.emit(`N_ROOT(${this.fresh("root")}, ${p});`);
    for (const r of paramRoots) this.emitRoots(r.c, r.ty);
    if (this.sema.settings.allocator === "frame" && this.bodyHasAlloc(m.decl.body.stmts)) this.emit(`N_FRAME(${this.fresh("frame")});`);
    this.genStmtsWithMap(m.decl.body.stmts);
    this.ind--;
    this.emit("}");
    this.emit("");
    void params;
  }

  private emitMakes(): void {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name)!;
      const ctor = this.sema.effectiveCtor(name);
      const params = (ctor?.params ?? []).map((t, i) => `${this.ownType(t)} a${i}`);
      this.emit(`static ${this.className(name)}* nm_${name}_make(${params.length ? params.join(", ") : "void"}) {`);
      this.ind++;
      const self = this.fresh("self");
      const offs = this.classPointerOffsets(name);
      const alloc = offs.length > 0
        ? `n_gc_alloc_desc(sizeof(${this.className(name)}), N_SCAN_DESC, ndesc_${name}, ${offs.length})`
        : `n_gc_alloc(sizeof(${this.className(name)}))`;
      this.emit(`${this.className(name)}* ${self} = (${this.className(name)}*)${alloc};`);
      this.emit(`N_ROOT(${this.fresh("root")}, ${self});`);
      this.emit(`${self}->vt = (void *)&nvt_${name};`);
      // Run a zero-argument base constructor automatically so base fields are set up.
      if (c.parent) {
        const baseCtor = this.sema.effectiveCtor(c.parent);
        if (c.ctorOwn && baseCtor && baseCtor.params.length === 0) {
          this.emit(`${this.methodCName(baseCtor)}((${this.className(baseCtor.implOwner)}*)${self});`);
        }
      }
      if (c.ctorOwn) {
        const args = c.ctorOwn.params.map((_t, i) => `a${i}`);
        this.emit(`${this.methodCName(c.ctorOwn)}(${[self, ...args].join(", ")});`);
      } else if (ctor) {
        const args = ctor.params.map((_t, i) => `a${i}`);
        this.emit(`${this.methodCName(ctor)}((${this.className(ctor.implOwner)}*)${self}${args.length ? ", " + args.join(", ") : ""});`);
      }
      this.emit(`return ${self};`);
      this.ind--;
      this.emit("}");
      this.emit("");
    }
  }

  private emitMainWrapper(): void {
    const main = this.sema.funcs.get("main");
    if (!main || main.decl.isExtern) return;
    if (main.decl.params.length > 0) return;
    const ret = main.returnType;
    this.emit("int main(int argc, char **argv) {");
    this.ind++;
    this.emit("n_init(argc, argv);");
    this.emit(this.modeSetup());
    if (ret === "void") {
      this.emit(`${this.fnCName(main.decl)}();`);
      this.emit("n_shutdown();");
      this.emit("return 0;");
    } else {
      this.emit(`${this.ownType(ret)} _rc = ${this.fnCName(main.decl)}();`);
      this.emit("n_shutdown();");
      this.emit("return (int)_rc;");
    }
    this.ind--;
    this.emit("}");
  }

  private emitTestRunner(): void {
    const tests = this.program.decls.filter((d): d is TestDecl => d.kind === "test");
    if (tests.length === 0) {
      this.emit("static const char *nt_names[] = { 0 };");
      this.emit("static void (*nt_fns[])(void) = { 0 };");
    } else {
      this.emit(`static const char *nt_names[] = { ${tests.map((t) => cStr(t.name)).join(", ")} };`);
      this.emit(`static void (*nt_fns[])(void) = { ${tests.map((_t, i) => `nt_${i}`).join(", ")} };`);
    }
    this.emit(`static const int nt_count = ${tests.length};`);
    this.emit("int main(int argc, char **argv) {");
    this.ind++;
    this.emit("n_init(argc, argv);");
    this.emit(this.modeSetup());
    this.emit('if (argc > 1 && strcmp(argv[1], "--list") == 0) {');
    this.ind++;
    this.emit('for (int i = 0; i < nt_count; i++) printf("%s\\n", nt_names[i]);');
    this.emit("n_shutdown();");
    this.emit("return 0;");
    this.ind--;
    this.emit("}");
    this.emit("if (argc > 1) {");
    this.ind++;
    this.emit("for (int i = 0; i < nt_count; i++) {");
    this.ind++;
    this.emit('if (strcmp(argv[1], nt_names[i]) == 0) { nt_fns[i](); n_shutdown(); return 0; }');
    this.ind--;
    this.emit("}");
    this.emit('fprintf(stderr, "noctis: no test named %s\\n", argv[1]);');
    this.emit("return 2;");
    this.ind--;
    this.emit("}");
    this.emit("for (int i = 0; i < nt_count; i++) {");
    this.ind++;
    this.emit("nt_fns[i]();");
    this.ind--;
    this.emit("}");
    this.emit("n_shutdown();");
    this.emit("return 0;");
    this.ind--;
    this.emit("}");
  }

  // ---------- GC roots, scope freeing, and loop arenas ----------

  private isGcTy(t: Ty): boolean {
    return t === "str" || t === "Map" || tyIsList(t) || this.sema.classes.has(t);
  }

  private gcLeafPaths(t: Ty, base: string, sep: "." | "->" = "."): string[] {
    if (this.isGcTy(t)) return [base];
    if (this.sema.structs.has(t)) {
      const info = this.sema.structs.get(t)!;
      const out: string[] = [];
      for (const f of info.fields) out.push(...this.gcLeafPaths(f.ty, `${base}${sep}${f.name}`, "."));
      return out;
    }
    return [];
  }

  private emitRoots(v: string, ty: Ty): void {
    for (const p of this.gcLeafPaths(ty, v)) this.emit(`N_ROOT(${this.fresh("root")}, ${p});`);
  }

  private isScalarListTy(ty: Ty): boolean {
    if (!tyIsList(ty)) return false;
    const e = tyListElem(ty);
    return e === "i64" || e === "f64" || e === "bool" || this.sema.enums.has(e);
  }

  // True when this block uses `name` in a way that lets the value escape or be reassigned.
  private nameEscapes(name: string, stmts: Stmt[], decl: Stmt): boolean {
    let bad = false;
    type Ctx = "value" | "methodObj" | "indexObj" | "iterable";
    const scanExpr = (e: Expr | null | undefined, ctx: Ctx = "value"): void => {
      if (!e || bad) return;
      switch (e.kind) {
        case "ident":
          if (e.name === name && ctx === "value") bad = true;
          return;
        case "member": {
          if (e.object.kind === "ident" && e.object.name === name) {
            if (e.name === "len") { scanExpr(e.object, "methodObj"); return; }
            bad = true; return;
          }
          scanExpr(e.object, "value");
          return;
        }
        case "call": {
          if (e.callee.kind === "member") {
            const m = e.callee;
            if (m.object.kind === "ident" && m.object.name === name) {
              if (m.name === "push" || m.name === "pop" || m.name === "len") {
                scanExpr(m.object, "methodObj");
                for (const a of e.args) scanExpr(a, "value");
                return;
              }
              bad = true; return;
            }
            scanExpr(e.callee, "value");
            for (const a of e.args) scanExpr(a, "value");
            return;
          }
          if (e.callee.kind === "ident" && (e.callee.name === "len" || e.callee.name === "print" || e.callee.name === "println")) {
            for (const a of e.args) {
              if (a.kind === "ident" && a.name === name) continue;
              scanExpr(a, "value");
            }
            return;
          }
          scanExpr(e.callee, "value");
          for (const a of e.args) scanExpr(a, "value");
          return;
        }
        case "index":
          if (e.object.kind === "ident" && e.object.name === name) {
            scanExpr(e.object, "indexObj");
            scanExpr(e.index, "value");
            return;
          }
          scanExpr(e.object, "value");
          scanExpr(e.index, "value");
          return;
        case "binary": scanExpr(e.left, "value"); scanExpr(e.right, "value"); return;
        case "unary": scanExpr(e.expr, "value"); return;
        case "structInit": for (const f of e.fields) scanExpr(f.value, "value"); return;
        case "array": for (const it of e.items) scanExpr(it, "value"); return;
        default: return;
      }
    };
    const scanBlock = (b: Block): void => { for (const st of b.stmts) scanStmt(st); };
    const scanStmt = (st: Stmt): void => {
      if (bad) return;
      switch (st.kind) {
        case "let":
          if (st.name === name) {
            if (st !== decl) bad = true;
            else scanExpr(st.value, "value");
            return;
          }
          scanExpr(st.value, "value");
          return;
        case "assign":
          if (st.target.kind === "ident" && st.target.name === name) { bad = true; return; }
          if (st.target.kind === "index" && st.target.object.kind === "ident" && st.target.object.name === name) {
            scanExpr(st.target.object, "indexObj");
            scanExpr(st.target.index, "value");
            scanExpr(st.value, "value");
            return;
          }
          scanExpr(st.target, "value");
          scanExpr(st.value, "value");
          return;
        case "expr": scanExpr(st.expr, "value"); return;
        case "return": scanExpr(st.value, "value"); return;
        case "if":
          scanExpr(st.cond, "value");
          scanBlock(st.then);
          if (st.else) { if (st.else.kind === "block") scanBlock(st.else); else scanStmt(st.else); }
          return;
        case "while": scanExpr(st.cond, "value"); scanBlock(st.body); return;
        case "forRange":
          scanExpr(st.start, "value"); scanExpr(st.end, "value");
          if (st.varName === name) { bad = true; return; }
          scanBlock(st.body);
          return;
        case "forEach":
          if (st.iterable.kind === "ident" && st.iterable.name === name) scanExpr(st.iterable, "iterable");
          else scanExpr(st.iterable, "value");
          if (st.varName === name) { bad = true; return; }
          scanBlock(st.body);
          return;
        case "block": scanBlock(st.body); return;
        case "fail": scanExpr(st.value, "value"); return;
        default: return;
      }
    };
    for (const st of stmts) scanStmt(st);
    return bad;
  }

  private collectEligible(stmts: Stmt[]): Map<string, { mode: "arena" | "owned"; arena: string | null }> {
    const map = new Map<string, { mode: "arena" | "owned"; arena: string | null }>();
    for (const s of stmts) {
      if (s.kind !== "let" || !s.value || s.value.kind !== "array") continue;
      const ty = s.ty ?? this.exprTy(s.value);
      if (ty === UNKNOWN || !this.isScalarListTy(ty)) continue;
      if (this.nameEscapes(s.name, stmts, s)) continue;
      map.set(s.name, { mode: "owned", arena: null });
    }
    return map;
  }

  private genStmtsWithMap(stmts: Stmt[], map = this.collectEligible(stmts)): void {
    const prev = this.blockEligible;
    this.blockEligible = map;
    this.genStmts(stmts);
    this.blockEligible = prev;
  }

  private arenaForLoop(body: Block): { name: string; map: Map<string, { mode: "arena" | "owned"; arena: string | null }> } | null {
    const map = this.collectEligible(body.stmts);
    if (map.size === 0) return null;
    const arena = this.fresh("arena");
    this.emit(`N_ARENA(${arena});`);
    for (const v of map.values()) { v.mode = "arena"; v.arena = arena; }
    return { name: arena, map };
  }

  private genLoopBody(body: Block, arena: { name: string; map: Map<string, { mode: "arena" | "owned"; arena: string | null }> } | null): void {
    const prev = this.blockEligible;
    this.blockEligible = arena ? arena.map : this.collectEligible(body.stmts);
    this.genStmts(body.stmts);
    this.blockEligible = prev;
  }

  // ---------- statements ----------

  private genStmts(stmts: Stmt[]): void {
    for (const s of stmts) this.genStmt(s);
  }

  private genStmt(s: Stmt): void {
    if (this.curAlloc && this.stmtMayAlloc(s)) this.emit("n_gc_maybe();");
    switch (s.kind) {
      case "let": {
        let ty = s.ty ?? (s.value ? this.exprTy(s.value) : "i64");
        if (ty === "void") return;
        if (ty === UNKNOWN) ty = "i64";
        const c = this.unique("v_" + s.name);
        const voidValue = s.value ? this.exprTy(s.value) === "void" : false;
        const elig = this.blockEligible.get(s.name);
        const prevArena = this.arrayArena;
        if (elig?.mode === "arena" && elig.arena) this.arrayArena = elig.arena;
        const code = s.value && !voidValue ? this.coerce(s.value, ty) : this.zero(ty);
        this.arrayArena = prevArena;
        this.emit(`${this.ownType(ty)} ${c} = ${code};`);
        this.scopes[this.scopes.length - 1]!.set(s.name, { c, ty });
        if (elig?.mode === "arena" && elig.arena) {
          // The list lives in the loop arena and is dropped at the end of the iteration.
        } else if (elig?.mode === "owned") {
          this.emit(`N_OWNED(${this.fresh("own")}, ${c});`);
        } else {
          this.emitRoots(c, ty);
        }
        return;
      }
      case "assign": {
        if (s.op === "=" && s.target.kind === "member") {
          const res = this.sema.memberRes.get(s.target);
          if (res?.kind === "prop") {
            const ownerInfo = res.ownerKind === "class" ? this.sema.classes.get(res.owner)! : this.sema.structs.get(res.owner)!;
            const info = ownerInfo?.props.get(res.prop);
            const key = info?.setMethod ?? null;
            if (key) {
              const code = this.genMethodCallCode(s.target.object, res.ownerKind, res.owner, key, [s.value]);
              this.emit(`${code};`);
              return;
            }
          }
        }
        const tt = this.exprTy(s.target);
        if (s.target.kind === "index") {
          const listTy = this.exprTy(s.target.object);
          if (listTy === "str") return;
          const l = this.fresh("l");
          const i = this.fresh("i");
          if (listTy === "raw") {
            this.emit(`{ NRaw* ${l} = ${this.genExpr(s.target.object)}; int64_t ${i} = ${this.genExpr(s.target.index)};`);
            this.ind++;
            const slot = `((${l})->data[${i}])`;
            let val: string;
            if (s.op === "=") val = this.coerce(s.value, "i64");
            else val = this.compoundValue(slot, s.op, s.value, "i64");
            this.emit(`${slot} = ${val};`);
            this.ind--;
            this.emit("}");
            return;
          }
          const elem = tyIsList(listTy) ? tyListElem(listTy) : tt;
          this.emit(`{ NList* ${l} = ${this.genExpr(s.target.object)}; int64_t ${i} = ${this.genExpr(s.target.index)};`);
          this.ind++;
          let val: string;
          if (s.op === "=") val = this.coerce(s.value, elem);
          else {
            const cur = this.listGet(l, i, elem, this.inUnchecked);
            val = this.compoundValue(cur, s.op, s.value, elem);
          }
          this.emit(`${this.listSet(l, i, elem, val, this.inUnchecked)};`);
          this.ind--;
          this.emit("}");
          return;
        }
        const lhs = this.genLValue(s.target);
        if (lhs === null) return;
        if (s.op === "=") this.emit(`${lhs} = ${this.coerce(s.value, tt)};`);
        else this.emit(`${lhs} = ${this.compoundValue(lhs, s.op, s.value, tt)};`);
        return;
      }
      case "expr": {
        const code = this.genExpr(s.expr);
        this.emit(`${code};`);
        return;
      }
      case "return": {
        if (s.value && this.cur) this.emit(`return ${this.coerce(s.value, this.cur.retTy)};`);
        else this.emit("return;");
        return;
      }
      case "if": {
        this.emit(`if (${this.genExpr(s.cond)}) {`);
        this.ind++;
        this.pushScope();
        this.genStmtsWithMap(s.then.stmts);
        this.popScope();
        this.ind--;
        if (s.else) {
          this.emit("} else {");
          this.ind++;
          if (s.else.kind === "block") {
            this.pushScope();
            this.genStmtsWithMap(s.else.stmts);
            this.popScope();
          } else {
            this.genStmt(s.else);
          }
          this.ind--;
        }
        this.emit("}");
        return;
      }
      case "while": {
        const cond = this.genExpr(s.cond);
        const arena = this.arenaForLoop(s.body);
        this.emit(`while (${cond}) {`);
        this.ind++;
        if (this.sema.settings.allocator === "frame" && this.bodyHasAlloc(s.body.stmts)) this.emit(`N_FRAME(${this.fresh("frame")});`);
        if (arena) {
          this.emit(`n_arena_reset(&${arena.name});`);
          this.emit("n_gc_maybe();");
        }
        this.pushScope();
        this.genLoopBody(s.body, arena);
        this.popScope();
        this.ind--;
        this.emit("}");
        return;
      }
      case "forRange": {
        const start = this.coerce(s.start, "i64");
        const end = this.coerce(s.end, "i64");
        const arena = this.arenaForLoop(s.body);
        this.pushScope();
        const v = this.unique("v_" + s.varName);
        const endTmp = this.fresh("end");
        this.emit(`for (int64_t ${v} = ${start}, ${endTmp} = ${end}; ${v} < ${endTmp}; ${v}++) {`);
        this.scopes[this.scopes.length - 1]!.set(s.varName, { c: v, ty: "i64" });
        this.ind++;
        if (this.sema.settings.allocator === "frame" && this.bodyHasAlloc(s.body.stmts)) this.emit(`N_FRAME(${this.fresh("frame")});`);
        if (arena) {
          this.emit(`n_arena_reset(&${arena.name});`);
          this.emit("n_gc_maybe();");
        }
        this.genLoopBody(s.body, arena);
        this.ind--;
        this.emit("}");
        this.popScope();
        return;
      }
      case "forEach": {
        const itTy = this.exprTy(s.iterable);
        const elem = tyIsList(itTy) ? tyListElem(itTy) : UNKNOWN;
        const list = this.fresh("it");
        const idx = this.fresh("idx");
        const iterCode = this.genExpr(s.iterable);
        this.emit(`{ NList* ${list} = ${iterCode};`);
        this.ind++;
        this.emit(`N_ROOT(${this.fresh("root")}, ${list});`);
        const arena = this.arenaForLoop(s.body);
        this.emit(`for (int64_t ${idx} = 0; ${idx} < ${list}->len; ${idx}++) {`);
        this.ind++;
        if (this.sema.settings.allocator === "frame" && this.bodyHasAlloc(s.body.stmts)) this.emit(`N_FRAME(${this.fresh("frame")});`);
        if (arena) {
          this.emit(`n_arena_reset(&${arena.name});`);
          this.emit("n_gc_maybe();");
        }
        this.pushScope();
        const v = this.unique("v_" + s.varName);
        this.emit(`${this.ownType(elem)} ${v} = ${this.listGet(list, idx, elem)};`);
        this.scopes[this.scopes.length - 1]!.set(s.varName, { c: v, ty: elem });
        this.emitRoots(v, elem);
        this.genLoopBody(s.body, arena);
        this.popScope();
        this.ind--;
        this.emit("}");
        this.ind--;
        this.emit("}");
        return;
      }
      case "break": this.emit("break;"); return;
      case "continue": this.emit("continue;"); return;
      case "fail": {
        if (!s.value) { this.emit('n_fail("failed");'); return; }
        if (s.value.kind === "ident") { this.emit(`n_fail(${cStr(s.value.name)});`); return; }
        this.emit(`n_fail_str(${this.genExpr(s.value)});`);
        return;
      }
      case "block": {
        this.emit("{");
        this.ind++;
        this.pushScope();
        this.genStmtsWithMap(s.body.stmts);
        this.popScope();
        this.ind--;
        this.emit("}");
        return;
      }
      case "defer": {
        const inner = s.stmt;
        if (inner.kind === "expr" && inner.expr.kind === "call" && inner.expr.args[0]) {
          const lv = this.genLValue(inner.expr.args[0]);
          const cleanup = this.sema.settings.allocator === "custom" ? "n_custom_free_cleanup" : "n_raw_defer_cleanup";
          if (lv !== null) this.emit(`NRaw **${this.fresh("defer")} __attribute__((cleanup(${cleanup}))) = &${lv};`);
        }
        return;
      }
      case "unchecked": {
        this.emit("{");
        this.ind++;
        this.pushScope();
        const prevU = this.inUnchecked;
        this.inUnchecked = true;
        this.genStmtsWithMap(s.body.stmts);
        this.inUnchecked = prevU;
        this.popScope();
        this.ind--;
        this.emit("}");
        return;
      }
      case "arena": {
        this.emit("{");
        this.ind++;
        this.emit(`N_FRAME(${this.fresh("arena")});`);
        this.pushScope();
        this.genStmtsWithMap(s.body.stmts);
        this.popScope();
        this.ind--;
        this.emit("}");
        return;
      }
    }
  }

  private pushScope(): void { this.scopes.push(new Map()); }
  private popScope(): void { this.scopes.pop(); }

  private compoundValue(lhs: string, op: string, value: Expr, ty: Ty): string {
    const ch = op[0]!;
    if (op === "+=" && ty === "str") {
      return `n_str_concat(${lhs}, ${this.toStringCode(value)})`;
    }
    if (ty === "f64") {
      return `((double)(${lhs}) ${ch} (double)(${this.coerce(value, "f64")}))`;
    }
    if (ty === "i64") {
      return `((int64_t)(${lhs}) ${ch} (int64_t)(${this.coerce(value, "i64")}))`;
    }
    return `(${lhs})`;
  }

  private zero(ty: Ty): string {
    switch (ty) {
      case "i64": return "0";
      case "f64": return "0.0";
      case "bool": return "false";
      case "str": return 'n_str_lit("")';
      case "cstr": return '""';
      case "raw": return "NULL";
      case "void": return "0";
    }
    if (tyIsList(ty)) return `n_list_new(${listKind(tyListElem(ty), this.sema)})`;
    if (this.sema.structs.has(ty)) return `((${this.structName(ty)}){0})`;
    if (this.sema.classes.has(ty)) return "NULL";
    if (this.sema.enums.has(ty)) return "0";
    return "0";
  }

  private genLValue(e: Expr): string | null {
    if (e.kind === "ident") {
      if (e.name === "self" && this.cur?.selfOwner) return "self";
      const res = this.sema.identRes.get(e);
      if (res?.kind === "self") return "self";
      if (res?.kind === "selfField") return `self->${res.name}`;
      for (let i = this.scopes.length - 1; i >= 0; i--) {
        const v = this.scopes[i]!.get(e.name);
        if (v) return v.c;
      }
      return null;
    }
    if (e.kind === "member") {
      const res = this.sema.memberRes.get(e);
      if (!res || res.kind !== "field") return null;
      const obj = this.genExpr(e.object);
      if (this.fieldIsPointer(e.object)) return `((${obj})->${e.name})`;
      return `((${obj}).${e.name})`;
    }
    return null;
  }

  private fieldIsPointer(obj: Expr): boolean {
    if (obj.kind === "ident" && obj.name === "self" && this.cur?.selfKind === "struct") return true;
    return this.sema.classes.has(this.exprTy(obj));
  }

  // ---------- expressions ----------

  private coerce(e: Expr, expected: Ty): string {
    const actual = this.exprTy(e);
    let code = this.genExpr(e);
    if (expected === "f64" && actual === "i64") code = `((double)(${code}))`;
    else if (expected === "str" && actual === "cstr") code = `n_str_from_cstr(${code})`;
    else if (expected === "cstr" && actual === "str") code = `n_cstr(${code})`;
    else if (this.sema.classes.has(expected) && this.sema.classes.has(actual) && expected !== actual) {
      code = `((${this.className(expected)}*)(${code}))`;
    }
    return code;
  }

  private genArgs(args: Expr[], params: Ty[]): string[] {
    return args.map((a, i) => (i < params.length ? this.coerce(a, params[i]!) : this.genExpr(a)));
  }

  private toStringCode(e: Expr): string {
    const ty = this.exprTy(e);
    const code = this.genExpr(e);
    if (ty === "str") return code;
    if (ty === "i64" || this.sema.enums.has(ty)) return `n_from_i64((int64_t)(${code}))`;
    if (ty === "f64") return `n_from_f64((double)(${code}))`;
    if (ty === "bool") return `n_from_bool((bool)(${code}))`;
    if (ty === "cstr") return `n_str_from_cstr(${code})`;
    return code;
  }

  private listGet(list: string, idx: string, elem: Ty, unchecked = false): string {
    const u = unchecked ? "_unchecked" : "";
    if (elem === "f64") return `n_list_get_f${u}(${list}, ${idx})`;
    if (elem === "bool") return `n_list_get_b${u}(${list}, ${idx})`;
    if (elem === "str") return `((NStr*)n_list_get_p${u}(${list}, ${idx}))`;
    if (this.sema.classes.has(elem)) return `((${this.className(elem)}*)n_list_get_p${u}(${list}, ${idx}))`;
    return `n_list_get_i${u}(${list}, ${idx})`;
  }

  private listSet(list: string, idx: string, elem: Ty, val: string, unchecked = false): string {
    const u = unchecked ? "_unchecked" : "";
    if (elem === "f64") return `n_list_set_f${u}(${list}, ${idx}, (double)(${val}))`;
    if (elem === "bool") return `n_list_set_b${u}(${list}, ${idx}, (bool)(${val}))`;
    if (elem === "str") return `n_list_set_p${u}(${list}, ${idx}, (void*)(${val}))`;
    if (this.sema.classes.has(elem)) return `n_list_set_p${u}(${list}, ${idx}, (void*)(${val}))`;
    return `n_list_set_i${u}(${list}, ${idx}, (int64_t)(${val}))`;
  }

  private pushCall(elem: Ty, list: string, val: string): string {
    if (elem === "f64") return `n_list_push_f(${list}, (double)(${val}))`;
    if (elem === "bool") return `n_list_push_b(${list}, (bool)(${val}))`;
    if (elem === "str") return `n_list_push_p(${list}, (void*)(${val}))`;
    if (this.sema.classes.has(elem)) return `n_list_push_p(${list}, (void*)(${val}))`;
    if (elem === "i64" || this.sema.enums.has(elem)) return `n_list_push_i(${list}, (int64_t)(${val}))`;
    return `n_list_push_p(${list}, (void*)(intptr_t)(${val}))`;
  }

  private popCall(elem: Ty, list: string): string {
    if (elem === "f64") return `n_list_pop_f(${list})`;
    if (elem === "bool") return `n_list_pop_b(${list})`;
    if (elem === "str") return `((NStr*)n_list_pop_p(${list}))`;
    if (this.sema.classes.has(elem)) return `((${this.className(elem)}*)n_list_pop_p(${list}))`;
    if (elem === "i64" || this.sema.enums.has(elem)) return `n_list_pop_i(${list})`;
    return "0";
  }

  private printValue(a: Expr): string {
    const ty = this.exprTy(a);
    const code = this.genExpr(a);
    if (ty === "f64") return `n_print_f64((double)(${code}))`;
    if (ty === "bool") return `n_print_bool((bool)(${code}))`;
    if (ty === "str") return `n_print_str(${code})`;
    if (ty === "cstr") return `n_print_cstr(${code})`;
    if (tyIsList(ty)) return `n_print_list(${code})`;
    return `n_print_i64((int64_t)(${code}))`;
  }

  private printCall(args: Expr[]): string {
    if (args.length === 0) return "n_print_nl()";
    const parts: string[] = [];
    args.forEach((a, i) => {
      if (i > 0) parts.push("n_print_space()");
      parts.push(this.printValue(a));
    });
    parts.push("n_print_nl()");
    return `(${parts.join(", ")})`;
  }

  private genExpr(e: Expr): string {
    switch (e.kind) {
      case "int": return `((int64_t)${e.value.replace(/_/g, "")}LL)`;
      case "float": return `(${e.value.replace(/_/g, "")})`;
      case "bool": return e.value ? "true" : "false";
      case "str": return `n_str_lit(${cStr(e.value)})`;
      case "ident": {
        if (e.name === "self" && this.cur?.selfOwner) return "self";
        const res = this.sema.identRes.get(e);
        if (res?.kind === "self") return "self";
        if (res?.kind === "selfField") return `self->${res.name}`;
        for (let i = this.scopes.length - 1; i >= 0; i--) {
          const v = this.scopes[i]!.get(e.name);
          if (v) return v.c;
        }
        return "0";
      }
      case "member": {
        const res = this.sema.memberRes.get(e);
        if (!res) return "0";
        if (res.kind === "enumVariant") return `((int64_t)${res.index})`;
        if (res.kind === "lenProp") return `((int64_t)(${this.genExpr(e.object)})->len)`;
        if (res.kind === "ns") return "0";
        if (res.kind === "prop") {
          const ownerInfo = res.ownerKind === "class" ? this.sema.classes.get(res.owner)! : this.sema.structs.get(res.owner)!;
          const info = ownerInfo?.props.get(res.prop);
          const key = info?.getMethod ?? null;
          if (!key) return "0";
          const m = ownerInfo!.methods.get(key)!;
          return this.genMethodCallCode(e.object, res.ownerKind, res.owner, key, []);
        }
        const obj = this.genExpr(e.object);
        if (this.fieldIsPointer(e.object)) return `((${obj})->${e.name})`;
        return `((${obj}).${e.name})`;
      }
      case "index": {
        const ot = this.exprTy(e.object);
        const obj = this.genExpr(e.object);
        const idx = this.genExpr(e.index);
        if (tyIsList(ot)) return this.listGet(obj, idx, tyListElem(ot), this.inUnchecked);
        if (ot === "raw") return `((NRaw*)(${obj}))->data[${idx}]`;
        if (ot === "str") return `n_str_at(${obj}, ${idx})`;
        return "0";
      }
      case "unary": {
        if (e.op === "mut" || e.op === "move") return this.genExpr(e.expr);
        if (e.op === "-") return `(-(${this.genExpr(e.expr)}))`;
        if (e.op === "!") return `(!(${this.genExpr(e.expr)}))`;
        return this.genExpr(e.expr);
      }
      case "binary": return this.genBinary(e);
      case "structInit": {
        const info = this.sema.structs.get(e.name);
        if (!info) return "(int64_t)0";
        const parts: string[] = [];
        for (const f of e.fields) {
          const fi = info.fieldMap.get(f.name);
          if (!fi) continue;
          parts.push(`.${f.name} = ${this.coerce(f.value, fi.ty)}`);
        }
        if (parts.length === 0) return `((${this.structName(e.name)}){0})`;
        return `((${this.structName(e.name)}){ ${parts.join(", ")} })`;
      }
      case "array": {
        const ty = this.exprTy(e);
        const elem = tyIsList(ty) ? tyListElem(ty) : UNKNOWN;
        const l = this.fresh("l");
        const ctor = this.arrayArena ? `n_list_new_arena(&${this.arrayArena}, ${listKind(elem, this.sema)})` : `n_list_new(${listKind(elem, this.sema)})`;
        const parts = [`NList* ${l} = ${ctor};`];
        for (const it of e.items) parts.push(`${this.pushCall(elem, l, this.coerce(it, elem))};`);
        parts.push(`${l};`);
        return `({ ${parts.join(" ")} })`;
      }
      case "call": return this.genCall(e);
    }
  }

  private genBinary(e: Extract<Expr, { kind: "binary" }>): string {
    const op = e.op;
    if (BINARY_OPS.includes(op)) {
      const lt = this.exprTy(e.left);
      const rt = this.exprTy(e.right);
      const m = this.sema.findOperator(op, lt, rt, e.loc);
      if (m) {
        const ownerKind = this.sema.classes.has(m.implOwner) ? "class" : "struct";
        return this.genMethodCallCode(e.left, ownerKind, m.implOwner, m.name, [e.right]);
      }
    }
    let l = this.genExpr(e.left);
    let r = this.genExpr(e.right);
    const lt = this.exprTy(e.left);
    const rt = this.exprTy(e.right);
    const wantStr = op === "+" && this.exprTy(e) === "str";
    if (wantStr) {
      return `n_str_concat(${this.toStringCode(e.left)}, ${this.toStringCode(e.right)})`;
    }
    if (op === "&&" || op === "||") {
      return `((${l}) ${op} (${r}))`;
    }
    if (op === "==" || op === "!=") {
      if (lt === "str" || rt === "str") {
        const eq = `n_str_eq(${l}, ${r})`;
        return op === "==" ? eq : `(!${eq})`;
      }
      return `((${l}) ${op} (${r}))`;
    }
    if ((op === "/" || op === "%") && lt !== "f64" && rt !== "f64") {
      const fn = op === "/" ? "n_div_i64" : "n_mod_i64";
      return `${fn}((int64_t)(${l}), (int64_t)(${r}))`;
    }
    const numeric = (lt === "f64" || rt === "f64");
    if (numeric) {
      l = `((double)(${l}))`;
      r = `((double)(${r}))`;
    }
    return `((${l}) ${op} (${r}))`;
  }

  private genMethodCallCode(objExpr: Expr, ownerKind: "class" | "struct", owner: string, method: string, args: Expr[]): string {
    if (ownerKind === "class") {
      const cls = this.sema.classes.get(owner)!;
      const m = cls.methods.get(method)!;
      const recv = this.genExpr(objExpr);
      const argVals = args.map((a, i) => (i < m.params.length ? this.coerce(a, m.params[i]!) : this.genExpr(a)));
      const r = this.fresh("r");
      const ret = this.ownType(m.returnType);
      const argTypes = [`${this.className(owner)}*`, ...m.params.map((p) => this.ownType(p))].join(", ");
      return `({ ${this.className(owner)}* ${r} = (${this.className(owner)}*)(${recv}); ((${ret} (*)(${argTypes}))((NV_${owner}*)${r}->vt)->m_${cIdent(method)})(${[r, ...argVals].join(", ")}); })`;
    }
    const si = this.sema.structs.get(owner)!;
    const m = si.methods.get(method)!;
    const argVals = args.map((a, i) => (i < m.params.length ? this.coerce(a, m.params[i]!) : this.genExpr(a)));
    const lv = this.genLValue(objExpr);
    if (lv !== null) return `${this.methodCName(m)}(&${lv}${argVals.length ? ", " + argVals.join(", ") : ""})`;
    const t = this.fresh("s");
    return `({ ${this.structName(owner)} ${t} = ${this.genExpr(objExpr)}; ${this.methodCName(m)}(&${t}${argVals.length ? ", " + argVals.join(", ") : ""}); })`;
  }

  private genCall(e: Extract<Expr, { kind: "call" }>): string {
    const res = this.sema.callRes.get(e);
    if (!res) return "0";
    const callee = e.callee;
    switch (res.kind) {
      case "func": {
        const fn = this.sema.funcs.get(res.name);
        if (!fn) return "0";
        const args = this.genArgs(e.args, fn.params);
        return `${this.fnCName(fn.decl)}(${args.join(", ")})`;
      }
      case "ctor": {
        const ctor = this.sema.effectiveCtor(res.cls);
        const args = this.genArgs(e.args, ctor?.params ?? []);
        return `nm_${res.cls}_make(${args.join(", ")})`;
      }
      case "builtin": return this.genBuiltin(res.name, e);
      case "method": {
        if (callee.kind !== "member") return "0";
        return this.genMethodCallCode(callee.object, res.ownerKind, res.owner, res.method, e.args);
      }
      case "strMethod": {
        if (callee.kind !== "member") return "0";
        return `((int64_t)(${this.genExpr(callee.object)})->len)`;
      }
      case "listMethod": {
        if (callee.kind !== "member") return "0";
        const ot = this.exprTy(callee.object);
        const elem = tyIsList(ot) ? tyListElem(ot) : UNKNOWN;
        const obj = this.genExpr(callee.object);
        if (res.method === "len") return `((int64_t)(${obj})->len)`;
        if (res.method === "push") {
          const l = this.fresh("l");
          const val = this.coerce(e.args[0]!, elem);
          return `({ NList* ${l} = ${obj}; ${this.pushCall(elem, l, val)}; })`;
        }
        return this.popCall(elem, obj);
      }
    }
  }

  private genBuiltin(name: string, e: Extract<Expr, { kind: "call" }>): string {
    const args = e.args;
    const arg = (i: number): Expr | undefined => args[i];
    const firstTy = (): Ty => (arg(0) ? this.exprTy(arg(0)!) : UNKNOWN);
    switch (name) {
      case "alloc": {
        const n = this.coerce(args[0]!, "i64");
        if (this.sema.settings.allocator === "custom" && this.sema.settings.allocFn) return `nf_${this.sema.settings.allocFn}(${n})`;
        return `n_raw_new(${n})`;
      }
      case "free": {
        const lv = args[0] ? this.genLValue(args[0]) : null;
        if (!lv) return "0";
        if (this.sema.settings.allocator === "custom" && this.sema.settings.freeFn) return `({ nf_${this.sema.settings.freeFn}(${lv}); ${lv} = NULL; (void)0; })`;
        return `n_raw_release(&${lv})`;
      }
      case "raw_alloc":
        return `n_raw_sys_new(${this.coerce(args[0]!, "i64")})`;
      case "raw_free": {
        const lv = args[0] ? this.genLValue(args[0]) : null;
        return lv ? `({ n_raw_sys_release(&${lv}); (void)0; })` : "0";
      }
      case "std.mem.live_bytes": return "n_mem_live_bytes()";
      case "std.mem.live_objects": return "n_mem_live_objects()";
      case "print":
      case "println":
      case "std.io.print":
      case "std.io.println":
        return this.printCall(args);
      case "input":
      case "std.io.input":
        return "n_read_line()";
      case "len": {
        const a = arg(0);
        if (!a) return "0";
        const t = this.exprTy(a);
        const code = this.genExpr(a);
        if (t === "cstr") return `((int64_t)strlen(${code}))`;
        return `((int64_t)(${code})->len)`;
      }
      case "str": {
        const a = arg(0);
        if (!a) return 'n_str_lit("")';
        return this.toStringCode(a);
      }
      case "int": {
        const a = arg(0);
        if (!a) return "0";
        const t = this.exprTy(a);
        const code = this.genExpr(a);
        if (t === "str") return `n_parse_i64(${code})`;
        if (t === "cstr") return `n_parse_i64(n_str_from_cstr(${code}))`;
        return `((int64_t)(${code}))`;
      }
      case "float": {
        const a = arg(0);
        if (!a) return "0.0";
        const t = this.exprTy(a);
        const code = this.genExpr(a);
        if (t === "str") return `n_parse_f64(${code})`;
        if (t === "cstr") return `n_parse_f64(n_str_from_cstr(${code}))`;
        return `((double)(${code}))`;
      }
      case "assert": {
        const cond = arg(0);
        if (!cond) return "0";
        const condCode = this.coerce(cond, "bool");
        const msg = arg(1) ? this.genExpr(arg(1)!) : "NULL";
        const file = cStr(e.loc.file ?? this.cur?.file ?? this.opts.file ?? "<input>");
        return `({ if (!(${condCode})) n_assert_fail(${file}, ${e.loc.line}, ${msg}); })`;
      }
      case "std.fs.read": return `n_fs_read(${this.coerce(args[0]!, "str")})`;
      case "std.fs.write": return `n_fs_write(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.fs.exists": return `n_fs_exists(${this.coerce(args[0]!, "str")})`;
      case "std.cli.args": return "n_args()";
      case "std.env.get": return `n_env_get(${this.coerce(args[0]!, "str")})`;
      case "std.time.now_ms": return "n_now_ms()";
      case "std.time.sleep": return `n_sleep_ms(${this.coerce(args[0]!, "i64")})`;
      case "std.random.next": return "n_random_next()";
      case "std.math.sqrt": return `sqrt((double)(${this.coerce(args[0]!, "f64")}))`;
      case "std.math.floor": return `floor((double)(${this.coerce(args[0]!, "f64")}))`;
      case "std.math.ceil": return `ceil((double)(${this.coerce(args[0]!, "f64")}))`;
      case "std.math.sin": return `sin((double)(${this.coerce(args[0]!, "f64")}))`;
      case "std.math.cos": return `cos((double)(${this.coerce(args[0]!, "f64")}))`;
      case "std.math.pow": return `pow((double)(${this.coerce(args[0]!, "f64")}), (double)(${this.coerce(args[1]!, "f64")}))`;
      case "std.json.encode_str": return `n_json_encode_str(${this.coerce(args[0]!, "str")})`;
      case "std.json.encode_i64": return `n_json_encode_i64(${this.coerce(args[0]!, "i64")})`;
      case "std.json.encode_f64": return `n_json_encode_f64(${this.coerce(args[0]!, "f64")})`;
      case "std.json.encode_bool": return `n_json_encode_bool(${this.coerce(args[0]!, "bool")})`;
      case "std.json.object": return `n_json_object(${this.coerce(args[0]!, "[str]")}, ${this.coerce(args[1]!, "[str]")})`;
      case "std.json.array": return `n_json_array(${this.coerce(args[0]!, "[str]")})`;
      case "std.json.has": return `n_json_has(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.json.get_str": return `n_json_get_str(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.json.get_raw": return `n_json_get_raw(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.json.get_i64": return `n_json_get_i64(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.json.get_f64": return `n_json_get_f64(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.json.get_bool": return `n_json_get_bool(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.json.keys": return `n_json_keys(${this.coerce(args[0]!, "str")})`;
      case "std.date.now_ms": return "n_date_now_ms()";
      case "std.date.format": return `n_date_format(${this.coerce(args[0]!, "i64")}, ${this.coerce(args[1]!, "str")})`;
      case "std.date.parse": return `n_date_parse(${this.coerce(args[0]!, "str")})`;
      case "std.path.join": return `n_path_join(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.path.dirname": return `n_path_dirname(${this.coerce(args[0]!, "str")})`;
      case "std.path.basename": return `n_path_basename(${this.coerce(args[0]!, "str")})`;
      case "std.path.ext": return `n_path_ext(${this.coerce(args[0]!, "str")})`;
      case "std.map.new": return "n_map_new()";
      case "std.map.set": return `n_map_set(${this.coerce(args[0]!, "Map")}, ${this.coerce(args[1]!, "str")}, ${this.coerce(args[2]!, "str")})`;
      case "std.map.get": return `n_map_get(${this.coerce(args[0]!, "Map")}, ${this.coerce(args[1]!, "str")}, ${this.coerce(args[2]!, "str")})`;
      case "std.map.has": return `n_map_has(${this.coerce(args[0]!, "Map")}, ${this.coerce(args[1]!, "str")})`;
      case "std.map.delete": return `n_map_delete(${this.coerce(args[0]!, "Map")}, ${this.coerce(args[1]!, "str")})`;
      case "std.map.keys": return `n_map_keys(${this.coerce(args[0]!, "Map")})`;
      case "std.map.len": return `n_map_len(${this.coerce(args[0]!, "Map")})`;
      case "std.map.set_i64": return `n_map_set_i64(${this.coerce(args[0]!, "Map")}, ${this.coerce(args[1]!, "str")}, ${this.coerce(args[2]!, "i64")})`;
      case "std.map.get_i64": return `n_map_get_i64(${this.coerce(args[0]!, "Map")}, ${this.coerce(args[1]!, "str")}, ${this.coerce(args[2]!, "i64")})`;
      case "std.str.split": return `n_str_split(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.str.trim": return `n_str_trim(${this.coerce(args[0]!, "str")})`;
      case "std.str.upper": return `n_str_upper(${this.coerce(args[0]!, "str")})`;
      case "std.str.lower": return `n_str_lower(${this.coerce(args[0]!, "str")})`;
      case "std.str.contains": return `n_str_contains(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.str.starts_with": return `n_str_starts_with(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.str.ends_with": return `n_str_ends_with(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.str.replace": return `n_str_replace(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")}, ${this.coerce(args[2]!, "str")})`;
      case "std.log.info": return `n_log_info(${this.coerce(args[0]!, "str")})`;
      case "std.log.warn": return `n_log_warn(${this.coerce(args[0]!, "str")})`;
      case "std.log.error": return `n_log_error(${this.coerce(args[0]!, "str")})`;
      case "std.regex.is_match": return `n_regex_is_match(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.regex.find": return `n_regex_find(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.regex.replace": return `n_regex_replace(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")}, ${this.coerce(args[2]!, "str")})`;
      case "std.http.get": return `n_http_get(${this.coerce(args[0]!, "str")})`;
      case "std.http.post": return `n_http_post(${this.coerce(args[0]!, "str")}, ${this.coerce(args[1]!, "str")})`;
      case "std.math.abs": {
        const t = this.exprTy(args[0]!);
        const code = this.genExpr(args[0]!);
        return t === "f64" ? `fabs((double)(${code}))` : `n_iabs((int64_t)(${code}))`;
      }
      case "std.math.min":
      case "std.math.max": {
        const t0 = this.exprTy(args[0]!);
        const t1 = this.exprTy(args[1]!);
        const a = this.genExpr(args[0]!);
        const b = this.genExpr(args[1]!);
        if (t0 === "f64" || t1 === "f64") {
          return `${name === "std.math.min" ? "fmin" : "fmax"}((double)(${a}), (double)(${b}))`;
        }
        return `${name === "std.math.min" ? "n_imin" : "n_imax"}((int64_t)(${a}), (int64_t)(${b}))`;
      }
      default:
        void firstTy;
        return "0";
    }
  }
}

export function generateC(program: Program, sema: Sema, opts: CGenOptions = {}): CGenResult {
  return new CGen(program, sema, opts).run();
}
