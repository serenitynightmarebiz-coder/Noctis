import { Program, TopDecl, FuncDecl, StructDecl, ClassDecl, PropDecl, Block, Stmt, Expr, Loc, Ty, tyIsList, tyListElem } from "./types.ts";
import { parse } from "./parser.ts";
import { analyze, Sema } from "./sema.ts";
import { Diagnostic } from "./types.ts";

export const MIGRATE_EDITIONS = ["0.1", "0.2"];

const OP_SUFFIX: Record<string, string> = {
  "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod",
  "==": "eq", "!=": "ne", "<": "lt", "<=": "le", ">": "gt", ">=": "ge",
};

export interface MigrateChange {
  line: number;
  kind: string;
  old: string;
  next: string;
  unsure?: string;
}

export interface MigrateCannotLower {
  line: number;
  feature: string;
  help: string;
}

export interface MigrateFeature {
  name: string;
  count: number;
  needs: string;
}

export interface MigrateReport {
  ok: boolean;
  to: string;
  fromEdition: string | null;
  fromEffective: string;
  features: MigrateFeature[];
  builtins: string[];
  changes: MigrateChange[];
  unsure: { line: number; reason: string }[];
  cannotLower: MigrateCannotLower[];
  output: string;
  diagnostics: Diagnostic[];
  note: string;
}

interface Edit {
  start: number;
  end: number;
  text: string;
  kind: string;
  unsure?: string;
  /** True when the rule already added a change entry for this edit. */
  noted?: boolean;
}

interface RuleCtx {
  text: string;
  program: Program;
  sema: Sema;
  src: Source;
  target: string;
  edits: Edit[];
  changes: MigrateChange[];
  unsure: { line: number; reason: string }[];
  cannotLower: MigrateCannotLower[];
  propNames: Map<string, { get: string | null; set: string | null; hasGet: boolean; hasSet: boolean }>;
  opNames: Map<string, Map<string, string>>; // owner -> op -> method name
  fromDeclared: string | null;
}

interface Rule {
  id: string;
  description: string;
  apply(ctx: RuleCtx): void;
}

class Source {
  text: string;
  starts: number[] = [0];
  constructor(text: string) {
    this.text = text;
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") this.starts.push(i + 1);
  }
  offset(line: number, col: number): number {
    const base = this.starts[line - 1] ?? 0;
    return Math.min(this.text.length, base + Math.max(0, col - 1));
  }
  locStart(loc: Loc): number {
    return this.offset(loc.line, loc.col);
  }
  lineStart(pos: number): number {
    let i = pos;
    while (i > 0 && this.text[i - 1] !== "\n") i--;
    return i;
  }
  indentAt(pos: number): string {
    const ls = this.lineStart(pos);
    const m = /^[ \t]*/.exec(this.text.slice(ls));
    return m ? m[0] : "";
  }
  lineOf(pos: number): number {
    let lo = 0, hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= pos) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  }
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function clip(s: string, n = 140): string {
  const c = collapse(s);
  return c.length > n ? c.slice(0, n - 3) + "..." : c;
}

/** Scan forward from openPos; return the index of the matching close delimiter. */
function matchDelim(text: string, openPos: number, open: string, close: string): number {
  let depth = 0;
  let i = openPos;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"') {
      i++;
      while (i < text.length) {
        if (text[i] === "\\") { i += 2; continue; }
        if (text[i] === '"') { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return text.length - 1;
}

/** Skip whitespace and comments starting at pos; return the next code position. */
function skipTrivia(text: string, pos: number): number {
  let i = pos;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") { i++; continue; }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    break;
  }
  return i;
}

function tokenEnd(text: string, pos: number): number {
  if (text[pos] === '"') {
    let i = pos + 1;
    while (i < text.length) {
      if (text[i] === "\\") { i += 2; continue; }
      if (text[i] === '"') return i + 1;
      i++;
    }
    return text.length;
  }
  let i = pos;
  while (i < text.length && /[A-Za-z0-9_.]/.test(text[i]!)) i++;
  return i;
}

function exprStart(src: Source, e: Expr): number {
  switch (e.kind) {
    case "member": return exprStart(src, e.object);
    case "call": return exprStart(src, e.callee);
    case "index": return exprStart(src, e.object);
    case "binary": return exprStart(src, e.left);
    case "unary": return src.locStart(e.loc);
    case "structInit": return src.locStart(e.nameLoc);
    case "array": return src.locStart(e.loc);
    default: return src.locStart(e.loc);
  }
}

function exprEnd(src: Source, e: Expr): number {
  const text = src.text;
  switch (e.kind) {
    case "int":
    case "float":
    case "bool":
      return tokenEnd(text, src.locStart(e.loc));
    case "str": {
      const start = src.locStart(e.loc);
      return tokenEnd(text, start);
    }
    case "ident":
      return src.locStart(e.loc) + e.name.length;
    case "member":
      return src.locStart(e.nameLoc) + e.name.length;
    case "call": {
      const openPos = src.locStart(e.loc);
      return matchDelim(text, openPos, "(", ")") + 1;
    }
    case "index": {
      const openPos = src.locStart(e.loc);
      return matchDelim(text, openPos, "[", "]") + 1;
    }
    case "binary":
      return exprEnd(src, e.right);
    case "unary":
      return exprEnd(src, e.expr);
    case "structInit": {
      const after = skipTrivia(text, src.locStart(e.nameLoc) + e.name.length);
      const close = matchDelim(text, after, "{", "}");
      return close + 1;
    }
    case "array": {
      const openPos = src.locStart(e.loc);
      return matchDelim(text, openPos, "[", "]") + 1;
    }
  }
}

function applyEdits(text: string, edits: Edit[]): string {
  if (edits.length === 0) return text;
  const sorted = [...edits].sort((a, b) => (a.start - b.start) || (a.end - b.end));
  let out = "";
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) continue; // overlapping edit: the outer one already covered it
    out += text.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + text.slice(pos);
}

