import {
  Program, TopDecl, FuncDecl, Block, Stmt, Expr, Ty, Loc,
  tyIsList, tyListElem,
} from "./types.ts";
import { Sema } from "./sema.ts";
import { EDITION } from "./brand.ts";

/** Memory mode carried by the typed IR. One value per module, from `settings gc`. */
export type MemoryMode = "gc" | "frame" | "pool" | "custom" | "c";

export interface IrParam {
  name: string;
  ty: Ty;
  isMut: boolean;
  isMove: boolean;
}

export interface IrFunction {
  name: string;
  params: IrParam[];
  returnType: Ty;
  needs: string[];
  fails: string[];
  memoryMode: MemoryMode;
  lenient: boolean;
  isMethod: boolean;
  isExtern: boolean;
  isExport: boolean;
  owner: string | null;
  body: IrBlock;
  loc: Loc;
}

export interface IrBlock {
  stmts: IrStmt[];
}

export type IrStmt =
  | { kind: "let"; name: string; ty: Ty; init: IrExpr | null; isConst: boolean; loc: Loc }
  | { kind: "assign"; target: IrExpr; op: string; value: IrExpr; loc: Loc }
  | { kind: "expr"; expr: IrExpr; loc: Loc }
  | { kind: "return"; value: IrExpr | null; loc: Loc }
  | { kind: "if"; cond: IrExpr; then: IrBlock; else: IrBlock | null; loc: Loc }
  | { kind: "while"; cond: IrExpr; body: IrBlock; loc: Loc }
  | { kind: "forRange"; name: string; start: IrExpr; end: IrExpr; body: IrBlock; loc: Loc }
  | { kind: "forEach"; name: string; iterable: IrExpr; elemTy: Ty; body: IrBlock; loc: Loc }
  | { kind: "break"; loc: Loc }
  | { kind: "continue"; loc: Loc }
  | { kind: "fail"; value: IrExpr | null; loc: Loc }
  | { kind: "block"; body: IrBlock; loc: Loc }
  | { kind: "defer"; stmt: IrStmt; loc: Loc }
  | { kind: "unchecked"; body: IrBlock; loc: Loc }
  | { kind: "arena"; name: string; body: IrBlock; loc: Loc };

export type IrExpr =
  | { kind: "int"; value: string; ty: Ty; loc: Loc }
  | { kind: "float"; value: string; ty: Ty; loc: Loc }
  | { kind: "str"; value: string; ty: Ty; loc: Loc }
  | { kind: "bool"; value: boolean; ty: Ty; loc: Loc }
  | { kind: "local"; name: string; ty: Ty; loc: Loc }
  | { kind: "member"; object: IrExpr; name: string; ty: Ty; resolved: string; loc: Loc }
  | { kind: "call"; name: string; resolved: string; callee: IrExpr | null; args: IrExpr[]; ty: Ty; loc: Loc }
  | { kind: "index"; object: IrExpr; index: IrExpr; ty: Ty; loc: Loc }
  | { kind: "binary"; op: string; left: IrExpr; right: IrExpr; ty: Ty; loc: Loc }
  | { kind: "unary"; op: string; expr: IrExpr; ty: Ty; loc: Loc }
  | { kind: "structInit"; name: string; fields: { name: string; value: IrExpr }[]; ty: Ty; loc: Loc }
  | { kind: "array"; items: IrExpr[]; ty: Ty; loc: Loc };

export interface IrStruct {
  name: string;
  fields: { name: string; ty: Ty }[];
  methods: string[];
}

export interface IrClass {
  name: string;
  parent: string | null;
  fields: { name: string; ty: Ty }[];
  methods: string[];
}

export interface IrEnum {
  name: string;
  variants: string[];
}

export interface IrTest {
  name: string;
  body: IrBlock;
  loc: Loc;
}

export interface IrModule {
  edition: string;
  memoryMode: MemoryMode;
  structs: IrStruct[];
  classes: IrClass[];
  enums: IrEnum[];
  functions: IrFunction[];
  tests: IrTest[];
}

function memoryModeOf(sema: Sema): MemoryMode {
  const a = sema.settings.allocator;
  if (a === "default") return "gc";
  return a;
}

function tyOf(e: Expr, sema: Sema): Ty {
  return sema.exprTy.get(e) ?? "?";
}

