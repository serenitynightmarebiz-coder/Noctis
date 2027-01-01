import { diag, Diagnostic, Loc, Program, TopDecl, FuncDecl, Param, Block, Stmt, Expr, Ty, FieldDecl, StructDecl, ClassDecl, TestDecl, PropDecl } from "./types.ts";

export interface ParseResult {
  program: Program;
  diagnostics: Diagnostic[];
}

interface Token {
  kind: "id" | "num" | "str" | "op" | "eof";
  value: string;
  line: number;
  col: number;
  endCol: number;
}

const OPS3 = ["..."];
const OPS2 = ["->", "..", "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", "*=", "/=", "%=", "=>"];

export function tokenize(source: string, file?: string): { tokens: Token[]; diagnostics: Diagnostic[] } {
  const tokens: Token[] = [];
  const diagnostics: Diagnostic[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const loc = (): Loc => ({ line, col, endCol: col + 1, file });

  const advance = (): string => {
    const ch = source[i++]!;
    if (ch === "\n") { line++; col = 1; } else { col++; }
    return ch;
  };

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") { advance(); continue; }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") advance();
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const start = loc();
      advance(); advance();
      let closed = false;
      while (i < source.length) {
        if (source[i] === "*" && source[i + 1] === "/") { advance(); advance(); closed = true; break; }
        advance();
      }
      if (!closed) diagnostics.push(diag("E000", "This comment starts with `/*` but never ends.", start, "Add `*/` where the comment should stop.", "parse"));
      continue;
    }
    const startLine = line, startCol = col;
    if (/[A-Za-z_]/.test(ch)) {
      let v = "";
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!)) v += advance();
      tokens.push({ kind: "id", value: v, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let v = "";
      if (ch === "0" && (source[i + 1] === "x" || source[i + 1] === "X")) {
        v += advance(); v += advance();
        while (i < source.length && /[0-9a-fA-F_]/.test(source[i]!)) v += advance();
      } else {
        while (i < source.length && /[0-9_]/.test(source[i]!)) v += advance();
        if (source[i] === "." && /[0-9]/.test(source[i + 1] ?? "")) {
          v += advance();
          while (i < source.length && /[0-9_]/.test(source[i]!)) v += advance();
        }
        if (source[i] === "e" || source[i] === "E") {
          v += advance();
          if (source[i] === "+" || source[i] === "-") v += advance();
          while (i < source.length && /[0-9_]/.test(source[i]!)) v += advance();
        }
      }
      tokens.push({ kind: "num", value: v, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (ch === '"') {
      advance();
      let v = "";
      let closed = false;
      while (i < source.length) {
        const c = source[i]!;
        if (c === '"') { advance(); closed = true; break; }
        if (c === "\n") break;
        if (c === "\\") {
          advance();
          const e = source[i];
          if (e === undefined) break;
          advance();
          if (e === "n") v += "\n";
          else if (e === "t") v += "\t";
          else if (e === "r") v += "\r";
          else if (e === "0") v += "\0";
          else if (e === "\\") v += "\\";
          else if (e === '"') v += '"';
          else if (e === "$") v += "$";
          else v += e;
        } else {
          v += advance();
        }
      }
      if (!closed) {
        diagnostics.push(diag("E000", "This text string starts with `\"` but never ends.", { line: startLine, col: startCol, endCol: col, file }, "Add the closing `\"` at the end of the text.", "parse"));
      }
      tokens.push({ kind: "str", value: v, line: startLine, col: startCol, endCol: col });
      continue;
    }
    const three = source.slice(i, i + 3);
    if (OPS3.includes(three)) {
      for (let k = 0; k < 3; k++) advance();
      tokens.push({ kind: "op", value: three, line: startLine, col: startCol, endCol: col });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (OPS2.includes(two)) {
      advance(); advance();
      tokens.push({ kind: "op", value: two, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if ("(){}[],:;.+-*/%<>=!?".includes(ch)) {
      advance();
      tokens.push({ kind: "op", value: ch, line: startLine, col: startCol, endCol: col });
      continue;
    }
    advance();
    diagnostics.push(diag("E000", `Noctis does not understand the character \`${ch}\`.`, { line: startLine, col: startCol, endCol: col, file }, "Remove it, or put it inside a text string.", "parse"));
  }
  tokens.push({ kind: "eof", value: "", line, col, endCol: col });
  return { tokens, diagnostics };
}

const RESERVED_TOP = new Set(["fn", "struct", "class", "test", "import", "needs", "fails", "pub", "export", "extern", "enum", "settings", "arena", "edition"]);

class Parser {
  private p = 0;
  diagnostics: Diagnostic[] = [];
  constructor(private tokens: Token[], private file?: string) {}

  private peek(offset = 0): Token { return this.tokens[Math.min(this.p + offset, this.tokens.length - 1)]!; }
  private at(v: string, offset = 0): boolean { const t = this.peek(offset); return (t.kind === "id" || t.kind === "op") && t.value === v; }
  private eat(v: string): boolean { if (this.at(v)) { this.p++; return true; } return false; }
  private next(): Token { return this.tokens[this.p++]!; }
  private loc(t: Token = this.peek()): Loc { return { line: t.line, col: t.col, endCol: t.endCol, file: this.file }; }
  private err(code: string, message: string, t: Token = this.peek(), fix?: string): void {
    this.diagnostics.push(diag(code, message, this.loc(t), fix, "parse"));
  }
  private expect(v: string, what?: string): Token {
    if (this.at(v)) return this.next();
    const t = this.peek();
    this.err("E001", `Expected \`${v}\`${what ? ` ${what}` : ""}, but found ${t.kind === "eof" ? "the end of the file" : `\`${t.value}\``}.`, t, `Add \`${v}\` here.`);
    return { kind: "op", value: v, line: t.line, col: t.col, endCol: t.endCol };
  }
  private expectId(what: string): Token {
    const t = this.peek();
    if (t.kind === "id") return this.next();
    this.err("E001", `Expected ${what}, but found ${t.kind === "eof" ? "the end of the file" : `\`${t.value}\``}.`, t, `Write a name for the ${what}.`);
    return { kind: "id", value: "_missing", line: t.line, col: t.col, endCol: t.endCol };
  }
  private skipLine(t: Token): void { /* tokens are not line based; kept for clarity */ }

  parseProgram(): Program {
    const decls: TopDecl[] = [];
    while (this.peek().kind !== "eof") {
      const before = this.p;
      const d = this.parseTop();
      if (d) decls.push(d);
      if (this.p === before) { this.p++; }
    }
    return { decls, file: this.file };
  }

  private parseTop(): TopDecl | null {
    const t = this.peek();
    if (this.eat("edition")) {
      const v = this.peek();
      if (v.kind !== "num" && v.kind !== "str" && v.kind !== "id" && (v.kind as string) !== "float") {
        this.err("E171", "`edition` needs a version number.", v, "Write `edition 0.1` at the top of the file.");
        return null;
      }
      this.next();
      return { kind: "edition", value: v.value, loc: this.loc(t) };
    }
    if (this.eat("import")) {
      const s = this.peek();
      if (s.kind !== "str") { this.err("E002", "`import` needs a file path in quotes.", s, 'Write `import "other.noct"`.'); return null; }
      this.next();
      return { kind: "import", path: s.value, loc: this.loc(t) };
    }
    if (this.eat("needs") || this.at("fails")) {
      const onlyNeeds = t.value === "needs" && this.p > 0 && this.tokens[this.p - 1]?.value === "needs";
      // A file-level directive is `needs A, B` or `fails E`. It is recognised by not being inside a function.
      const needs: string[] = [];
      const fails: string[] = [];
      const readList = (into: string[]): void => {
        while (true) {
          into.push(this.readPathName());
          if (!this.eat(",")) break;
        }
      };
      if (onlyNeeds) readList(needs);
      if (this.eat("fails")) readList(fails);
      if (onlyNeeds && this.at("needs")) { this.next(); readList(needs); }
      if (onlyNeeds || fails.length) return { kind: "fileNeeds", needs, fails, loc: this.loc(t) };
    }
    if (this.eat("settings")) {
      const group = this.expectId("a settings group").value;
      const entries: { key: string; value: string; loc: Loc }[] = [];
      this.expect("{");
      while (!this.at("}") && this.peek().kind !== "eof") {
        const before = this.p;
        const keyTok = this.expectId("a setting name");
        this.expect(":", "after the setting name");
        const valTok = this.peek();
        let value = "";
        if (valTok.kind === "str" || valTok.kind === "id" || valTok.kind === "num") { value = valTok.value; this.next(); }
        else { this.err("E001", "A setting needs a value.", valTok, "Write `allocator: default`, `frame`, `pool`, or `custom`."); }
        entries.push({ key: keyTok.value, value, loc: this.loc(keyTok) });
        this.eat(","); this.eat(";");
        if (this.p === before) this.next();
      }
      this.expect("}");
      return { kind: "settings", group, entries, loc: this.loc(t) };
    }
    if (this.eat("test")) {
      const n = this.peek();
      if (n.kind !== "str") this.err("E002", "A test needs a name in quotes.", n, 'Write `test "what it checks" { ... }`.');
      else this.next();
      const body = this.parseBlock();
      return { kind: "test", name: n.kind === "str" ? n.value : "test", body, loc: this.loc(t) } satisfies TestDecl;
    }
    let isPublic = false, isExport = false, isExtern = false;
    while (true) {
      if (this.eat("pub")) { isPublic = true; continue; }
      if (this.eat("export")) { isExport = true; isPublic = true; continue; }
      if (this.eat("extern")) {
        isExtern = true;
        if (this.peek().kind === "str") this.next();
        continue;
      }
      break;
    }
    if (this.eat("struct")) return this.parseStruct(isPublic);
    if (this.eat("class")) return this.parseClass(isPublic);
    if (this.eat("enum")) return this.parseEnum(isPublic);
    if (this.at("interface") || this.at("trait") || this.at("impl") || this.at("namespace")) {
      const bad = this.next();
      this.err("E098", `\`${bad.value}\` is not part of Noctis 0.1.`, bad, "Use a struct, class, or plain top-level function. Traits, interfaces, and namespaces are on the roadmap.");
      return null;
    }
    const hasFn = this.eat("fn");
    if (hasFn || isPublic || isExport || isExtern || (this.peek().kind === "id" && !RESERVED_TOP.has(this.peek().value))) {
      const f = this.parseFunc({ isPublic, isExport, isExtern, hasFn, isMethod: false });
      if (f) return f;
      return null;
    }
    this.err("E001", `Noctis does not understand \`${this.peek().value}\` at the top of the file.`, this.peek(), "Start the line with `fn`, `struct`, `class`, `test`, `needs`, `import`, or a function name.");
    this.next();
    return null;
  }

  private readPathName(): string {
    let s = this.expectId("a name").value;
    while (this.eat(".")) s += "." + this.expectId("a name").value;
    return s;
  }

  private parseNeedsFails(): { needs: string[]; fails: string[] } {
    const needs: string[] = [], fails: string[] = [];
    if (this.eat("needs")) {
      if (this.eat("{")) {
        while (!this.at("}") && this.peek().kind !== "eof") {
          needs.push(this.readPathName());
          this.eat(",");
        }
        this.expect("}");
      } else {
        do { needs.push(this.readPathName()); } while (this.eat(","));
      }
    }
    if (this.eat("fails")) {
      if (this.eat("{")) {
        while (!this.at("}") && this.peek().kind !== "eof") {
          fails.push(this.readPathName());
          this.eat(",");
        }
        this.expect("}");
      } else {
        do { fails.push(this.readPathName()); } while (this.eat(","));
      }
    }
    return { needs, fails };
  }

  private parseFunc(opts: { isPublic: boolean; isExport: boolean; isExtern: boolean; hasFn: boolean; isMethod: boolean; owner?: string; ownerParam?: string }): FuncDecl | null {
    const nameTok = this.expectId("a function name");
    if (nameTok.value === "_missing") return null;
    const params: Param[] = [];
    if (this.eat("(")) {
      while (!this.at(")") && this.peek().kind !== "eof") {
        let isMut = false, isMove = false;
        if (this.eat("mut")) isMut = true;
        if (this.eat("move")) isMove = true;
        const pn = this.expectId("a parameter name");
        let ty: Ty | null = null;
        if (this.eat(":")) ty = this.parseType();
        params.push({ name: pn.value, ty, isMut, isMove, loc: this.loc(pn) });
        if (!this.eat(",")) break;
      }
      this.expect(")");
    } else if (nameTok.value !== "main") {
      this.err("E001", "A function needs parentheses after its name.", this.peek(), `Write \`${nameTok.value}(...) { ... }\`.`);
    }
    let returnType: Ty | null = null;
    if (this.eat("->")) returnType = this.parseType();
    const { needs, fails } = this.parseNeedsFails();
    let body: Block;
    if (!this.at("{")) {
      if (opts.isExtern) {
        // `extern "C" fn name(...) -> type` has no body; the C linker supplies it.
        body = { kind: "block", stmts: [], loc: this.loc(nameTok) };
      } else {
        this.err("E001", `The function \`${nameTok.value}\` needs a body.`, this.peek(), `Add \`{ ... }\` after the function header.`);
        // Try to resynchronise at the next top-level keyword.
        while (this.peek().kind !== "eof" && !this.at("{") && !RESERVED_TOP.has(this.peek().value)) this.next();
        if (!this.at("{")) return null;
        body = this.parseBlock();
      }
    } else {
      body = this.parseBlock();
    }
    const strict = opts.hasFn || opts.isExtern || needs.length > 0 || fails.length > 0;
    return {
      kind: "func",
      name: nameTok.value,
      params,
      returnType,
      needs,
      fails,
      body,
      loc: this.loc(nameTok),
      isPublic: opts.isPublic,
      isExport: opts.isExport,
      isExtern: opts.isExtern,
      strict,
      isMethod: opts.isMethod,
      owner: opts.owner,
      ownerParam: opts.ownerParam,
      hasFnKeyword: opts.hasFn,
    };
  }

  private parseType(): Ty {
    if (this.eat("[")) {
      const inner = this.parseType();
      this.expect("]");
      return `[${inner}]`;
    }
    if (this.eat("&") || this.eat("*")) return this.parseType();
    const t = this.expectId("a type");
    let name = t.value;
    if (this.at("<")) {
      this.next();
      const args: string[] = [];
      do { args.push(this.parseType()); } while (this.eat(","));
      this.expect(">");
      name += "<" + args.join(",") + ">";
    }
    const map: Record<string, Ty> = { int: "i64", integer: "i64", i64: "i64", float: "f64", f64: "f64", string: "str", str: "str", text: "str", bool: "bool", boolean: "bool", void: "void", cstr: "cstr", raw: "raw", ptr: "raw" };
    return map[name] ?? name;
  }

  private parseFieldsAndMethods(owner: string, ownerParam: string): { fields: FieldDecl[]; methods: FuncDecl[]; properties: PropDecl[] } {
    const fields: FieldDecl[] = [];
    const methods: FuncDecl[] = [];
    const properties: PropDecl[] = [];
    this.expect("{");
    while (!this.at("}") && this.peek().kind !== "eof") {
      const before = this.p;
      let isPublic = false, isExport = false, isExtern = false, hasFn = false;
      while (true) {
        if (this.eat("pub")) { isPublic = true; continue; }
        if (this.eat("export")) { isExport = true; continue; }
        if (this.eat("extern")) { isExtern = true; continue; }
        break;
      }
      if (this.at("property")) {
        const propLoc = this.loc(this.next());
        const pn = this.expectId("a property name");
        this.expect(":", "after the property name");
        const pty = this.parseType();
        this.expect("{");
        let hasGet = false, getBody: Block | null = null, setParam: string | null = null, setBody: Block | null = null;
        while (!this.at("}") && this.peek().kind !== "eof") {
          const beforeProp = this.p;
          if (this.eat("get")) {
            if (this.eat("(")) { this.expect(")"); }
            hasGet = true; getBody = this.parseBlock();
          } else if (this.eat("set")) {
            if (this.eat("(")) { const pv = this.expectId("a value name"); setParam = pv.value; this.expect(")"); }
            else setParam = "value";
            setBody = this.parseBlock();
          } else {
            this.err("E001", "Expected `get` or `set` in a property.", this.peek(), "Write `get { ... }` or `set(value) { ... }`.");
            this.next();
          }
          this.eat(","); this.eat(";");
          if (this.p === beforeProp) this.next();
        }
        this.expect("}");
        if (!hasGet && !setBody) this.err("E021", `The property \`${pn.value}\` has no get or set block.`, pn, "Add `get { ... }` and/or `set(value) { ... }`.");
        properties.push({ name: pn.value, ty: pty, hasGet, getBody, setParam, setBody, loc: this.loc(pn) });
        this.eat(","); this.eat(";");
        continue;
      }
      if (this.eat("fn")) hasFn = true;
      if (this.at("new") && this.peek(1).value === "(") {
        this.next();
        // Reuse parseFunc by placing the name manually is awkward; parse the constructor body here.
        const params = this.parseParamList();
        const { needs, fails } = this.parseNeedsFails();
        const body = this.parseBlock();
        methods.push({
          kind: "func", name: "new", params, returnType: owner, needs, fails, body, loc: this.loc(),
          isPublic: true, isExport: false, isExtern: false, strict: hasFn || needs.length > 0 || fails.length > 0,
          isMethod: true, owner, ownerParam, hasFnKeyword: hasFn,
        });
      } else if (this.at("operator")) {
        const opTok = this.peek(1);
        const ops = ["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">="];
        if (!ops.includes(opTok.value)) {
          this.err("E097", `Noctis does not support the operator \`${opTok.value}\` on a type.`, opTok, "Supported operators: + - * / % == != < <= > >=");
          while (this.peek().kind !== "eof" && !this.at("{")) this.next();
          if (this.at("{")) this.skipBalanced();
        } else {
          this.next(); this.next();
          const rest = this.parseParamList();
          let ret: Ty | null = null;
          if (this.eat("->")) ret = this.parseType();
          const { needs, fails } = this.parseNeedsFails();
          const body = this.parseBlock();
          const selfParam: Param = { name: "self", ty: owner, isMut: false, isMove: false, loc: this.loc(opTok) };
          methods.push({
            kind: "func", name: "operator" + opTok.value, params: [selfParam, ...rest], returnType: ret, needs, fails, body, loc: this.loc(opTok),
            isPublic: true, isExport: false, isExtern: false, strict: hasFn || needs.length > 0 || fails.length > 0,
            isMethod: true, owner, ownerParam, hasFnKeyword: hasFn,
          });
        }
      } else {
        const nameTok = this.peek();
        if (hasFn || this.peek(1).value === "(") {
          const f = this.parseFunc({ isPublic, isExport, isExtern, hasFn, isMethod: true, owner, ownerParam });
          if (f) methods.push(f);
        } else if (nameTok.kind === "id") {
          this.next();
          this.expect(":", "after the field name");
          const ty = this.parseType();
          fields.push({ name: nameTok.value, ty, loc: this.loc(nameTok) });
          this.eat(","); this.eat(";");
        } else {
          this.err("E001", "Expected a field or method.", this.peek(), "Write `name: type` for a field, or `fn name(...) { ... }` for a method.");
          this.next();
        }
      }
      this.eat(","); this.eat(";");
      if (this.p === before) this.next();
    }
    this.expect("}");
    return { fields, methods, properties };
  }

  private parseParamList(): Param[] {
    const params: Param[] = [];
    this.expect("(");
    while (!this.at(")") && this.peek().kind !== "eof") {
      let isMut = false, isMove = false;
      if (this.eat("mut")) isMut = true;
      if (this.eat("move")) isMove = true;
      const pn = this.expectId("a parameter name");
      let ty: Ty | null = null;
      if (this.eat(":")) ty = this.parseType();
      params.push({ name: pn.value, ty, isMut, isMove, loc: this.loc(pn) });
      if (!this.eat(",")) break;
    }
    this.expect(")");
    return params;
  }

  private parseStruct(isPublic: boolean): StructDecl {
    const n = this.expectId("a struct name");
    const { fields, methods, properties } = this.parseFieldsAndMethods(n.value, "self");
    return { kind: "struct", name: n.value, fields, methods, properties, loc: this.loc(n), isPublic };
  }

  private parseClass(isPublic: boolean): ClassDecl {
    const n = this.expectId("a class name");
    let ext: string | null = null;
    if (this.eat("extends")) ext = this.expectId("a base class name").value;
    const { fields, methods, properties } = this.parseFieldsAndMethods(n.value, "self");
    return { kind: "class", name: n.value, extends: ext, fields, methods, properties, loc: this.loc(n), isPublic };
  }

  private parseEnum(isPublic: boolean): TopDecl {
    const n = this.expectId("an enum name");
    const variants: string[] = [];
    if (this.eat("{")) {
      while (!this.at("}") && this.peek().kind !== "eof") {
        variants.push(this.expectId("a variant name").value);
        this.eat(",");
      }
      this.expect("}");
    }
    return { kind: "enum", name: n.value, variants, loc: this.loc(n), isPublic };
  }

  private skipBalanced(): void {
    let depth = 0;
    do {
      const t = this.next();
      if (t.value === "{") depth++;
      else if (t.value === "}") depth--;
      if (t.kind === "eof") break;
    } while (depth > 0);
  }

  parseBlock(): Block {
    const start = this.expect("{");
    const stmts: Stmt[] = [];
    while (!this.at("}") && this.peek().kind !== "eof") {
      const before = this.p;
      const s = this.parseStmt();
      if (s) stmts.push(s);
      if (this.p === before) this.next();
    }
    this.expect("}", "to close this block");
    return { kind: "block", stmts, loc: this.loc(start) };
  }

  private parseStmt(): Stmt | null {
    const t = this.peek();
    if (this.eat("let") || this.eat("const") || this.eat("var")) {
      const isConst = t.value === "const";
      const nameTok = this.expectId("a variable name");
      let ty: Ty | null = null;
      if (this.eat(":")) ty = this.parseType();
      let value: Expr | null = null;
      if (this.eat("=")) value = this.parseExpr();
      this.eat(";");
      if (!value && !ty) this.err("E010", `The variable \`${nameTok.value}\` has no value and no type.`, nameTok, `Give it a value, for example \`let ${nameTok.value} = 0\`.`);
      return { kind: "let", name: nameTok.value, ty, value, isConst, loc: this.loc(t), nameLoc: this.loc(nameTok) };
    }
    if (this.eat("return")) {
      let value: Expr | null = null;
      if (!this.at("}") && !this.at(";") && this.peek().line === t.line) value = this.parseExpr();
      else if (!this.at("}") && !this.at(";") && this.peek().line === t.line + 0) value = this.parseExpr();
      this.eat(";");
      return { kind: "return", value, loc: this.loc(t) };
    }
    if (this.eat("if")) {
      const cond = this.parseExpr();
      const then = this.parseBlock();
      let els: Block | null = null;
      if (this.eat("else")) {
        if (this.at("if")) {
          const nested = this.parseStmt();
          if (nested && nested.kind === "if") {
            // Represent `else if` as a block-like nested statement through a synthetic block.
            return { kind: "if", cond, then, else: nested, loc: this.loc(t) };
          }
        } else els = this.parseBlock();
      }
      return { kind: "if", cond, then, else: els, loc: this.loc(t) };
    }
    if (this.eat("while")) {
      const cond = this.parseExpr();
      const body = this.parseBlock();
      return { kind: "while", cond, body, loc: this.loc(t) };
    }
    if (this.eat("for")) {
      const v = this.expectId("a loop variable");
      this.expect("in", "after the loop variable");
      const first = this.parseExpr();
      if (this.eat("..")) {
        const end = this.parseExpr();
        const body = this.parseBlock();
        return { kind: "forRange", varName: v.value, varLoc: this.loc(v), start: first, end, body, loc: this.loc(t) };
      }
      const body = this.parseBlock();
      return { kind: "forEach", varName: v.value, varLoc: this.loc(v), iterable: first, body, loc: this.loc(t) };
    }
    if (this.eat("break")) { this.eat(";"); return { kind: "break", loc: this.loc(t) }; }
    if (this.eat("continue")) { this.eat(";"); return { kind: "continue", loc: this.loc(t) }; }
    if (this.eat("fail")) {
      let value: Expr | null = null;
      if (!this.at("}") && !this.at(";") && !this.at("else")) value = this.parseExpr();
      this.eat(";");
      return { kind: "fail", value, loc: this.loc(t) };
    }
    if (this.eat("defer")) {
      const inner = this.parseStmt();
      if (!inner) return { kind: "block", body: { kind: "block", stmts: [], loc: this.loc(t) }, loc: this.loc(t) };
      return { kind: "defer", stmt: inner, loc: this.loc(t) };
    }
    if (this.eat("unchecked")) {
      const body = this.parseBlock();
      return { kind: "unchecked", body, loc: this.loc(t) };
    }
    if (this.eat("arena")) {
      const n = this.expectId("an arena name");
      const body = this.parseBlock();
      return { kind: "arena", name: n.value, body, loc: this.loc(t) };
    }
    if (this.at("{")) {
      return { kind: "block", body: this.parseBlock(), loc: this.loc(t) };
    }
    const expr = this.parseExpr();
    const op = this.peek();
    if (op.kind === "op" && ["=", "+=", "-=", "*=", "/=", "%="].includes(op.value)) {
      this.next();
      const value = this.parseExpr();
      this.eat(";");
      return { kind: "assign", target: expr, op: op.value, value, loc: this.loc(t) };
    }
    this.eat(";");
    return { kind: "expr", expr, loc: this.loc(t) };
  }

  private parseExpr(): Expr { return this.parseBinary(0); }

  private precedence(op: string): number {
    switch (op) {
      case "||": return 1;
      case "&&": return 2;
      case "==": case "!=": return 3;
      case "<": case "<=": case ">": case ">=": return 4;
      case "+": case "-": return 5;
      case "*": case "/": case "%": return 6;
      default: return -1;
    }
  }

  private parseBinary(minPrec: number): Expr {
    let left = this.parseUnary();
    while (true) {
      const t = this.peek();
      if (t.kind !== "op") break;
      const prec = this.precedence(t.value);
      if (prec < minPrec) break;
      this.next();
      const right = this.parseBinary(prec + 1);
      left = { kind: "binary", op: t.value, left, right, loc: this.loc(t) };
    }
    return left;
  }

  private parseUnary(): Expr {
    const t = this.peek();
    if (t.kind === "op" && ["-", "!", "mut", "move"].includes(t.value)) {
      this.next();
      return { kind: "unary", op: t.value, expr: this.parseUnary(), loc: this.loc(t) };
    }
    if (t.kind === "id" && (t.value === "move" || t.value === "mut")) {
      this.next();
      return { kind: "unary", op: t.value, expr: this.parseUnary(), loc: this.loc(t) };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    while (true) {
      const t = this.peek();
      if (this.eat("(")) {
        const args: Expr[] = [], argLocs: Loc[] = [];
        while (!this.at(")") && this.peek().kind !== "eof") {
          argLocs.push(this.loc());
          args.push(this.parseExpr());
          if (!this.eat(",")) break;
        }
        this.expect(")");
        expr = { kind: "call", callee: expr, args, argLocs, loc: this.loc(t) };
        continue;
      }
      if (this.eat("[")) {
        const index = this.parseExpr();
        this.expect("]");
        expr = { kind: "index", object: expr, index, loc: this.loc(t) };
        continue;
      }
      if (this.at(".") && this.peek(1).kind === "id") {
        this.next();
        const name = this.next();
        expr = { kind: "member", object: expr, name: name.value, nameLoc: this.loc(name), loc: this.loc(t) };
        continue;
      }
      if (expr.kind === "ident" && /^[A-Z]/.test(expr.name) && this.at("{")) {
        const name = expr.name, nameLoc = expr.loc;
        this.next();
        const fields: { name: string; value: Expr; loc: Loc }[] = [];
        while (!this.at("}") && this.peek().kind !== "eof") {
          const fn = this.expectId("a field name");
          this.expect(":", "after the field name");
          fields.push({ name: fn.value, value: this.parseExpr(), loc: this.loc(fn) });
          if (!this.eat(",")) break;
        }
        this.expect("}");
        expr = { kind: "structInit", name, nameLoc, fields, loc: nameLoc };
        continue;
      }
      break;
    }
    return expr;
  }

  private parsePrimary(): Expr {
    const t = this.peek();
    if (t.kind === "num") {
      this.next();
      const isFloat = t.value.includes(".") || t.value.includes("e") || t.value.includes("E");
      return isFloat ? { kind: "float", value: t.value, loc: this.loc(t) } : { kind: "int", value: t.value, loc: this.loc(t) };
    }
    if (t.kind === "str") { this.next(); return { kind: "str", value: t.value, loc: this.loc(t) }; }
    if (t.kind === "id") {
      this.next();
      if (t.value === "true" || t.value === "false") return { kind: "bool", value: t.value === "true", loc: this.loc(t) };
      if (t.value === "mut" || t.value === "move") {
        this.err("E003", `\`${t.value}\` must come before a value, not stand alone.`, t, `Write \`${t.value} value\`.`);
      }
      return { kind: "ident", name: t.value, loc: this.loc(t) };
    }
    if (this.eat("(")) {
      const e = this.parseExpr();
      this.expect(")");
      return e;
    }
    if (this.eat("[")) {
      const items: Expr[] = [];
      while (!this.at("]") && this.peek().kind !== "eof") {
        items.push(this.parseExpr());
        if (!this.eat(",")) break;
      }
      this.expect("]");
      return { kind: "array", items, loc: this.loc(t) };
    }
    this.err("E001", `Expected a value, but found ${t.kind === "eof" ? "the end of the file" : `\`${t.value}\``}.`, t, "Put a number, text, name, or `(...)` here.");
    if (t.kind === "eof") return { kind: "ident", name: "_missing", loc: this.loc(t) };
    this.next();
    return { kind: "ident", name: "_missing", loc: this.loc(t) };
  }
}

export function parse(source: string, file?: string): ParseResult {
  const { tokens, diagnostics } = tokenize(source, file);
  const p = new Parser(tokens, file);
  const program = p.parseProgram();
  return { program, diagnostics: [...diagnostics, ...p.diagnostics] };
}