// ---------- feature analysis ----------

function hasErrors(diags: Diagnostic[]): boolean {
  return diags.some((d) => d.severity === "error");
}

function walkExpr(e: Expr, fn: (e: Expr) => void): void {
  fn(e);
  switch (e.kind) {
    case "member": walkExpr(e.object, fn); break;
    case "call": walkExpr(e.callee, fn); for (const a of e.args) walkExpr(a, fn); break;
    case "index": walkExpr(e.object, fn); walkExpr(e.index, fn); break;
    case "binary": walkExpr(e.left, fn); walkExpr(e.right, fn); break;
    case "unary": walkExpr(e.expr, fn); break;
    case "structInit": for (const f of e.fields) walkExpr(f.value, fn); break;
    case "array": for (const it of e.items) walkExpr(it, fn); break;
    default: break;
  }
}

function walkStmt(s: Stmt, fn: (s: Stmt) => void, exprFn: (e: Expr) => void): void {
  fn(s);
  switch (s.kind) {
    case "let": if (s.value) walkExpr(s.value, exprFn); break;
    case "assign": walkExpr(s.target, exprFn); walkExpr(s.value, exprFn); break;
    case "expr": walkExpr(s.expr, exprFn); break;
    case "return": if (s.value) walkExpr(s.value, exprFn); break;
    case "if":
      walkExpr(s.cond, exprFn);
      walkBlock(s.then, fn, exprFn);
      if (s.else) {
        if (s.else.kind === "block") walkBlock(s.else, fn, exprFn);
        else walkStmt(s.else, fn, exprFn);
      }
      break;
    case "while": walkExpr(s.cond, exprFn); walkBlock(s.body, fn, exprFn); break;
    case "forRange": walkExpr(s.start, exprFn); walkExpr(s.end, exprFn); walkBlock(s.body, fn, exprFn); break;
    case "forEach": walkExpr(s.iterable, exprFn); walkBlock(s.body, fn, exprFn); break;
    case "fail": if (s.value) walkExpr(s.value, exprFn); break;
    case "block": case "unchecked": case "arena": walkBlock(s.body, fn, exprFn); break;
    case "defer": walkStmt(s.stmt, fn, exprFn); break;
    default: break;
  }
}

function walkBlock(b: Block, fn: (s: Stmt) => void, exprFn: (e: Expr) => void): void {
  for (const s of b.stmts) walkStmt(s, fn, exprFn);
}

/** Collect the features a program uses and the version each one needs. */
export function analyzeFeatures(program: Program, sema: Sema): { features: MigrateFeature[]; builtins: string[] } {
  const counts = new Map<string, number>();
  const add = (name: string, n = 1): void => { counts.set(name, (counts.get(name) ?? 0) + n); };
  const builtins = new Set<string>();

  const typeHasList = (t: Ty | null | undefined): boolean => {
    if (!t) return false;
    if (tyIsList(t)) return true;
    return t.includes("[");
  };

  const visitFunc = (d: FuncDecl): void => {
    add("functions");
    if (d.isMethod) add("methods");
    for (const p of d.params) if (typeHasList(p.ty)) add("list types");
    if (typeHasList(d.returnType)) add("list types");
    if (d.fails.length > 0) add("named failures (fails header)");
    const isOperator = d.name.startsWith("operator");
    if (isOperator) add("operator overloads");
    if (d.name === "new" && d.isMethod) add("constructors");
    walkBlock(d.body, (st) => {
      if (st.kind === "forEach") add("for-in loops");
      if (st.kind === "fail") {
        if (st.value && st.value.kind === "str") add("string failures (deprecated in edition 0.2)");
        else if (st.value && st.value.kind === "ident") add("named failures (fail Name)");
        else if (st.value) add("dynamic failures (fail <value>)");
      }
      if (st.kind === "defer") add("defer");
      if (st.kind === "unchecked") add("unchecked blocks");
      if (st.kind === "arena") add("arena blocks");
      if (st.kind === "let" && typeHasList(st.ty)) add("list types");
    }, (e) => {
      if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
      if (typeHasList(sema.exprTy.get(e))) add("list values");
      if (e.kind === "call") {
        const r = sema.callRes.get(e);
        if (r?.kind === "builtin") builtins.add(r.name);
        if (r?.kind === "strMethod") add("text methods");
        if (r?.kind === "listMethod") add("list methods");
        if (r?.kind === "method") add("method calls");
      }
      if (e.kind === "member" && sema.memberRes.get(e)?.kind === "prop") add("property reads");
      if (e.kind === "structInit") add("struct values");
    });
  };

  for (const d of program.decls) {
    switch (d.kind) {
      case "func": visitFunc(d); break;
      case "struct": {
        add("structs");
        for (const m of d.methods) visitFunc(m);
        for (const p of d.properties ?? []) {
          add("properties");
          if (p.hasGet) add("property get blocks");
          if (p.setBody) add("property set blocks");
          if (p.getBody) walkBlock(p.getBody, () => {}, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") { const r = sema.callRes.get(e); if (r?.kind === "builtin") builtins.add(r.name); }
          });
          if (p.setBody) walkBlock(p.setBody, () => {}, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") { const r = sema.callRes.get(e); if (r?.kind === "builtin") builtins.add(r.name); }
          });
          if (typeHasList(p.ty)) add("list types");
        }
        for (const f of d.fields) if (typeHasList(f.ty)) add("list types");
        break;
      }
      case "class": {
        add("classes");
        for (const m of d.methods) visitFunc(m);
        for (const p of d.properties ?? []) {
          add("properties");
          if (p.hasGet) add("property get blocks");
          if (p.setBody) add("property set blocks");
          if (p.getBody) walkBlock(p.getBody, () => {}, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") { const r = sema.callRes.get(e); if (r?.kind === "builtin") builtins.add(r.name); }
          });
          if (p.setBody) walkBlock(p.setBody, () => {}, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") { const r = sema.callRes.get(e); if (r?.kind === "builtin") builtins.add(r.name); }
          });
          if (typeHasList(p.ty)) add("list types");
        }
        for (const f of d.fields) if (typeHasList(f.ty)) add("list types");
        break;
      }
      case "enum": add("enums"); break;
      case "test": {
        add("tests");
        walkBlock(d.body, (st) => {
          if (st.kind === "fail") {
            if (st.value && st.value.kind === "str") add("string failures (deprecated in edition 0.2)");
            else if (st.value && st.value.kind === "ident") add("named failures (fail Name)");
          }
        }, (e) => {
          if (e.kind === "call") { const r = sema.callRes.get(e); if (r?.kind === "builtin") builtins.add(r.name); }
        });
        break;
      }
      case "settings": add("settings blocks"); break;
      case "edition": break;
      case "import": add("imports"); break;
      case "fileNeeds": add("file effects (needs/fails)"); break;
    }
  }

  // Fold duplicate labels that arise from both statements and expressions.
  const features: MigrateFeature[] = [];
  const needs = "Noctis 0.1.0 (edition 0.1 and 0.2)";
  for (const [name, count] of counts) features.push({ name, count, needs });
  return { features, builtins: [...builtins].sort() };
}