/** Build the typed IR for a checked program. The input must have no errors. */
export function buildTypedIr(program: Program, sema: Sema): IrModule {
  const memoryMode = memoryModeOf(sema);
  const mod: IrModule = {
    edition: EDITION,
    memoryMode,
    structs: [],
    classes: [],
    enums: [],
    functions: [],
    tests: [],
  };

  const lowerBlock = (b: Block): IrBlock => ({ stmts: b.stmts.map(lowerStmt) });

  const lowerStmt = (s: Stmt): IrStmt => {
    switch (s.kind) {
      case "let":
        return {
          kind: "let",
          name: s.name,
          ty: s.ty ?? (s.value ? tyOf(s.value, sema) : "?"),
          init: s.value ? lowerExpr(s.value) : null,
          isConst: s.isConst,
          loc: s.loc,
        };
      case "assign":
        return { kind: "assign", target: lowerExpr(s.target), op: s.op, value: lowerExpr(s.value), loc: s.loc };
      case "expr":
        return { kind: "expr", expr: lowerExpr(s.expr), loc: s.loc };
      case "return":
        return { kind: "return", value: s.value ? lowerExpr(s.value) : null, loc: s.loc };
      case "if":
        return {
          kind: "if",
          cond: lowerExpr(s.cond),
          then: lowerBlock(s.then),
          else: s.else ? (s.else.kind === "block" ? lowerBlock(s.else) : { stmts: [lowerStmt(s.else)] }) : null,
          loc: s.loc,
        };
      case "while":
        return { kind: "while", cond: lowerExpr(s.cond), body: lowerBlock(s.body), loc: s.loc };
      case "forRange":
        return { kind: "forRange", name: s.varName, start: lowerExpr(s.start), end: lowerExpr(s.end), body: lowerBlock(s.body), loc: s.loc };
      case "forEach": {
        const it = lowerExpr(s.iterable);
        const elemTy = tyIsList(it.ty) ? tyListElem(it.ty) : "?";
        return { kind: "forEach", name: s.varName, iterable: it, elemTy, body: lowerBlock(s.body), loc: s.loc };
      }
      case "break": return { kind: "break", loc: s.loc };
      case "continue": return { kind: "continue", loc: s.loc };
      case "fail": return { kind: "fail", value: s.value ? lowerExpr(s.value) : null, loc: s.loc };
      case "block": return { kind: "block", body: lowerBlock(s.body), loc: s.loc };
      case "defer": return { kind: "defer", stmt: lowerStmt(s.stmt), loc: s.loc };
      case "unchecked": return { kind: "unchecked", body: lowerBlock(s.body), loc: s.loc };
      case "arena": return { kind: "arena", name: s.name, body: lowerBlock(s.body), loc: s.loc };
    }
  };

  const lowerExpr = (e: Expr): IrExpr => {
    const ty = tyOf(e, sema);
    switch (e.kind) {
      case "int": return { kind: "int", value: e.value, ty, loc: e.loc };
      case "float": return { kind: "float", value: e.value, ty, loc: e.loc };
      case "str": return { kind: "str", value: e.value, ty, loc: e.loc };
      case "bool": return { kind: "bool", value: e.value, ty, loc: e.loc };
      case "ident": {
        const r = sema.identRes.get(e);
        const rt = r && (r.kind === "local" || r.kind === "self" || r.kind === "selfField") ? r.ty : ty;
        return { kind: "local", name: e.name, ty: rt, loc: e.loc };
      }
      case "member": {
        const r = sema.memberRes.get(e);
        let resolved = "unknown";
        if (r) {
          if (r.kind === "field") resolved = "field";
          else if (r.kind === "prop") resolved = "prop";
          else if (r.kind === "lenProp") resolved = "len";
          else if (r.kind === "enumVariant") resolved = "enumVariant";
          else if (r.kind === "ns") resolved = "namespace";
        }
        return { kind: "member", object: lowerExpr(e.object), name: e.name, ty, resolved, loc: e.loc };
      }
      case "call": {
        const r = sema.callRes.get(e);
        let name = "?";
        let resolved = "unknown";
        let callee: IrExpr | null = null;
        if (r) {
          if (r.kind === "func") { name = r.name; resolved = "func"; }
          else if (r.kind === "builtin") { name = r.name; resolved = "builtin"; }
          else if (r.kind === "ctor") { name = r.cls; resolved = "ctor"; }
          else if (r.kind === "method") { name = `${r.owner}.${r.method}`; resolved = "method"; }
          else if (r.kind === "strMethod") { name = `str.${r.method}`; resolved = "strMethod"; }
          else if (r.kind === "listMethod") { name = `list.${r.method}`; resolved = "listMethod"; }
        }
        if (e.callee.kind === "member") callee = lowerExpr(e.callee);
        return { kind: "call", name, resolved, callee, args: e.args.map(lowerExpr), ty, loc: e.loc };
      }
      case "index":
        return { kind: "index", object: lowerExpr(e.object), index: lowerExpr(e.index), ty, loc: e.loc };
      case "binary":
        return { kind: "binary", op: e.op, left: lowerExpr(e.left), right: lowerExpr(e.right), ty, loc: e.loc };
      case "unary":
        return { kind: "unary", op: e.op, expr: lowerExpr(e.expr), ty, loc: e.loc };
      case "structInit":
        return { kind: "structInit", name: e.name, fields: e.fields.map((f) => ({ name: f.name, value: lowerExpr(f.value) })), ty, loc: e.loc };
      case "array":
        return { kind: "array", items: e.items.map(lowerExpr), ty, loc: e.loc };
    }
  };

  const lowerParam = (p: FuncDecl["params"][number]): IrParam => ({
    name: p.name,
    ty: p.ty ?? "?",
    isMut: p.isMut,
    isMove: p.isMove,
  });

  const lowerFunc = (d: FuncDecl, isMethod: boolean, owner: string | null): IrFunction => {
    const info = !isMethod && !owner ? sema.funcs.get(d.name) : undefined;
    return {
      name: d.name,
      params: d.params.map(lowerParam),
      returnType: info?.returnType ?? d.returnType ?? "void",
      needs: [...(info?.needs ?? d.needs ?? [])],
      fails: [...(info?.fails ?? d.fails ?? [])],
      memoryMode,
      lenient: info?.lenient ?? !d.strict,
      isMethod,
      isExtern: d.isExtern,
      isExport: d.isExport,
      owner,
      body: lowerBlock(d.body),
      loc: d.loc,
    };
  };

  for (const d of program.decls) {
    switch (d.kind) {
      case "func":
        mod.functions.push(lowerFunc(d, false, null));
        break;
      case "struct": {
        const info = sema.structs.get(d.name);
        mod.structs.push({
          name: d.name,
          fields: (info?.fields ?? []).map((f) => ({ name: f.name, ty: f.ty })),
          methods: (info?.methodOrder ?? d.methods.map((m) => m.name)),
        });
        for (const m of d.methods) mod.functions.push(lowerFunc(m, true, d.name));
        break;
      }
      case "class": {
        const info = sema.classes.get(d.name);
        mod.classes.push({
          name: d.name,
          parent: d.extends,
          fields: (info?.fields ?? []).map((f) => ({ name: f.name, ty: f.ty })),
          methods: d.methods.map((m) => m.name),
        });
        for (const m of d.methods) mod.functions.push(lowerFunc(m, true, d.name));
        break;
      }
      case "enum":
        mod.enums.push({ name: d.name, variants: [...d.variants] });
        break;
      case "test":
        mod.tests.push({ name: d.name, body: lowerBlock(d.body), loc: d.loc });
        break;
      case "import":
      case "fileNeeds":
      case "settings":
        break;
    }
  }

  return mod;
}

