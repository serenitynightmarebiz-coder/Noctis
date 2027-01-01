export interface Loc {
  line: number;
  col: number;
  endCol: number;
  file?: string;
}

export interface Diagnostic {
  code: string;
  severity: "error" | "warning";
  message: string;
  fix?: string;
  file?: string;
  line: number;
  column?: number;
  length?: number;
  phase?: "parse" | "type" | "ownership" | "effect" | "build" | "cache";
  hint?: string;
}

export function diag(
  code: string,
  message: string,
  loc: Loc,
  fix?: string,
  phase: Diagnostic["phase"] = "type",
  severity: Diagnostic["severity"] = "error",
): Diagnostic {
  return {
    code,
    severity,
    message,
    fix,
    file: loc.file,
    line: loc.line,
    column: loc.col,
    length: Math.max(1, loc.endCol - loc.col),
    phase,
  };
}

export type Ty = string;

export interface Param {
  name: string;
  ty: Ty | null;
  isMut: boolean;
  isMove: boolean;
  loc: Loc;
}

export interface FuncDecl {
  kind: "func";
  name: string;
  params: Param[];
  returnType: Ty | null;
  needs: string[];
  fails: string[];
  body: Block;
  loc: Loc;
  isPublic: boolean;
  isExport: boolean;
  isExtern: boolean;
  strict: boolean;
  isMethod?: boolean;
  owner?: string;
  ownerParam?: string;
  hasFnKeyword?: boolean;
}

export interface FieldDecl {
  name: string;
  ty: Ty;
  loc: Loc;
}

export interface PropDecl {
  name: string;
  ty: Ty;
  hasGet: boolean;
  getBody: Block | null;
  setParam: string | null;
  setBody: Block | null;
  loc: Loc;
}

export interface StructDecl {
  kind: "struct";
  name: string;
  fields: FieldDecl[];
  methods: FuncDecl[];
  properties?: PropDecl[];
  loc: Loc;
  isPublic: boolean;
}

export interface ClassDecl {
  kind: "class";
  name: string;
  extends: string | null;
  fields: FieldDecl[];
  methods: FuncDecl[];
  properties?: PropDecl[];
  loc: Loc;
  isPublic: boolean;
}

export interface TestDecl {
  kind: "test";
  name: string;
  body: Block;
  loc: Loc;
}

export interface ImportDecl {
  kind: "import";
  path: string;
  loc: Loc;
}

export interface FileNeeds {
  kind: "fileNeeds";
  needs: string[];
  fails: string[];
  loc: Loc;
}

export interface EnumDecl {
  kind: "enum";
  name: string;
  variants: string[];
  loc: Loc;
  isPublic: boolean;
}

export interface EditionDecl {
  kind: "edition";
  value: string;
  loc: Loc;
}

export interface SettingsDecl {
  kind: "settings";
  group: string;
  entries: { key: string; value: string; loc: Loc }[];
  loc: Loc;
}

export type TopDecl =
  | FuncDecl
  | StructDecl
  | ClassDecl
  | TestDecl
  | ImportDecl
  | FileNeeds
  | EnumDecl
  | EditionDecl
  | SettingsDecl;

export interface Program {
  decls: TopDecl[];
  file?: string;
}

export type Expr =
  | IntLit
  | FloatLit
  | StrLit
  | BoolLit
  | Ident
  | Member
  | Call
  | Index
  | Binary
  | Unary
  | StructInit
  | ArrayLit;

export interface IntLit { kind: "int"; value: string; loc: Loc }
export interface FloatLit { kind: "float"; value: string; loc: Loc }
export interface StrLit { kind: "str"; value: string; loc: Loc }
export interface BoolLit { kind: "bool"; value: boolean; loc: Loc }
export interface Ident { kind: "ident"; name: string; loc: Loc }
export interface Member { kind: "member"; object: Expr; name: string; nameLoc: Loc; loc: Loc }
export interface Call { kind: "call"; callee: Expr; args: Expr[]; argLocs: Loc[]; loc: Loc }
export interface Index { kind: "index"; object: Expr; index: Expr; loc: Loc }
export interface Binary { kind: "binary"; op: string; left: Expr; right: Expr; loc: Loc }
export interface Unary { kind: "unary"; op: string; expr: Expr; loc: Loc }
export interface StructInit { kind: "structInit"; name: string; nameLoc: Loc; fields: { name: string; value: Expr; loc: Loc }[]; loc: Loc }
export interface ArrayLit { kind: "array"; items: Expr[]; loc: Loc }

export interface LetStmt {
  kind: "let";
  name: string;
  ty: Ty | null;
  value: Expr | null;
  isConst: boolean;
  loc: Loc;
  nameLoc: Loc;
}
export interface AssignStmt {
  kind: "assign";
  target: Expr;
  op: string;
  value: Expr;
  loc: Loc;
}
export interface ExprStmt { kind: "expr"; expr: Expr; loc: Loc }
export interface ReturnStmt { kind: "return"; value: Expr | null; loc: Loc }
export interface IfStmt {
  kind: "if";
  cond: Expr;
  then: Block;
  else: Block | IfStmt | null;
  loc: Loc;
}
export interface WhileStmt { kind: "while"; cond: Expr; body: Block; loc: Loc }
export interface ForRangeStmt {
  kind: "forRange";
  varName: string;
  varLoc: Loc;
  start: Expr;
  end: Expr;
  body: Block;
  loc: Loc;
}
export interface ForEachStmt {
  kind: "forEach";
  varName: string;
  varLoc: Loc;
  iterable: Expr;
  body: Block;
  loc: Loc;
}
export interface BreakStmt { kind: "break"; loc: Loc }
export interface ContinueStmt { kind: "continue"; loc: Loc }
export interface FailStmt { kind: "fail"; value: Expr | null; loc: Loc }
export interface BlockStmt { kind: "block"; body: Block; loc: Loc }
export interface DeferStmt { kind: "defer"; stmt: Stmt; loc: Loc }
export interface UncheckedStmt { kind: "unchecked"; body: Block; loc: Loc }
export interface ArenaStmt { kind: "arena"; name: string; body: Block; loc: Loc }

export type Stmt =
  | LetStmt
  | AssignStmt
  | ExprStmt
  | ReturnStmt
  | IfStmt
  | WhileStmt
  | ForRangeStmt
  | ForEachStmt
  | BreakStmt
  | ContinueStmt
  | FailStmt
  | BlockStmt
  | DeferStmt
  | UncheckedStmt
  | ArenaStmt;

export interface Block {
  kind: "block";
  stmts: Stmt[];
  loc: Loc;
}

export interface PropInfo {
  name: string;
  ty: Ty;
  hasGet: boolean;
  hasSet: boolean;
  getMethod: string | null;
  setMethod: string | null;
}

export function tyIsList(t: Ty): boolean {
  return t.startsWith("[") && t.endsWith("]");
}
export function tyListElem(t: Ty): Ty {
  return t.slice(1, -1);
}
export function tyIsUnknown(t: Ty | undefined | null): boolean {
  return !!t && t.startsWith("~");
}
export const NUMERIC = new Set(["i64", "f64"]);