// ---------- shared names for lowered properties and operators ----------

function buildNameMaps(program: Program): { propNames: Map<string, { get: string | null; set: string | null; hasGet: boolean; hasSet: boolean }>; opNames: Map<string, Map<string, string>> } {
  const propNames = new Map<string, { get: string | null; set: string | null; hasGet: boolean; hasSet: boolean }>();
  const opNames = new Map<string, Map<string, string>>();
  for (const d of program.decls) {
    if (d.kind !== "struct" && d.kind !== "class") continue;
    const used = new Set<string>();
    for (const m of d.methods) if (!m.name.startsWith("operator")) used.add(m.name);
    const unique = (base: string): string => {
      let name = base;
      let n = 2;
      while (used.has(name)) name = `${base}_${n++}`;
      used.add(name);
      return name;
    };
    for (const p of d.properties ?? []) {
      propNames.set(`${d.name}.${p.name}`, {
        get: p.hasGet ? unique(`get_${p.name}`) : null,
        set: p.setBody ? unique(`set_${p.name}`) : null,
        hasGet: !!p.hasGet,
        hasSet: !!p.setBody,
      });
    }
    const ops = new Map<string, string>();
    for (const m of d.methods) {
      if (!m.name.startsWith("operator")) continue;
      const op = m.name.slice("operator".length);
      ops.set(op, unique(`op_${OP_SUFFIX[op] ?? "op"}`));
    }
    if (ops.size) opNames.set(d.name, ops);
  }
  return { propNames, opNames };
}

/** Find the operator method for a type (walking parent classes), returning its lowered name. */
function loweredOperatorName(ctx: RuleCtx, ty: Ty, op: string): string | null {
  let cur: string | null = ty;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const m = ctx.opNames.get(cur);
    if (m?.has(op)) return m.get(op)!;
    const cls = ctx.sema.classes.get(cur);
    cur = cls?.parent ?? null;
  }
  return null;
}

function isSimpleReceiver(text: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(text.trim());
}

// ---------- expression rendering with property and operator rewrites ----------

function findPropInfo(ctx: RuleCtx, e: Expr): { owner: string; prop: string; get: string | null; set: string | null; hasGet: boolean; hasSet: boolean } | null {
  if (e.kind !== "member") return null;
  const r = ctx.sema.memberRes.get(e);
  if (!r || r.kind !== "prop") return null;
  const info = ctx.propNames.get(`${r.owner}.${r.prop}`);
  if (!info) return null;
  return { owner: r.owner, prop: r.prop, ...info };
}

interface Rendered {
  text: string;
  changed: boolean;
  cannot?: { feature: string; help: string };
  line: number;
}

