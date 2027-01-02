import {
  diag, Diagnostic, Loc, Program, TopDecl, FuncDecl, Param, Block, Stmt, Expr, Ty,
  StructDecl, ClassDecl, TestDecl, EnumDecl, Call, Member, Ident, FieldDecl,
  tyIsList, tyListElem, PropDecl, PropInfo,
} from "./types.ts";
import { VERSION } from "./brand.ts";

export const SUPPORTED_EDITIONS = ["0.1", "0.2"];

export const UNKNOWN = "?";

const BINARY_OPS = ["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">="];
const DUMMY_LOC: Loc = { line: 0, col: 0, endCol: 0 };

export type CallRes =
  | { kind: "func"; name: string }
  | { kind: "builtin"; name: string }
  | { kind: "method"; owner: string; method: string; ownerKind: "class" | "struct" }
  | { kind: "ctor"; cls: string }
  | { kind: "strMethod"; method: string }
  | { kind: "listMethod"; method: string };

export type MemberRes =
  | { kind: "field"; owner: string; field: string; ownerKind: "class" | "struct" }
  | { kind: "prop"; owner: string; prop: string; ownerKind: "class" | "struct" }
  | { kind: "lenProp" }
  | { kind: "enumVariant"; index: number }
  | { kind: "ns"; path: string };

export type IdentRes =
  | { kind: "local"; ty: Ty; name: string }
  | { kind: "self"; ty: Ty }
  | { kind: "selfField"; ty: Ty; name: string };

export interface FuncInfo {
  decl: FuncDecl;
  name: string;
  params: Ty[];
  returnType: Ty;
  lenient: boolean;
  needs: string[];
  fails: string[];
}

export interface MethodInfo {
  decl: FuncDecl;
  name: string;
  params: Ty[];
  returnType: Ty;
  implOwner: string;
  lenient: boolean;
  needs: string[];
  fails: string[];
}

export interface FieldInfo {
  name: string;
  ty: Ty;
  owner: string;
}

export interface StructInfo {
  decl: StructDecl;
  fields: FieldInfo[];
  fieldMap: Map<string, FieldInfo>;
  methods: Map<string, MethodInfo>;
  methodOrder: string[];
  props: Map<string, PropInfo>;
}

export interface ClassInfo {
  decl: ClassDecl;
  parent: string | null;
  fields: FieldInfo[];
  fieldMap: Map<string, FieldInfo>;
  methods: Map<string, MethodInfo>;
  vtableOrder: string[];
  ctorOwn: MethodInfo | null;
  props: Map<string, PropInfo>;
}

export interface EnumInfo {
  decl: EnumDecl;
}

interface Sig {
  params: Ty[];
  returnType: Ty;
}

interface FnState {
  kind: "func" | "class" | "struct" | "test";
  owner: string;
  name: string;
  sig: Sig;
  paramDecls: Param[];
  lenient: boolean;
  needs: string[];
  fails: string[];
  selfType: string | null;
}

interface VarInfo {
  ty: Ty;
  isConst: boolean;
  moved: boolean;
  loc: Loc;
  used: boolean;
  freed?: boolean;
}

export interface GcSettings {
  allocator: "default" | "frame" | "pool" | "custom" | "c";
  frameLimit: number;
  allocFn: string | null;
  freeFn: string | null;
}

interface StdSpec {
  params: Ty[] | null;
  ret: Ty;
  needs: string[];
  variadic?: boolean;
}

const STD: Record<string, StdSpec> = {
  "std.io.print": { params: null, ret: "void", needs: ["Console"], variadic: true },
  "std.io.println": { params: null, ret: "void", needs: ["Console"], variadic: true },
  "std.io.input": { params: [], ret: "str", needs: ["Console"] },
  "std.fs.read": { params: ["str"], ret: "str", needs: ["FileSystem"] },
  "std.fs.write": { params: ["str", "str"], ret: "bool", needs: ["FileSystem"] },
  "std.fs.exists": { params: ["str"], ret: "bool", needs: ["FileSystem"] },
  "std.cli.args": { params: [], ret: "[str]", needs: ["Env"] },
  "std.env.get": { params: ["str"], ret: "str", needs: ["Env"] },
  "std.time.now_ms": { params: [], ret: "i64", needs: ["Clock"] },
  "std.time.sleep": { params: ["i64"], ret: "void", needs: ["Clock"] },
  "std.random.next": { params: [], ret: "i64", needs: ["Random"] },
  "std.math.sqrt": { params: ["f64"], ret: "f64", needs: [] },
  "std.math.floor": { params: ["f64"], ret: "f64", needs: [] },
  "std.math.ceil": { params: ["f64"], ret: "f64", needs: [] },
  "std.math.sin": { params: ["f64"], ret: "f64", needs: [] },
  "std.math.cos": { params: ["f64"], ret: "f64", needs: [] },
  "std.math.pow": { params: ["f64", "f64"], ret: "f64", needs: [] },
  "std.math.abs": { params: ["numeric"], ret: "numeric", needs: [] },
  "std.math.min": { params: ["numeric", "numeric"], ret: "numeric", needs: [] },
  "std.math.max": { params: ["numeric", "numeric"], ret: "numeric", needs: [] },
  "std.json.encode_str": { params: ["str"], ret: "str", needs: [] },
  "std.json.encode_i64": { params: ["i64"], ret: "str", needs: [] },
  "std.json.encode_f64": { params: ["f64"], ret: "str", needs: [] },
  "std.json.encode_bool": { params: ["bool"], ret: "str", needs: [] },
  "std.json.object": { params: ["[str]", "[str]"], ret: "str", needs: [] },
  "std.json.array": { params: ["[str]"], ret: "str", needs: [] },
  "std.json.has": { params: ["str", "str"], ret: "bool", needs: [] },
  "std.json.get_str": { params: ["str", "str"], ret: "str", needs: [] },
  "std.json.get_raw": { params: ["str", "str"], ret: "str", needs: [] },
  "std.json.get_i64": { params: ["str", "str"], ret: "i64", needs: [] },
  "std.json.get_f64": { params: ["str", "str"], ret: "f64", needs: [] },
  "std.json.get_bool": { params: ["str", "str"], ret: "bool", needs: [] },
  "std.json.keys": { params: ["str"], ret: "[str]", needs: [] },
  "std.regex.is_match": { params: ["str", "str"], ret: "bool", needs: [] },
  "std.regex.find": { params: ["str", "str"], ret: "str", needs: [] },
  "std.regex.replace": { params: ["str", "str", "str"], ret: "str", needs: [] },
  "std.http.get": { params: ["str"], ret: "str", needs: ["Network"] },
  "std.http.post": { params: ["str", "str"], ret: "str", needs: ["Network"] },
  "std.date.now_ms": { params: [], ret: "i64", needs: ["Clock"] },
  "std.date.format": { params: ["i64", "str"], ret: "str", needs: [] },
  "std.date.parse": { params: ["str"], ret: "i64", needs: [] },
  "std.path.join": { params: ["str", "str"], ret: "str", needs: [] },
  "std.path.dirname": { params: ["str"], ret: "str", needs: [] },
  "std.path.basename": { params: ["str"], ret: "str", needs: [] },
  "std.path.ext": { params: ["str"], ret: "str", needs: [] },
  "std.map.new": { params: [], ret: "Map", needs: [] },
  "std.map.set": { params: ["Map", "str", "str"], ret: "void", needs: [] },
  "std.map.get": { params: ["Map", "str", "str"], ret: "str", needs: [] },
  "std.map.has": { params: ["Map", "str"], ret: "bool", needs: [] },
  "std.map.delete": { params: ["Map", "str"], ret: "bool", needs: [] },
  "std.map.keys": { params: ["Map"], ret: "[str]", needs: [] },
  "std.map.len": { params: ["Map"], ret: "i64", needs: [] },
  "std.map.set_i64": { params: ["Map", "str", "i64"], ret: "void", needs: [] },
  "std.map.get_i64": { params: ["Map", "str", "i64"], ret: "i64", needs: [] },
  "std.str.split": { params: ["str", "str"], ret: "[str]", needs: [] },
  "std.str.trim": { params: ["str"], ret: "str", needs: [] },
  "std.str.upper": { params: ["str"], ret: "str", needs: [] },
  "std.str.lower": { params: ["str"], ret: "str", needs: [] },
  "std.str.contains": { params: ["str", "str"], ret: "bool", needs: [] },
  "std.str.starts_with": { params: ["str", "str"], ret: "bool", needs: [] },
  "std.str.ends_with": { params: ["str", "str"], ret: "bool", needs: [] },
  "std.str.replace": { params: ["str", "str", "str"], ret: "str", needs: [] },
  "std.log.info": { params: ["str"], ret: "void", needs: ["Console"] },
  "std.log.warn": { params: ["str"], ret: "void", needs: ["Console"] },
  "std.log.error": { params: ["str"], ret: "void", needs: ["Console"] },
  "std.mem.live_bytes": { params: [], ret: "i64", needs: [] },
  "std.mem.live_objects": { params: [], ret: "i64", needs: [] },
};

const NAMESPACES = new Set(["std", "std.io", "std.fs", "std.cli", "std.env", "std.time", "std.random", "std.math", "std.json", "std.regex", "std.http", "std.mem", "std.date", "std.path", "std.log", "std.str", "std.map"]);

const BUILTIN_NAMES = ["print", "println", "len", "str", "int", "float", "assert", "input", "alloc", "free", "raw_alloc", "raw_free"];

function lev(a: string, b: string): number {
  const dp: number[] = [];
  for (let j = 0; j <= b.length; j++) dp[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

function suggest(name: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestD = 3;
  for (const c of candidates) {
    const d = lev(name.toLowerCase(), c.toLowerCase());
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

function typeName(t: Ty): string {
  return t === UNKNOWN ? "unknown" : t;
}

export class Sema {
  edition = "0.2";
  private skipPropHasGetCheck = false;
  diags: Diagnostic[] = [];
  funcs = new Map<string, FuncInfo>();
  structs = new Map<string, StructInfo>();
  classes = new Map<string, ClassInfo>();
  enums = new Map<string, EnumInfo>();
  settings: GcSettings = { allocator: "default", frameLimit: 0, allocFn: null, freeFn: null };
  exprTy = new Map<Expr, Ty>();
  callRes = new Map<Call, CallRes>();
  memberRes = new Map<Member, MemberRes>();
  identRes = new Map<Ident, IdentRes>();

  private regDiags: Diagnostic[] = [];
  private report = false;
  private lint = false;
  private changed = false;
  private cur: FnState | null = null;
  private scopes: Map<string, VarInfo>[] = [];
  private declared: { name: string; v: VarInfo }[] = [];
  private classDrafts = new Map<string, { decl: ClassDecl; ownFields: FieldInfo[]; ownMethods: MethodInfo[]; ownCtor: MethodInfo | null; props: Map<string, PropInfo> }>();
  private methodWork: { kind: "class" | "struct"; owner: string; info: MethodInfo }[] = [];
  private tests: TestDecl[] = [];
  private inUnchecked = 0;
  private deferStack: string[][] = [];

  constructor(program: Program, opts: { lint?: boolean } = {}) {
    this.lint = !!opts.lint;
    this.readSettings(program);
    this.register(program);
    for (let pass = 0; pass < 6; pass++) {
      this.changed = false;
      this.runPass(false);
      if (!this.changed) break;
    }
    this.finalizeSigs();
    this.checkOverrides();
    this.runPass(true);
    this.diags = [...this.regDiags, ...this.diags];
  }

  // ---------- settings ----------

  private readSettings(program: Program): void {
    let seen = false;
    for (const d of program.decls) {
      if (d.kind === "edition") {
        if (!SUPPORTED_EDITIONS.includes(d.value)) {
          this.regError("E170", `This file pins Noctis edition \`${d.value}\`, which this compiler (${VERSION}) does not support. Supported editions: ${SUPPORTED_EDITIONS.join(", ")}.`, d.loc, `Use a compiler that supports edition ${d.value}, or change the directive to a supported edition.`);
        } else {
          this.edition = d.value;
        }
        continue;
      }
      if (d.kind !== "settings") continue;
      if (d.group !== "gc") {
        this.regError("E130", `Noctis has no settings group named \`${d.group}\`.`, d.loc, "Use `settings gc { ... }`.");
        continue;
      }
      if (seen) this.regError("E021", "This file has two `settings gc` blocks.", d.loc, "Keep one `settings gc` block.");
      seen = true;
      for (const en of d.entries) {
        if (en.key === "allocator") {
          const vals = ["default", "frame", "pool", "custom", "c"];
          if (!vals.includes(en.value)) this.regError("E131", `Unknown allocator \`${en.value}\`.`, en.loc, "Use `default`, `frame`, `pool`, `custom`, or `c`.");
          else this.settings.allocator = en.value as GcSettings["allocator"];
        } else if (en.key === "frame_limit") {
          const n = Number(en.value.replace(/_/g, ""));
          if (!Number.isFinite(n) || n < 0) this.regError("E132", "`frame_limit` needs a whole number of bytes.", en.loc, "Write a non-negative number, such as `frame_limit: 1048576`.");
          else this.settings.frameLimit = Math.floor(n);
        } else if (en.key === "alloc") {
          this.settings.allocFn = en.value;
        } else if (en.key === "free") {
          this.settings.freeFn = en.value;
        } else {
          this.regError("E133", `Unknown setting \`${en.key}\`.`, en.loc, "Settings are `allocator`, `frame_limit`, `alloc`, and `free`.");
        }
      }
    }
  }

  // ---------- registration ----------

  private regError(code: string, message: string, loc: Loc, fix?: string, phase: Diagnostic["phase"] = "type"): void {
    this.regDiags.push(diag(code, message, loc, fix, phase));
  }

  private error(code: string, message: string, loc: Loc, fix?: string, phase: Diagnostic["phase"] = "type", severity: Diagnostic["severity"] = "error"): void {
    if (this.report) this.diags.push(diag(code, message, loc, fix, phase, severity));
  }

  private makeMethod(decl: FuncDecl, owner: string, kind: "class" | "struct"): MethodInfo {
    const hasSelf = decl.params.length > 0 && decl.params[0]!.name === "self";
    const paramDecls = hasSelf ? decl.params.slice(1) : decl.params;
    return {
      decl, name: decl.name, params: paramDecls.map((p) => p.ty ?? UNKNOWN),
      returnType: decl.returnType ?? UNKNOWN, implOwner: owner, lenient: !decl.strict,
      needs: decl.needs, fails: decl.fails,
    };
  }

  private checkOperatorMethod(m: FuncDecl, owner: string): boolean {
    if (!m.name.startsWith("operator")) return true;
    const op = m.name.slice(8);
    if (!BINARY_OPS.includes(op)) {
      this.regError("E097", `Noctis does not support the operator \`${op}\` on a type.`, m.loc, "Supported operators: + - * / % == != < <= > >=");
      return false;
    }
    const operandParams = m.params.slice(1);
    if (operandParams.length !== 1) {
      this.regError("E150", `The operator \`${op}\` in \`${owner}\` needs exactly one operand parameter.`, m.loc, "Write `operator + (other: T) -> R { ... }`.");
      return false;
    }
    if (!operandParams[0]!.ty) {
      this.regError("E150", `The operator \`${op}\` needs a typed operand.`, operandParams[0]!.loc, "Add a type to the operand, for example `(other: T)`.");
      return false;
    }
    return true;
  }

  findOperator(op: string, lt: Ty, rt: Ty, loc?: Loc): MethodInfo | null {
    const info = this.lookupOperator(op, lt, rt);
    if (!info) return null;
    const operandTy = info.params[0];
    if (rt !== UNKNOWN && operandTy && !this.compatible(operandTy, rt)) {
      this.error("E150", "The operand of `" + op + "` must be of type `" + typeName(operandTy) + "`.", loc ?? DUMMY_LOC, "Fix the operand or the operator signature.");
      return null;
    }
    return info;
  }

  lookupOperator(op: string, lt: Ty, rt: Ty): MethodInfo | null {
    if (!BINARY_OPS.includes(op)) return null;
    if (!(this.structs.has(lt) || this.classes.has(lt))) return null;
    const name = "operator" + op;
    return this.structs.get(lt)?.methods.get(name) ?? this.classes.get(lt)?.methods.get(name) ?? null;
  }

  private accessorDecl(
    p: PropDecl,
    owner: string,
    kind: "get" | "set",
    ty: Ty,
    isGet: boolean,
    valueName?: string,
  ): FuncDecl {
    const params: Param[] = [{ name: "self", ty: owner, isMut: false, isMove: false, loc: p.loc }];
    if (!isGet) params.push({ name: valueName ?? "value", ty, isMut: false, isMove: false, loc: p.loc });
    return {
      kind: "func",
      name: `${kind}_${p.name}`,
      params,
      returnType: isGet ? ty : null,
      needs: [],
      fails: [],
      body: isGet ? p.getBody! : p.setBody!,
      loc: p.loc,
      isPublic: false,
      isExport: false,
      isExtern: false,
      strict: true,
      isMethod: true,
      owner,
      ownerParam: owner,
    };
  }

  private collectProps(
    decl: { name: string; properties?: PropDecl[] },
    kind: "struct" | "class",
    add: (key: string, m: MethodInfo) => void,
  ): Map<string, PropInfo> {
    const props = new Map<string, PropInfo>();
    for (const p of decl.properties ?? []) {
      if (!p.hasGet && !p.setBody) {
        this.regError("E021", "The property `" + p.name + "` has no get or set block.", p.loc, "Add `get { ... }` and/or `set(value) { ... }`.");
        continue;
      }
      if (!p.ty || p.ty === UNKNOWN) {
        this.regError("E150", "The property `" + p.name + "` needs a type.", p.loc, "Write `property name: T { ... }`.");
        continue;
      }
      const info: PropInfo = { name: p.name, ty: p.ty, hasGet: !!p.hasGet, hasSet: !!p.setBody, getMethod: null, setMethod: null };
      if (p.hasGet) {
        const d = this.accessorDecl(p, decl.name, "get", p.ty, true);
        const m = this.makeMethod(d, decl.name, kind);
        info.getMethod = `get_${p.name}`;
        this.methodWork.push({ kind, owner: decl.name, info: m });
        add(info.getMethod, m);
      }
      if (p.setBody) {
        const d = this.accessorDecl(p, decl.name, "set", p.ty, false, p.setParam ?? "value");
        const m = this.makeMethod(d, decl.name, kind);
        info.setMethod = `set_${p.name}`;
        this.methodWork.push({ kind, owner: decl.name, info: m });
        add(info.setMethod, m);
      }
      props.set(p.name, info);
    }
    return props;
  }

  private register(program: Program): void {
    const takeName = (name: string, loc: Loc, what: string): boolean => {
      if (this.funcs.has(name) || this.structs.has(name) || this.classes.has(name) || this.enums.has(name)) {
        this.regError("E020", `The name \`${name}\` is already used in this program.`, loc, `Rename this ${what} or the earlier declaration.`);
        return false;
      }
      return true;
    };
    for (const d of program.decls) {
      if (d.kind === "import" || d.kind === "fileNeeds") continue;
      if (d.kind === "test") { this.tests.push(d); continue; }
      if (d.kind === "enum") {
        if (!takeName(d.name, d.loc, "enum")) continue;
        const seen = new Set<string>();
        for (const v of d.variants) {
          if (seen.has(v)) this.regError("E021", `The enum \`${d.name}\` lists \`${v}\` twice.`, d.loc, "Remove the duplicate variant.");
          seen.add(v);
        }
        this.enums.set(d.name, { decl: d });
        continue;
      }
      if (d.kind === "func") {
        if (!takeName(d.name, d.loc, "function")) continue;
        const lenient = !d.strict || d.name === "main";
        if (d.name === "main" && d.params.length > 0) {
          this.regError("E037", "The entry point `main` takes no parameters.", d.loc, "Use `std.cli.args()` to read command line arguments.");
        }
        this.funcs.set(d.name, {
          decl: d, name: d.name, params: d.params.map((p) => p.ty ?? UNKNOWN),
          returnType: d.returnType ?? UNKNOWN, lenient, needs: d.needs, fails: d.fails,
        });
        continue;
      }
      if (d.kind === "struct") {
        if (!takeName(d.name, d.loc, "struct")) continue;
        const fieldMap = new Map<string, FieldInfo>();
        const fields: FieldInfo[] = [];
        for (const f of d.fields) {
          if (fieldMap.has(f.name)) { this.regError("E021", `The struct \`${d.name}\` has two fields named \`${f.name}\`.`, f.loc, "Rename one field."); continue; }
          const info: FieldInfo = { name: f.name, ty: f.ty, owner: d.name };
          fieldMap.set(f.name, info); fields.push(info);
        }
        const methods = new Map<string, MethodInfo>();
        const methodOrder: string[] = [];
        for (const m of d.methods) {
          if (m.name === "new") { this.regError("E032", `A struct does not have a constructor.`, m.loc, `Use a value literal, for example \`${d.name} { ... }\`.`); continue; }
          if (methods.has(m.name)) { this.regError("E021", `The struct \`${d.name}\` has two methods named \`${m.name}\`.`, m.loc, "Rename one method."); continue; }
          if (!this.checkOperatorMethod(m, d.name)) continue;
          const info = this.makeMethod(m, d.name, "struct");
          methods.set(m.name, info); methodOrder.push(m.name);
          this.methodWork.push({ kind: "struct", owner: d.name, info });
        }
        const props = this.collectProps(d, "struct", (key, m) => {
          methods.set(key, m); methodOrder.push(key);
        });
        this.structs.set(d.name, { decl: d, fields, fieldMap, methods, methodOrder, props });
        continue;
      }
      if (d.kind === "class") {
        if (!takeName(d.name, d.loc, "class")) continue;
        const ownFields: FieldInfo[] = [];
        const seenF = new Set<string>();
        for (const f of d.fields) {
          if (seenF.has(f.name)) { this.regError("E021", `The class \`${d.name}\` has two fields named \`${f.name}\`.`, f.loc, "Rename one field."); continue; }
          seenF.add(f.name);
          ownFields.push({ name: f.name, ty: f.ty, owner: d.name });
        }
        const ownMethods: MethodInfo[] = [];
        let ownCtor: MethodInfo | null = null;
        const seenM = new Set<string>();
        for (const m of d.methods) {
          if (seenM.has(m.name)) { this.regError("E021", `The class \`${d.name}\` has two methods named \`${m.name}\`.`, m.loc, "Rename one method."); continue; }
          seenM.add(m.name);
          if (!this.checkOperatorMethod(m, d.name)) continue;
          const info = this.makeMethod(m, d.name, "class");
          if (m.name === "new") { ownCtor = info; this.methodWork.push({ kind: "class", owner: d.name, info }); }
          else { ownMethods.push(info); this.methodWork.push({ kind: "class", owner: d.name, info }); }
        }
        const props = this.collectProps(d, "class", (key, m) => {
          ownMethods.push(m);
        });
        this.classDrafts.set(d.name, { decl: d, ownFields, ownMethods, ownCtor, props });
      }
    }
    for (const name of this.classDrafts.keys()) this.resolveClass(name, []);
  }

  private resolveClass(name: string, stack: string[]): ClassInfo | undefined {
    const existing = this.classes.get(name);
    if (existing) return existing;
    const draft = this.classDrafts.get(name);
    if (!draft) return undefined;
    if (stack.includes(name)) {
      this.regError("E053", `The class \`${name}\` inherits from itself.`, draft.decl.loc, "Remove the inheritance cycle.");
      return undefined;
    }
    let parentInfo: ClassInfo | undefined;
    const ext = draft.decl.extends;
    if (ext) {
      if (this.classDrafts.has(ext)) {
        parentInfo = this.resolveClass(ext, [...stack, name]);
      } else {
        this.regError("E022", `The class \`${name}\` extends \`${ext}\`, but there is no class \`${ext}\`.`, draft.decl.loc, "Declare the base class, or extend an existing class.");
      }
    }
    const fields: FieldInfo[] = parentInfo ? parentInfo.fields.map((f) => ({ ...f })) : [];
    const fieldMap = new Map<string, FieldInfo>(fields.map((f) => [f.name, f]));
    for (const f of draft.ownFields) {
      if (fieldMap.has(f.name)) { this.regError("E021", `The field \`${f.name}\` already exists in a base class.`, this.fieldLoc(draft.decl, f.name), "Use another field name, or remove this field."); continue; }
      fields.push(f); fieldMap.set(f.name, f);
    }
    const methods = new Map<string, MethodInfo>(parentInfo ? parentInfo.methods : []);
    const vtableOrder = parentInfo ? [...parentInfo.vtableOrder] : [];
    for (const m of draft.ownMethods) {
      if (!methods.has(m.name)) vtableOrder.push(m.name);
      methods.set(m.name, m);
    }
    const info: ClassInfo = {
      decl: draft.decl, parent: parentInfo ? parentInfo.decl.name : null, fields, fieldMap,
      methods, vtableOrder, ctorOwn: draft.ownCtor, props: draft.props,
    };
    this.classes.set(name, info);
    return info;
  }

  private fieldLoc(decl: ClassDecl, name: string): Loc {
    return decl.fields.find((f) => f.name === name)?.loc ?? decl.loc;
  }

  effectiveCtor(name: string): MethodInfo | null {
    let cur: ClassInfo | undefined = this.classes.get(name);
    const seen = new Set<string>();
    while (cur && !seen.has(cur.decl.name)) {
      seen.add(cur.decl.name);
      if (cur.ctorOwn) return cur.ctorOwn;
      cur = cur.parent ? this.classes.get(cur.parent) : undefined;
    }
    return null;
  }

  private finalizeSigs(): void {
    const done = new Set<object>();
    const fix = (sig: Sig): void => {
      if (done.has(sig)) return;
      done.add(sig);
      for (let i = 0; i < sig.params.length; i++) if (sig.params[i] === UNKNOWN) sig.params[i] = "i64";
      if (sig.returnType === UNKNOWN) sig.returnType = "void";
    };
    for (const f of this.funcs.values()) fix(f);
    for (const w of this.methodWork) fix(w.info);
    if (this.settings.allocator === "frame") {
      for (const f of this.funcs.values()) {
        if (!f.decl.isExtern && f.returnType === "raw") {
          this.regError("E141", `\`${f.name}\` returns a raw buffer while \`settings gc\` uses the frame allocator.`, f.decl.loc, "Frame buffers are freed when the function exits; use the default allocator or `pool` for returned buffers.");
        }
      }
    }
    if (this.settings.allocator === "custom") {
      const a = this.settings.allocFn ? this.funcs.get(this.settings.allocFn) : undefined;
      const fr = this.settings.freeFn ? this.funcs.get(this.settings.freeFn) : undefined;
      if (!a || !fr) {
        this.regError("E142", "`settings gc { allocator: custom }` needs `alloc:` and `free:` functions.", this.funcs.get("main")?.decl.loc ?? ({ line: 1, col: 1, endCol: 1 } as Loc), "Write functions such as `fn my_alloc(n: i64) -> raw` and `fn my_free(p: raw)`, and name them in the settings block.");
      } else {
        if (a.params.length !== 1 || a.params[0] !== "i64" || a.returnType !== "raw") this.regError("E142", `\`${a.name}\` must have signature \`(i64) -> raw\` to be the allocator.`, a.decl.loc, "Write `fn my_alloc(n: i64) -> raw`.");
        if (fr.params.length !== 1 || fr.params[0] !== "raw" || (fr.returnType !== "void" && fr.returnType !== UNKNOWN)) this.regError("E142", `\`${fr.name}\` must have signature \`(raw) -> void\` to be the deallocator.`, fr.decl.loc, "Write `fn my_free(p: raw)`.");
      }
    }
    const abi = new Set(["i64", "f64", "bool", "cstr", "void"]);
    for (const f of this.funcs.values()) {
      const d = f.decl;
      if (!d.isExtern && !d.isExport) continue;
      d.params.forEach((p, i) => {
        const ty = f.params[i] ?? "i64";
        if (!abi.has(ty)) this.regError("E095", `\`${ty}\` cannot cross the C boundary in \`${d.name}\`.`, p.loc, "Use `cstr`, `i64`, `f64`, or `bool`. A `str` argument converts to `cstr` automatically at the call.");
      });
      if (d.isExport && !abi.has(f.returnType)) {
        this.regError("E095", `\`${f.returnType}\` cannot be returned across the C boundary from \`${d.name}\`.`, d.loc, "Return `cstr`, `i64`, `f64`, `bool`, or nothing.");
      }
    }
  }

  private checkOverrides(): void {
    for (const w of this.methodWork) {
      if (w.kind !== "class") continue;
      const cls = this.classes.get(w.owner);
      if (!cls || !cls.parent) continue;
      const parent = this.classes.get(cls.parent);
      const base = parent?.methods.get(w.info.name);
      if (!base || base === w.info) continue;
      if (base.params.length !== w.info.params.length) {
        this.error("E033", `The method \`${w.info.name}\` in \`${cls.decl.name}\` has ${w.info.params.length} parameter(s), but the base method in \`${parent!.decl.name}\` has ${base.params.length}.`, w.info.decl.loc, "Give the override the same number of parameters as the base method.", "type");
      }
    }
  }

  // ---------- passes ----------

  private runPass(report: boolean): void {
    this.report = report;
    for (const info of this.funcs.values()) {
      const d = info.decl;
      this.analyzeFn({
        kind: "func", owner: "", name: d.name, sig: info, paramDecls: d.params,
        lenient: info.lenient, needs: d.needs, fails: d.fails, selfType: null,
      });
    }
    for (const w of this.methodWork) {
      const info = w.info;
      const hasSelf = info.decl.params.length > 0 && info.decl.params[0]!.name === "self";
      const paramDecls = hasSelf ? info.decl.params.slice(1) : info.decl.params;
      this.analyzeFn({
        kind: w.kind, owner: w.owner, name: info.name, sig: info, paramDecls,
        lenient: info.lenient, needs: info.needs, fails: info.fails, selfType: w.owner,
      });
    }
    for (const t of this.tests) {
      const sig: Sig = { params: [], returnType: "void" };
      this.analyzeFn({
        kind: "test", owner: "", name: `test "${t.name}"`, sig, paramDecls: [], lenient: true,
        needs: [], fails: [], selfType: null, bodyOverride: t.body,
      } as FnState & { bodyOverride: Block });
    }
  }

  private analyzeFn(st: FnState & { bodyOverride?: Block }): void {
    this.cur = st;
    this.scopes = [new Map()];
    this.declared = [];
    if (st.selfType) {
      const sv: VarInfo = { ty: st.selfType, isConst: true, moved: false, loc: { line: 0, col: 0, endCol: 0 }, used: true };
      this.scopes[0]!.set("self", sv);
    }
    st.paramDecls.forEach((p, i) => {
      const v: VarInfo = { ty: st.sig.params[i] ?? UNKNOWN, isConst: false, moved: false, loc: p.loc, used: true };
      this.scopes[0]!.set(p.name, v);
    });
    const decl = st.kind === "test" ? null : (st.sig as unknown as MethodInfo).decl;
    const body = st.bodyOverride ?? (decl as FuncDecl).body;
    this.analyzeBlock(body, false);
    if (this.report && this.lint) {
      for (const d of this.declared) {
        if (!d.v.used && !d.name.startsWith("_")) {
          this.diags.push(diag("W001", `The variable \`${d.name}\` is never used.`, d.v.loc, "Remove it, or use it.", "type", "warning"));
        }
      }
    }
    this.cur = null;
  }

  // ---------- scopes ----------

  private pushScope(): void { this.scopes.push(new Map()); }
  private popScope(): void { this.scopes.pop(); }

  private snapshotFreed(): Map<VarInfo, boolean> {
    const m = new Map<VarInfo, boolean>();
    for (const sc of this.scopes) for (const v of sc.values()) m.set(v, !!v.freed);
    return m;
  }
  private restoreFreed(snap: Map<VarInfo, boolean>): void {
    for (const sc of this.scopes) for (const v of sc.values()) v.freed = snap.get(v) ?? false;
  }
  private unionFreed(a: Map<VarInfo, boolean>, b: Map<VarInfo, boolean>): void {
    for (const sc of this.scopes) for (const v of sc.values()) v.freed = !!a.get(v) || !!b.get(v);
  }

  private lookup(name: string): VarInfo | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const v = this.scopes[i]!.get(name);
      if (v) return v;
    }
    return undefined;
  }

  private declare(name: string, ty: Ty, isConst: boolean, loc: Loc): void {
    const scope = this.scopes[this.scopes.length - 1]!;
    if (scope.has(name)) {
      this.error("E021", `The variable \`${name}\` is already declared in this block.`, loc, "Use another name, or assign to the existing variable.");
    }
    const v: VarInfo = { ty, isConst, moved: false, loc, used: false, freed: false };
    scope.set(name, v);
    this.declared.push({ name, v });
  }

  // ---------- type helpers ----------

  private isSubclass(sub: string, sup: string): boolean {
    if (sub === sup) return true;
    let cur = this.classes.get(sub);
    const seen = new Set<string>();
    while (cur && cur.parent && !seen.has(cur.parent)) {
      if (cur.parent === sup) return true;
      seen.add(cur.parent);
      cur = this.classes.get(cur.parent);
    }
    return false;
  }

  private compatible(expected: Ty, actual: Ty): boolean {
    if (expected === UNKNOWN || actual === UNKNOWN) return true;
    if (expected === actual) return true;
    if (expected === "f64" && actual === "i64") return true;
    if (expected === "cstr" && actual === "str") return true;
    if (expected === "str" && actual === "cstr") return true;
    if (tyIsList(expected) && tyIsList(actual)) {
      const e = tyListElem(expected), a = tyListElem(actual);
      return e === a || e === UNKNOWN || a === UNKNOWN;
    }
    if (this.classes.has(expected) && this.classes.has(actual)) return this.isSubclass(actual, expected);
    return false;
  }

  private expectType(actual: Ty, expected: Ty, loc: Loc, context: string, expr?: Expr): void {
    if (expected === "numeric" || expected === undefined) return;
    if (actual === "void" && expected !== "void" && expected !== UNKNOWN) {
      this.error("E030", `This expression returns nothing, so it cannot be used for ${context}.`, loc, "Remove it from here, or use a function that returns a value.", "type");
      return;
    }
    if (expr && expr.kind === "array" && tyIsList(expected)) {
      const elem = tyListElem(expected);
      let bad: { loc: Loc; ty: Ty } | null = null;
      for (const it of expr.items) {
        const t = this.exprTy.get(it) ?? UNKNOWN;
        if (!this.compatible(elem, t)) { bad = { loc: it.loc, ty: t }; break; }
      }
      if (!bad) {
        this.exprTy.set(expr, expected);
        if (this.report) this.memberRes.size; // no-op
        return;
      }
      if (this.report) {
        this.error("E030", `This list holds a value of type \`${typeName(bad.ty)}\`, but \`${expected}\` needs \`${elem}\`.`, bad.loc, this.fixHint(elem, bad.ty), "type");
      }
      return;
    }
    if (this.compatible(expected, actual)) return;
    if (!this.report) return;
    this.error("E030", `Cannot use a value of type \`${typeName(actual)}\` for ${context}. It needs type \`${expected}\`.`, loc, this.fixHint(expected, actual), "type");
  }

  private fixHint(expected: Ty, actual: Ty): string | undefined {
    if (expected === "str" && ["i64", "f64", "bool"].includes(actual)) return "Convert it with `str(value)`.";
    if (expected === "f64" && actual === "str") return "Convert it with `float(value)`.";
    if (expected === "i64" && actual === "f64") return "Convert it with `int(value)`, or declare the value as `float`.";
    if (expected === "i64" && actual === "str") return "Convert it with `int(value)`.";
    if (expected === "bool") return "Write a true or false test, such as `x > 0`.";
    if (tyIsList(expected)) return `Make a list of type \`${expected}\`.`;
    if (this.classes.has(expected) && this.classes.has(actual)) return `Use a \`${expected}\` value, or make \`${actual}\` extend \`${expected}\`.`;
    return undefined;
  }

  private inferList(expr: Expr): Ty {
    return this.inferExpr(expr);
  }

  // ---------- statements ----------

  private analyzeBlock(block: Block, newScope: boolean): void {
    if (newScope) this.pushScope();
    this.deferStack.push([]);
    for (const s of block.stmts) this.analyzeStmt(s);
    const defers = this.deferStack.pop()!;
    for (const name of defers) {
      const v = this.lookup(name);
      if (v) v.freed = true;
    }
    if (newScope) this.popScope();
  }

  private analyzeStmt(s: Stmt): void {
    const st = this.cur!;
    switch (s.kind) {
      case "let": {
        let ty: Ty | null = s.ty;
        if (s.value) {
          const vt = this.inferExpr(s.value);
          if (ty) this.expectType(vt, ty, s.value.loc, `the value of \`${s.name}\``, s.value);
          else ty = vt;
        }
        ty = ty ?? "i64";
        if (ty === "void") {
          this.error("E030", `The value for \`${s.name}\` returns nothing.`, s.value?.loc ?? s.loc, "Use a function that returns a value, or remove `let` and call it as a statement.", "type");
          ty = "i64";
        }
        if (tyIsList(ty) && this.structs.has(tyListElem(ty))) {
          this.error("E030", `A list of struct values is not supported in Noctis 0.1.`, s.loc, "Use a class, or keep separate lists for the fields.", "type");
        }
        this.declare(s.name, ty, s.isConst, s.nameLoc);
        return;
      }
      case "assign": {
        const t = s.target;
        const vt = this.inferExpr(s.value);
        let tt: Ty;
        const targetLocal = t.kind === "ident" ? this.lookup(t.name) : undefined;
        if (t.kind === "ident" && targetLocal) {
          targetLocal.used = true;
          tt = targetLocal.ty;
          this.exprTy.set(t, tt);
          this.identRes.set(t, { kind: "local", ty: tt, name: t.name });
        } else {
          this.skipPropHasGetCheck = true;
          tt = this.inferExpr(t);
          this.skipPropHasGetCheck = false;
        }
        if (s.op === "+=") {
          if (tt === "str") {
            if (["str", "i64", "f64", "bool"].includes(vt)) { /* ok, converts */ }
            else this.expectType(vt, tt, s.value.loc, "this addition", s.value);
          } else {
            this.expectType(vt, tt, s.value.loc, `this \`${s.op}\` assignment`, s.value);
            if (tt === "bool" || tt === "str") this.error("E030", `The operator \`${s.op}\` does not work on \`${tt}\`.`, s.loc, "Use `=` for this type.");
          }
        } else if (["-=", "*=", "/=", "%="].includes(s.op)) {
          if (!(tt === "i64" || tt === "f64")) this.error("E030", `The operator \`${s.op}\` needs a number, but the left side has type \`${typeName(tt)}\`.`, s.loc, "Use `=` for this type.");
          else this.expectType(vt, tt, s.value.loc, `this \`${s.op}\` assignment`, s.value);
          if (s.op === "%=" && tt === "f64") this.error("E030", "The operator `%=` works on whole numbers only.", s.loc, "Use `int()` on the values first.");
        } else {
          this.expectType(vt, tt, s.value.loc, "this assignment", s.value);
        }
        if (t.kind === "member") {
          const res = this.memberRes.get(t);
          if (res?.kind === "prop") {
            const info = (this.classes.get(res.owner) ?? this.structs.get(res.owner))?.props.get(res.prop);
            if (s.op === "=" && !info?.hasSet) {
              this.error("E150", "The property `" + res.prop + "` has no set block.", t.loc, "Add `set(value) { ... }` to allow assignment.");
            }
          }
        }
        if (t.kind === "ident") {
          const v = this.lookup(t.name);
          if (v) {
            if (v.isConst) this.error("E051", `Cannot assign to \`${t.name}\` because it is a constant.`, t.loc, `Remove \`const\` from the declaration, or use another name.`, "ownership");
            if (v.moved) this.error("E050", `\`${t.name}\` was moved and cannot be used again.`, t.loc, `Do not use \`move\` on \`${t.name}\`, or declare a new variable.`, "ownership");
            if (v.freed) {
              if (s.op === "=") v.freed = false;
              else this.error("E120", `\`${t.name}\` was freed and cannot be used here.`, t.loc, "Assign a new buffer with `=` before using it again.", "ownership");
            }
          } else if (!(st.selfType && this.fieldOf(st.selfType, t.name))) {
            this.error("E036", `Noctis does not know the name \`${t.name}\`.`, t.loc, this.undefinedHint(t.name));
          }
        } else if (t.kind === "index") {
          const ot = this.exprTy.get(t.object) ?? UNKNOWN;
          if (ot === "str") this.error("E030", "Text values cannot be changed in place.", t.loc, "Build a new text value with `+`.");
        }
        return;
      }
      case "expr": this.inferExpr(s.expr); return;
      case "return": {
        if (s.value) {
          const vt = this.inferExpr(s.value);
          if (st.sig.returnType === UNKNOWN) {
            if (vt !== UNKNOWN) { st.sig.returnType = vt; this.changed = true; }
          } else if (st.sig.returnType === "void") {
            this.error("E030", `\`${st.name}\` returns nothing, so \`return\` cannot have a value.`, s.loc, "Remove the value after `return`.");
            this.exprTy.set(s.value, vt);
          } else {
            this.expectType(vt, st.sig.returnType, s.value.loc, `the return value of \`${st.name}\``, s.value);
          }
        } else if (st.sig.returnType === UNKNOWN) {
          st.sig.returnType = "void"; this.changed = true;
        } else if (st.sig.returnType !== "void") {
          this.error("E030", `\`${st.name}\` must return a value of type \`${st.sig.returnType}\`.`, s.loc, "Add a value after `return`.");
        }
        return;
      }
      case "if": {
        const ct = this.inferExpr(s.cond);
        this.expectType(ct, "bool", s.cond.loc, "the condition of `if`", s.cond);
        const before = this.snapshotFreed();
        this.analyzeBlock(s.then, true);
        const afterThen = this.snapshotFreed();
        this.restoreFreed(before);
        if (s.else) {
          if (s.else.kind === "block") this.analyzeBlock(s.else, true);
          else this.analyzeStmt(s.else);
        }
        const afterElse = this.snapshotFreed();
        this.unionFreed(afterThen, afterElse);
        return;
      }
      case "while": {
        const ct = this.inferExpr(s.cond);
        this.expectType(ct, "bool", s.cond.loc, "the condition of `while`", s.cond);
        const before = this.snapshotFreed();
        this.analyzeBlock(s.body, true);
        const after = this.snapshotFreed();
        this.restoreFreed(before);
        this.unionFreed(before, after);
        return;
      }
      case "forRange": {
        const a = this.inferExpr(s.start);
        const b = this.inferExpr(s.end);
        this.expectType(a, "i64", s.start.loc, "the start of the range", s.start);
        this.expectType(b, "i64", s.end.loc, "the end of the range", s.end);
        this.pushScope();
        const v: VarInfo = { ty: "i64", isConst: true, moved: false, loc: s.varLoc, used: true };
        this.scopes[this.scopes.length - 1]!.set(s.varName, v);
        const before = this.snapshotFreed();
        this.analyzeBlock(s.body, false);
        const after = this.snapshotFreed();
        this.restoreFreed(before);
        this.unionFreed(before, after);
        this.popScope();
        return;
      }
      case "forEach": {
        const it = this.inferExpr(s.iterable);
        let elem: Ty = UNKNOWN;
        if (tyIsList(it)) elem = tyListElem(it);
        else if (it !== UNKNOWN) {
          this.error("E030", `A \`for ... in\` loop needs a list, but this has type \`${typeName(it)}\`.`, s.iterable.loc, "Use `for i in 0..len(text)` for text, or loop over a list.");
        }
        this.pushScope();
        const v: VarInfo = { ty: elem, isConst: true, moved: false, loc: s.varLoc, used: true };
        this.scopes[this.scopes.length - 1]!.set(s.varName, v);
        const before = this.snapshotFreed();
        this.analyzeBlock(s.body, false);
        const after = this.snapshotFreed();
        this.restoreFreed(before);
        this.unionFreed(before, after);
        this.popScope();
        return;
      }
      case "break":
      case "continue":
        return;
      case "fail": {
        if (this.edition !== "0.1" && s.value && s.value.kind === "str") {
          this.error("W010", "The string form of `fail` is deprecated in edition 0.2.", s.loc, "Use a named failure: add `fails Name` to the header and write `fail Name`.", "type", "warning");
        }
        if (s.value) {
          if (s.value.kind === "ident") {
            // An error name, not a variable.
            this.exprTy.set(s.value, "str");
          } else {
            const vt = this.inferExpr(s.value);
            this.expectType(vt, "str", s.value.loc, "the message of `fail`", s.value);
          }
        }
        if (!st.lenient && st.fails.length === 0) {
          this.error("E041", `\`${st.name}\` uses \`fail\`, but its header does not list a failure.`, s.loc, "Add `fails ErrorName` to the function header, or remove `fail`.", "effect");
        }
        return;
      }
      case "block": {
        const before = this.snapshotFreed();
        this.analyzeBlock(s.body, true);
        const after = this.snapshotFreed();
        this.restoreFreed(before);
        this.unionFreed(before, after);
        return;
      }
      case "defer": {
        const inner = s.stmt;
        const okShape = inner.kind === "expr" && inner.expr.kind === "call" && inner.expr.callee.kind === "ident" && inner.expr.callee.name === "free" && inner.expr.args.length === 1 && inner.expr.args[0]!.kind === "ident";
        if (!okShape) {
          this.error("E122", "`defer` supports `defer free(buffer)` in Noctis 0.1.", s.loc, "Write `defer free(buffer)` to free a raw buffer on every exit from this block.");
          if (inner.kind === "expr") this.inferExpr(inner.expr);
          return;
        }
        const call = inner.expr as Extract<Expr, { kind: "call" }>;
        const name = (call.args[0] as Ident).name;
        const v = this.lookup(name);
        if (!v) {
          this.error("E036", `Noctis does not know the name \`${name}\`.`, call.args[0]!.loc, this.undefinedHint(name));
          return;
        }
        v.used = true;
        if (v.ty !== "raw") this.error("E125", `\`free\` needs a raw buffer, but \`${name}\` has type \`${typeName(v.ty)}\`.`, call.args[0]!.loc, "Use `defer free` only on a buffer from `alloc`.");
        if (v.freed) this.error("E120", `\`${name}\` was freed and cannot be used here.`, call.args[0]!.loc, "Remove the earlier `free`.", "ownership");
        if (this.deferStack[this.deferStack.length - 1]!.includes(name)) this.error("E121", `\`${name}\` already has a deferred free in this block.`, s.loc, "Remove the second `defer free`.", "ownership");
        this.deferStack[this.deferStack.length - 1]!.push(name);
        this.callRes.set(call, { kind: "builtin", name: "free" });
        this.exprTy.set(call, "void");
        return;
      }
      case "unchecked": {
        this.inUnchecked++;
        this.analyzeBlock(s.body, true);
        this.inUnchecked--;
        return;
      }
      case "arena": {
        const before = this.snapshotFreed();
        this.analyzeBlock(s.body, true);
        const after = this.snapshotFreed();
        this.restoreFreed(before);
        this.unionFreed(before, after);
        return;
      }
    }
  }

  // ---------- expressions ----------

  private fieldOf(owner: string, name: string): FieldInfo | undefined {
    return this.classes.get(owner)?.fieldMap.get(name) ?? this.structs.get(owner)?.fieldMap.get(name);
  }

  private undefinedHint(name: string): string | undefined {
    const st = this.cur;
    if (st?.selfType) {
      const f = this.fieldOf(st.selfType, name);
      if (f) return undefined;
    }
    const names: string[] = [];
    for (const sc of this.scopes) for (const k of sc.keys()) names.push(k);
    if (st?.selfType) for (const f of (this.classes.get(st.selfType)?.fields ?? this.structs.get(st.selfType)?.fields ?? [])) names.push(f.name);
    for (const k of this.funcs.keys()) names.push(k);
    for (const b of BUILTIN_NAMES) names.push(b);
    const s = suggest(name, names);
    if (s) return `Did you mean \`${s}\`?`;
    return "Declare it with `let` first, or check the spelling.";
  }

  private pathOf(expr: Expr): string | null {
    if (expr.kind === "ident" && expr.name === "std") return "std";
    if (expr.kind === "member") {
      const base = this.pathOf(expr.object);
      if (base) return base + "." + expr.name;
    }
    return null;
  }

  private inferExpr(e: Expr): Ty {
    const st = this.cur!;
    let ty: Ty = UNKNOWN;
    switch (e.kind) {
      case "int": ty = "i64"; break;
      case "float": ty = "f64"; break;
      case "str": ty = "str"; break;
      case "bool": ty = "bool"; break;
      case "ident": {
        const v = this.lookup(e.name);
        if (v) {
          v.used = true;
          if (v.freed) {
            this.error("E120", `\`${e.name}\` was freed and cannot be used here.`, e.loc, "Do not use a buffer after `free`. Allocate a new one, or remove the `free`.", "ownership");
          }
          if (v.moved) {
            const isMoveOperand = false;
            this.error("E050", `\`${e.name}\` was moved and cannot be used again.`, e.loc, `Remove \`move\` from the earlier use, or declare a new variable.`, "ownership");
            this.identRes.set(e, { kind: "local", ty: v.ty, name: e.name });
          } else {
            this.identRes.set(e, { kind: "local", ty: v.ty, name: e.name });
          }
          ty = v.ty;
        } else if (st.selfType && e.name === "self") {
          this.identRes.set(e, { kind: "self", ty: st.selfType });
          ty = st.selfType;
        } else if (st.selfType && this.fieldOf(st.selfType, e.name)) {
          const f = this.fieldOf(st.selfType, e.name)!;
          this.identRes.set(e, { kind: "selfField", ty: f.ty, name: e.name });
          ty = f.ty;
        } else if (e.name === "std") {
          this.error("E034", "`std` is a namespace, not a value.", e.loc, "Use a function such as `std.io.print(...)`.");
        } else if (this.funcs.has(e.name)) {
          this.error("E035", `\`${e.name}\` is a function. Functions are not values in Noctis 0.1.`, e.loc, `Call it: \`${e.name}(...)\`.`);
        } else if (this.classes.has(e.name) || this.structs.has(e.name) || this.enums.has(e.name)) {
          this.error("E035", `\`${e.name}\` is a type, not a value.`, e.loc, this.classes.has(e.name) ? `Make a value with \`${e.name}(...)\`.` : `Make a value with \`${e.name} { ... }\`.`);
        } else if (BUILTIN_NAMES.includes(e.name)) {
          this.error("E035", `\`${e.name}\` is a built-in function. Call it with arguments.`, e.loc, `Write \`${e.name}(...)\`.`);
        } else {
          this.error("E036", `Noctis does not know the name \`${e.name}\`.`, e.loc, this.undefinedHint(e.name));
          this.identRes.set(e, { kind: "local", ty: UNKNOWN, name: e.name });
        }
        break;
      }
      case "member": {
        const path = this.pathOf(e);
        if (path === "std" || path?.startsWith("std.")) {
          if (NAMESPACES.has(path)) {
            this.memberRes.set(e, { kind: "ns", path });
            ty = `ns:${path}`;
          } else if (STD[path]) {
            this.error("E034", `\`${path}\` is a function. Call it with arguments.`, e.loc, `Write \`${path}(...)\`.`);
            ty = `ns:${path}`;
          } else {
            const s = suggest(path, Object.keys(STD));
            this.error("E034", `Noctis has no standard function named \`${path}\`.`, e.loc, s ? `Did you mean \`${s}\`?` : "Check the name in `noctis guide`.");
            ty = UNKNOWN;
          }
          break;
        }
        if (e.object.kind === "ident" && this.enums.has(e.object.name) && !this.lookup(e.object.name)) {
          const en = this.enums.get(e.object.name)!;
          const idx = en.decl.variants.indexOf(e.name);
          if (idx < 0) {
            this.error("E031", `The enum \`${en.decl.name}\` has no variant \`${e.name}\`.`, e.loc, `Use one of: ${en.decl.variants.join(", ")}.`);
          } else {
            this.memberRes.set(e, { kind: "enumVariant", index: idx });
            ty = "i64";
          }
          break;
        }
        const ot = this.inferExpr(e.object);
        if (ot === "str" || tyIsList(ot)) {
          if (e.name === "len") {
            this.memberRes.set(e, { kind: "lenProp" });
            ty = "i64";
          } else if (["push", "pop", "len"].includes(e.name) && tyIsList(ot)) {
            this.error("E035", `\`${e.name}\` is a method. Call it: \`${e.name}(...)\`.`, e.loc, `Write \`.${e.name}()\`.`);
          } else if (e.name === "len") {
            this.error("E035", "`len` is a method. Call it: `len()`.", e.loc, "Write `.len()`.");
          } else {
            const hint = (e.name === "length" || e.name === "size") ? "Use `len(value)`." : `Text and lists have these members: len, ${ot === "str" ? "(none)" : "push, pop"}.`;
            this.error("E033", `\`${typeName(ot)}\` has no member named \`${e.name}\`.`, e.loc, hint);
          }
          break;
        }
        if (ot === "cstr") {
          this.error("E033", "`cstr` has no members in Noctis 0.1.", e.loc, "Convert it with `str(value)` first.");
          break;
        }
        const ownerInfo = this.classes.get(ot) ?? this.structs.get(ot);
        if (ownerInfo) {
          const prop = ownerInfo.props.get(e.name);
          if (prop) {
            if (!prop.hasGet && !this.skipPropHasGetCheck) {
              this.error("E150", "The property `" + e.name + "` has no get block.", e.loc, "Add `get { ... }` to allow reading it.");
            }
            this.memberRes.set(e, { kind: "prop", owner: ot, prop: e.name, ownerKind: this.classes.has(ot) ? "class" : "struct" });
            ty = prop.ty;
            break;
          }
          const f = ownerInfo.fieldMap.get(e.name);
          if (f) {
            this.memberRes.set(e, { kind: "field", owner: ot, field: e.name, ownerKind: this.classes.has(ot) ? "class" : "struct" });
            ty = f.ty;
          } else if (ownerInfo.methods.has(e.name)) {
            this.error("E035", `\`${e.name}\` is a method. Call it: \`${e.name}(...)\`.`, e.loc, `Write \`.${e.name}()\`.`);
          } else {
            const fields = ownerInfo.fields.map((x) => x.name);
            const methods = [...ownerInfo.methods.keys()];
            const s = suggest(e.name, [...fields, ...methods]);
            this.error("E033", `\`${ot}\` has no member named \`${e.name}\`.`, e.loc, s ? `Did you mean \`${s}\`?` : (fields.length ? `Fields: ${fields.join(", ")}.` : "It has no fields."));
          }
          break;
        }
        if (ot !== UNKNOWN) {
          this.error("E033", `\`${typeName(ot)}\` has no member named \`${e.name}\`.`, e.loc, undefined);
        }
        break;
      }
      case "index": {
        const ot = this.inferExpr(e.object);
        const it = this.inferExpr(e.index);
        this.expectType(it, "i64", e.index.loc, "a list index", e.index);
        if (tyIsList(ot)) ty = tyListElem(ot);
        else if (ot === "str" || ot === "cstr") ty = "str";
        else if (ot === "raw") {
          if (this.inUnchecked === 0) this.error("E123", "Indexing a raw buffer needs an `unchecked` block.", e.loc, "Wrap this access in `unchecked { ... }` after you check the bounds yourself.");
          ty = "i64";
        } else if (ot !== UNKNOWN) this.error("E030", `\`${typeName(ot)}\` cannot be indexed.`, e.loc, "Only lists, text, and raw buffers can use `[...]`.");
        break;
      }
      case "binary": {
        const a = this.inferExpr(e.left);
        const b = this.inferExpr(e.right);
        ty = this.inferBinary(e, a, b);
        break;
      }
      case "unary": {
        const it = this.inferExpr(e.expr);
        if (e.op === "move") {
          if (e.expr.kind === "ident") {
            const v = this.lookup(e.expr.name);
            if (!v) {
              this.error("E036", `Noctis does not know the name \`${e.expr.name}\`.`, e.expr.loc, this.undefinedHint(e.expr.name));
            } else if (v.moved) {
              this.error("E050", `\`${e.expr.name}\` was already moved.`, e.loc, "Each value can be moved only once.", "ownership");
            } else {
              v.moved = true;
            }
          }
          ty = it;
        } else if (e.op === "mut") {
          ty = it;
        } else if (e.op === "-") {
          if (it === UNKNOWN || it === "i64" || it === "f64") ty = it;
          else this.error("E030", `The operator \`-\` needs a number, not \`${typeName(it)}\`.`, e.loc);
        } else if (e.op === "!") {
          this.expectType(it, "bool", e.expr.loc, "the operand of `!`", e.expr);
          ty = "bool";
        }
        break;
      }
      case "structInit": {
        if (this.classes.has(e.name)) {
          const ctor = this.effectiveCtor(e.name)!;
          const hint = ctor ? `Call the constructor: \`${e.name}(...)\`.` : `Make a value with \`${e.name}()\` and add a \`new\` constructor.`;
          this.error("E032", `\`${e.name}\` is a class, not a struct. Classes are made with a constructor.`, e.loc, hint);
          for (const f of e.fields) this.inferExpr(f.value);
          ty = e.name;
          break;
        }
        const info = this.structs.get(e.name);
        if (!info) {
          const s = suggest(e.name, this.structs.keys());
          this.error("E022", `There is no struct named \`${e.name}\`.`, e.nameLoc, s ? `Did you mean \`${s}\`?` : "Declare it with `struct`.");
          for (const f of e.fields) this.inferExpr(f.value);
          break;
        }
        for (const init of e.fields) {
          const vt = this.inferExpr(init.value);
          const f = info.fieldMap.get(init.name);
          if (!f) {
            const s = suggest(init.name, info.fieldMap.keys());
            this.error("E031", `The struct \`${e.name}\` has no field \`${init.name}\`.`, init.loc, s ? `Did you mean \`${s}\`?` : `Fields: ${info.fields.map((x) => x.name).join(", ")}.`);
          } else {
            this.expectType(vt, f.ty, init.value.loc, `field \`${init.name}\``, init.value);
          }
        }
        ty = e.name;
        break;
      }
      case "array": {
        const tys = e.items.map((it) => this.inferExpr(it));
        let elem: Ty = UNKNOWN;
        for (const t of tys) {
          if (t === UNKNOWN) continue;
          if (elem === UNKNOWN) elem = t;
          else if (elem === t) continue;
          else if ((elem === "i64" && t === "f64") || (elem === "f64" && t === "i64")) elem = "f64";
          else if (this.compatible(elem, t)) continue;
          else this.error("E030", `This list mixes \`${elem}\` and \`${typeName(t)}\` values.`, e.loc, "Make every item the same type.");
        }
        if (elem === "f64") {
          e.items.forEach((it, i) => { if (tys[i] === "i64") this.exprTy.set(it, "i64"); });
        }
        if (this.structs.has(elem)) {
          this.error("E030", "A list of struct values is not supported in Noctis 0.1.", e.loc, "Use a class, or keep separate lists for the fields.", "type");
        }
        ty = `[${elem}]`;
        break;
      }
      case "call": ty = this.inferCall(e); break;
    }
    if (ty !== `ns:${this.pathOf(e) ?? ""}`) this.exprTy.set(e, ty);
    return ty;
  }

  private inferBinary(e: Extract<Expr, { kind: "binary" }>, a: Ty, b: Ty): Ty {
    const op = e.op;
    const num = (t: Ty) => t === "i64" || t === "f64";
    const unk = a === UNKNOWN || b === UNKNOWN;
    if (!unk && (this.structs.has(a) || this.classes.has(a))) {
      if (this.lookupOperator(op, a, b)) {
        const m = this.findOperator(op, a, b, e.loc);
        if (m) return m.returnType;
      }
    }
    if (op === "+") {
      if (a === "str" || b === "str") {
        const ok = (t: Ty) => t === "str" || t === "i64" || t === "f64" || t === "bool" || t === UNKNOWN || t === "cstr";
        if (!ok(a) || !ok(b)) {
          this.error("E030", `Cannot join \`${typeName(a)}\` and \`${typeName(b)}\` with \`+\`.`, e.loc, "Use `str(value)` on the value first.");
        }
        return "str";
      }
      if (a === "cstr" || b === "cstr") {
        this.error("E030", "Cannot use `+` on `cstr`.", e.loc, "Convert with `str(value)` first.");
        return "str";
      }
      if (unk) return (a === "f64" || b === "f64") ? "f64" : UNKNOWN;
      if (num(a) && num(b)) return (a === "f64" || b === "f64") ? "f64" : "i64";
      this.error("E030", `The operator \`+\` does not work on \`${typeName(a)}\` and \`${typeName(b)}\`.`, e.loc, a === "bool" || b === "bool" ? "Use `&&` or `||` for true/false values." : undefined);
      return UNKNOWN;
    }
    if (op === "-" || op === "*" || op === "/") {
      if (unk) return (a === "f64" || b === "f64") ? "f64" : UNKNOWN;
      if (num(a) && num(b)) return (a === "f64" || b === "f64") ? "f64" : "i64";
      this.error("E030", `The operator \`${op}\` needs numbers, not \`${typeName(a)}\` and \`${typeName(b)}\`.`, e.loc, a === "str" || b === "str" ? "Convert text with `int(...)` or `float(...)`." : undefined);
      return UNKNOWN;
    }
    if (op === "%") {
      if (unk) return UNKNOWN;
      if (a === "i64" && b === "i64") return "i64";
      this.error("E030", "The operator `%` needs two whole numbers.", e.loc, "Use `int(value)` to make a whole number.");
      return UNKNOWN;
    }
    if (op === "<" || op === "<=" || op === ">" || op === ">=") {
      if (unk) return "bool";
      if (num(a) && num(b)) return "bool";
      if (a === "str" && b === "str") {
        this.error("E030", "Text values cannot use `<` or `>`.", e.loc, "Compare lengths with `.len`, or compare two numbers.");
      } else {
        this.error("E030", `The operator \`${op}\` needs numbers, not \`${typeName(a)}\` and \`${typeName(b)}\`.`, e.loc, undefined);
      }
      return "bool";
    }
    if (op === "==" || op === "!=") {
      if (unk) return "bool";
      const same = a === b || (num(a) && num(b)) || (this.classes.has(a) && this.classes.has(b) && (this.isSubclass(a, b) || this.isSubclass(b, a)));
      if (same && a !== "void") return "bool";
      this.error("E030", `Cannot compare \`${typeName(a)}\` with \`${typeName(b)}\`.`, e.loc, ["cstr", "str"].includes(a) || ["cstr", "str"].includes(b) ? "Convert `cstr` with `str(...)` first." : undefined);
      return "bool";
    }
    if (op === "&&" || op === "||") {
      if (!unk) {
        this.expectType(a, "bool", e.left.loc, `the left side of \`${op}\``, e.left);
        this.expectType(b, "bool", e.right.loc, `the right side of \`${op}\``, e.right);
      }
      return "bool";
    }
    return UNKNOWN;
  }

  private checkEffect(needs: string[], fails: string[], loc: Loc, callee: string): void {
    const st = this.cur;
    if (!st || st.lenient) return;
    for (const eff of needs) {
      if (!st.needs.includes(eff)) {
        this.error("E040", `\`${st.name}\` calls \`${callee}\`, which needs \`${eff}\`, but \`${st.name}\` does not declare \`needs ${eff}\`.`, loc, `Add \`needs ${eff}\` to the header of \`${st.name}\`.`, "effect");
      }
    }
    for (const f of fails) {
      if (!st.fails.includes(f)) {
        this.error("E041", `\`${st.name}\` calls \`${callee}\`, which can fail with \`${f}\`, but \`${st.name}\` does not declare \`fails ${f}\`.`, loc, `Add \`fails ${f}\` to the header of \`${st.name}\`.`, "effect");
      }
    }
  }

  private checkArgs(name: string, params: Ty[], args: Expr[], loc: Loc, argStart: number): void {
    if (this.report && args.length !== params.length) {
      const fix = args.length < params.length ? `Add ${params.length - args.length} missing argument(s).` : `Remove ${args.length - params.length} extra argument(s).`;
      this.error("E037", `\`${name}\` needs ${params.length} argument(s), but ${args.length} were given.`, loc, fix);
    }
    for (let i = argStart; i < Math.min(args.length, params.length); i++) {
      const t = this.exprTy.get(args[i]!) ?? UNKNOWN;
      this.expectType(t, params[i]!, args[i]!.loc, `argument ${i - argStart + 1} of \`${name}\``, args[i]!);
    }
  }

  private printable(t: Ty): boolean {
    return t === "i64" || t === "f64" || t === "bool" || t === "str" || t === "cstr" || tyIsList(t) || t === UNKNOWN || this.enums.has(t);
  }

  private inferCall(e: Extract<Expr, { kind: "call" }>): Ty {
    const callee = e.callee;
    if (callee.kind === "ident") {
      const name = callee.name;
      const local = this.lookup(name);
      if (local) {
        for (const a of e.args) this.inferExpr(a);
        this.error("E035", `\`${name}\` is a value, not a function.`, e.loc, "Noctis 0.1 has no function values.");
        return UNKNOWN;
      }
      if (this.classes.has(name)) {
        const cls = this.classes.get(name)!;
        const ctor = this.effectiveCtor(name);
        const argTys = e.args.map((a) => this.inferExpr(a));
        this.callRes.set(e, { kind: "ctor", cls: name });
        if (!ctor) {
          if (this.report && e.args.length !== 0) {
            this.error("E037", `\`${name}\` has no constructor that takes arguments.`, e.loc, `Define \`fn new(...)\` in \`${name}\`, or write \`${name}()\`.`);
          }
          return name;
        }
        this.checkArgs(name, ctor.params, e.args, e.loc, 0);
        void argTys;
        // Constructor body effects belong to the class, not the caller.
        return name;
      }
      if (this.structs.has(name)) {
        for (const a of e.args) this.inferExpr(a);
        this.error("E032", `\`${name}\` is a struct. Make a value with field names.`, e.loc, `Write \`${name} { field: value }\`.`);
        return name;
      }
      if (this.enums.has(name)) {
        for (const a of e.args) this.inferExpr(a);
        this.error("E035", `\`${name}\` is an enum. Use a variant such as \`${name}.${this.enums.get(name)!.decl.variants[0] ?? "Variant"}\`.`, e.loc);
        return UNKNOWN;
      }
      const fn = this.funcs.get(name);
      if (fn) {
        const argTys = e.args.map((a) => this.inferExpr(a));
        this.callRes.set(e, { kind: "func", name });
        // Unify untyped parameters from the call site.
        for (let i = 0; i < Math.min(e.args.length, fn.params.length); i++) {
          if (fn.params[i] === UNKNOWN && argTys[i] && argTys[i] !== UNKNOWN && !tyIsList(argTys[i]!)) {
            fn.params[i] = argTys[i]!; this.changed = true;
          } else if (fn.params[i] === UNKNOWN && tyIsList(argTys[i] ?? UNKNOWN)) {
            const elem = tyListElem(argTys[i]!);
            if (elem !== UNKNOWN) { fn.params[i] = argTys[i]!; this.changed = true; }
          }
        }
        this.checkArgs(name, fn.params, e.args, e.loc, 0);
        this.checkEffect(fn.decl.needs, fn.decl.fails, e.loc, name);
        return fn.returnType;
      }
      if (STD[`std.${name}`]) {
        // Not a real path; fall through to builtins.
      }
      const builtin = this.inferBuiltin(name, e, 0);
      if (builtin !== null) return builtin;
      for (const a of e.args) this.inferExpr(a);
      const s = suggest(name, [...this.funcs.keys(), ...BUILTIN_NAMES, ...this.classes.keys()]);
      this.error("E036", `Noctis does not know the function \`${name}\`.`, callee.loc, s ? `Did you mean \`${s}\`?` : "Declare it with `fn`, or check the spelling.");
      return UNKNOWN;
    }
    if (callee.kind === "member") {
      const path = this.pathOf(callee);
      if (path === "std" || path?.startsWith("std.")) {
        const spec = STD[path];
        if (!spec) {
          for (const a of e.args) this.inferExpr(a);
          const s = suggest(path, Object.keys(STD));
          this.error("E034", NAMESPACES.has(path) ? `\`${path}\` is a namespace. Call a function inside it.` : `Noctis has no standard function named \`${path}\`.`, e.loc, s ? `Did you mean \`${s}\`?` : undefined);
          return UNKNOWN;
        }
        return this.inferStdCall(path, spec, e);
      }
      const ot = this.inferExpr(callee.object);
      const argTys = e.args.map((a) => this.inferExpr(a));
      if (ot === "str") {
        if (callee.name === "len") {
          if (e.args.length > 0) this.error("E037", "`len()` on text takes no arguments.", e.loc, "Write `.len()`.");
          this.callRes.set(e, { kind: "strMethod", method: "len" });
          return "i64";
        }
        const s = suggest(callee.name, ["len"]);
        this.error("E033", `Text has no method named \`${callee.name}\`.`, callee.nameLoc, s ? `Did you mean \`${s}()\`?` : "Text has one method: `len()`.");
        return UNKNOWN;
      }
      if (tyIsList(ot)) {
        const elem = tyListElem(ot);
        if (callee.name === "len") {
          this.callRes.set(e, { kind: "listMethod", method: "len" });
          return "i64";
        }
        if (callee.name === "push") {
          this.callRes.set(e, { kind: "listMethod", method: "push" });
          this.checkArgs("push", [elem], e.args, e.loc, 0);
          return "void";
        }
        if (callee.name === "pop") {
          this.callRes.set(e, { kind: "listMethod", method: "pop" });
          if (e.args.length > 0) this.error("E037", "`pop()` takes no arguments.", e.loc, "Write `.pop()`.");
          return elem;
        }
        const s = suggest(callee.name, ["len", "push", "pop"]);
        this.error("E033", `A list has no method named \`${callee.name}\`.`, callee.nameLoc, s ? `Did you mean \`${s}()\`?` : "List methods: `len()`, `push(x)`, `pop()`.");
        return UNKNOWN;
      }
      const ownerInfo = this.classes.get(ot) ?? this.structs.get(ot);
      if (ownerInfo) {
        const m = ownerInfo.methods.get(callee.name);
        if (!m) {
          const fields = ownerInfo.fields.map((f) => f.name);
          const s = suggest(callee.name, [...ownerInfo.methods.keys(), ...fields]);
          this.error("E033", `\`${ot}\` has no method named \`${callee.name}\`.`, callee.nameLoc, s ? `Did you mean \`${s}\`?` : (ownerInfo.methods.size ? `Methods: ${[...ownerInfo.methods.keys()].join(", ")}.` : "It has no methods."));
          return UNKNOWN;
        }
        this.callRes.set(e, { kind: "method", owner: ot, method: callee.name, ownerKind: this.classes.has(ot) ? "class" : "struct" });
        this.checkArgs(`${ot}.${callee.name}`, m.params, e.args, e.loc, 0);
        this.checkEffect(m.decl.needs, m.decl.fails, e.loc, `${ot}.${callee.name}`);
        return m.returnType;
      }
      if (ot !== UNKNOWN) {
        const s = (callee.name === "length" || callee.name === "size") ? "Use `len(value)`." : (ot === "i64" || ot === "f64" || ot === "bool") ? `\`${ot}\` has no methods. Use \`str(value)\` to turn it into text.` : undefined;
        this.error("E033", `\`${typeName(ot)}\` has no method named \`${callee.name}\`.`, callee.nameLoc, s);
      }
      void argTys;
      return UNKNOWN;
    }
    this.inferExpr(callee);
    for (const a of e.args) this.inferExpr(a);
    this.error("E035", "This value cannot be called.", e.loc, "Call a function by name.");
    return UNKNOWN;
  }

  private inferStdCall(path: string, spec: StdSpec, e: Extract<Expr, { kind: "call" }>): Ty {
    const argTys = e.args.map((a) => this.inferExpr(a));
    this.callRes.set(e, { kind: "builtin", name: path });
    this.checkEffect(spec.needs, [], e.loc, path);
    if (path === "std.io.print" || path === "std.io.println") {
      this.checkPrintArgs(path, argTys, e);
      return "void";
    }
    if (spec.params && (spec.params[0] === "numeric")) {
      // abs/min/max work on i64 or f64 pairs.
      const want = spec.params.length;
      if (this.report && e.args.length !== want) this.error("E037", `\`${path}\` needs ${want} argument(s), but ${e.args.length} were given.`, e.loc, "Fix the argument count.");
      let t: Ty = UNKNOWN;
      for (const a of argTys) {
        if (a === UNKNOWN) continue;
        if (a !== "i64" && a !== "f64") { this.error("E030", `\`${path}\` needs numbers, not \`${typeName(a)}\`.`, e.loc); t = UNKNOWN; break; }
        if (t === UNKNOWN) t = a; else if (t !== a) t = "f64";
      }
      return t === UNKNOWN ? "i64" : t;
    }
    const params = spec.params ?? [];
    this.checkArgs(path, params, e.args, e.loc, 0);
    if (spec.ret === "numeric") return params.length ? (argTys[0] === "f64" ? "f64" : "i64") : "i64";
    return spec.ret;
  }

  private checkPrintArgs(name: string, argTys: Ty[], e: Extract<Expr, { kind: "call" }>): void {
    argTys.forEach((t, i) => {
      if (!this.printable(t)) {
        this.error("E070", `\`${name}\` cannot print a value of type \`${typeName(t)}\`.`, e.args[i]!.loc, "Print its fields instead, for example `print(value.x)`.");
      }
    });
    if (argTys.length === 0 && this.report) {
      this.error("E037", `\`${name}\` needs at least one value to print.`, e.loc, "Pass a value, for example `print(\"hello\")`.");
    }
  }

  private inferBuiltin(name: string, e: Extract<Expr, { kind: "call" }>, _argStart: number): Ty | null {
    const argTys = (): Ty[] => e.args.map((a) => this.inferExpr(a));
    if (name === "alloc") {
      this.callRes.set(e, { kind: "builtin", name });
      if (e.args.length !== 1) this.error("E037", "`alloc` needs one count.", e.loc, "Write `alloc(count)`.");
      if (e.args[0]) {
        const t = this.inferExpr(e.args[0]);
        this.expectType(t, "i64", e.args[0].loc, "the count of `alloc`", e.args[0]);
      }
      return "raw";
    }
    if (name === "free") {
      this.callRes.set(e, { kind: "builtin", name });
      if (e.args.length !== 1) { this.error("E037", "`free` needs one buffer.", e.loc, "Write `free(buffer)`."); return "void"; }
      const a = e.args[0]!;
      if (a.kind !== "ident") {
        this.error("E124", "`free` needs a local buffer variable.", a.loc, "Keep the buffer in a `let` variable, then write `free(buffer)`.");
        for (const x of e.args) this.inferExpr(x);
        return "void";
      }
      const v = this.lookup(a.name);
      if (!v) { this.error("E036", `Noctis does not know the name \`${a.name}\`.`, a.loc, this.undefinedHint(a.name)); return "void"; }
      v.used = true;
      this.exprTy.set(a, v.ty);
      this.identRes.set(a, { kind: "local", ty: v.ty, name: a.name });
      if (v.ty !== "raw") this.error("E125", `\`free\` needs a raw buffer, but \`${a.name}\` has type \`${typeName(v.ty)}\`.`, a.loc, "Use `free` only on a buffer from `alloc`.");
      if (v.freed) this.error("E121", `\`${a.name}\` is already freed.`, a.loc, "Remove the second `free`, or allocate a new buffer.", "ownership");
      v.freed = true;
      return "void";
    }
    if (name === "raw_alloc") {
      this.callRes.set(e, { kind: "builtin", name });
      if (e.args.length !== 1) this.error("E037", "`raw_alloc` needs one count.", e.loc, "Write `raw_alloc(count)`.");
      if (e.args[0]) {
        const t = this.inferExpr(e.args[0]);
        this.expectType(t, "i64", e.args[0].loc, "the count of `raw_alloc`", e.args[0]);
      }
      return "raw";
    }
    if (name === "raw_free") {
      this.callRes.set(e, { kind: "builtin", name });
      if (e.args.length !== 1) { this.error("E037", "`raw_free` needs one buffer.", e.loc, "Write `raw_free(buffer)`."); return "void"; }
      const a = e.args[0]!;
      if (a.kind !== "ident") {
        this.error("E124", "`raw_free` needs a local buffer variable.", a.loc, "Keep the buffer in a `let` variable.");
        for (const x of e.args) this.inferExpr(x);
        return "void";
      }
      const v = this.lookup(a.name);
      if (!v) { this.error("E036", `Noctis does not know the name \`${a.name}\`.`, a.loc, this.undefinedHint(a.name)); return "void"; }
      v.used = true;
      this.exprTy.set(a, v.ty);
      this.identRes.set(a, { kind: "local", ty: v.ty, name: a.name });
      if (v.ty !== "raw") this.error("E125", `\`raw_free\` needs a raw buffer, but \`${a.name}\` has type \`${typeName(v.ty)}\`.`, a.loc);
      if (v.freed) this.error("E121", `\`${a.name}\` is already freed.`, a.loc, "Remove the second free.", "ownership");
      v.freed = true;
      return "void";
    }
    if (name === "print" || name === "println") {
      const tys = argTys();
      this.callRes.set(e, { kind: "builtin", name });
      this.checkEffect(["Console"], [], e.loc, name);
      this.checkPrintArgs(name, tys, e);
      return "void";
    }
    if (name === "len") {
      const tys = argTys();
      this.callRes.set(e, { kind: "builtin", name });
      this.checkArgs(name, [UNKNOWN], e.args, e.loc, 0);
      const t = tys[0] ?? UNKNOWN;
      if (t !== UNKNOWN && t !== "str" && t !== "cstr" && !tyIsList(t)) {
        this.error("E030", `\`len\` needs text or a list, not \`${typeName(t)}\`.`, e.args[0]?.loc ?? e.loc, "Use `len` on a string or a list.");
      }
      return "i64";
    }
    if (name === "str") {
      const tys = argTys();
      this.callRes.set(e, { kind: "builtin", name });
      this.checkArgs(name, [UNKNOWN], e.args, e.loc, 0);
      const t = tys[0] ?? UNKNOWN;
      if (t !== UNKNOWN && !["i64", "f64", "bool", "str", "cstr"].includes(t)) {
        this.error("E030", `\`str\` cannot convert \`${typeName(t)}\`.`, e.args[0]?.loc ?? e.loc, "Pass a number, true/false value, or text.");
      }
      return "str";
    }
    if (name === "int") {
      const tys = argTys();
      this.callRes.set(e, { kind: "builtin", name });
      this.checkArgs(name, [UNKNOWN], e.args, e.loc, 0);
      const t = tys[0] ?? UNKNOWN;
      if (t !== UNKNOWN && !["i64", "f64", "bool", "str", "cstr"].includes(t)) {
        this.error("E030", `\`int\` cannot convert \`${typeName(t)}\`.`, e.args[0]?.loc ?? e.loc, "Pass a number, true/false value, or text.");
      }
      return "i64";
    }
    if (name === "float") {
      const tys = argTys();
      this.callRes.set(e, { kind: "builtin", name });
      this.checkArgs(name, [UNKNOWN], e.args, e.loc, 0);
      const t = tys[0] ?? UNKNOWN;
      if (t !== UNKNOWN && !["i64", "f64", "bool", "str", "cstr"].includes(t)) {
        this.error("E030", `\`float\` cannot convert \`${typeName(t)}\`.`, e.args[0]?.loc ?? e.loc, "Pass a number, true/false value, or text.");
      }
      return "f64";
    }
    if (name === "assert") {
      const tys = argTys();
      this.callRes.set(e, { kind: "builtin", name });
      if (e.args.length < 1 || e.args.length > 2) {
        this.error("E037", e.args.length < 1 ? "`assert` needs a condition." : "`assert` takes one condition and at most one message.", e.loc, "Write `assert(x > 0)` or `assert(x > 0, \"message\")`.");
      }
      if (e.args[0]) this.expectType(tys[0] ?? UNKNOWN, "bool", e.args[0]!.loc, "the condition of `assert`", e.args[0]!);
      if (e.args[1]) this.expectType(tys[1] ?? UNKNOWN, "str", e.args[1]!.loc, "the message of `assert`", e.args[1]!);
      return "void";
    }
    if (name === "input") {
      argTys();
      this.callRes.set(e, { kind: "builtin", name });
      this.checkEffect(["Console"], [], e.loc, name);
      if (e.args.length > 0) this.error("E037", "`input()` takes no arguments.", e.loc, "Write `input()`.");
      return "str";
    }
    return null;
  }
}

export function analyze(program: Program, opts: { lint?: boolean } = {}): Sema {
  return new Sema(program, opts);
}

export type { TopDecl, EnumDecl, FieldDecl };