/** Print the typed IR in a readable text form. Stable enough for docs and tests. */
export function formatIr(mod: IrModule): string {
  const out: string[] = [];
  out.push(`module edition ${mod.edition} memory ${mod.memoryMode}`);
  for (const s of mod.structs) {
    out.push(`struct ${s.name} { ${s.fields.map((f) => `${f.name}: ${f.ty}`).join(", ")} }`);
  }
  for (const c of mod.classes) {
    out.push(`class ${c.name}${c.parent ? ` extends ${c.parent}` : ""} { ${c.fields.map((f) => `${f.name}: ${f.ty}`).join(", ")} }`);
  }
  for (const e of mod.enums) out.push(`enum ${e.name} { ${e.variants.join(", ")} }`);
  for (const f of mod.functions) {
    const effects = [
      f.needs.length ? ` needs ${f.needs.join(" ")}` : "",
      f.fails.length ? ` fails ${f.fails.join(" ")}` : "",
    ].join("");
    const ps = f.params.map((p) => `${p.isMut ? "mut " : ""}${p.isMove ? "move " : ""}${p.name}: ${p.ty}`).join(", ");
    out.push(`fn ${f.owner ? f.owner + "." : ""}${f.name}(${ps}) -> ${f.returnType}${effects} [memory ${f.memoryMode}]${f.isExtern ? " extern" : ""} {`);
    formatBlock(f.body, 1, out);
    out.push("}");
  }
  for (const t of mod.tests) {
    out.push(`test "${t.name}" {`);
    formatBlock(t.body, 1, out);
    out.push("}");
  }
  return out.join("\n") + "\n";
}