function renderExpr(ctx: RuleCtx, e: Expr): Rendered {
  const src = ctx.src;
  const raw = src.text.slice(exprStart(src, e), exprEnd(src, e));
  const line = src.lineOf(exprStart(src, e));

  switch (e.kind) {
    case "member": {
      const prop = findPropInfo(ctx, e);
      if (prop) {
        if (!prop.get) {
          return { text: raw, changed: false, cannot: { feature: `read of property \`${prop.prop}\``, help: "Add a get block before lowering, or change the read by hand." }, line };
        }
        const obj = renderExpr(ctx, e.object);
        return { text: `${obj.text}.${prop.get}()`, changed: true, line };
      }
      const obj = renderExpr(ctx, e.object);
      if (!obj.changed) return { text: raw, changed: false, line };
      return { text: `${obj.text}.${e.name}`, changed: true, line };
    }
    case "binary": {
      const lt = ctx.sema.exprTy.get(e.left);
      if (lt && (ctx.sema.structs.has(lt) || ctx.sema.classes.has(lt))) {
        const method = loweredOperatorName(ctx, lt, e.op);
        if (method) {
          const l = renderExpr(ctx, e.left);
          const r = renderExpr(ctx, e.right);
          return { text: `${l.text}.${method}(${r.text})`, changed: true, line };
        }
      }
      const l = renderExpr(ctx, e.left);
      const r = renderExpr(ctx, e.right);
      if (!l.changed && !r.changed) return { text: raw, changed: false, line };
      return { text: `${l.text} ${e.op} ${r.text}`, changed: true, line };
    }
    case "call": {
      const callee = renderExpr(ctx, e.callee);
      const args = e.args.map((a) => renderExpr(ctx, a));
      if (!callee.changed && args.every((a) => !a.changed)) return { text: raw, changed: false, line };
      return { text: `${callee.text}(${args.map((a) => a.text).join(", ")})`, changed: true, line };
    }
    case "index": {
      const obj = renderExpr(ctx, e.object);
      const idx = renderExpr(ctx, e.index);
      if (!obj.changed && !idx.changed) return { text: raw, changed: false, line };
      return { text: `${obj.text}[${idx.text}]`, changed: true, line };
    }
    case "unary": {
      const inner = renderExpr(ctx, e.expr);
      if (!inner.changed) return { text: raw, changed: false, line };
      const sep = e.op === "mut" || e.op === "move" ? " " : "";
      return { text: `${e.op}${sep}${inner.text}`, changed: true, line };
    }
    case "structInit": {
      const fields = e.fields.map((f) => ({ name: f.name, r: renderExpr(ctx, f.value) }));
      if (fields.every((f) => !f.r.changed)) return { text: raw, changed: false, line };
      return { text: `${e.name} { ${fields.map((f) => `${f.name}: ${f.r.text}`).join(", ")} }`, changed: true, line };
    }
    case "array": {
      const items = e.items.map((it) => renderExpr(ctx, it));
      if (items.every((it) => !it.changed)) return { text: raw, changed: false, line };
      return { text: `[${items.map((it) => it.text).join(", ")}]`, changed: true, line };
    }
    default:
      return { text: raw, changed: false, line };
  }
}

/** Emit edits for the rewritten parts of an expression. Returns true when something changed. */
function collectExprEdits(ctx: RuleCtx, e: Expr): boolean {
  const src = ctx.src;
  const start = exprStart(src, e);
  const end = exprEnd(src, e);
  const line = src.lineOf(start);
  const raw = src.text.slice(start, end);

  const push = (edit: Edit, r: Rendered): void => {
    if (r.cannot) {
      ctx.cannotLower.push({ line: r.line, feature: r.cannot.feature, help: r.cannot.help });
      return;
    }
    ctx.edits.push(edit);
  };

  const propRead = findPropInfo(ctx, e);
  if (propRead) {
    const r = renderExpr(ctx, e);
    if (!r.changed) {
      if (r.cannot) ctx.cannotLower.push({ line: r.line, feature: r.cannot.feature, help: r.cannot.help });
      return false;
    }
    push({ start, end, text: r.text, kind: `property read \`${propRead.prop}\` to \`${propRead.get}\` call` }, r);
    return true;
  }

  if (e.kind === "binary") {
    const lt = ctx.sema.exprTy.get(e.left);
    if (lt && (ctx.sema.structs.has(lt) || ctx.sema.classes.has(lt)) && loweredOperatorName(ctx, lt, e.op)) {
      const method = loweredOperatorName(ctx, lt, e.op)!;
      const r = renderExpr(ctx, e);
      ctx.edits.push({
        start,
        end,
        text: r.text,
        kind: `operator \`${e.op}\` to plain call \`${method}\``,
      });
      return true;
    }
    let changed = false;
    if (collectExprEdits(ctx, e.left)) changed = true;
    if (collectExprEdits(ctx, e.right)) changed = true;
    return changed;
  }

  let changed = false;
  switch (e.kind) {
    case "call":
      changed = collectExprEdits(ctx, e.callee) || changed;
      for (const a of e.args) changed = collectExprEdits(ctx, a) || changed;
      break;
    case "index":
      changed = collectExprEdits(ctx, e.object) || changed;
      changed = collectExprEdits(ctx, e.index) || changed;
      break;
    case "unary":
      changed = collectExprEdits(ctx, e.expr) || changed;
      break;
    case "structInit":
      for (const f of e.fields) changed = collectExprEdits(ctx, f.value) || changed;
      break;
    case "array":
      for (const it of e.items) changed = collectExprEdits(ctx, it) || changed;
      break;
    case "member":
      changed = collectExprEdits(ctx, e.object) || changed;
      break;
    default:
      break;
  }
  void raw;
  return changed;
}

function addChange(ctx: RuleCtx, kind: string, start: number, end: number, next: string, unsure?: string): void {
  ctx.changes.push({
    line: ctx.src.lineOf(start),
    kind,
    old: clip(ctx.src.text.slice(start, end)),
    next: clip(next),
    unsure,
  });
}

function withUnsureComment(ctx: RuleCtx, start: number, replacement: string, reason: string): string {
  const indent = ctx.src.indentAt(start);
  return `// migrate (unsure): ${reason}\n${indent}${replacement}`;
}

/** Walk a statement and emit all expression-level edits. */
function collectStmtEdits(ctx: RuleCtx, s: Stmt): void {
  const src = ctx.src;
  switch (s.kind) {
    case "let":
      if (s.value) collectExprEdits(ctx, s.value);
      return;
    case "assign": {
      const prop = s.target.kind === "member" ? findPropInfo(ctx, s.target) : null;
      if (prop && s.target.kind === "member") {
        const start = exprStart(src, s.target);
        const end = exprEnd(src, s.value);
        const line = src.lineOf(start);
        const objR = renderExpr(ctx, s.target.object);
        const valR = renderExpr(ctx, s.value);
        const objText = objR.text;
        const valText = valR.text;
        if (s.op === "=") {
          if (!prop.set) {
            ctx.cannotLower.push({
              line,
              feature: `assignment to property \`${prop.prop}\` with no set block`,
              help: "Add a set block before lowering, or change the assignment by hand.",
            });
            return;
          }
          const next = `${objText}.${prop.set}(${valText})`;
          ctx.edits.push({ start, end, text: next, kind: `property write \`${prop.prop}\` to \`${prop.set}\` call`, noted: true });
          addChange(ctx, `property write \`${prop.prop}\` to \`${prop.set}\` call`, start, end, next);
          return;
        }
        if (!["+=", "-=", "*=", "/=", "%="].includes(s.op)) {
          ctx.cannotLower.push({ line, feature: `property assignment with \`${s.op}\``, help: "Rewrite this assignment by hand." });
          return;
        }
        if (!prop.get || !prop.set) {
          ctx.cannotLower.push({
            line,
            feature: `compound assignment \`${s.op}\` on property \`${prop.prop}\``,
            help: "Add both get and set blocks before lowering, or change the assignment by hand.",
          });
          return;
        }
        const baseOp = s.op.slice(0, -1);
        const next = `${objText}.${prop.set}(${objText}.${prop.get}() ${baseOp} ${valText})`;
        let unsure: string | undefined;
        if (!isSimpleReceiver(objText)) {
          unsure = `the receiver \`${clip(objText, 40)}\` is evaluated twice after lowering \`${s.op}\` on a property; check for side effects`;
          ctx.unsure.push({ line, reason: unsure });
        }
        const text = unsure ? withUnsureComment(ctx, start, next, unsure) : next;
        ctx.edits.push({ start, end, text, kind: `property update \`${prop.prop}\` to \`${prop.get}\`/\`${prop.set}\` calls`, unsure, noted: true });
        addChange(ctx, `property update \`${prop.prop}\` to \`${prop.get}\`/\`${prop.set}\` calls`, start, end, next, unsure);
        return;
      }
      collectExprEdits(ctx, s.target);
      collectExprEdits(ctx, s.value);
      return;
    }
    case "expr":
      collectExprEdits(ctx, s.expr);
      return;
    case "return":
      if (s.value) collectExprEdits(ctx, s.value);
      return;
    case "if":
      collectExprEdits(ctx, s.cond);
      collectBlockEdits(ctx, s.then);
      if (s.else) {
        if (s.else.kind === "block") collectBlockEdits(ctx, s.else);
        else collectStmtEdits(ctx, s.else);
      }
      return;
    case "while":
      collectExprEdits(ctx, s.cond);
      collectBlockEdits(ctx, s.body);
      return;
    case "forRange":
      collectExprEdits(ctx, s.start);
      collectExprEdits(ctx, s.end);
      collectBlockEdits(ctx, s.body);
      return;
    case "forEach":
      collectExprEdits(ctx, s.iterable);
      collectBlockEdits(ctx, s.body);
      return;
    case "fail":
      if (s.value && s.value.kind !== "str" && s.value.kind !== "ident") collectExprEdits(ctx, s.value);
      return;
    case "block": case "unchecked": case "arena":
      collectBlockEdits(ctx, s.body);
      return;
    case "defer":
      collectStmtEdits(ctx, s.stmt);
      return;
    default:
      return;
  }
}

function collectBlockEdits(ctx: RuleCtx, b: Block): void {
  for (const s of b.stmts) collectStmtEdits(ctx, s);
}

/** Emit edits for property/operator names used inside a declaration body. */
function walkFuncEdits(ctx: RuleCtx, d: FuncDecl): void {
  collectBlockEdits(ctx, d.body);
}

// ---------- rules ----------

function setEditionRule(target: string): Rule {
  return {
    id: `edition-${target}`,
    description: `pin \`edition ${target}\` at the top of the file`,
    apply(ctx: RuleCtx): void {
      const src = ctx.src;
      const decl = ctx.program.decls.find((d) => d.kind === "edition");
      if (decl && decl.kind === "edition") {
        const start = src.locStart(decl.loc);
        const m = /^edition\s+[^\s]+/.exec(src.text.slice(start));
        const end = start + (m ? m[0].length : "edition".length);
        const current = src.text.slice(start, end);
        const next = `edition ${target}`;
        if (current !== next) {
          ctx.edits.push({ start, end, text: next, kind: "edition directive", noted: true });
          addChange(ctx, "edition directive", start, end, next);
        }
        return;
      }
      const next = `edition ${target}\n\n`;
      ctx.edits.push({ start: 0, end: 0, text: next, kind: "edition directive added", noted: true });
      addChange(ctx, "edition directive added", 0, 0, `edition ${target}`);
    },
  };
}