function formatBlock(b: IrBlock, depth: number, out: string[]): void {
  for (const s of b.stmts) formatStmt(s, depth, out);
}

function formatStmt(s: IrStmt, depth: number, out: string[]): void {
  const pad = "  ".repeat(depth);
  switch (s.kind) {
    case "let": out.push(`${pad}let ${s.name}: ${s.ty}${s.init ? " = " + formatExpr(s.init) : ""}`); break;
    case "assign": out.push(`${pad}${formatExpr(s.target)} ${s.op} ${formatExpr(s.value)}`); break;
    case "expr": out.push(`${pad}${formatExpr(s.expr)}`); break;
    case "return": out.push(`${pad}return${s.value ? " " + formatExpr(s.value) : ""}`); break;
    case "if":
      out.push(`${pad}if ${formatExpr(s.cond)} {`);
      formatBlock(s.then, depth + 1, out);
      if (s.else) { out.push(`${pad}} else {`); formatBlock(s.else, depth + 1, out); }
      out.push(`${pad}}`);
      break;
    case "while":
      out.push(`${pad}while ${formatExpr(s.cond)} {`);
      formatBlock(s.body, depth + 1, out);
      out.push(`${pad}}`);
      break;
    case "forRange":
      out.push(`${pad}for ${s.name} in ${formatExpr(s.start)}..${formatExpr(s.end)} {`);
      formatBlock(s.body, depth + 1, out);
      out.push(`${pad}}`);
      break;
    case "forEach":
      out.push(`${pad}for ${s.name}: ${s.elemTy} in ${formatExpr(s.iterable)} {`);
      formatBlock(s.body, depth + 1, out);
      out.push(`${pad}}`);
      break;
    case "break": out.push(`${pad}break`); break;
    case "continue": out.push(`${pad}continue`); break;
    case "fail": out.push(`${pad}fail${s.value ? " " + formatExpr(s.value) : ""}`); break;
    case "block":
      out.push(`${pad}{`);
      formatBlock(s.body, depth + 1, out);
      out.push(`${pad}}`);
      break;
    case "defer": out.push(`${pad}defer {`); formatStmt(s.stmt, depth + 1, out); out.push(`${pad}}`); break;
    case "unchecked":
      out.push(`${pad}unchecked {`);
      formatBlock(s.body, depth + 1, out);
      out.push(`${pad}}`);
      break;
    case "arena":
      out.push(`${pad}arena ${s.name} {`);
      formatBlock(s.body, depth + 1, out);
      out.push(`${pad}}`);
      break;
  }
}

function formatExpr(e: IrExpr): string {
  switch (e.kind) {
    case "int": return e.value;
    case "float": return e.value;
    case "str": return JSON.stringify(e.value);
    case "bool": return e.value ? "true" : "false";
    case "local": return e.name;
    case "member": return `${formatExpr(e.object)}.${e.name}`;
    case "call": return `${e.name}(${e.args.map(formatExpr).join(", ")})`;
    case "index": return `${formatExpr(e.object)}[${formatExpr(e.index)}]`;
    case "binary": return `(${formatExpr(e.left)} ${e.op} ${formatExpr(e.right)})`;
    case "unary": return `${e.op}${formatExpr(e.expr)}`;
    case "structInit": return `${e.name} { ${e.fields.map((f) => `${f.name}: ${formatExpr(f.value)}`).join(", ")} }`;
    case "array": return `[${e.items.map(formatExpr).join(", ")}]`;
  }
}