function lowerPropertiesRule(): Rule {
  return {
    id: "property-methods",
    description: "lower properties to explicit get_/set_ methods and rewrite reads and writes",
    apply(ctx: RuleCtx): void {
      const src = ctx.src;
      for (const d of ctx.program.decls) {
        if (d.kind !== "struct" && d.kind !== "class") continue;
        for (const p of d.properties ?? []) {
          const nameStart = src.locStart(p.loc);
          const propKw = src.text.lastIndexOf("property", nameStart);
          if (propKw < 0) continue;
          const afterName = nameStart + p.name.length;
          const openProp = src.text.indexOf("{", afterName);
          if (openProp < 0) continue;
          const closeProp = matchDelim(src.text, openProp, "{", "}");
          const propStart = propKw;
          const propEnd = closeProp + 1;
          const info = ctx.propNames.get(`${d.name}.${p.name}`)!;
          const indent = src.indentAt(propStart);

          const bodyInner = (b: Block, open: number): string => {
            const close = matchDelim(src.text, open, "{", "}");
            const inside = ctx.edits.filter((e) => e.start > open && e.end <= close);
            for (const e of inside) {
              if (!e.noted) {
                addChange(ctx, e.kind, e.start, e.end, e.text, e.unsure);
                e.noted = true;
              }
              const idx = ctx.edits.indexOf(e);
              if (idx >= 0) ctx.edits.splice(idx, 1);
            }
            return applyEdits(src.text.slice(open + 1, close), inside.map((e) => ({ ...e, start: e.start - (open + 1), end: e.end - (open + 1) })));
          };

          const methods: string[] = [];
          if (p.hasGet && p.getBody && info.get) {
            const open = src.locStart(p.getBody.loc);
            methods.push(`fn ${info.get}(self) -> ${p.ty} {${bodyInner(p.getBody, open)}}`);
          }
          if (p.setBody && info.set) {
            const open = src.locStart(p.setBody.loc);
            const param = p.setParam ?? "value";
            methods.push(`fn ${info.set}(self, ${param}: ${p.ty}) {${bodyInner(p.setBody, open)}}`);
          }
          if (methods.length === 0) continue;
          const next = methods.join(`\n${indent}`);
          ctx.edits.push({ start: propStart, end: propEnd, text: next, kind: `property \`${p.name}\` to methods`, noted: true });
          addChange(ctx, `property \`${p.name}\` on \`${d.name}\` to get/set methods`, propStart, propEnd, next);
        }
      }
    },
  };
}

function lowerOperatorsRule(): Rule {
  return {
    id: "operator-calls",
    description: "lower overloaded operators to plain method calls",
    apply(ctx: RuleCtx): void {
      const src = ctx.src;
      for (const d of ctx.program.decls) {
        if (d.kind !== "struct" && d.kind !== "class") continue;
        for (const m of d.methods) {
          if (!m.name.startsWith("operator")) continue;
          const op = m.name.slice("operator".length);
          const methodName = ctx.opNames.get(d.name)?.get(op);
          if (!methodName) continue;
          const opTokPos = src.locStart(m.loc);
          const opKw = src.text.lastIndexOf("operator", opTokPos);
          if (opKw < 0) continue;
          const paren = src.text.indexOf("(", opTokPos);
          if (paren < 0) continue;
          const oldPrefix = src.text.slice(opKw, paren + 1);
          const nextPrefix = `fn ${methodName}(self, `;
          ctx.edits.push({ start: opKw, end: paren + 1, text: nextPrefix, kind: `operator \`${op}\` declaration`, noted: true });
          addChange(ctx, `operator \`${op}\` on \`${d.name}\` to method \`${methodName}\``, opKw, paren + 1, nextPrefix);
        }
      }
    },
  };
}

function deriveFailureName(text: string, used: Set<string>): string {
  const words = text.match(/[A-Za-z0-9]+/g) ?? [];
  let base = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("");
  if (!base || !/^[A-Za-z_]/.test(base)) base = "Failure";
  let name = base;
  let n = 2;
  while (used.has(name)) name = `${base}${n++}`;
  used.add(name);
  return name;
}

/** Insert `fails Name` into a function header; returns the edit or null. */
function failsInsertion(src: Source, d: FuncDecl, names: string[]): { start: number; end: number; text: string } | null {
  const bodyOpen = src.locStart(d.body.loc);
  if (names.length === 0) return null;
  const declStart = src.locStart(d.loc);
  const header = src.text.slice(declStart, bodyOpen);
  const failsIdx = header.search(/\bfails\b/);
  if (failsIdx < 0) {
    const before = src.text[bodyOpen - 1] ?? "";
    const lead = before === " " || before === "\t" || before === "\n" ? "" : " ";
    return { start: bodyOpen, end: bodyOpen, text: `${lead}fails ${names.join(", ")} ` };
  }
  const absFails = declStart + failsIdx;
  const afterFails = skipTrivia(src.text, absFails + "fails".length);
  if (src.text[afterFails] === "{") {
    const close = matchDelim(src.text, afterFails, "{", "}");
    return { start: close, end: close, text: `, ${names.join(", ")} ` };
  }
  // Plain list form: append after the last existing name, directly before the body brace.
  const before = src.text[bodyOpen - 1] ?? "";
  const sep = before === " " || before === "\t" || before === "\n" ? ", " : ", ";
  return { start: bodyOpen, end: bodyOpen, text: `${sep}${names.join(", ")} ` };
}

function upFailStringRule(): Rule {
  return {
    id: "fail-named",
    description: "rewrite `fail \"text\"` to a named failure (`fails Name`, `fail Name`); marked unsure because the stderr text changes",
    apply(ctx: RuleCtx): void {
      const src = ctx.src;
      const used = new Set<string>();
      for (const d of ctx.program.decls) {
        if (d.kind === "func") for (const f of d.fails) used.add(f);
        if (d.kind === "struct" || d.kind === "class") for (const m of d.methods) for (const f of m.fails) used.add(f);
        if (d.kind === "fileNeeds") for (const f of d.fails) used.add(f);
      }
      const byText = new Map<string, string>();
      const nameFor = (text: string): string => {
        let n = byText.get(text);
        if (!n) { n = deriveFailureName(text, used); byText.set(text, n); }
        return n;
      };

      const handleFunc = (d: FuncDecl): void => {
        const newNames: string[] = [];
        const existing = new Set(d.fails);
        const processBlock = (b: Block): void => {
          walkBlock(b, (st) => {
            if (st.kind !== "fail" || !st.value || st.value.kind === "ident") return;
            if (st.value.kind !== "str") {
              ctx.cannotLower.push({
                line: src.lineOf(src.locStart(st.loc)),
                feature: "dynamic fail (the message is not a string literal)",
                help: "Replace it with a named failure by hand: add `fails Name` to the function header and write `fail Name`.",
              });
              return;
            }
            const msg = st.value.value;
            const name = nameFor(msg);
            if (!existing.has(name)) { existing.add(name); newNames.push(name); }
            const start = src.locStart(st.loc);
            const end = exprEnd(src, st.value);
            const reason = `failure name \`${name}\` was derived from the message text; the stderr message changes from "${msg}" to "fail: ${name}". Check this spot.`;
            const replacement = withUnsureComment(ctx, start, `fail ${name}`, reason);
            ctx.edits.push({ start, end, text: replacement, kind: `string fail to named failure \`${name}\``, unsure: reason, noted: true });
            addChange(ctx, "string fail to named failure", start, end, `fail ${name}`, reason);
            ctx.unsure.push({ line: src.lineOf(start), reason });
          }, () => {});
        };
        processBlock(d.body);
        if (newNames.length > 0) {
          const ins = failsInsertion(src, d, newNames);
          if (ins) {
            ctx.edits.push({ start: ins.start, end: ins.end, text: ins.text, kind: "add fails to header", noted: true });
            addChange(ctx, "add `fails` to function header", ins.start, ins.end, ins.text);
          }
        }
      };

      for (const d of ctx.program.decls) {
        if (d.kind === "func") handleFunc(d);
        else if (d.kind === "struct" || d.kind === "class") {
          for (const m of d.methods) handleFunc(m);
          for (const p of d.properties ?? []) {
            if (p.getBody) {
              const fake: FuncDecl = { kind: "func", name: `${d.name}.${p.name}.get`, params: [], returnType: p.ty, needs: [], fails: [], body: p.getBody, loc: p.loc, isPublic: true, isExport: false, isExtern: false, strict: true, isMethod: true, owner: d.name };
              handleFunc(fake);
            }
            if (p.setBody) {
              const fake: FuncDecl = { kind: "func", name: `${d.name}.${p.name}.set`, params: [], returnType: "void", needs: [], fails: [], body: p.setBody, loc: p.loc, isPublic: true, isExport: false, isExtern: false, strict: true, isMethod: true, owner: d.name };
              handleFunc(fake);
            }
          }
        } else if (d.kind === "test") {
          walkBlock(d.body, (st) => {
            if (st.kind !== "fail" || !st.value || st.value.kind === "ident") return;
            if (st.value.kind !== "str") {
              ctx.cannotLower.push({
                line: src.lineOf(src.locStart(st.loc)),
                feature: "dynamic fail (the message is not a string literal)",
                help: "Replace it with a named failure by hand: write `fail Name` inside a lenient test block.",
              });
              return;
            }
            const msg = st.value.value;
            const name = nameFor(msg);
            const start = src.locStart(st.loc);
            const end = exprEnd(src, st.value);
            const reason = `failure name \`${name}\` was derived from the message text; the stderr message changes from "${msg}" to "fail: ${name}". Check this spot.`;
            const replacement = withUnsureComment(ctx, start, `fail ${name}`, reason);
            ctx.edits.push({ start, end, text: replacement, kind: `string fail to named failure \`${name}\``, unsure: reason, noted: true });
            addChange(ctx, "string fail to named failure", start, end, `fail ${name}`, reason);
            ctx.unsure.push({ line: src.lineOf(start), reason });
          }, () => {});
        }
      }
    },
  };
}

/** Rewrite rules per edition pair: "from->to". Every rule is tested. */
export const REWRITE_RULES: Record<string, Rule[]> = {
  "0.1->0.1": [setEditionRule("0.1")],
  "0.2->0.2": [setEditionRule("0.2"), upFailStringRule()],
  "0.2->0.1": [setEditionRule("0.1"), lowerPropertiesRule(), lowerOperatorsRule()],
  "0.1->0.2": [setEditionRule("0.2"), upFailStringRule()],
};

export const REWRITE_RULE_TABLE: Record<string, { id: string; description: string }[]> = Object.fromEntries(
  Object.entries(REWRITE_RULES).map(([pair, rules]) => [pair, rules.map((r) => ({ id: r.id, description: r.description }))]),
);

function emitStructuralEdits(ctx: RuleCtx): void {
  for (const d of ctx.program.decls) {
    if (d.kind === "func") walkFuncEdits(ctx, d);
    else if (d.kind === "struct" || d.kind === "class") {
      for (const m of d.methods) walkFuncEdits(ctx, m);
      for (const p of d.properties ?? []) {
        if (p.getBody) collectBlockEdits(ctx, p.getBody);
        if (p.setBody) collectBlockEdits(ctx, p.setBody);
      }
    } else if (d.kind === "test") {
      collectBlockEdits(ctx, d.body);
    }
  }
}

function applyChangesToEdits(ctx: RuleCtx): void {
  // Record a change entry for every edit that does not have one yet.
  for (const e of ctx.edits) {
    if (e.noted) continue;
    addChange(ctx, e.kind, e.start, e.end, e.text, e.unsure);
    e.noted = true;
  }
}

/**
 * Rewrite Noctis source toward the target edition (`to`: "0.1" or "0.2").
 * When unsure, the function still rewrites, marks the spot in the code, and reports it.
 */
export function migrateSource(text: string, opts: { to: string; file?: string }): MigrateReport {
  const file = opts.file ?? "input.noct";
  const to = opts.to;
  if (!MIGRATE_EDITIONS.includes(to)) {
    return {
      ok: false,
      to,
      fromEdition: null,
      fromEffective: "0.2",
      features: [],
      builtins: [],
      changes: [],
      unsure: [],
      cannotLower: [],
      output: text,
      diagnostics: [{ code: "E171", severity: "error", message: `Unsupported target edition \`${to}\`. Supported editions: ${MIGRATE_EDITIONS.join(", ")}.`, line: 1, phase: "type" }],
      note: "",
    };
  }
  const parsed = parse(text, file);
  const program = parsed.program;
  const editionDecl = program.decls.find((d): d is Extract<TopDecl, { kind: "edition" }> => d.kind === "edition");
  const fromEdition = editionDecl ? editionDecl.value : null;
  const fromEffective = fromEdition ?? "0.2";

  const sema = analyze(program, {});
  const diagnostics = [...parsed.diagnostics, ...sema.diags];
  const { features, builtins } = analyzeFeatures(program, sema);

  if (hasErrors(parsed.diagnostics) || hasErrors(sema.diags)) {
    return {
      ok: false,
      to,
      fromEdition,
      fromEffective,
      features,
      builtins,
      changes: [],
      unsure: [],
      cannotLower: [],
      output: text,
      diagnostics,
      note: "The file has errors; migrate did not rewrite it. Fix the errors first.",
    };
  }

  const src = new Source(text);
  const { propNames, opNames } = buildNameMaps(program);
  const ctx: RuleCtx = {
    text,
    program,
    sema,
    src,
    target: to,
    edits: [],
    changes: [],
    unsure: [],
    cannotLower: [],
    propNames,
    opNames,
    fromDeclared: fromEdition,
  };

  const pair = `${fromEffective}->${to}`;
  const rules = REWRITE_RULES[pair] ?? [];
  const needStructural = rules.some((r) => r.id === "property-methods" || r.id === "operator-calls" || r.id === "fail-named");
  // Expression edits are needed for property/operator lowering; rules use them when they remove
  // property declarations (the property bodies are inlined into the generated methods).
  if (rules.some((r) => r.id === "property-methods" || r.id === "operator-calls")) emitStructuralEdits(ctx);

  // Apply rules for this pair: structural name rewriting first, then declaration rewrites,
  // then fail conversions (so nested expression edits are already in ctx.edits).
  const ordered = [...rules].sort((a, b) => rank(a.id) - rank(b.id));
  for (const rule of ordered) rule.apply(ctx);
  applyChangesToEdits(ctx);

  // Deduplicate edits that occupy the exact same span (keep the first rule's edit).
  const seen = new Set<string>();
  const uniqueEdits: Edit[] = [];
  for (const e of ctx.edits) {
    const k = `${e.start}:${e.end}:${e.kind}`;
    if (seen.has(k)) continue;
    seen.add(k);
    uniqueEdits.push(e);
  }
  // Drop edits that start at the same offset as another edit with a wider span (outer wins).
  const output = applyEdits(text, uniqueEdits);
  void needStructural;

  const changed = output !== text;
  const note = changed
    ? `Wrote a rewrite toward edition ${to}. The result may not be trusted as it is. Review the diff (git diff) or the backup, and run your own tests and checks. Even when check and tests pass, a pass is not proof that the program still does what it did.`
    : `No rewrite was needed for edition ${to}.`;
  return {
    ok: true,
    to,
    fromEdition,
    fromEffective,
    features,
    builtins,
    changes: [...ctx.changes].sort((a, b) => a.line - b.line),
    unsure: ctx.unsure,
    cannotLower: ctx.cannotLower,
    output,
    diagnostics,
    note,
  };
}

function rank(id: string): number {
  switch (id) {
    case "property-methods": return 1;
    case "operator-calls": return 2;
    case "edition-0.1": case "edition-0.2": return 3;
    case "fail-named": return 4;
    default: return 5;
  }
}
