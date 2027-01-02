#!/usr/bin/env node

// compiler/src/cli.ts
import {
  existsSync as existsSync2,
  mkdirSync,
  mkdtempSync,
  readFileSync as readFileSync2,
  readdirSync,
  renameSync,
  rmSync,
  statSync as statSync2,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname as dirname2, join, resolve as resolve2 } from "node:path";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";

// compiler/src/types.ts
function diag(code, message, loc, fix, phase = "type", severity = "error") {
  return {
    code,
    severity,
    message,
    fix,
    file: loc.file,
    line: loc.line,
    column: loc.col,
    length: Math.max(1, loc.endCol - loc.col),
    phase
  };
}
function tyIsList(t) {
  return t.startsWith("[") && t.endsWith("]");
}
function tyListElem(t) {
  return t.slice(1, -1);
}

// compiler/src/parser.ts
var OPS3 = ["..."];
var OPS2 = ["->", "..", "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", "*=", "/=", "%=", "=>"];
function tokenize(source, file) {
  const tokens = [];
  const diagnostics = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const loc = () => ({ line, col, endCol: col + 1, file });
  const advance = () => {
    const ch = source[i++];
    if (ch === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
    return ch;
  };
  while (i < source.length) {
    const ch = source[i];
    if (ch === " " || ch === "	" || ch === "\r" || ch === "\n") {
      advance();
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") advance();
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      const start = loc();
      advance();
      advance();
      let closed = false;
      while (i < source.length) {
        if (source[i] === "*" && source[i + 1] === "/") {
          advance();
          advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) diagnostics.push(diag("E000", "This comment starts with `/*` but never ends.", start, "Add `*/` where the comment should stop.", "parse"));
      continue;
    }
    const startLine = line, startCol = col;
    if (/[A-Za-z_]/.test(ch)) {
      let v = "";
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i])) v += advance();
      tokens.push({ kind: "id", value: v, line: startLine, col: startCol, endCol: col });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let v = "";
      if (ch === "0" && (source[i + 1] === "x" || source[i + 1] === "X")) {
        v += advance();
        v += advance();
        while (i < source.length && /[0-9a-fA-F_]/.test(source[i])) v += advance();
      } else {
        while (i < source.length && /[0-9_]/.test(source[i])) v += advance();
        if (source[i] === "." && /[0-9]/.test(source[i + 1] ?? "")) {
          v += advance();
          while (i < source.length && /[0-9_]/.test(source[i])) v += advance();
        }
        if (source[i] === "e" || source[i] === "E") {
          v += advance();
          if (source[i] === "+" || source[i] === "-") v += advance();
          while (i < source.length && /[0-9_]/.test(source[i])) v += advance();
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
        const c = source[i];
        if (c === '"') {
          advance();
          closed = true;
          break;
        }
        if (c === "\n") break;
        if (c === "\\") {
          advance();
          const e = source[i];
          if (e === void 0) break;
          advance();
          if (e === "n") v += "\n";
          else if (e === "t") v += "	";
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
        diagnostics.push(diag("E000", 'This text string starts with `"` but never ends.', { line: startLine, col: startCol, endCol: col, file }, 'Add the closing `"` at the end of the text.', "parse"));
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
      advance();
      advance();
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
var RESERVED_TOP = /* @__PURE__ */ new Set(["fn", "struct", "class", "test", "import", "needs", "fails", "pub", "export", "extern", "enum", "settings", "arena", "edition"]);
var Parser = class {
  constructor(tokens, file) {
    this.tokens = tokens;
    this.file = file;
  }
  p = 0;
  diagnostics = [];
  peek(offset = 0) {
    return this.tokens[Math.min(this.p + offset, this.tokens.length - 1)];
  }
  at(v, offset = 0) {
    const t = this.peek(offset);
    return (t.kind === "id" || t.kind === "op") && t.value === v;
  }
  eat(v) {
    if (this.at(v)) {
      this.p++;
      return true;
    }
    return false;
  }
  next() {
    return this.tokens[this.p++];
  }
  loc(t = this.peek()) {
    return { line: t.line, col: t.col, endCol: t.endCol, file: this.file };
  }
  err(code, message, t = this.peek(), fix) {
    this.diagnostics.push(diag(code, message, this.loc(t), fix, "parse"));
  }
  expect(v, what) {
    if (this.at(v)) return this.next();
    const t = this.peek();
    this.err("E001", `Expected \`${v}\`${what ? ` ${what}` : ""}, but found ${t.kind === "eof" ? "the end of the file" : `\`${t.value}\``}.`, t, `Add \`${v}\` here.`);
    return { kind: "op", value: v, line: t.line, col: t.col, endCol: t.endCol };
  }
  expectId(what) {
    const t = this.peek();
    if (t.kind === "id") return this.next();
    this.err("E001", `Expected ${what}, but found ${t.kind === "eof" ? "the end of the file" : `\`${t.value}\``}.`, t, `Write a name for the ${what}.`);
    return { kind: "id", value: "_missing", line: t.line, col: t.col, endCol: t.endCol };
  }
  skipLine(t) {
  }
  parseProgram() {
    const decls = [];
    while (this.peek().kind !== "eof") {
      const before = this.p;
      const d = this.parseTop();
      if (d) decls.push(d);
      if (this.p === before) {
        this.p++;
      }
    }
    return { decls, file: this.file };
  }
  parseTop() {
    const t = this.peek();
    if (this.eat("edition")) {
      const v = this.peek();
      if (v.kind !== "num" && v.kind !== "str" && v.kind !== "id" && v.kind !== "float") {
        this.err("E171", "`edition` needs a version number.", v, "Write `edition 0.1` at the top of the file.");
        return null;
      }
      this.next();
      return { kind: "edition", value: v.value, loc: this.loc(t) };
    }
    if (this.eat("import")) {
      const s = this.peek();
      if (s.kind !== "str") {
        this.err("E002", "`import` needs a file path in quotes.", s, 'Write `import "other.noct"`.');
        return null;
      }
      this.next();
      return { kind: "import", path: s.value, loc: this.loc(t) };
    }
    if (this.eat("needs") || this.at("fails")) {
      const onlyNeeds = t.value === "needs" && this.p > 0 && this.tokens[this.p - 1]?.value === "needs";
      const needs = [];
      const fails = [];
      const readList = (into) => {
        while (true) {
          into.push(this.readPathName());
          if (!this.eat(",")) break;
        }
      };
      if (onlyNeeds) readList(needs);
      if (this.eat("fails")) readList(fails);
      if (onlyNeeds && this.at("needs")) {
        this.next();
        readList(needs);
      }
      if (onlyNeeds || fails.length) return { kind: "fileNeeds", needs, fails, loc: this.loc(t) };
    }
    if (this.eat("settings")) {
      const group = this.expectId("a settings group").value;
      const entries = [];
      this.expect("{");
      while (!this.at("}") && this.peek().kind !== "eof") {
        const before = this.p;
        const keyTok = this.expectId("a setting name");
        this.expect(":", "after the setting name");
        const valTok = this.peek();
        let value = "";
        if (valTok.kind === "str" || valTok.kind === "id" || valTok.kind === "num") {
          value = valTok.value;
          this.next();
        } else {
          this.err("E001", "A setting needs a value.", valTok, "Write `allocator: default`, `frame`, `pool`, or `custom`.");
        }
        entries.push({ key: keyTok.value, value, loc: this.loc(keyTok) });
        this.eat(",");
        this.eat(";");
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
      return { kind: "test", name: n.kind === "str" ? n.value : "test", body, loc: this.loc(t) };
    }
    let isPublic = false, isExport = false, isExtern = false;
    while (true) {
      if (this.eat("pub")) {
        isPublic = true;
        continue;
      }
      if (this.eat("export")) {
        isExport = true;
        isPublic = true;
        continue;
      }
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
    if (hasFn || isPublic || isExport || isExtern || this.peek().kind === "id" && !RESERVED_TOP.has(this.peek().value)) {
      const f = this.parseFunc({ isPublic, isExport, isExtern, hasFn, isMethod: false });
      if (f) return f;
      return null;
    }
    this.err("E001", `Noctis does not understand \`${this.peek().value}\` at the top of the file.`, this.peek(), "Start the line with `fn`, `struct`, `class`, `test`, `needs`, `import`, or a function name.");
    this.next();
    return null;
  }
  readPathName() {
    let s = this.expectId("a name").value;
    while (this.eat(".")) s += "." + this.expectId("a name").value;
    return s;
  }
  parseNeedsFails() {
    const needs = [], fails = [];
    if (this.eat("needs")) {
      if (this.eat("{")) {
        while (!this.at("}") && this.peek().kind !== "eof") {
          needs.push(this.readPathName());
          this.eat(",");
        }
        this.expect("}");
      } else {
        do {
          needs.push(this.readPathName());
        } while (this.eat(","));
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
        do {
          fails.push(this.readPathName());
        } while (this.eat(","));
      }
    }
    return { needs, fails };
  }
  parseFunc(opts) {
    const nameTok = this.expectId("a function name");
    if (nameTok.value === "_missing") return null;
    const params = [];
    if (this.eat("(")) {
      while (!this.at(")") && this.peek().kind !== "eof") {
        let isMut = false, isMove = false;
        if (this.eat("mut")) isMut = true;
        if (this.eat("move")) isMove = true;
        const pn = this.expectId("a parameter name");
        let ty = null;
        if (this.eat(":")) ty = this.parseType();
        params.push({ name: pn.value, ty, isMut, isMove, loc: this.loc(pn) });
        if (!this.eat(",")) break;
      }
      this.expect(")");
    } else if (nameTok.value !== "main") {
      this.err("E001", "A function needs parentheses after its name.", this.peek(), `Write \`${nameTok.value}(...) { ... }\`.`);
    }
    let returnType = null;
    if (this.eat("->")) returnType = this.parseType();
    const { needs, fails } = this.parseNeedsFails();
    let body;
    if (!this.at("{")) {
      if (opts.isExtern) {
        body = { kind: "block", stmts: [], loc: this.loc(nameTok) };
      } else {
        this.err("E001", `The function \`${nameTok.value}\` needs a body.`, this.peek(), `Add \`{ ... }\` after the function header.`);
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
      hasFnKeyword: opts.hasFn
    };
  }
  parseType() {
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
      const args = [];
      do {
        args.push(this.parseType());
      } while (this.eat(","));
      this.expect(">");
      name += "<" + args.join(",") + ">";
    }
    const map = { int: "i64", integer: "i64", i64: "i64", float: "f64", f64: "f64", string: "str", str: "str", text: "str", bool: "bool", boolean: "bool", void: "void", cstr: "cstr", raw: "raw", ptr: "raw" };
    return map[name] ?? name;
  }
  parseFieldsAndMethods(owner, ownerParam) {
    const fields = [];
    const methods = [];
    const properties = [];
    this.expect("{");
    while (!this.at("}") && this.peek().kind !== "eof") {
      const before = this.p;
      let isPublic = false, isExport = false, isExtern = false, hasFn = false;
      while (true) {
        if (this.eat("pub")) {
          isPublic = true;
          continue;
        }
        if (this.eat("export")) {
          isExport = true;
          continue;
        }
        if (this.eat("extern")) {
          isExtern = true;
          continue;
        }
        break;
      }
      if (this.at("property")) {
        const propLoc = this.loc(this.next());
        const pn = this.expectId("a property name");
        this.expect(":", "after the property name");
        const pty = this.parseType();
        this.expect("{");
        let hasGet = false, getBody = null, setParam = null, setBody = null;
        while (!this.at("}") && this.peek().kind !== "eof") {
          const beforeProp = this.p;
          if (this.eat("get")) {
            if (this.eat("(")) {
              this.expect(")");
            }
            hasGet = true;
            getBody = this.parseBlock();
          } else if (this.eat("set")) {
            if (this.eat("(")) {
              const pv = this.expectId("a value name");
              setParam = pv.value;
              this.expect(")");
            } else setParam = "value";
            setBody = this.parseBlock();
          } else {
            this.err("E001", "Expected `get` or `set` in a property.", this.peek(), "Write `get { ... }` or `set(value) { ... }`.");
            this.next();
          }
          this.eat(",");
          this.eat(";");
          if (this.p === beforeProp) this.next();
        }
        this.expect("}");
        if (!hasGet && !setBody) this.err("E021", `The property \`${pn.value}\` has no get or set block.`, pn, "Add `get { ... }` and/or `set(value) { ... }`.");
        properties.push({ name: pn.value, ty: pty, hasGet, getBody, setParam, setBody, loc: this.loc(pn) });
        this.eat(",");
        this.eat(";");
        continue;
      }
      if (this.eat("fn")) hasFn = true;
      if (this.at("new") && this.peek(1).value === "(") {
        this.next();
        const params = this.parseParamList();
        const { needs, fails } = this.parseNeedsFails();
        const body = this.parseBlock();
        methods.push({
          kind: "func",
          name: "new",
          params,
          returnType: owner,
          needs,
          fails,
          body,
          loc: this.loc(),
          isPublic: true,
          isExport: false,
          isExtern: false,
          strict: hasFn || needs.length > 0 || fails.length > 0,
          isMethod: true,
          owner,
          ownerParam,
          hasFnKeyword: hasFn
        });
      } else if (this.at("operator")) {
        const opTok = this.peek(1);
        const ops = ["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">="];
        if (!ops.includes(opTok.value)) {
          this.err("E097", `Noctis does not support the operator \`${opTok.value}\` on a type.`, opTok, "Supported operators: + - * / % == != < <= > >=");
          while (this.peek().kind !== "eof" && !this.at("{")) this.next();
          if (this.at("{")) this.skipBalanced();
        } else {
          this.next();
          this.next();
          const rest2 = this.parseParamList();
          let ret = null;
          if (this.eat("->")) ret = this.parseType();
          const { needs, fails } = this.parseNeedsFails();
          const body = this.parseBlock();
          const selfParam = { name: "self", ty: owner, isMut: false, isMove: false, loc: this.loc(opTok) };
          methods.push({
            kind: "func",
            name: "operator" + opTok.value,
            params: [selfParam, ...rest2],
            returnType: ret,
            needs,
            fails,
            body,
            loc: this.loc(opTok),
            isPublic: true,
            isExport: false,
            isExtern: false,
            strict: hasFn || needs.length > 0 || fails.length > 0,
            isMethod: true,
            owner,
            ownerParam,
            hasFnKeyword: hasFn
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
          this.eat(",");
          this.eat(";");
        } else {
          this.err("E001", "Expected a field or method.", this.peek(), "Write `name: type` for a field, or `fn name(...) { ... }` for a method.");
          this.next();
        }
      }
      this.eat(",");
      this.eat(";");
      if (this.p === before) this.next();
    }
    this.expect("}");
    return { fields, methods, properties };
  }
  parseParamList() {
    const params = [];
    this.expect("(");
    while (!this.at(")") && this.peek().kind !== "eof") {
      let isMut = false, isMove = false;
      if (this.eat("mut")) isMut = true;
      if (this.eat("move")) isMove = true;
      const pn = this.expectId("a parameter name");
      let ty = null;
      if (this.eat(":")) ty = this.parseType();
      params.push({ name: pn.value, ty, isMut, isMove, loc: this.loc(pn) });
      if (!this.eat(",")) break;
    }
    this.expect(")");
    return params;
  }
  parseStruct(isPublic) {
    const n = this.expectId("a struct name");
    const { fields, methods, properties } = this.parseFieldsAndMethods(n.value, "self");
    return { kind: "struct", name: n.value, fields, methods, properties, loc: this.loc(n), isPublic };
  }
  parseClass(isPublic) {
    const n = this.expectId("a class name");
    let ext = null;
    if (this.eat("extends")) ext = this.expectId("a base class name").value;
    const { fields, methods, properties } = this.parseFieldsAndMethods(n.value, "self");
    return { kind: "class", name: n.value, extends: ext, fields, methods, properties, loc: this.loc(n), isPublic };
  }
  parseEnum(isPublic) {
    const n = this.expectId("an enum name");
    const variants = [];
    if (this.eat("{")) {
      while (!this.at("}") && this.peek().kind !== "eof") {
        variants.push(this.expectId("a variant name").value);
        this.eat(",");
      }
      this.expect("}");
    }
    return { kind: "enum", name: n.value, variants, loc: this.loc(n), isPublic };
  }
  skipBalanced() {
    let depth = 0;
    do {
      const t = this.next();
      if (t.value === "{") depth++;
      else if (t.value === "}") depth--;
      if (t.kind === "eof") break;
    } while (depth > 0);
  }
  parseBlock() {
    const start = this.expect("{");
    const stmts = [];
    while (!this.at("}") && this.peek().kind !== "eof") {
      const before = this.p;
      const s = this.parseStmt();
      if (s) stmts.push(s);
      if (this.p === before) this.next();
    }
    this.expect("}", "to close this block");
    return { kind: "block", stmts, loc: this.loc(start) };
  }
  parseStmt() {
    const t = this.peek();
    if (this.eat("let") || this.eat("const") || this.eat("var")) {
      const isConst = t.value === "const";
      const nameTok = this.expectId("a variable name");
      let ty = null;
      if (this.eat(":")) ty = this.parseType();
      let value = null;
      if (this.eat("=")) value = this.parseExpr();
      this.eat(";");
      if (!value && !ty) this.err("E010", `The variable \`${nameTok.value}\` has no value and no type.`, nameTok, `Give it a value, for example \`let ${nameTok.value} = 0\`.`);
      return { kind: "let", name: nameTok.value, ty, value, isConst, loc: this.loc(t), nameLoc: this.loc(nameTok) };
    }
    if (this.eat("return")) {
      let value = null;
      if (!this.at("}") && !this.at(";") && this.peek().line === t.line) value = this.parseExpr();
      else if (!this.at("}") && !this.at(";") && this.peek().line === t.line + 0) value = this.parseExpr();
      this.eat(";");
      return { kind: "return", value, loc: this.loc(t) };
    }
    if (this.eat("if")) {
      const cond = this.parseExpr();
      const then = this.parseBlock();
      let els = null;
      if (this.eat("else")) {
        if (this.at("if")) {
          const nested = this.parseStmt();
          if (nested && nested.kind === "if") {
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
        const body2 = this.parseBlock();
        return { kind: "forRange", varName: v.value, varLoc: this.loc(v), start: first, end, body: body2, loc: this.loc(t) };
      }
      const body = this.parseBlock();
      return { kind: "forEach", varName: v.value, varLoc: this.loc(v), iterable: first, body, loc: this.loc(t) };
    }
    if (this.eat("break")) {
      this.eat(";");
      return { kind: "break", loc: this.loc(t) };
    }
    if (this.eat("continue")) {
      this.eat(";");
      return { kind: "continue", loc: this.loc(t) };
    }
    if (this.eat("fail")) {
      let value = null;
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
  parseExpr() {
    return this.parseBinary(0);
  }
  precedence(op) {
    switch (op) {
      case "||":
        return 1;
      case "&&":
        return 2;
      case "==":
      case "!=":
        return 3;
      case "<":
      case "<=":
      case ">":
      case ">=":
        return 4;
      case "+":
      case "-":
        return 5;
      case "*":
      case "/":
      case "%":
        return 6;
      default:
        return -1;
    }
  }
  parseBinary(minPrec) {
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
  parseUnary() {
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
  parsePostfix() {
    let expr = this.parsePrimary();
    while (true) {
      const t = this.peek();
      if (this.eat("(")) {
        const args = [], argLocs = [];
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
        const fields = [];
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
  parsePrimary() {
    const t = this.peek();
    if (t.kind === "num") {
      this.next();
      const isFloat = t.value.includes(".") || t.value.includes("e") || t.value.includes("E");
      return isFloat ? { kind: "float", value: t.value, loc: this.loc(t) } : { kind: "int", value: t.value, loc: this.loc(t) };
    }
    if (t.kind === "str") {
      this.next();
      return { kind: "str", value: t.value, loc: this.loc(t) };
    }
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
      const items = [];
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
};
function parse(source, file) {
  const { tokens, diagnostics } = tokenize(source, file);
  const p = new Parser(tokens, file);
  const program = p.parseProgram();
  return { program, diagnostics: [...diagnostics, ...p.diagnostics] };
}

// compiler/src/brand.ts
var LANGUAGE = "Noctis";
var VERSION = "0.2.0";
var EDITION = "2027";
var FILE_EXT = ".noct";
var CLI_NAME = "noctis";

// compiler/src/sema.ts
var SUPPORTED_EDITIONS = ["0.1", "0.2"];
var UNKNOWN = "?";
var BINARY_OPS = ["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">="];
var DUMMY_LOC = { line: 0, col: 0, endCol: 0 };
var STD = {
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
  "std.mem.live_objects": { params: [], ret: "i64", needs: [] }
};
var NAMESPACES = /* @__PURE__ */ new Set(["std", "std.io", "std.fs", "std.cli", "std.env", "std.time", "std.random", "std.math", "std.json", "std.regex", "std.http", "std.mem", "std.date", "std.path", "std.log", "std.str", "std.map"]);
var BUILTIN_NAMES = ["print", "println", "len", "str", "int", "float", "assert", "input", "alloc", "free", "raw_alloc", "raw_free"];
function lev(a, b) {
  const dp = [];
  for (let j = 0; j <= b.length; j++) dp[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = tmp;
    }
  }
  return dp[b.length];
}
function suggest(name, candidates) {
  let best;
  let bestD = 3;
  for (const c of candidates) {
    const d = lev(name.toLowerCase(), c.toLowerCase());
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}
function typeName(t) {
  return t === UNKNOWN ? "unknown" : t;
}
var Sema = class {
  edition = "0.2";
  skipPropHasGetCheck = false;
  diags = [];
  funcs = /* @__PURE__ */ new Map();
  structs = /* @__PURE__ */ new Map();
  classes = /* @__PURE__ */ new Map();
  enums = /* @__PURE__ */ new Map();
  settings = { allocator: "default", frameLimit: 0, allocFn: null, freeFn: null };
  exprTy = /* @__PURE__ */ new Map();
  callRes = /* @__PURE__ */ new Map();
  memberRes = /* @__PURE__ */ new Map();
  identRes = /* @__PURE__ */ new Map();
  regDiags = [];
  report = false;
  lint = false;
  changed = false;
  cur = null;
  scopes = [];
  declared = [];
  classDrafts = /* @__PURE__ */ new Map();
  methodWork = [];
  tests = [];
  inUnchecked = 0;
  deferStack = [];
  constructor(program, opts = {}) {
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
  readSettings(program) {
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
          else this.settings.allocator = en.value;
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
  regError(code, message, loc, fix, phase = "type") {
    this.regDiags.push(diag(code, message, loc, fix, phase));
  }
  error(code, message, loc, fix, phase = "type", severity = "error") {
    if (this.report) this.diags.push(diag(code, message, loc, fix, phase, severity));
  }
  makeMethod(decl, owner, kind) {
    const hasSelf = decl.params.length > 0 && decl.params[0].name === "self";
    const paramDecls = hasSelf ? decl.params.slice(1) : decl.params;
    return {
      decl,
      name: decl.name,
      params: paramDecls.map((p) => p.ty ?? UNKNOWN),
      returnType: decl.returnType ?? UNKNOWN,
      implOwner: owner,
      lenient: !decl.strict,
      needs: decl.needs,
      fails: decl.fails
    };
  }
  checkOperatorMethod(m, owner) {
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
    if (!operandParams[0].ty) {
      this.regError("E150", `The operator \`${op}\` needs a typed operand.`, operandParams[0].loc, "Add a type to the operand, for example `(other: T)`.");
      return false;
    }
    return true;
  }
  findOperator(op, lt, rt, loc) {
    const info = this.lookupOperator(op, lt, rt);
    if (!info) return null;
    const operandTy = info.params[0];
    if (rt !== UNKNOWN && operandTy && !this.compatible(operandTy, rt)) {
      this.error("E150", "The operand of `" + op + "` must be of type `" + typeName(operandTy) + "`.", loc ?? DUMMY_LOC, "Fix the operand or the operator signature.");
      return null;
    }
    return info;
  }
  lookupOperator(op, lt, rt) {
    if (!BINARY_OPS.includes(op)) return null;
    if (!(this.structs.has(lt) || this.classes.has(lt))) return null;
    const name = "operator" + op;
    return this.structs.get(lt)?.methods.get(name) ?? this.classes.get(lt)?.methods.get(name) ?? null;
  }
  accessorDecl(p, owner, kind, ty, isGet, valueName) {
    const params = [{ name: "self", ty: owner, isMut: false, isMove: false, loc: p.loc }];
    if (!isGet) params.push({ name: valueName ?? "value", ty, isMut: false, isMove: false, loc: p.loc });
    return {
      kind: "func",
      name: `${kind}_${p.name}`,
      params,
      returnType: isGet ? ty : null,
      needs: [],
      fails: [],
      body: isGet ? p.getBody : p.setBody,
      loc: p.loc,
      isPublic: false,
      isExport: false,
      isExtern: false,
      strict: true,
      isMethod: true,
      owner,
      ownerParam: owner
    };
  }
  collectProps(decl, kind, add) {
    const props = /* @__PURE__ */ new Map();
    for (const p of decl.properties ?? []) {
      if (!p.hasGet && !p.setBody) {
        this.regError("E021", "The property `" + p.name + "` has no get or set block.", p.loc, "Add `get { ... }` and/or `set(value) { ... }`.");
        continue;
      }
      if (!p.ty || p.ty === UNKNOWN) {
        this.regError("E150", "The property `" + p.name + "` needs a type.", p.loc, "Write `property name: T { ... }`.");
        continue;
      }
      const info = { name: p.name, ty: p.ty, hasGet: !!p.hasGet, hasSet: !!p.setBody, getMethod: null, setMethod: null };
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
  register(program) {
    const takeName = (name, loc, what) => {
      if (this.funcs.has(name) || this.structs.has(name) || this.classes.has(name) || this.enums.has(name)) {
        this.regError("E020", `The name \`${name}\` is already used in this program.`, loc, `Rename this ${what} or the earlier declaration.`);
        return false;
      }
      return true;
    };
    for (const d of program.decls) {
      if (d.kind === "import" || d.kind === "fileNeeds") continue;
      if (d.kind === "test") {
        this.tests.push(d);
        continue;
      }
      if (d.kind === "enum") {
        if (!takeName(d.name, d.loc, "enum")) continue;
        const seen = /* @__PURE__ */ new Set();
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
          decl: d,
          name: d.name,
          params: d.params.map((p) => p.ty ?? UNKNOWN),
          returnType: d.returnType ?? UNKNOWN,
          lenient,
          needs: d.needs,
          fails: d.fails
        });
        continue;
      }
      if (d.kind === "struct") {
        if (!takeName(d.name, d.loc, "struct")) continue;
        const fieldMap = /* @__PURE__ */ new Map();
        const fields = [];
        for (const f of d.fields) {
          if (fieldMap.has(f.name)) {
            this.regError("E021", `The struct \`${d.name}\` has two fields named \`${f.name}\`.`, f.loc, "Rename one field.");
            continue;
          }
          const info = { name: f.name, ty: f.ty, owner: d.name };
          fieldMap.set(f.name, info);
          fields.push(info);
        }
        const methods = /* @__PURE__ */ new Map();
        const methodOrder = [];
        for (const m of d.methods) {
          if (m.name === "new") {
            this.regError("E032", `A struct does not have a constructor.`, m.loc, `Use a value literal, for example \`${d.name} { ... }\`.`);
            continue;
          }
          if (methods.has(m.name)) {
            this.regError("E021", `The struct \`${d.name}\` has two methods named \`${m.name}\`.`, m.loc, "Rename one method.");
            continue;
          }
          if (!this.checkOperatorMethod(m, d.name)) continue;
          const info = this.makeMethod(m, d.name, "struct");
          methods.set(m.name, info);
          methodOrder.push(m.name);
          this.methodWork.push({ kind: "struct", owner: d.name, info });
        }
        const props = this.collectProps(d, "struct", (key, m) => {
          methods.set(key, m);
          methodOrder.push(key);
        });
        this.structs.set(d.name, { decl: d, fields, fieldMap, methods, methodOrder, props });
        continue;
      }
      if (d.kind === "class") {
        if (!takeName(d.name, d.loc, "class")) continue;
        const ownFields = [];
        const seenF = /* @__PURE__ */ new Set();
        for (const f of d.fields) {
          if (seenF.has(f.name)) {
            this.regError("E021", `The class \`${d.name}\` has two fields named \`${f.name}\`.`, f.loc, "Rename one field.");
            continue;
          }
          seenF.add(f.name);
          ownFields.push({ name: f.name, ty: f.ty, owner: d.name });
        }
        const ownMethods = [];
        let ownCtor = null;
        const seenM = /* @__PURE__ */ new Set();
        for (const m of d.methods) {
          if (seenM.has(m.name)) {
            this.regError("E021", `The class \`${d.name}\` has two methods named \`${m.name}\`.`, m.loc, "Rename one method.");
            continue;
          }
          seenM.add(m.name);
          if (!this.checkOperatorMethod(m, d.name)) continue;
          const info = this.makeMethod(m, d.name, "class");
          if (m.name === "new") {
            ownCtor = info;
            this.methodWork.push({ kind: "class", owner: d.name, info });
          } else {
            ownMethods.push(info);
            this.methodWork.push({ kind: "class", owner: d.name, info });
          }
        }
        const props = this.collectProps(d, "class", (key, m) => {
          ownMethods.push(m);
        });
        this.classDrafts.set(d.name, { decl: d, ownFields, ownMethods, ownCtor, props });
      }
    }
    for (const name of this.classDrafts.keys()) this.resolveClass(name, []);
  }
  resolveClass(name, stack) {
    const existing = this.classes.get(name);
    if (existing) return existing;
    const draft = this.classDrafts.get(name);
    if (!draft) return void 0;
    if (stack.includes(name)) {
      this.regError("E053", `The class \`${name}\` inherits from itself.`, draft.decl.loc, "Remove the inheritance cycle.");
      return void 0;
    }
    let parentInfo;
    const ext = draft.decl.extends;
    if (ext) {
      if (this.classDrafts.has(ext)) {
        parentInfo = this.resolveClass(ext, [...stack, name]);
      } else {
        this.regError("E022", `The class \`${name}\` extends \`${ext}\`, but there is no class \`${ext}\`.`, draft.decl.loc, "Declare the base class, or extend an existing class.");
      }
    }
    const fields = parentInfo ? parentInfo.fields.map((f) => ({ ...f })) : [];
    const fieldMap = new Map(fields.map((f) => [f.name, f]));
    for (const f of draft.ownFields) {
      if (fieldMap.has(f.name)) {
        this.regError("E021", `The field \`${f.name}\` already exists in a base class.`, this.fieldLoc(draft.decl, f.name), "Use another field name, or remove this field.");
        continue;
      }
      fields.push(f);
      fieldMap.set(f.name, f);
    }
    const methods = new Map(parentInfo ? parentInfo.methods : []);
    const vtableOrder = parentInfo ? [...parentInfo.vtableOrder] : [];
    for (const m of draft.ownMethods) {
      if (!methods.has(m.name)) vtableOrder.push(m.name);
      methods.set(m.name, m);
    }
    const info = {
      decl: draft.decl,
      parent: parentInfo ? parentInfo.decl.name : null,
      fields,
      fieldMap,
      methods,
      vtableOrder,
      ctorOwn: draft.ownCtor,
      props: draft.props
    };
    this.classes.set(name, info);
    return info;
  }
  fieldLoc(decl, name) {
    return decl.fields.find((f) => f.name === name)?.loc ?? decl.loc;
  }
  effectiveCtor(name) {
    let cur = this.classes.get(name);
    const seen = /* @__PURE__ */ new Set();
    while (cur && !seen.has(cur.decl.name)) {
      seen.add(cur.decl.name);
      if (cur.ctorOwn) return cur.ctorOwn;
      cur = cur.parent ? this.classes.get(cur.parent) : void 0;
    }
    return null;
  }
  finalizeSigs() {
    const done = /* @__PURE__ */ new Set();
    const fix = (sig2) => {
      if (done.has(sig2)) return;
      done.add(sig2);
      for (let i = 0; i < sig2.params.length; i++) if (sig2.params[i] === UNKNOWN) sig2.params[i] = "i64";
      if (sig2.returnType === UNKNOWN) sig2.returnType = "void";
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
      const a = this.settings.allocFn ? this.funcs.get(this.settings.allocFn) : void 0;
      const fr = this.settings.freeFn ? this.funcs.get(this.settings.freeFn) : void 0;
      if (!a || !fr) {
        this.regError("E142", "`settings gc { allocator: custom }` needs `alloc:` and `free:` functions.", this.funcs.get("main")?.decl.loc ?? { line: 1, col: 1, endCol: 1 }, "Write functions such as `fn my_alloc(n: i64) -> raw` and `fn my_free(p: raw)`, and name them in the settings block.");
      } else {
        if (a.params.length !== 1 || a.params[0] !== "i64" || a.returnType !== "raw") this.regError("E142", `\`${a.name}\` must have signature \`(i64) -> raw\` to be the allocator.`, a.decl.loc, "Write `fn my_alloc(n: i64) -> raw`.");
        if (fr.params.length !== 1 || fr.params[0] !== "raw" || fr.returnType !== "void" && fr.returnType !== UNKNOWN) this.regError("E142", `\`${fr.name}\` must have signature \`(raw) -> void\` to be the deallocator.`, fr.decl.loc, "Write `fn my_free(p: raw)`.");
      }
    }
    const abi = /* @__PURE__ */ new Set(["i64", "f64", "bool", "cstr", "void"]);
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
  checkOverrides() {
    for (const w of this.methodWork) {
      if (w.kind !== "class") continue;
      const cls = this.classes.get(w.owner);
      if (!cls || !cls.parent) continue;
      const parent = this.classes.get(cls.parent);
      const base = parent?.methods.get(w.info.name);
      if (!base || base === w.info) continue;
      if (base.params.length !== w.info.params.length) {
        this.error("E033", `The method \`${w.info.name}\` in \`${cls.decl.name}\` has ${w.info.params.length} parameter(s), but the base method in \`${parent.decl.name}\` has ${base.params.length}.`, w.info.decl.loc, "Give the override the same number of parameters as the base method.", "type");
      }
    }
  }
  // ---------- passes ----------
  runPass(report) {
    this.report = report;
    for (const info of this.funcs.values()) {
      const d = info.decl;
      this.analyzeFn({
        kind: "func",
        owner: "",
        name: d.name,
        sig: info,
        paramDecls: d.params,
        lenient: info.lenient,
        needs: d.needs,
        fails: d.fails,
        selfType: null
      });
    }
    for (const w of this.methodWork) {
      const info = w.info;
      const hasSelf = info.decl.params.length > 0 && info.decl.params[0].name === "self";
      const paramDecls = hasSelf ? info.decl.params.slice(1) : info.decl.params;
      this.analyzeFn({
        kind: w.kind,
        owner: w.owner,
        name: info.name,
        sig: info,
        paramDecls,
        lenient: info.lenient,
        needs: info.needs,
        fails: info.fails,
        selfType: w.owner
      });
    }
    for (const t of this.tests) {
      const sig2 = { params: [], returnType: "void" };
      this.analyzeFn({
        kind: "test",
        owner: "",
        name: `test "${t.name}"`,
        sig: sig2,
        paramDecls: [],
        lenient: true,
        needs: [],
        fails: [],
        selfType: null,
        bodyOverride: t.body
      });
    }
  }
  analyzeFn(st) {
    this.cur = st;
    this.scopes = [/* @__PURE__ */ new Map()];
    this.declared = [];
    if (st.selfType) {
      const sv = { ty: st.selfType, isConst: true, moved: false, loc: { line: 0, col: 0, endCol: 0 }, used: true };
      this.scopes[0].set("self", sv);
    }
    st.paramDecls.forEach((p, i) => {
      const v = { ty: st.sig.params[i] ?? UNKNOWN, isConst: false, moved: false, loc: p.loc, used: true };
      this.scopes[0].set(p.name, v);
    });
    const decl = st.kind === "test" ? null : st.sig.decl;
    const body = st.bodyOverride ?? decl.body;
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
  pushScope() {
    this.scopes.push(/* @__PURE__ */ new Map());
  }
  popScope() {
    this.scopes.pop();
  }
  snapshotFreed() {
    const m = /* @__PURE__ */ new Map();
    for (const sc of this.scopes) for (const v of sc.values()) m.set(v, !!v.freed);
    return m;
  }
  restoreFreed(snap) {
    for (const sc of this.scopes) for (const v of sc.values()) v.freed = snap.get(v) ?? false;
  }
  unionFreed(a, b) {
    for (const sc of this.scopes) for (const v of sc.values()) v.freed = !!a.get(v) || !!b.get(v);
  }
  lookup(name) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const v = this.scopes[i].get(name);
      if (v) return v;
    }
    return void 0;
  }
  declare(name, ty, isConst, loc) {
    const scope = this.scopes[this.scopes.length - 1];
    if (scope.has(name)) {
      this.error("E021", `The variable \`${name}\` is already declared in this block.`, loc, "Use another name, or assign to the existing variable.");
    }
    const v = { ty, isConst, moved: false, loc, used: false, freed: false };
    scope.set(name, v);
    this.declared.push({ name, v });
  }
  // ---------- type helpers ----------
  isSubclass(sub, sup) {
    if (sub === sup) return true;
    let cur = this.classes.get(sub);
    const seen = /* @__PURE__ */ new Set();
    while (cur && cur.parent && !seen.has(cur.parent)) {
      if (cur.parent === sup) return true;
      seen.add(cur.parent);
      cur = this.classes.get(cur.parent);
    }
    return false;
  }
  compatible(expected, actual) {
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
  expectType(actual, expected, loc, context, expr) {
    if (expected === "numeric" || expected === void 0) return;
    if (actual === "void" && expected !== "void" && expected !== UNKNOWN) {
      this.error("E030", `This expression returns nothing, so it cannot be used for ${context}.`, loc, "Remove it from here, or use a function that returns a value.", "type");
      return;
    }
    if (expr && expr.kind === "array" && tyIsList(expected)) {
      const elem = tyListElem(expected);
      let bad = null;
      for (const it of expr.items) {
        const t = this.exprTy.get(it) ?? UNKNOWN;
        if (!this.compatible(elem, t)) {
          bad = { loc: it.loc, ty: t };
          break;
        }
      }
      if (!bad) {
        this.exprTy.set(expr, expected);
        if (this.report) this.memberRes.size;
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
  fixHint(expected, actual) {
    if (expected === "str" && ["i64", "f64", "bool"].includes(actual)) return "Convert it with `str(value)`.";
    if (expected === "f64" && actual === "str") return "Convert it with `float(value)`.";
    if (expected === "i64" && actual === "f64") return "Convert it with `int(value)`, or declare the value as `float`.";
    if (expected === "i64" && actual === "str") return "Convert it with `int(value)`.";
    if (expected === "bool") return "Write a true or false test, such as `x > 0`.";
    if (tyIsList(expected)) return `Make a list of type \`${expected}\`.`;
    if (this.classes.has(expected) && this.classes.has(actual)) return `Use a \`${expected}\` value, or make \`${actual}\` extend \`${expected}\`.`;
    return void 0;
  }
  inferList(expr) {
    return this.inferExpr(expr);
  }
  // ---------- statements ----------
  analyzeBlock(block, newScope) {
    if (newScope) this.pushScope();
    this.deferStack.push([]);
    for (const s of block.stmts) this.analyzeStmt(s);
    const defers = this.deferStack.pop();
    for (const name of defers) {
      const v = this.lookup(name);
      if (v) v.freed = true;
    }
    if (newScope) this.popScope();
  }
  analyzeStmt(s) {
    const st = this.cur;
    switch (s.kind) {
      case "let": {
        let ty = s.ty;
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
        let tt;
        const targetLocal = t.kind === "ident" ? this.lookup(t.name) : void 0;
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
            if (["str", "i64", "f64", "bool"].includes(vt)) {
            } else this.expectType(vt, tt, s.value.loc, "this addition", s.value);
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
      case "expr":
        this.inferExpr(s.expr);
        return;
      case "return": {
        if (s.value) {
          const vt = this.inferExpr(s.value);
          if (st.sig.returnType === UNKNOWN) {
            if (vt !== UNKNOWN) {
              st.sig.returnType = vt;
              this.changed = true;
            }
          } else if (st.sig.returnType === "void") {
            this.error("E030", `\`${st.name}\` returns nothing, so \`return\` cannot have a value.`, s.loc, "Remove the value after `return`.");
            this.exprTy.set(s.value, vt);
          } else {
            this.expectType(vt, st.sig.returnType, s.value.loc, `the return value of \`${st.name}\``, s.value);
          }
        } else if (st.sig.returnType === UNKNOWN) {
          st.sig.returnType = "void";
          this.changed = true;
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
        const v = { ty: "i64", isConst: true, moved: false, loc: s.varLoc, used: true };
        this.scopes[this.scopes.length - 1].set(s.varName, v);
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
        let elem = UNKNOWN;
        if (tyIsList(it)) elem = tyListElem(it);
        else if (it !== UNKNOWN) {
          this.error("E030", `A \`for ... in\` loop needs a list, but this has type \`${typeName(it)}\`.`, s.iterable.loc, "Use `for i in 0..len(text)` for text, or loop over a list.");
        }
        this.pushScope();
        const v = { ty: elem, isConst: true, moved: false, loc: s.varLoc, used: true };
        this.scopes[this.scopes.length - 1].set(s.varName, v);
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
        const okShape = inner.kind === "expr" && inner.expr.kind === "call" && inner.expr.callee.kind === "ident" && inner.expr.callee.name === "free" && inner.expr.args.length === 1 && inner.expr.args[0].kind === "ident";
        if (!okShape) {
          this.error("E122", "`defer` supports `defer free(buffer)` in Noctis 0.1.", s.loc, "Write `defer free(buffer)` to free a raw buffer on every exit from this block.");
          if (inner.kind === "expr") this.inferExpr(inner.expr);
          return;
        }
        const call = inner.expr;
        const name = call.args[0].name;
        const v = this.lookup(name);
        if (!v) {
          this.error("E036", `Noctis does not know the name \`${name}\`.`, call.args[0].loc, this.undefinedHint(name));
          return;
        }
        v.used = true;
        if (v.ty !== "raw") this.error("E125", `\`free\` needs a raw buffer, but \`${name}\` has type \`${typeName(v.ty)}\`.`, call.args[0].loc, "Use `defer free` only on a buffer from `alloc`.");
        if (v.freed) this.error("E120", `\`${name}\` was freed and cannot be used here.`, call.args[0].loc, "Remove the earlier `free`.", "ownership");
        if (this.deferStack[this.deferStack.length - 1].includes(name)) this.error("E121", `\`${name}\` already has a deferred free in this block.`, s.loc, "Remove the second `defer free`.", "ownership");
        this.deferStack[this.deferStack.length - 1].push(name);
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
  fieldOf(owner, name) {
    return this.classes.get(owner)?.fieldMap.get(name) ?? this.structs.get(owner)?.fieldMap.get(name);
  }
  undefinedHint(name) {
    const st = this.cur;
    if (st?.selfType) {
      const f = this.fieldOf(st.selfType, name);
      if (f) return void 0;
    }
    const names = [];
    for (const sc of this.scopes) for (const k of sc.keys()) names.push(k);
    if (st?.selfType) for (const f of this.classes.get(st.selfType)?.fields ?? this.structs.get(st.selfType)?.fields ?? []) names.push(f.name);
    for (const k of this.funcs.keys()) names.push(k);
    for (const b of BUILTIN_NAMES) names.push(b);
    const s = suggest(name, names);
    if (s) return `Did you mean \`${s}\`?`;
    return "Declare it with `let` first, or check the spelling.";
  }
  pathOf(expr) {
    if (expr.kind === "ident" && expr.name === "std") return "std";
    if (expr.kind === "member") {
      const base = this.pathOf(expr.object);
      if (base) return base + "." + expr.name;
    }
    return null;
  }
  inferExpr(e) {
    const st = this.cur;
    let ty = UNKNOWN;
    switch (e.kind) {
      case "int":
        ty = "i64";
        break;
      case "float":
        ty = "f64";
        break;
      case "str":
        ty = "str";
        break;
      case "bool":
        ty = "bool";
        break;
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
          const f = this.fieldOf(st.selfType, e.name);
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
          const en = this.enums.get(e.object.name);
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
            const hint = e.name === "length" || e.name === "size" ? "Use `len(value)`." : `Text and lists have these members: len, ${ot === "str" ? "(none)" : "push, pop"}.`;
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
            this.error("E033", `\`${ot}\` has no member named \`${e.name}\`.`, e.loc, s ? `Did you mean \`${s}\`?` : fields.length ? `Fields: ${fields.join(", ")}.` : "It has no fields.");
          }
          break;
        }
        if (ot !== UNKNOWN) {
          this.error("E033", `\`${typeName(ot)}\` has no member named \`${e.name}\`.`, e.loc, void 0);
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
          const ctor = this.effectiveCtor(e.name);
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
        let elem = UNKNOWN;
        for (const t of tys) {
          if (t === UNKNOWN) continue;
          if (elem === UNKNOWN) elem = t;
          else if (elem === t) continue;
          else if (elem === "i64" && t === "f64" || elem === "f64" && t === "i64") elem = "f64";
          else if (this.compatible(elem, t)) continue;
          else this.error("E030", `This list mixes \`${elem}\` and \`${typeName(t)}\` values.`, e.loc, "Make every item the same type.");
        }
        if (elem === "f64") {
          e.items.forEach((it, i) => {
            if (tys[i] === "i64") this.exprTy.set(it, "i64");
          });
        }
        if (this.structs.has(elem)) {
          this.error("E030", "A list of struct values is not supported in Noctis 0.1.", e.loc, "Use a class, or keep separate lists for the fields.", "type");
        }
        ty = `[${elem}]`;
        break;
      }
      case "call":
        ty = this.inferCall(e);
        break;
    }
    if (ty !== `ns:${this.pathOf(e) ?? ""}`) this.exprTy.set(e, ty);
    return ty;
  }
  inferBinary(e, a, b) {
    const op = e.op;
    const num = (t) => t === "i64" || t === "f64";
    const unk = a === UNKNOWN || b === UNKNOWN;
    if (!unk && (this.structs.has(a) || this.classes.has(a))) {
      if (this.lookupOperator(op, a, b)) {
        const m = this.findOperator(op, a, b, e.loc);
        if (m) return m.returnType;
      }
    }
    if (op === "+") {
      if (a === "str" || b === "str") {
        const ok = (t) => t === "str" || t === "i64" || t === "f64" || t === "bool" || t === UNKNOWN || t === "cstr";
        if (!ok(a) || !ok(b)) {
          this.error("E030", `Cannot join \`${typeName(a)}\` and \`${typeName(b)}\` with \`+\`.`, e.loc, "Use `str(value)` on the value first.");
        }
        return "str";
      }
      if (a === "cstr" || b === "cstr") {
        this.error("E030", "Cannot use `+` on `cstr`.", e.loc, "Convert with `str(value)` first.");
        return "str";
      }
      if (unk) return a === "f64" || b === "f64" ? "f64" : UNKNOWN;
      if (num(a) && num(b)) return a === "f64" || b === "f64" ? "f64" : "i64";
      this.error("E030", `The operator \`+\` does not work on \`${typeName(a)}\` and \`${typeName(b)}\`.`, e.loc, a === "bool" || b === "bool" ? "Use `&&` or `||` for true/false values." : void 0);
      return UNKNOWN;
    }
    if (op === "-" || op === "*" || op === "/") {
      if (unk) return a === "f64" || b === "f64" ? "f64" : UNKNOWN;
      if (num(a) && num(b)) return a === "f64" || b === "f64" ? "f64" : "i64";
      this.error("E030", `The operator \`${op}\` needs numbers, not \`${typeName(a)}\` and \`${typeName(b)}\`.`, e.loc, a === "str" || b === "str" ? "Convert text with `int(...)` or `float(...)`." : void 0);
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
        this.error("E030", `The operator \`${op}\` needs numbers, not \`${typeName(a)}\` and \`${typeName(b)}\`.`, e.loc, void 0);
      }
      return "bool";
    }
    if (op === "==" || op === "!=") {
      if (unk) return "bool";
      const same = a === b || num(a) && num(b) || this.classes.has(a) && this.classes.has(b) && (this.isSubclass(a, b) || this.isSubclass(b, a));
      if (same && a !== "void") return "bool";
      this.error("E030", `Cannot compare \`${typeName(a)}\` with \`${typeName(b)}\`.`, e.loc, ["cstr", "str"].includes(a) || ["cstr", "str"].includes(b) ? "Convert `cstr` with `str(...)` first." : void 0);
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
  checkEffect(needs, fails, loc, callee) {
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
  checkArgs(name, params, args, loc, argStart) {
    if (this.report && args.length !== params.length) {
      const fix = args.length < params.length ? `Add ${params.length - args.length} missing argument(s).` : `Remove ${args.length - params.length} extra argument(s).`;
      this.error("E037", `\`${name}\` needs ${params.length} argument(s), but ${args.length} were given.`, loc, fix);
    }
    for (let i = argStart; i < Math.min(args.length, params.length); i++) {
      const t = this.exprTy.get(args[i]) ?? UNKNOWN;
      this.expectType(t, params[i], args[i].loc, `argument ${i - argStart + 1} of \`${name}\``, args[i]);
    }
  }
  printable(t) {
    return t === "i64" || t === "f64" || t === "bool" || t === "str" || t === "cstr" || tyIsList(t) || t === UNKNOWN || this.enums.has(t);
  }
  inferCall(e) {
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
        const cls = this.classes.get(name);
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
        return name;
      }
      if (this.structs.has(name)) {
        for (const a of e.args) this.inferExpr(a);
        this.error("E032", `\`${name}\` is a struct. Make a value with field names.`, e.loc, `Write \`${name} { field: value }\`.`);
        return name;
      }
      if (this.enums.has(name)) {
        for (const a of e.args) this.inferExpr(a);
        this.error("E035", `\`${name}\` is an enum. Use a variant such as \`${name}.${this.enums.get(name).decl.variants[0] ?? "Variant"}\`.`, e.loc);
        return UNKNOWN;
      }
      const fn = this.funcs.get(name);
      if (fn) {
        const argTys = e.args.map((a) => this.inferExpr(a));
        this.callRes.set(e, { kind: "func", name });
        for (let i = 0; i < Math.min(e.args.length, fn.params.length); i++) {
          if (fn.params[i] === UNKNOWN && argTys[i] && argTys[i] !== UNKNOWN && !tyIsList(argTys[i])) {
            fn.params[i] = argTys[i];
            this.changed = true;
          } else if (fn.params[i] === UNKNOWN && tyIsList(argTys[i] ?? UNKNOWN)) {
            const elem = tyListElem(argTys[i]);
            if (elem !== UNKNOWN) {
              fn.params[i] = argTys[i];
              this.changed = true;
            }
          }
        }
        this.checkArgs(name, fn.params, e.args, e.loc, 0);
        this.checkEffect(fn.decl.needs, fn.decl.fails, e.loc, name);
        return fn.returnType;
      }
      if (STD[`std.${name}`]) {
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
          this.error("E034", NAMESPACES.has(path) ? `\`${path}\` is a namespace. Call a function inside it.` : `Noctis has no standard function named \`${path}\`.`, e.loc, s ? `Did you mean \`${s}\`?` : void 0);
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
          this.error("E033", `\`${ot}\` has no method named \`${callee.name}\`.`, callee.nameLoc, s ? `Did you mean \`${s}\`?` : ownerInfo.methods.size ? `Methods: ${[...ownerInfo.methods.keys()].join(", ")}.` : "It has no methods.");
          return UNKNOWN;
        }
        this.callRes.set(e, { kind: "method", owner: ot, method: callee.name, ownerKind: this.classes.has(ot) ? "class" : "struct" });
        this.checkArgs(`${ot}.${callee.name}`, m.params, e.args, e.loc, 0);
        this.checkEffect(m.decl.needs, m.decl.fails, e.loc, `${ot}.${callee.name}`);
        return m.returnType;
      }
      if (ot !== UNKNOWN) {
        const s = callee.name === "length" || callee.name === "size" ? "Use `len(value)`." : ot === "i64" || ot === "f64" || ot === "bool" ? `\`${ot}\` has no methods. Use \`str(value)\` to turn it into text.` : void 0;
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
  inferStdCall(path, spec, e) {
    const argTys = e.args.map((a) => this.inferExpr(a));
    this.callRes.set(e, { kind: "builtin", name: path });
    this.checkEffect(spec.needs, [], e.loc, path);
    if (path === "std.io.print" || path === "std.io.println") {
      this.checkPrintArgs(path, argTys, e);
      return "void";
    }
    if (spec.params && spec.params[0] === "numeric") {
      const want = spec.params.length;
      if (this.report && e.args.length !== want) this.error("E037", `\`${path}\` needs ${want} argument(s), but ${e.args.length} were given.`, e.loc, "Fix the argument count.");
      let t = UNKNOWN;
      for (const a of argTys) {
        if (a === UNKNOWN) continue;
        if (a !== "i64" && a !== "f64") {
          this.error("E030", `\`${path}\` needs numbers, not \`${typeName(a)}\`.`, e.loc);
          t = UNKNOWN;
          break;
        }
        if (t === UNKNOWN) t = a;
        else if (t !== a) t = "f64";
      }
      return t === UNKNOWN ? "i64" : t;
    }
    const params = spec.params ?? [];
    this.checkArgs(path, params, e.args, e.loc, 0);
    if (spec.ret === "numeric") return params.length ? argTys[0] === "f64" ? "f64" : "i64" : "i64";
    return spec.ret;
  }
  checkPrintArgs(name, argTys, e) {
    argTys.forEach((t, i) => {
      if (!this.printable(t)) {
        this.error("E070", `\`${name}\` cannot print a value of type \`${typeName(t)}\`.`, e.args[i].loc, "Print its fields instead, for example `print(value.x)`.");
      }
    });
    if (argTys.length === 0 && this.report) {
      this.error("E037", `\`${name}\` needs at least one value to print.`, e.loc, 'Pass a value, for example `print("hello")`.');
    }
  }
  inferBuiltin(name, e, _argStart) {
    const argTys = () => e.args.map((a) => this.inferExpr(a));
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
      if (e.args.length !== 1) {
        this.error("E037", "`free` needs one buffer.", e.loc, "Write `free(buffer)`.");
        return "void";
      }
      const a = e.args[0];
      if (a.kind !== "ident") {
        this.error("E124", "`free` needs a local buffer variable.", a.loc, "Keep the buffer in a `let` variable, then write `free(buffer)`.");
        for (const x of e.args) this.inferExpr(x);
        return "void";
      }
      const v = this.lookup(a.name);
      if (!v) {
        this.error("E036", `Noctis does not know the name \`${a.name}\`.`, a.loc, this.undefinedHint(a.name));
        return "void";
      }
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
      if (e.args.length !== 1) {
        this.error("E037", "`raw_free` needs one buffer.", e.loc, "Write `raw_free(buffer)`.");
        return "void";
      }
      const a = e.args[0];
      if (a.kind !== "ident") {
        this.error("E124", "`raw_free` needs a local buffer variable.", a.loc, "Keep the buffer in a `let` variable.");
        for (const x of e.args) this.inferExpr(x);
        return "void";
      }
      const v = this.lookup(a.name);
      if (!v) {
        this.error("E036", `Noctis does not know the name \`${a.name}\`.`, a.loc, this.undefinedHint(a.name));
        return "void";
      }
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
        this.error("E037", e.args.length < 1 ? "`assert` needs a condition." : "`assert` takes one condition and at most one message.", e.loc, 'Write `assert(x > 0)` or `assert(x > 0, "message")`.');
      }
      if (e.args[0]) this.expectType(tys[0] ?? UNKNOWN, "bool", e.args[0].loc, "the condition of `assert`", e.args[0]);
      if (e.args[1]) this.expectType(tys[1] ?? UNKNOWN, "str", e.args[1].loc, "the message of `assert`", e.args[1]);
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
};
function analyze(program, opts = {}) {
  return new Sema(program, opts);
}

// compiler/src/runtime_c.ts
var RUNTIME_C = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <string.h>
#include <math.h>
#include <time.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <netdb.h>
#include <unistd.h>
#include <errno.h>
#include <ctype.h>
#include <regex.h>

static void n_fail(const char *msg) {
  fprintf(stderr, "noctis: fail: %s\n", msg);
  exit(1);
}
static void n_assert_fail_raw(const char *file, int line) {
  fprintf(stderr, "noctis: assertion failed at %s:%d\n", file, line);
  exit(1);
}
static void n_bounds_fail(const char *what) {
  fprintf(stderr, "noctis: %s out of range\n", what);
  exit(1);
}

/* ---- exact mark-sweep collector ---- */
typedef struct NObj {
  struct NObj *next, *prev;
  size_t size;
  uint8_t mark;
  uint8_t scan;
  uint32_t nptrs;
  const uint32_t *offs;
} NObj;
enum { N_SCAN_NONE = 0, N_SCAN_ALL = 1, N_SCAN_DESC = 2 };
typedef struct NRoot { struct NRoot *prev; void **slot; } NRoot;
static NObj *n_objs = NULL;
static NRoot *n_roots = NULL;
static size_t n_heap_bytes = 0, n_threshold = 4u * 1024u * 1024u;
static size_t n_allocs = 0, n_gcs = 0, n_live = 0, n_arena_allocs = 0;
static int n_gc_stress = 0, n_gc_stats = 0, n_time_report = 0;
static struct timespec n_bench_start;

static void n_root_pop(NRoot *r) { n_roots = r->prev; }
#define N_ROOT(name, lvalue) NRoot name __attribute__((cleanup(n_root_pop))) = { n_roots, (void **)&(lvalue) }; n_roots = &name;
#define N_ARENA(name) NArena name __attribute__((cleanup(n_arena_cleanup))) = { NULL };

static void *n_gc_alloc_desc(size_t size, uint8_t scan, const uint32_t *offs, uint32_t nptrs) {
  NObj *o = (NObj *)malloc(sizeof(NObj) + size);
  if (!o) { fputs("noctis: out of memory\n", stderr); exit(1); }
  o->size = size; o->mark = 0; o->scan = scan; o->offs = offs; o->nptrs = nptrs;
  o->prev = NULL; o->next = n_objs;
  if (n_objs) n_objs->prev = o;
  n_objs = o;
  n_heap_bytes += size + sizeof(NObj); n_allocs++;
  memset((void *)(o + 1), 0, size);
  return (void *)(o + 1);
}
static void *n_gc_alloc(size_t size) { return n_gc_alloc_desc(size, N_SCAN_NONE, NULL, 0); }
static void *n_gc_alloc_ptr_array(size_t size) { return n_gc_alloc_desc(size, N_SCAN_ALL, NULL, 0); }
static void n_gc_free(void *p) {
  if (!p) return;
  NObj *o = ((NObj *)p) - 1;
  if (o->prev) o->prev->next = o->next; else n_objs = o->next;
  if (o->next) o->next->prev = o->prev;
  if (n_heap_bytes >= o->size + sizeof(NObj)) n_heap_bytes -= o->size + sizeof(NObj);
  free(o);
}
static void n_mark_ptr(void *p) {
  if (!p) return;
  NObj *o = ((NObj *)p) - 1;
  if (o->mark) return;
  o->mark = 1;
  if (o->scan == N_SCAN_ALL) {
    void **ptrs = (void **)p;
    size_t n = o->size / sizeof(void *);
    for (size_t i = 0; i < n; i++) n_mark_ptr(ptrs[i]);
  } else if (o->scan == N_SCAN_DESC) {
    char *base = (char *)p;
    for (uint32_t i = 0; i < o->nptrs; i++) n_mark_ptr(*(void **)(base + o->offs[i]));
  }
}
static void n_gc(void) {
  for (NRoot *r = n_roots; r; r = r->prev) {
    void *p = *r->slot;
    if (p) n_mark_ptr(p);
  }
  NObj *o = n_objs;
  n_live = 0; n_heap_bytes = 0;
  while (o) {
    NObj *next = o->next;
    if (o->mark) {
      o->mark = 0; n_live++; n_heap_bytes += o->size + sizeof(NObj);
    } else {
      if (o->prev) o->prev->next = o->next; else n_objs = o->next;
      if (o->next) o->next->prev = o->prev;
      free(o);
    }
    o = next;
  }
  n_gcs++;
  n_threshold = n_heap_bytes * 2 + 4u * 1024u * 1024u;
}
static inline __attribute__((always_inline)) void n_gc_maybe(void) {
  if (__builtin_expect(n_gc_stress || (n_objs != NULL && n_heap_bytes > n_threshold), 0)) n_gc();
}

/* ---- per-scope arenas (bump allocation, reset at scope or loop iteration) ---- */
typedef struct NArenaChunk { struct NArenaChunk *next; size_t used, cap; } NArenaChunk;
typedef struct NArena { NArenaChunk *head; } NArena;
static void n_arena_init(NArena *a) { a->head = NULL; }
static void n_arena_reset(NArena *a) {
  for (NArenaChunk *c = a->head; c; c = c->next) c->used = 0;
}
static void n_arena_free(NArena *a) {
  NArenaChunk *c = a->head;
  while (c) { NArenaChunk *next = c->next; free(c); c = next; }
  a->head = NULL;
}
static void n_arena_cleanup(NArena *a) { n_arena_free(a); }
static void *n_arena_alloc(NArena *a, size_t size) {
  size = (size + 15u) & ~(size_t)15u;
  if (size == 0) size = 16u;
  NArenaChunk *c = a->head;
  while (c && c->used + size > c->cap) c = c->next;
  if (!c) {
    size_t cap = size > 65536u ? size : 65536u;
    c = (NArenaChunk *)malloc(sizeof(NArenaChunk) + cap);
    if (!c) { fputs("noctis: out of memory\n", stderr); exit(1); }
    c->next = a->head; c->used = 0; c->cap = cap;
    a->head = c;
  }
  void *p = (void *)((char *)(c + 1) + c->used);
  c->used += size;
  n_arena_allocs++;
  return p;
}

/* ---- manual raw buffers: malloc/free, arena frame, fixed-size pool, custom ---- */
typedef struct NRaw { int64_t len; int64_t *data; int32_t mode; } NRaw;
enum { N_RAW_SYS = 0, N_RAW_ARENA = 1, N_RAW_POOL = 2, N_RAW_CUSTOM_C = 3 };
extern void *noctis_alloc(size_t size) __attribute__((weak));
extern void noctis_free(void *p) __attribute__((weak));
static int n_raw_mode = 0; /* 0 default (system), 1 frame arena, 2 fixed pool, 3 custom C */
static int64_t n_raw_limit = 0, n_frame_used = 0;
static NArena *n_frame_arena = NULL;
static void *n_pool_free = NULL;
typedef struct NFrameGuard { NArena *prev; NArena arena; int64_t prev_used; } NFrameGuard;
static void n_frame_guard_cleanup(NFrameGuard *g) {
  n_frame_arena = g->prev;
  n_frame_used = g->prev_used;
  n_arena_free(&g->arena);
}
#define N_FRAME(name) NFrameGuard name __attribute__((cleanup(n_frame_guard_cleanup))) = { n_frame_arena, { NULL }, n_frame_used }; n_frame_arena = &name.arena;
static void n_set_raw_mode(int mode, int64_t limit) { n_raw_mode = mode; n_raw_limit = limit; }
static NRaw *n_raw_sys_new(int64_t n) {
  if (n < 0) n = 0;
  NRaw *r = (NRaw *)malloc(sizeof(NRaw));
  if (!r) { fputs("noctis: out of memory\n", stderr); exit(1); }
  r->len = n; r->mode = N_RAW_SYS;
  r->data = n ? (int64_t *)calloc((size_t)n, sizeof(int64_t)) : NULL;
  if (n && !r->data) { fputs("noctis: out of memory\n", stderr); exit(1); }
  return r;
}
static NRaw *n_raw_new(int64_t n) {
  if (n < 0) n = 0;
  size_t bytes = (size_t)n * sizeof(int64_t);
  if (n_frame_arena) {
    if (n_raw_limit > 0 && n_frame_used + (int64_t)bytes + (int64_t)sizeof(NRaw) > n_raw_limit) {
      n_fail("frame memory limit exceeded");
    }
    n_frame_used += (int64_t)bytes + (int64_t)sizeof(NRaw);
    NRaw *r = (NRaw *)n_arena_alloc(n_frame_arena, sizeof(NRaw));
    memset(r, 0, sizeof(NRaw));
    r->len = n; r->mode = N_RAW_ARENA;
    r->data = n ? (int64_t *)n_arena_alloc(n_frame_arena, bytes) : NULL;
    if (n) memset(r->data, 0, bytes);
    return r;
  }
  if (n_raw_mode == 2) {
    size_t hdr = (sizeof(NRaw) + 15u) & ~(size_t)15u;
    size_t payload = 1024u - hdr;
    if (bytes > payload) n_fail("pool allocator block is 1024 bytes: at most 124 whole slots per buffer");
    void *mem;
    if (n_pool_free) { mem = n_pool_free; n_pool_free = *(void **)mem; }
    else { mem = malloc(1024u); if (!mem) { fputs("noctis: out of memory\n", stderr); exit(1); } }
    NRaw *r = (NRaw *)mem;
    r->len = n; r->mode = N_RAW_POOL;
    r->data = (int64_t *)((char *)mem + hdr);
    if (n) memset(r->data, 0, bytes);
    return r;
  }
  if (n_raw_mode == 3) {
    if (!noctis_alloc || !noctis_free) n_fail("settings gc allocator c needs linked noctis_alloc and noctis_free");
    NRaw *r = (NRaw *)malloc(sizeof(NRaw));
    if (!r) { fputs("noctis: out of memory\n", stderr); exit(1); }
    r->len = n; r->mode = N_RAW_CUSTOM_C;
    r->data = n ? (int64_t *)noctis_alloc(bytes) : NULL;
    if (n && !r->data) { free(r); n_fail("custom allocator returned null"); }
    if (n) memset(r->data, 0, bytes);
    return r;
  }
  return n_raw_sys_new(n);
}
static void n_raw_release(NRaw **p) {
  if (!p || !*p) return;
  NRaw *r = *p;
  if (r->mode == N_RAW_ARENA) { *p = NULL; return; }
  if (r->mode == N_RAW_POOL) { *(void **)r = n_pool_free; n_pool_free = (void *)r; *p = NULL; return; }
  if (r->mode == N_RAW_CUSTOM_C) { if (noctis_free && r->data) noctis_free(r->data); free(r); *p = NULL; return; }
  free(r->data); free(r); *p = NULL;
}
static void n_raw_sys_release(NRaw **p) {
  if (!p || !*p) return;
  NRaw *r = *p;
  free(r->data); free(r); *p = NULL;
}
static void n_raw_defer_cleanup(NRaw ***slot) {
  if (slot && *slot) { n_raw_release(*slot); *slot = NULL; }
}

/* ---- strings ---- */
typedef struct { int64_t len; char data[]; } NStr;
static NStr *n_str_new(const char *s, int64_t len) {
  NStr *o = (NStr *)n_gc_alloc(sizeof(NStr) + (size_t)len + 1);
  o->len = len;
  if (len > 0) memcpy(o->data, s, (size_t)len);
  o->data[len] = 0;
  return o;
}
static NStr *n_str_lit(const char *s) { return n_str_new(s, (int64_t)strlen(s)); }
static NStr *n_str_from_cstr(const char *s) { return n_str_new(s ? s : "", (int64_t)strlen(s ? s : "")); }
static const char *n_cstr(NStr *s) { return s ? s->data : ""; }
static NStr *n_str_concat(NStr *a, NStr *b) {
  if (!a) a = n_str_lit("");
  if (!b) b = n_str_lit("");
  NStr *o = (NStr *)n_gc_alloc(sizeof(NStr) + (size_t)a->len + (size_t)b->len + 1);
  o->len = a->len + b->len;
  memcpy(o->data, a->data, (size_t)a->len);
  memcpy(o->data + a->len, b->data, (size_t)b->len);
  o->data[o->len] = 0;
  return o;
}
static bool n_str_eq(NStr *a, NStr *b) {
  if (!a || !b) return a == b;
  return a->len == b->len && memcmp(a->data, b->data, (size_t)a->len) == 0;
}
static NStr *n_str_at(NStr *s, int64_t i) {
  if (i < 0 || i >= s->len) n_bounds_fail("string index");
  return n_str_new(s->data + i, 1);
}
static NStr *n_str_at_unchecked(NStr *s, int64_t i) {
  return n_str_new(s->data + i, 1);
}
static NStr *n_from_i64(int64_t v) {
  char buf[32]; int n = snprintf(buf, sizeof buf, "%lld", (long long)v);
  return n_str_new(buf, (int64_t)n);
}
static NStr *n_from_f64(double v) {
  char buf[64]; int n = snprintf(buf, sizeof buf, "%.15g", v);
  return n_str_new(buf, (int64_t)n);
}
static NStr *n_from_bool(bool v) { return n_str_lit(v ? "true" : "false"); }
static int64_t n_parse_i64(NStr *s) { return strtoll(s ? s->data : "", NULL, 10); }

/* Fast decimal to double. The common case (short mantissa, small decimal exponent)
   is converted exactly with one multiply or one divide by a power of ten, which is
   the Clinger path: the mantissa fits a double exactly, the power of ten is exact,
   and the single operation is correctly rounded. Anything outside that window
   (long mantissas, huge exponents, inf/nan, invalid text) goes to strtod, which
   keeps the old behaviour bit for bit. */
static const double n_pow10[23] = { 1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11,
                                    1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22 };
static bool n_f64_fast(const char *s, const char *end, double *out) {
  const char *p = s;
  bool neg = false;
  if (p < end && (*p == '-' || *p == '+')) { neg = (*p == '-'); p++; }
  if (p >= end || *p < '0' || *p > '9') return false;
  uint64_t mant = 0;
  int exp10 = 0;
  int sig = 0;
  bool full = false;
  while (p < end && *p >= '0' && *p <= '9') {
    if (!full) {
      if (mant > (UINT64_MAX - 9) / 10) { full = true; }
      else { mant = mant * 10 + (uint64_t)(*p - '0'); if (mant != 0) sig++; }
    }
    p++;
  }
  if (p < end && *p == '.') {
    p++;
    if (p >= end || *p < '0' || *p > '9') return false;
    while (p < end && *p >= '0' && *p <= '9') {
      if (!full) {
        if (mant > (UINT64_MAX - 9) / 10) { full = true; }
        else { mant = mant * 10 + (uint64_t)(*p - '0'); exp10--; if (mant != 0) sig++; }
      }
      p++;
    }
  }
  if (p < end && (*p == 'e' || *p == 'E')) {
    p++;
    bool eneg = false;
    if (p < end && (*p == '-' || *p == '+')) { eneg = (*p == '-'); p++; }
    if (p >= end || *p < '0' || *p > '9') return false;
    int e = 0;
    while (p < end && *p >= '0' && *p <= '9') { if (e < 100000) e = e * 10 + (*p - '0'); p++; }
    exp10 += eneg ? -e : e;
  }
  if (p != end) return false;
  if (full || sig > 17) return false;
  if (mant == 0) { *out = neg ? -0.0 : 0.0; return true; }
  if (mant > ((uint64_t)1 << 53)) return false;
  double v;
  if (exp10 >= 0 && exp10 <= 22) v = (double)mant * n_pow10[exp10];
  else if (exp10 < 0 && exp10 >= -22) v = (double)mant / n_pow10[-exp10];
  else return false;
  *out = neg ? -v : v;
  return true;
}
static double n_f64_slice(const char *s, const char *end) {
  double v;
  if (n_f64_fast(s, end, &v)) return v;
  ptrdiff_t n = end - s;
  if (n < 0) return 0.0;
  char small[64];
  if (n < (ptrdiff_t)sizeof small) {
    memcpy(small, s, (size_t)n);
    small[n] = 0;
    return strtod(small, NULL);
  }
  char *tmp = (char *)malloc((size_t)n + 1);
  if (!tmp) return 0.0;
  memcpy(tmp, s, (size_t)n);
  tmp[n] = 0;
  v = strtod(tmp, NULL);
  free(tmp);
  return v;
}
static double n_parse_f64(NStr *s) {
  if (!s || s->len == 0) return 0.0;
  return n_f64_slice(s->data, s->data + s->len);
}
static void n_fail_str(NStr *s) { n_fail(s ? s->data : "(no message)"); }
static inline int64_t n_div_i64(int64_t a, int64_t b) {
  if (b == 0) n_fail("division by zero");
  return a / b;
}
static inline int64_t n_mod_i64(int64_t a, int64_t b) {
  if (b == 0) n_fail("modulo by zero");
  return a % b;
}
static void n_assert_fail(const char *file, int line, NStr *msg) {
  if (msg) fprintf(stderr, "noctis: assertion failed at %s:%d: %s\n", file, line, msg->data);
  else fprintf(stderr, "noctis: assertion failed at %s:%d\n", file, line);
  exit(1);
}

/* ---- printing ---- */
static void n_print_i64(int64_t v) { printf("%lld", (long long)v); }
static void n_print_f64(double v) { printf("%.15g", v); }
static void n_print_bool(bool v) { fputs(v ? "true" : "false", stdout); }
static void n_print_str(NStr *s) { if (s) fwrite(s->data, 1, (size_t)s->len, stdout); }
static void n_print_cstr(const char *s) { fputs(s ? s : "", stdout); }
static void n_print_space(void) { putchar(' '); }
static void n_print_nl(void) { putchar('\n'); }

/* ---- lists ---- */
typedef struct NList { int64_t len; int64_t cap; int64_t kind; void *data; void *arena; } NList;
enum { N_LIST_I64 = 0, N_LIST_F64 = 1, N_LIST_BOOL = 2, N_LIST_STR = 3, N_LIST_PTR = 4 };
static const uint32_t n_list_desc[] = { offsetof(NList, data) };
static NList *n_list_new(int64_t kind) {
  NList *l = (NList *)n_gc_alloc_desc(sizeof(NList), N_SCAN_DESC, n_list_desc, 1);
  l->kind = kind;
  return l;
}
static NList *n_list_new_arena(NArena *a, int64_t kind) {
  NList *l = (NList *)n_arena_alloc(a, sizeof(NList));
  memset(l, 0, sizeof(NList));
  l->kind = kind;
  l->arena = a;
  return l;
}
static void n_list_grow(NList *l, int64_t need) {
  if (need <= l->cap) return;
  int64_t cap = l->cap ? l->cap * 2 : 4;
  while (cap < need) cap *= 2;
  size_t esize = (l->kind == N_LIST_BOOL) ? 1u : 8u;
  void *nd;
  if (l->arena) {
    nd = n_arena_alloc((NArena *)l->arena, (size_t)cap * esize);
  } else if (l->kind == N_LIST_STR || l->kind == N_LIST_PTR) {
    nd = n_gc_alloc_ptr_array((size_t)cap * 8u);
  } else {
    nd = n_gc_alloc((size_t)cap * esize);
  }
  if (l->len > 0 && l->data) memcpy(nd, l->data, (size_t)l->len * esize);
  if (!l->arena && l->data) n_gc_free(l->data);
  l->data = nd; l->cap = cap;
}
static void n_list_free(NList *l) {
  if (!l || l->arena) return;
  if (l->data) n_gc_free(l->data);
  n_gc_free(l);
}
static void n_list_cleanup(NList **p) { if (*p) n_list_free(*p); }
typedef struct NOwned { NRoot root; NList *list; } NOwned;
static void n_owned_cleanup(NOwned *o) { n_root_pop(&o->root); if (o->list) n_list_free(o->list); }
#define N_OWNED(name, lvalue) NList *name##_held = (lvalue); NOwned name __attribute__((cleanup(n_owned_cleanup))) = { { n_roots, (void **)&name##_held }, name##_held }; n_roots = &name.root;
static void n_push_bits(NList *l, int64_t bits) {
  n_list_grow(l, l->len + 1);
  ((int64_t *)l->data)[l->len++] = bits;
}
static void n_list_push_i(NList *l, int64_t v) { n_push_bits(l, v); }
static void n_list_push_f(NList *l, double v) {
  union { double d; int64_t i; } u;
  u.d = v; n_push_bits(l, u.i);
}
static void n_list_push_b(NList *l, bool v) {
  n_list_grow(l, l->len + 1);
  ((uint8_t *)l->data)[l->len++] = v ? 1 : 0;
}
static void n_list_push_p(NList *l, void *v) { n_push_bits(l, (int64_t)(intptr_t)v); }
static inline int64_t n_list_check(NList *l, int64_t i) {
  if (!l) n_fail("list is null");
  if (i < 0 || i >= l->len) n_bounds_fail("list index");
  return i;
}
static inline int64_t n_list_get_i(NList *l, int64_t i) { return ((int64_t *)l->data)[n_list_check(l, i)]; }
static inline double n_list_get_f(NList *l, int64_t i) {
  union { int64_t i; double d; } u;
  u.i = ((int64_t *)l->data)[n_list_check(l, i)]; return u.d;
}
static inline bool n_list_get_b(NList *l, int64_t i) { return ((uint8_t *)l->data)[n_list_check(l, i)] != 0; }
static inline void *n_list_get_p(NList *l, int64_t i) { return (void *)(intptr_t)((int64_t *)l->data)[n_list_check(l, i)]; }
static inline int64_t n_list_get_i_unchecked(NList *l, int64_t i) { return ((int64_t *)l->data)[i]; }
static inline double n_list_get_f_unchecked(NList *l, int64_t i) {
  union { int64_t i; double d; } u;
  u.i = ((int64_t *)l->data)[i]; return u.d;
}
static inline bool n_list_get_b_unchecked(NList *l, int64_t i) { return ((uint8_t *)l->data)[i] != 0; }
static inline void *n_list_get_p_unchecked(NList *l, int64_t i) { return (void *)(intptr_t)((int64_t *)l->data)[i]; }
static inline void n_list_set_i(NList *l, int64_t i, int64_t v) { ((int64_t *)l->data)[n_list_check(l, i)] = v; }
static inline void n_list_set_f(NList *l, int64_t i, double v) {
  union { double d; int64_t i; } u;
  u.d = v; ((int64_t *)l->data)[n_list_check(l, i)] = u.i;
}
static inline void n_list_set_b(NList *l, int64_t i, bool v) { ((uint8_t *)l->data)[n_list_check(l, i)] = v ? 1 : 0; }
static inline void n_list_set_p(NList *l, int64_t i, void *v) { ((int64_t *)l->data)[n_list_check(l, i)] = (int64_t)(intptr_t)v; }
static inline void n_list_set_i_unchecked(NList *l, int64_t i, int64_t v) { ((int64_t *)l->data)[i] = v; }
static inline void n_list_set_f_unchecked(NList *l, int64_t i, double v) {
  union { double d; int64_t i; } u;
  u.d = v; ((int64_t *)l->data)[i] = u.i;
}
static inline void n_list_set_b_unchecked(NList *l, int64_t i, bool v) { ((uint8_t *)l->data)[i] = v ? 1 : 0; }
static inline void n_list_set_p_unchecked(NList *l, int64_t i, void *v) { ((int64_t *)l->data)[i] = (int64_t)(intptr_t)v; }
static int64_t n_list_pop_bits(NList *l) {
  if (!l || l->len <= 0) n_fail("pop from an empty list");
  return ((int64_t *)l->data)[--l->len];
}
static int64_t n_list_pop_i(NList *l) { return n_list_pop_bits(l); }
static double n_list_pop_f(NList *l) {
  union { int64_t i; double d; } u;
  u.i = n_list_pop_bits(l); return u.d;
}
static bool n_list_pop_b(NList *l) {
  if (!l || l->len <= 0) n_fail("pop from an empty list");
  return ((uint8_t *)l->data)[--l->len] != 0;
}
static void *n_list_pop_p(NList *l) { return (void *)(intptr_t)n_list_pop_bits(l); }
static void n_print_list(NList *l) {
  if (!l) { fputs("[]", stdout); return; }
  putchar('[');
  for (int64_t i = 0; i < l->len; i++) {
    if (i) fputs(", ", stdout);
    switch (l->kind) {
      case N_LIST_I64: n_print_i64(((int64_t *)l->data)[i]); break;
      case N_LIST_F64: { union { int64_t i; double d; } u; u.i = ((int64_t *)l->data)[i]; n_print_f64(u.d); break; }
      case N_LIST_BOOL: n_print_bool(((uint8_t *)l->data)[i] != 0); break;
      case N_LIST_STR: n_print_str((NStr *)(intptr_t)((int64_t *)l->data)[i]); break;
      default: fputs("<value>", stdout); break;
    }
  }
  putchar(']');
}

/* ---- maps (text keys and text values, open-addressed hash table) ---- */
typedef struct NMap { size_t cap; size_t count; NStr **keys; NStr **vals; } NMap;
static const uint32_t n_map_desc[] = { offsetof(NMap, keys), offsetof(NMap, vals) };
static uint64_t n_map_hash(NStr *k) {
  uint64_t h = 1469598103934665603ULL;
  const unsigned char *p = (const unsigned char *)n_cstr(k);
  int64_t n = k ? k->len : 0;
  for (int64_t i = 0; i < n; i++) { h ^= p[i]; h *= 1099511628211ULL; }
  return h;
}
static bool n_map_keq(NStr *a, NStr *b) {
  if (a == b) return true;
  if (!a || !b) return false;
  return a->len == b->len && (a->len == 0 || memcmp(a->data, b->data, (size_t)a->len) == 0);
}
static NMap *n_map_new(void) {
  NMap *m = (NMap *)n_gc_alloc_desc(sizeof(NMap), N_SCAN_DESC, n_map_desc, 2);
  m->cap = 8; m->count = 0;
  m->keys = (NStr **)n_gc_alloc_ptr_array(8 * sizeof(NStr *));
  m->vals = (NStr **)n_gc_alloc_ptr_array(8 * sizeof(NStr *));
  return m;
}
static void n_map_grow(NMap *m) {
  size_t nc = m->cap * 2;
  NStr **nk = (NStr **)n_gc_alloc_ptr_array(nc * sizeof(NStr *));
  NStr **nv = (NStr **)n_gc_alloc_ptr_array(nc * sizeof(NStr *));
  for (size_t i = 0; i < m->cap; i++) {
    if (!m->keys[i]) continue;
    size_t s = (size_t)n_map_hash(m->keys[i]) & (nc - 1);
    while (nk[s]) s = (s + 1) & (nc - 1);
    nk[s] = m->keys[i];
    nv[s] = m->vals[i];
  }
  m->keys = nk; m->vals = nv; m->cap = nc;
}
static void n_map_set(NMap *m, NStr *key, NStr *val) {
  if (!m) n_fail("map is null");
  if ((m->count + 1) * 2 >= m->cap) n_map_grow(m);
  size_t mask = m->cap - 1;
  size_t s = (size_t)n_map_hash(key) & mask;
  for (;;) {
    if (!m->keys[s]) { m->keys[s] = key; m->vals[s] = val; m->count++; return; }
    if (n_map_keq(m->keys[s], key)) { m->vals[s] = val; return; }
    s = (s + 1) & mask;
  }
}
static NStr *n_map_get(NMap *m, NStr *key, NStr *dflt) {
  if (!m) return dflt;
  size_t mask = m->cap - 1;
  size_t s = (size_t)n_map_hash(key) & mask;
  for (;;) {
    if (!m->keys[s]) return dflt;
    if (n_map_keq(m->keys[s], key)) return m->vals[s] ? m->vals[s] : dflt;
    s = (s + 1) & mask;
  }
}
static bool n_map_has(NMap *m, NStr *key) { return n_map_get(m, key, NULL) != NULL; }
static bool n_map_delete(NMap *m, NStr *key) {
  if (!m) return false;
  size_t mask = m->cap - 1;
  size_t s = (size_t)n_map_hash(key) & mask;
  for (;;) {
    if (!m->keys[s]) return false;
    if (n_map_keq(m->keys[s], key)) break;
    s = (s + 1) & mask;
  }
  m->count--;
  size_t hole = s;
  size_t i = (s + 1) & mask;
  while (m->keys[i]) {
    size_t want = (size_t)n_map_hash(m->keys[i]) & mask;
    bool move;
    if (hole < i) move = (want <= hole) || (want > i);
    else move = (want > i) && (want <= hole);
    if (move) { m->keys[hole] = m->keys[i]; m->vals[hole] = m->vals[i]; hole = i; }
    i = (i + 1) & mask;
  }
  m->keys[hole] = NULL; m->vals[hole] = NULL;
  return true;
}
static NList *n_map_keys(NMap *m) {
  NList *out = n_list_new(N_LIST_STR);
  if (!m) return out;
  for (size_t i = 0; i < m->cap; i++) if (m->keys[i]) n_list_push_p(out, (void *)m->keys[i]);
  return out;
}
static int64_t n_map_len(NMap *m) { return m ? (int64_t)m->count : 0; }
static void n_map_set_i64(NMap *m, NStr *key, int64_t v) {
  char tmp[32];
  snprintf(tmp, sizeof(tmp), "%lld", (long long)v);
  n_map_set(m, key, n_str_from_cstr(tmp));
}
static int64_t n_map_get_i64(NMap *m, NStr *key, int64_t dflt) {
  NStr *v = n_map_get(m, key, NULL);
  if (!v) return dflt;
  return (int64_t)strtoll(n_cstr(v), NULL, 10);
}

/* ---- math helpers ---- */
static int64_t n_iabs(int64_t v) { return v < 0 ? -v : v; }
static int64_t n_imin(int64_t a, int64_t b) { return a < b ? a : b; }
static int64_t n_imax(int64_t a, int64_t b) { return a > b ? a : b; }

/* ---- file system, environment, time, random ---- */
static NStr *n_fs_read(NStr *path) {
  FILE *f = fopen(path->data, "rb");
  if (!f) { fprintf(stderr, "noctis: cannot open file for reading: %s\n", path->data); exit(1); }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  NStr *s = (NStr *)n_gc_alloc(sizeof(NStr) + (size_t)n + 1);
  s->len = (int64_t)n;
  if (n > 0 && fread(s->data, 1, (size_t)n, f) != (size_t)n) { fclose(f); n_fail("failed to read file"); }
  fclose(f);
  s->data[n] = 0;
  return s;
}
static bool n_fs_write(NStr *path, NStr *text) {
  FILE *f = fopen(path->data, "wb");
  if (!f) return false;
  bool ok = fwrite(text->data, 1, (size_t)text->len, f) == (size_t)text->len;
  fclose(f);
  return ok;
}
static bool n_fs_exists(NStr *path) {
  struct stat st;
  return stat(path->data, &st) == 0;
}
static int n_argc = 0;
static char **n_argv = NULL;
static NList *n_args(void) {
  NList *l = n_list_new(N_LIST_STR);
  for (int i = 1; i < n_argc; i++) n_list_push_p(l, n_str_from_cstr(n_argv[i]));
  return l;
}
static NStr *n_env_get(NStr *name) {
  const char *v = getenv(name->data);
  return v ? n_str_from_cstr(v) : n_str_lit("");
}
static int64_t n_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
static void n_sleep_ms(int64_t ms) {
  struct timespec ts;
  if (ms < 0) ms = 0;
  ts.tv_sec = ms / 1000;
  ts.tv_nsec = (ms % 1000) * 1000000L;
  nanosleep(&ts, NULL);
}
static uint64_t n_rng_state = 0x9E3779B97F4A7C15ULL;
static int64_t n_random_next(void) {
  uint64_t x = n_rng_state;
  x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
  n_rng_state = x;
  return (int64_t)((x * 2685821657736338717ULL) >> 1);
}
static NStr *n_read_line(void) {
  size_t cap = 128, len = 0;
  char *buf = (char *)malloc(cap);
  if (!buf) n_fail("out of memory");
  int ch;
  while ((ch = getchar()) != EOF && ch != '\n') {
    if (len + 1 >= cap) { cap *= 2; buf = (char *)realloc(buf, cap); if (!buf) n_fail("out of memory"); }
    buf[len++] = (char)ch;
  }
  NStr *s = n_str_new(buf, (int64_t)len);
  free(buf);
  return s;
}
static void n_gc_report(void) {
  size_t live = 0, bytes = 0;
  for (NObj *o = n_objs; o; o = o->next) { live++; bytes += o->size + sizeof(NObj); }
  fprintf(stderr, "[noctis gc] allocations=%zu collections=%zu live_objects=%zu live_bytes=%zu arena_allocations=%zu\n", n_allocs, n_gcs, live, bytes, n_arena_allocs);
}
static void n_init(int argc, char **argv) {
  n_argc = argc; n_argv = argv;
  if (getenv("NOCTIS_GC_STRESS")) n_gc_stress = 1;
  if (getenv("NOCTIS_GC_STATS")) n_gc_stats = 1;
  n_time_report = getenv("NOCTIS_TIME_REPORT") != NULL;
  clock_gettime(CLOCK_MONOTONIC, &n_bench_start);
}
static void n_shutdown(void) {
  if (n_gc_stats) n_gc_report();
  if (n_time_report) {
    struct timespec end;
    clock_gettime(CLOCK_MONOTONIC, &end);
    long long ns = (long long)(end.tv_sec - n_bench_start.tv_sec) * 1000000000LL + (long long)(end.tv_nsec - n_bench_start.tv_nsec);
    fprintf(stderr, "[noctis time] %lld\n", ns);
  }
}

/* ---- JSON (small, exact reader and writer) ---- */
typedef struct { char *data; size_t len, cap; } NStrBuf;
static void n_sb_init(NStrBuf *b) { b->cap = 64; b->len = 0; b->data = (char *)malloc(b->cap); if (!b->data) { fputs("noctis: out of memory\n", stderr); exit(1); } b->data[0] = 0; }
static void n_sb_putn(NStrBuf *b, const char *s, size_t n) {
  if (b->len + n + 1 > b->cap) { while (b->len + n + 1 > b->cap) b->cap *= 2; char *nd = (char *)realloc(b->data, b->cap); if (!nd) { fputs("noctis: out of memory\n", stderr); exit(1); } b->data = nd; }
  memcpy(b->data + b->len, s, n); b->len += n; b->data[b->len] = 0;
}
static void n_sb_puts(NStrBuf *b, const char *s) { n_sb_putn(b, s, strlen(s)); }
static void n_sb_putc(NStrBuf *b, char c) { n_sb_putn(b, &c, 1); }
static NStr *n_sb_finish(NStrBuf *b) { NStr *r = n_str_new(b->data, (int64_t)b->len); free(b->data); return r; }

/* ---- dates (UTC) ---- */
extern time_t timegm(struct tm *tm);
static int64_t n_date_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
static NStr *n_date_format(int64_t ms, NStr *fmt) {
  const char *f = n_cstr(fmt);
  NStrBuf fbuf; n_sb_init(&fbuf);
  for (const char *p = f; *p; ) {
    if (strncmp(p, "YYYY", 4) == 0) { n_sb_puts(&fbuf, "%Y"); p += 4; }
    else if (strncmp(p, "MM", 2) == 0) { n_sb_puts(&fbuf, "%m"); p += 2; }
    else if (strncmp(p, "DD", 2) == 0) { n_sb_puts(&fbuf, "%d"); p += 2; }
    else if (strncmp(p, "HH", 2) == 0) { n_sb_puts(&fbuf, "%H"); p += 2; }
    else if (strncmp(p, "mm", 2) == 0) { n_sb_puts(&fbuf, "%M"); p += 2; }
    else if (strncmp(p, "SS", 2) == 0) { n_sb_puts(&fbuf, "%S"); p += 2; }
    else { n_sb_putc(&fbuf, *p); p++; }
  }
  NStr *nf = n_sb_finish(&fbuf);
  time_t secs = (time_t)(ms / 1000);
  struct tm tmv;
  gmtime_r(&secs, &tmv);
  char buf[512];
  size_t n = strftime(buf, sizeof(buf), n_cstr(nf), &tmv);
  return n_str_new(buf, (int64_t)n);
}
static int64_t n_date_parse(NStr *text) {
  int y = 0, mo = 0, d = 0, h = 0, mi = 0, se = 0;
  int got = sscanf(n_cstr(text), "%d-%d-%d %d:%d:%d", &y, &mo, &d, &h, &mi, &se);
  if (got < 3) return 0;
  struct tm tmv;
  memset(&tmv, 0, sizeof tmv);
  tmv.tm_year = y - 1900; tmv.tm_mon = mo - 1; tmv.tm_mday = d;
  tmv.tm_hour = h; tmv.tm_min = mi; tmv.tm_sec = se;
  return (int64_t)timegm(&tmv) * 1000;
}

/* ---- paths ---- */
static NStr *n_path_join(NStr *a, NStr *b) {
  const char *x = n_cstr(a), *y = n_cstr(b);
  size_t xl = a ? (size_t)a->len : 0, yl = b ? (size_t)b->len : 0;
  if (xl == 0) return n_str_new(y, (int64_t)yl);
  if (yl == 0) return n_str_new(x, (int64_t)xl);
  if (y[0] == '/') return n_str_new(y, (int64_t)yl);
  while (xl > 1 && x[xl - 1] == '/') xl--;
  NStrBuf out; n_sb_init(&out);
  n_sb_putn(&out, x, xl);
  if (x[xl - 1] != '/') n_sb_putc(&out, '/');
  n_sb_putn(&out, y, yl);
  return n_sb_finish(&out);
}
static NStr *n_path_dirname(NStr *p) {
  const char *s = n_cstr(p);
  size_t n = p ? (size_t)p->len : 0;
  while (n > 1 && s[n - 1] == '/') n--;
  size_t i = n;
  while (i > 0 && s[i - 1] != '/') i--;
  if (i == 0) return n_str_from_cstr(".");
  while (i > 1 && s[i - 1] == '/') i--;
  return n_str_new(s, (int64_t)i);
}
static NStr *n_path_basename(NStr *p) {
  const char *s = n_cstr(p);
  size_t n = p ? (size_t)p->len : 0;
  while (n > 1 && s[n - 1] == '/') n--;
  size_t i = n;
  while (i > 0 && s[i - 1] != '/') i--;
  return n_str_new(s + i, (int64_t)(n - i));
}
static NStr *n_path_ext(NStr *p) {
  const char *s = n_cstr(p);
  size_t n = p ? (size_t)p->len : 0;
  size_t start = 0;
  for (size_t k = 0; k < n; k++) if (s[k] == '/') start = k + 1;
  size_t dot = n;
  for (size_t k = n; k > start; k--) if (s[k - 1] == '.') { dot = k - 1; break; }
  if (dot == n || dot == start) return n_str_from_cstr("");
  return n_str_new(s + dot, (int64_t)(n - dot));
}

/* ---- text helpers ---- */
static NList *n_str_split(NStr *text, NStr *sep) {
  NList *out = n_list_new(N_LIST_STR);
  const char *s = n_cstr(text);
  size_t n = text ? (size_t)text->len : 0;
  const char *d = n_cstr(sep);
  size_t dl = sep ? (size_t)sep->len : 0;
  if (dl == 0) { n_list_push_p(out, (void *)n_str_new(s, (int64_t)n)); return out; }
  size_t start = 0;
  while (start <= n) {
    const char *hit = strstr(s + start, d);
    if (!hit) break;
    size_t at = (size_t)(hit - s);
    n_list_push_p(out, (void *)n_str_new(s + start, (int64_t)(at - start)));
    start = at + dl;
  }
  n_list_push_p(out, (void *)n_str_new(s + start, (int64_t)(n - start)));
  return out;
}
static NStr *n_str_trim(NStr *text) {
  const char *s = n_cstr(text);
  size_t a = 0, b = text ? (size_t)text->len : 0;
  while (a < b && (s[a] == ' ' || s[a] == '\t' || s[a] == '\n' || s[a] == '\r')) a++;
  while (b > a && (s[b - 1] == ' ' || s[b - 1] == '\t' || s[b - 1] == '\n' || s[b - 1] == '\r')) b--;
  return n_str_new(s + a, (int64_t)(b - a));
}
static NStr *n_str_case(NStr *text, bool up) {
  size_t n = text ? (size_t)text->len : 0;
  NStrBuf out; n_sb_init(&out);
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)n_cstr(text)[i];
    n_sb_putc(&out, (char)(up ? toupper(c) : tolower(c)));
  }
  return n_sb_finish(&out);
}
static NStr *n_str_upper(NStr *text) { return n_str_case(text, true); }
static NStr *n_str_lower(NStr *text) { return n_str_case(text, false); }
static bool n_str_contains(NStr *text, NStr *sub) {
  return strstr(n_cstr(text), n_cstr(sub)) != NULL;
}
static bool n_str_starts_with(NStr *text, NStr *pre) {
  size_t n = text ? (size_t)text->len : 0, k = pre ? (size_t)pre->len : 0;
  return n >= k && memcmp(n_cstr(text), n_cstr(pre), k) == 0;
}
static bool n_str_ends_with(NStr *text, NStr *suf) {
  size_t n = text ? (size_t)text->len : 0, k = suf ? (size_t)suf->len : 0;
  return n >= k && memcmp(n_cstr(text) + (n - k), n_cstr(suf), k) == 0;
}
static NStr *n_str_replace(NStr *text, NStr *from, NStr *to) {
  const char *s = n_cstr(text);
  size_t n = text ? (size_t)text->len : 0;
  const char *f = n_cstr(from);
  size_t fl = from ? (size_t)from->len : 0;
  const char *t = n_cstr(to);
  size_t tl = to ? (size_t)to->len : 0;
  NStrBuf out; n_sb_init(&out);
  if (fl == 0) { n_sb_putn(&out, s, n); return n_sb_finish(&out); }
  size_t pos = 0;
  while (pos < n) {
    const char *hit = strstr(s + pos, f);
    if (!hit) break;
    size_t at = (size_t)(hit - s);
    n_sb_putn(&out, s + pos, at - pos);
    n_sb_putn(&out, t, tl);
    pos = at + fl;
  }
  n_sb_putn(&out, s + pos, n - pos);
  return n_sb_finish(&out);
}

/* ---- logging (stderr) ---- */
static void n_log_line(const char *level, NStr *msg) {
  time_t secs = time(NULL);
  struct tm tmv;
  gmtime_r(&secs, &tmv);
  char stamp[32];
  strftime(stamp, sizeof(stamp), "%Y-%m-%d %H:%M:%S", &tmv);
  fprintf(stderr, "%s [%s] %s\n", stamp, level, n_cstr(msg));
}
static void n_log_info(NStr *msg) { n_log_line("INFO", msg); }
static void n_log_warn(NStr *msg) { n_log_line("WARN", msg); }
static void n_log_error(NStr *msg) { n_log_line("ERROR", msg); }

static void n_sb_escape(NStrBuf *b, NStr *s) {
  n_sb_putc(b, '"');
  const unsigned char *p = (const unsigned char *)(s ? s->data : "");
  int64_t n = s ? s->len : 0;
  for (int64_t i = 0; i < n; i++) {
    unsigned char c = p[i];
    if (c == '"') n_sb_puts(b, "\\\"");
    else if (c == '\\') n_sb_puts(b, "\\\\");
    else if (c == '\n') n_sb_puts(b, "\\n");
    else if (c == '\r') n_sb_puts(b, "\\r");
    else if (c == '\t') n_sb_puts(b, "\\t");
    else if (c < 0x20) { char tmp[8]; snprintf(tmp, sizeof(tmp), "\\u%04x", (unsigned)c); n_sb_puts(b, tmp); }
    else n_sb_putc(b, (char)c);
  }
  n_sb_putc(b, '"');
}
static NStr *n_json_encode_str(NStr *s) { NStrBuf b; n_sb_init(&b); n_sb_escape(&b, s); return n_sb_finish(&b); }
static NStr *n_json_encode_i64(int64_t v) { char tmp[64]; snprintf(tmp, sizeof(tmp), "%lld", (long long)v); return n_str_from_cstr(tmp); }
static NStr *n_json_encode_f64(double v) { char tmp[64]; if (isnan(v) || isinf(v)) return n_str_from_cstr("null"); snprintf(tmp, sizeof(tmp), "%.15g", v); return n_str_from_cstr(tmp); }
static NStr *n_json_encode_bool(bool v) { return n_str_from_cstr(v ? "true" : "false"); }
static NStr *n_json_object(NList *keys, NList *vals) {
  NStrBuf b; n_sb_init(&b); n_sb_putc(&b, '{');
  int64_t n = keys ? keys->len : 0;
  for (int64_t i = 0; i < n; i++) {
    if (i) n_sb_putc(&b, ',');
    NStr *k = (NStr *)(intptr_t)((int64_t *)keys->data)[i];
    NStr *v = (vals && i < vals->len) ? (NStr *)(intptr_t)((int64_t *)vals->data)[i] : NULL;
    n_sb_escape(&b, k); n_sb_putc(&b, ':');
    if (v) n_sb_putn(&b, v->data, (size_t)v->len); else n_sb_puts(&b, "null");
  }
  n_sb_putc(&b, '}');
  return n_sb_finish(&b);
}
static NStr *n_json_array(NList *items) {
  NStrBuf b; n_sb_init(&b); n_sb_putc(&b, '[');
  int64_t n = items ? items->len : 0;
  for (int64_t i = 0; i < n; i++) {
    if (i) n_sb_putc(&b, ',');
    NStr *v = (NStr *)(intptr_t)((int64_t *)items->data)[i];
    if (v) n_sb_putn(&b, v->data, (size_t)v->len); else n_sb_puts(&b, "null");
  }
  n_sb_putc(&b, ']');
  return n_sb_finish(&b);
}
static const char *n_json_ws(const char *p) { while (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t') p++; return p; }
static const char *n_json_skip_value(const char *p) {
  p = n_json_ws(p);
  if (*p == '"') {
    p++;
    while (*p) { if (*p == '\\' && p[1]) { p += 2; continue; } if (*p == '"') return p + 1; p++; }
    return p;
  }
  if (*p == '{' || *p == '[') {
    char open = *p, close = open == '{' ? '}' : ']';
    p = n_json_ws(p + 1);
    if (*p == close) return p + 1;
    for (;;) {
      if (open == '{') {
        p = n_json_ws(p);
        if (*p != '"') return p;
        p = n_json_skip_value(p);
        p = n_json_ws(p);
        if (*p != ':') return p;
        p++;
      }
      p = n_json_skip_value(p);
      p = n_json_ws(p);
      if (*p == ',') { p++; continue; }
      if (*p == close) return p + 1;
      return p;
    }
  }
  while (*p && *p != ',' && *p != '}' && *p != ']' && *p != ' ' && *p != '\n' && *p != '\r' && *p != '\t') p++;
  return p;
}
static void n_json_utf8(NStrBuf *b, unsigned cp) {
  if (cp < 0x80) n_sb_putc(b, (char)cp);
  else if (cp < 0x800) { n_sb_putc(b, (char)(0xC0 | (cp >> 6))); n_sb_putc(b, (char)(0x80 | (cp & 0x3F))); }
  else { n_sb_putc(b, (char)(0xE0 | (cp >> 12))); n_sb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F))); n_sb_putc(b, (char)(0x80 | (cp & 0x3F))); }
}
static NStr *n_json_decode_string(const char *p, const char *end) {
  NStrBuf b; n_sb_init(&b);
  if (p < end && *p == '"') p++;
  while (p < end && *p != '"') {
    if (*p == '\\' && p + 1 < end) {
      p++;
      char e = *p++;
      if (e == 'n') n_sb_putc(&b, '\n');
      else if (e == 'r') n_sb_putc(&b, '\r');
      else if (e == 't') n_sb_putc(&b, '\t');
      else if (e == 'b') n_sb_putc(&b, '\b');
      else if (e == 'f') n_sb_putc(&b, '\f');
      else if (e == 'u' && p + 4 <= end) {
        unsigned cp = 0;
        for (int i = 0; i < 4; i++) { char h = *p++; cp <<= 4; if (h >= '0' && h <= '9') cp |= (unsigned)(h - '0'); else if (h >= 'a' && h <= 'f') cp |= (unsigned)(h - 'a' + 10); else if (h >= 'A' && h <= 'F') cp |= (unsigned)(h - 'A' + 10); }
        n_json_utf8(&b, cp);
      } else n_sb_putc(&b, e);
    } else n_sb_putc(&b, *p++);
  }
  return n_sb_finish(&b);
}
/* One-pass cache of the top-level object: key and value slices, plus a hash index.
   The text string stays rooted while it is cached, so the slices never dangle. */
typedef struct { const char *ks, *ke; const char *vs, *ve; } NJsonMem;
static NJsonMem *n_jmem = NULL;
static int n_jmem_n = 0, n_jmem_cap = 0;
static int *n_jslots = NULL;
static int n_jslot_cap = 0;
static NStr *n_jtext = NULL;
static NRoot n_jroot;
static bool n_jrooted = false;

static uint64_t n_jhash(const char *p, size_t n) {
  uint64_t h = 1469598103934665603ULL;
  for (size_t i = 0; i < n; i++) { h ^= (unsigned char)p[i]; h *= 1099511628211ULL; }
  return h;
}
static bool n_jmem_eq(const NJsonMem *m, NStr *key) {
  const char *k = key ? key->data : "";
  size_t kl = key ? (size_t)key->len : 0;
  size_t rl = (size_t)(m->ke - m->ks);
  if (rl == kl + 2 && (kl == 0 || memcmp(m->ks + 1, k, kl) == 0)) {
    bool esc = false;
    for (const char *q = m->ks + 1; q < m->ke - 1; q++) if (*q == '\\') { esc = true; break; }
    if (!esc) return true;
  }
  NStr *dec = n_json_decode_string(m->ks, m->ke);
  bool eq = dec->len == (int64_t)kl && (kl == 0 || memcmp(dec->data, k, kl) == 0);
  n_gc_free(dec);
  return eq;
}
static void n_json_cache_build(NStr *text) {
  const char *base = text ? text->data : "";
  int64_t len = text ? text->len : 0;
  if (!n_jrooted) {
    n_jroot.prev = n_roots;
    n_jroot.slot = (void **)&n_jtext;
    n_roots = &n_jroot;
    n_jrooted = true;
  }
  n_jtext = text;
  n_jmem_n = 0;
  const char *p = n_json_ws(base);
  const char *end = base + len;
  if (*p != '{') { if (n_jslot_cap > 0) memset(n_jslots, 0, (size_t)n_jslot_cap * sizeof(int)); return; }
  p = n_json_ws(p + 1);
  if (*p == '}') { if (n_jslot_cap > 0) memset(n_jslots, 0, (size_t)n_jslot_cap * sizeof(int)); return; }
  while (p < end) {
    p = n_json_ws(p);
    if (*p != '"') break;
    const char *ks = p, *ke = n_json_skip_value(p);
    p = n_json_ws(ke);
    if (*p != ':') break;
    p = n_json_ws(p + 1);
    const char *vs = p, *ve = n_json_skip_value(p);
    if (n_jmem_n == n_jmem_cap) {
      int nc = n_jmem_cap ? n_jmem_cap * 2 : 16;
      n_jmem = (NJsonMem *)realloc(n_jmem, (size_t)nc * sizeof(NJsonMem));
      if (!n_jmem) n_fail("out of memory");
      n_jmem_cap = nc;
    }
    n_jmem[n_jmem_n].ks = ks; n_jmem[n_jmem_n].ke = ke;
    n_jmem[n_jmem_n].vs = vs; n_jmem[n_jmem_n].ve = ve;
    n_jmem_n++;
    p = n_json_ws(ve);
    if (*p == ',') { p++; continue; }
    break;
  }
  int cap = 16;
  while (cap < n_jmem_n * 2) cap <<= 1;
  if (cap > n_jslot_cap) {
    free(n_jslots);
    n_jslots = (int *)malloc((size_t)cap * sizeof(int));
    if (!n_jslots) n_fail("out of memory");
    n_jslot_cap = cap;
  }
  memset(n_jslots, 0, (size_t)n_jslot_cap * sizeof(int));
  unsigned mask = (unsigned)n_jslot_cap - 1;
  for (int i = 0; i < n_jmem_n; i++) {
    uint64_t h = n_jhash(n_jmem[i].ks + 1, (size_t)(n_jmem[i].ke - n_jmem[i].ks - 2));
    unsigned s = (unsigned)h & mask;
    while (n_jslots[s]) s = (s + 1) & mask;
    n_jslots[s] = i + 1;
  }
}
static const char *n_json_member(NStr *text, NStr *key, const char **endOut) {
  if (n_jtext != text) n_json_cache_build(text);
  if (n_jmem_n == 0) return NULL;
  const char *k = key ? key->data : "";
  size_t kl = key ? (size_t)key->len : 0;
  unsigned mask = (unsigned)n_jslot_cap - 1;
  unsigned s = (unsigned)n_jhash(k, kl) & mask;
  for (;;) {
    int idx = n_jslots[s];
    if (!idx) return NULL;
    const NJsonMem *m = &n_jmem[idx - 1];
    if (n_jmem_eq(m, key)) { if (endOut) *endOut = m->ve; return m->vs; }
    s = (s + 1) & mask;
  }
}
static bool n_json_has(NStr *text, NStr *key) { return n_json_member(text, key, NULL) != NULL; }
static NStr *n_json_get_str(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v || *v != '"') return n_str_from_cstr("");
  return n_json_decode_string(v, end);
}
static NStr *n_json_get_raw(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v) return n_str_from_cstr("");
  return n_str_new(v, (int64_t)(end - v));
}
static int64_t n_json_get_i64(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v) return 0;
  char tmp[64]; size_t n = (size_t)(end - v); if (n >= sizeof(tmp)) n = sizeof(tmp) - 1;
  memcpy(tmp, v, n); tmp[n] = 0;
  return (int64_t)strtoll(tmp, NULL, 10);
}
static double n_json_get_f64(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v) return 0.0;
  return n_f64_slice(v, end);
}
static bool n_json_get_bool(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  return v && strncmp(v, "true", 4) == 0;
}
static NList *n_json_keys(NStr *text) {
  NList *out = n_list_new(N_LIST_STR);
  if (n_jtext != text) n_json_cache_build(text);
  for (int i = 0; i < n_jmem_n; i++) {
    NStr *k = n_json_decode_string(n_jmem[i].ks, n_jmem[i].ke);
    n_list_push_p(out, (void *)k);
  }
  return out;
}

/* ---- regex (POSIX extended regular expressions, compiled patterns cached) ---- */
#define N_REGEX_CACHE 16
static struct { char *pat; regex_t re; } n_regex_cache[N_REGEX_CACHE];
static int n_regex_n = 0, n_regex_next = 0;
static regex_t *n_regex_get(NStr *pat) {
  const char *p = n_cstr(pat);
  for (int i = 0; i < n_regex_n; i++) {
    if (strcmp(n_regex_cache[i].pat, p) == 0) return &n_regex_cache[i].re;
  }
  size_t n = strlen(p);
  char *copy = (char *)malloc(n + 1);
  if (!copy) n_fail("out of memory");
  memcpy(copy, p, n + 1);
  regex_t tmp;
  if (regcomp(&tmp, copy, REG_EXTENDED) != 0) { free(copy); n_fail("invalid regular expression"); }
  int slot;
  if (n_regex_n < N_REGEX_CACHE) slot = n_regex_n++;
  else {
    slot = n_regex_next; n_regex_next = (n_regex_next + 1) % N_REGEX_CACHE;
    regfree(&n_regex_cache[slot].re);
    free(n_regex_cache[slot].pat);
  }
  n_regex_cache[slot].pat = copy;
  n_regex_cache[slot].re = tmp;
  return &n_regex_cache[slot].re;
}
static bool n_regex_literal(const char *p) {
  for (; *p; p++) {
    char c = *p;
    if (c == '\\' || c == '.' || c == '^' || c == '$' || c == '*' || c == '+' || c == '?' || c == '[' || c == ']' || c == '(' || c == ')' || c == '|' || c == '{' || c == '}') return false;
  }
  return true;
}
static bool n_regex_is_match(NStr *pat, NStr *text) {
  const char *p = n_cstr(pat);
  if (n_regex_literal(p)) return strstr(n_cstr(text), p) != NULL;
  regex_t *re = n_regex_get(pat);
  return regexec(re, n_cstr(text), 0, NULL, 0) == 0;
}
static NStr *n_regex_find(NStr *pat, NStr *text) {
  regex_t *re = n_regex_get(pat);
  regmatch_t m;
  const char *s = n_cstr(text);
  if (regexec(re, s, 1, &m, 0) != 0 || m.rm_so < 0) return n_str_from_cstr("");
  return n_str_new(s + m.rm_so, (int64_t)(m.rm_eo - m.rm_so));
}
static NStr *n_regex_replace(NStr *pat, NStr *text, NStr *rep) {
  regex_t *re = n_regex_get(pat);
  const char *s = n_cstr(text);
  const char *p = s;
  NStrBuf b; n_sb_init(&b);
  for (;;) {
    regmatch_t m;
    if (regexec(re, p, 1, &m, 0) != 0 || m.rm_so < 0) break;
    n_sb_putn(&b, p, (size_t)m.rm_so);
    n_sb_putn(&b, n_cstr(rep), (size_t)(rep ? rep->len : 0));
    if (m.rm_eo == m.rm_so) {
      if (!*p) break;
      n_sb_putc(&b, *p);
      p++;
    } else p += m.rm_eo;
  }
  n_sb_puts(&b, p);
  return n_sb_finish(&b);
}

/* ---- HTTP client (http:// only; one request per call) ---- */
static bool n_http_ci_has(const char *hay, size_t n, const char *needle) {
  size_t nl = strlen(needle);
  if (nl == 0 || n < nl) return false;
  for (size_t i = 0; i + nl <= n; i++) {
    size_t j = 0;
    while (j < nl && tolower((unsigned char)hay[i + j]) == tolower((unsigned char)needle[j])) j++;
    if (j == nl) return true;
  }
  return false;
}
static NStr *n_http_request(const char *method, NStr *url, NStr *body) {
  const char *u = n_cstr(url);
  if (strncmp(u, "https://", 8) == 0) n_fail("https is not supported by the 0.1 HTTP client; use http://");
  if (strncmp(u, "http://", 7) != 0) n_fail("HTTP URL must start with http://");
  const char *p = u + 7;
  const char *slash = strchr(p, '/');
  const char *hostEnd = slash ? slash : p + strlen(p);
  char host[256];
  size_t hl = (size_t)(hostEnd - p);
  if (hl >= sizeof(host)) hl = sizeof(host) - 1;
  memcpy(host, p, hl); host[hl] = 0;
  char port[16] = "80";
  char *colon = strchr(host, ':');
  if (colon) { strncpy(port, colon + 1, sizeof(port) - 1); port[sizeof(port) - 1] = 0; *colon = 0; }
  const char *path = slash ? slash : "/";
  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo(host, port, &hints, &res) != 0 || !res) n_fail("HTTP host lookup failed");
  int fd = -1;
  for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
    fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
    if (fd < 0) continue;
    if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) break;
    close(fd); fd = -1;
  }
  freeaddrinfo(res);
  if (fd < 0) n_fail("HTTP connect failed");
  size_t blen = body ? (size_t)body->len : 0;
  size_t cap = strlen(method) + strlen(path) + strlen(host) + 512 + blen + 32;
  char *req = (char *)malloc(cap);
  if (!req) { close(fd); n_fail("out of memory"); }
  int rl;
  if (body) rl = snprintf(req, cap, "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\nContent-Length: %zu\r\nContent-Type: text/plain\r\n\r\n", method, path, host, blen);
  else rl = snprintf(req, cap, "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", method, path, host);
  if (body && blen) memcpy(req + rl, body->data, blen);
  size_t sent = 0, total = (size_t)rl + blen;
  while (sent < total) {
    ssize_t w = send(fd, req + sent, total - sent, 0);
    if (w <= 0) { free(req); close(fd); n_fail("HTTP send failed"); }
    sent += (size_t)w;
  }
  free(req);
  size_t rcap = 4096, rlen = 0;
  char *rbuf = (char *)malloc(rcap);
  if (!rbuf) { close(fd); n_fail("out of memory"); }
  for (;;) {
    if (rlen + 1 >= rcap) {
      rcap *= 2;
      char *nb = (char *)realloc(rbuf, rcap);
      if (!nb) { free(rbuf); close(fd); n_fail("out of memory"); }
      rbuf = nb;
    }
    ssize_t n = recv(fd, rbuf + rlen, rcap - rlen - 1, 0);
    if (n < 0) { free(rbuf); close(fd); n_fail("HTTP receive failed"); }
    if (n == 0) break;
    rlen += (size_t)n;
  }
  close(fd);
  rbuf[rlen] = 0;
  char *sep = strstr(rbuf, "\r\n\r\n");
  char *bstart = sep ? sep + 4 : rbuf;
  size_t bodylen = (size_t)(rbuf + rlen - bstart);
  NStr *out;
  if (sep && n_http_ci_has(rbuf, (size_t)(sep - rbuf), "Transfer-Encoding: chunked")) {
    NStrBuf b; n_sb_init(&b);
    char *q = bstart, *lim = rbuf + rlen;
    while (q < lim) {
      char *lineEnd = strstr(q, "\r\n");
      if (!lineEnd) break;
      long sz = strtol(q, NULL, 16);
      q = lineEnd + 2;
      if (sz <= 0) break;
      if (q + sz > lim) sz = (long)(lim - q);
      n_sb_putn(&b, q, (size_t)sz);
      q += sz;
      if (q + 2 <= lim && q[0] == '\r' && q[1] == '\n') q += 2;
    }
    out = n_sb_finish(&b);
  } else {
    out = n_str_new(bstart, (int64_t)bodylen);
  }
  free(rbuf);
  return out;
}
static NStr *n_http_get(NStr *url) { return n_http_request("GET", url, NULL); }
static NStr *n_http_post(NStr *url, NStr *body) { return n_http_request("POST", url, body); }


static int64_t n_mem_live_bytes(void) { return (int64_t)n_heap_bytes; }
static int64_t n_mem_live_objects(void) {
  int64_t n = 0;
  for (NObj *o = n_objs; o; o = o->next) n++;
  return n;
}

`;

// compiler/src/codegen_c.ts
function cIdent(name) {
  return name.replace(/[^A-Za-z0-9_]/g, "_");
}
var BINARY_OPS2 = ["+", "-", "*", "/", "%", "==", "!=", "<", "<=", ">", ">="];
function cStr(s) {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "	") out += "\\t";
    else if (ch === "\r") out += "\\r";
    else if (c < 32 || c === 127) out += "\\" + c.toString(8).padStart(3, "0");
    else out += ch;
  }
  return out + '"';
}
function cTy(t) {
  switch (t) {
    case "i64":
      return "int64_t";
    case "f64":
      return "double";
    case "bool":
      return "bool";
    case "str":
      return "NStr*";
    case "cstr":
      return "const char*";
    case "raw":
      return "NRaw*";
    case "void":
      return "void";
    case UNKNOWN:
      return "int64_t";
  }
  if (tyIsList(t)) return "NList*";
  if (t.startsWith("NC_") || t.startsWith("NS_")) return t;
  return t;
}
function listKind(elem, sema) {
  if (elem === "i64" || sema.enums.has(elem)) return 0;
  if (elem === "f64") return 1;
  if (elem === "bool") return 2;
  if (elem === "str") return 3;
  return 4;
}
var CGen = class {
  constructor(program, sema, opts = {}) {
    this.program = program;
    this.sema = sema;
    this.opts = opts;
    this.computeAllocFuncs();
  }
  lines = [];
  ind = 0;
  tmp = 0;
  diags = [];
  scopes = [];
  used = /* @__PURE__ */ new Set();
  blockEligible = /* @__PURE__ */ new Map();
  arrayArena = null;
  cur = null;
  allocFuncs = /* @__PURE__ */ new Set();
  curAlloc = true;
  inUnchecked = false;
  // A statement only needs a GC safe point when it can allocate or call code that might allocate.
  // Safe points stay at statement starts, so expression temporaries never need rooting.
  pureCallName(name) {
    return ["abs", "min", "max", "sqrt", "floor", "ceil", "round", "pow", "sin", "cos", "tan", "log", "log2", "log10", "exp", "now_ms", "alloc", "free", "raw_alloc", "raw_free"].includes(name);
  }
  pureMemberName(name) {
    return ["len", "pop", "now_ms"].includes(name) || this.pureCallName(name);
  }
  scanFnAlloc(block, info) {
    const scanExpr = (e) => {
      switch (e.kind) {
        case "str":
        case "array":
          info.direct = true;
          return;
        case "binary":
          if (e.op === "+" && this.exprTy(e) === "str") info.direct = true;
          scanExpr(e.left);
          scanExpr(e.right);
          return;
        case "unary":
          scanExpr(e.expr);
          return;
        case "structInit":
          for (const f of e.fields) scanExpr(f.value);
          return;
        case "index":
          scanExpr(e.object);
          scanExpr(e.index);
          return;
        case "member":
          scanExpr(e.object);
          return;
        case "call": {
          for (const a of e.args) scanExpr(a);
          if (e.callee.kind === "ident") {
            const name = e.callee.name;
            if (this.sema.funcs.has(name)) info.calls.add(name);
            else if (this.sema.classes.has(name)) info.direct = true;
            else if (name === "print" || this.pureCallName(name)) {
            } else info.direct = true;
          } else if (e.callee.kind === "member") {
            scanExpr(e.callee.object);
            if (!this.pureMemberName(e.callee.name)) info.direct = true;
          } else {
            scanExpr(e.callee);
            info.direct = true;
          }
          return;
        }
        default:
          return;
      }
    };
    const scanStmt = (st) => {
      switch (st.kind) {
        case "let":
          if (st.value) scanExpr(st.value);
          else {
            const ty = st.ty;
            if (ty && (ty === "str" || tyIsList(ty))) info.direct = true;
          }
          return;
        case "assign":
          if (st.op === "+=" && this.exprTy(st.target) === "str") info.direct = true;
          scanExpr(st.target);
          scanExpr(st.value);
          return;
        case "expr":
          scanExpr(st.expr);
          return;
        case "return":
          if (st.value) scanExpr(st.value);
          return;
        case "fail":
          if (st.value) scanExpr(st.value);
          return;
        case "if":
          scanExpr(st.cond);
          scanBlock(st.then);
          if (st.else) {
            if (st.else.kind === "block") scanBlock(st.else);
            else scanStmt(st.else);
          }
          return;
        case "while":
          scanExpr(st.cond);
          scanBlock(st.body);
          return;
        case "forRange":
          scanExpr(st.start);
          scanExpr(st.end);
          scanBlock(st.body);
          return;
        case "forEach":
          scanExpr(st.iterable);
          scanBlock(st.body);
          return;
        case "block":
          scanBlock(st.body);
          return;
        case "unchecked":
          scanBlock(st.body);
          return;
        case "arena":
          scanBlock(st.body);
          return;
        case "defer":
          return;
        default:
          return;
      }
    };
    const scanBlock = (b) => {
      for (const st of b.stmts) scanStmt(st);
    };
    scanBlock(block);
  }
  computeAllocFuncs() {
    const direct = /* @__PURE__ */ new Map();
    const calls = /* @__PURE__ */ new Map();
    for (const [name, fn] of this.sema.funcs) {
      if (fn.decl.isExtern) {
        direct.set(name, true);
        calls.set(name, /* @__PURE__ */ new Set());
        continue;
      }
      const info = { direct: false, calls: /* @__PURE__ */ new Set() };
      this.scanFnAlloc(fn.decl.body, info);
      direct.set(name, info.direct);
      calls.set(name, info.calls);
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const [name, set] of calls) {
        if (direct.get(name)) continue;
        for (const c of set) if (direct.get(c)) {
          direct.set(name, true);
          changed = true;
          break;
        }
      }
    }
    this.allocFuncs = new Set([...direct].filter(([, v]) => v).map(([k]) => k));
  }
  bodyHasAlloc(stmts) {
    const scanExpr = (e) => {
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
    const scanStmt = (st) => {
      switch (st.kind) {
        case "let":
          return !!st.value && scanExpr(st.value);
        case "assign":
          return scanExpr(st.target) || scanExpr(st.value);
        case "expr":
          return scanExpr(st.expr);
        case "return":
          return !!st.value && scanExpr(st.value);
        case "fail":
          return !!st.value && scanExpr(st.value);
        case "if":
          return scanExpr(st.cond) || st.then.stmts.some(scanStmt) || (st.else ? st.else.kind === "block" ? st.else.stmts.some(scanStmt) : scanStmt(st.else) : false);
        case "while":
          return scanExpr(st.cond) || st.body.stmts.some(scanStmt);
        case "forRange":
          return scanExpr(st.start) || scanExpr(st.end) || st.body.stmts.some(scanStmt);
        case "forEach":
          return scanExpr(st.iterable) || st.body.stmts.some(scanStmt);
        case "block":
        case "unchecked":
        case "arena":
          return st.body.stmts.some(scanStmt);
        default:
          return false;
      }
    };
    return stmts.some(scanStmt);
  }
  rawMode() {
    switch (this.sema.settings.allocator) {
      case "frame":
        return 1;
      case "pool":
        return 2;
      case "c":
        return 3;
      default:
        return 0;
    }
  }
  modeSetup() {
    return `n_set_raw_mode(${this.rawMode()}, ${this.sema.settings.frameLimit}LL);`;
  }
  exprMayAlloc(e) {
    if (!e) return false;
    switch (e.kind) {
      case "str":
      case "array":
        return true;
      case "binary":
        if (e.op === "+" && this.exprTy(e) === "str") return true;
        return this.exprMayAlloc(e.left) || this.exprMayAlloc(e.right);
      case "unary":
        return this.exprMayAlloc(e.expr);
      case "structInit":
        return e.fields.some((f) => this.exprMayAlloc(f.value));
      case "index":
        return this.exprMayAlloc(e.object) || this.exprMayAlloc(e.index);
      case "member":
        return this.exprMayAlloc(e.object);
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
      default:
        return false;
    }
  }
  stmtMayAlloc(s) {
    switch (s.kind) {
      case "let": {
        if (s.value) return this.exprMayAlloc(s.value);
        const ty = s.ty;
        return !!ty && (ty === "str" || tyIsList(ty));
      }
      case "assign":
        if (s.op === "+=" && this.exprTy(s.target) === "str") return true;
        return this.exprMayAlloc(s.target) || this.exprMayAlloc(s.value);
      case "expr":
        return this.exprMayAlloc(s.expr);
      case "return":
        return this.exprMayAlloc(s.value);
      case "fail":
        return this.exprMayAlloc(s.value);
      case "if":
        return this.exprMayAlloc(s.cond) || s.then.stmts.some((x) => this.stmtMayAlloc(x)) || (s.else ? s.else.kind === "block" ? s.else.stmts.some((x) => this.stmtMayAlloc(x)) : this.stmtMayAlloc(s.else) : false);
      case "while":
        return this.exprMayAlloc(s.cond) || s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "forRange":
        return this.exprMayAlloc(s.start) || this.exprMayAlloc(s.end) || s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "forEach":
        return this.exprMayAlloc(s.iterable) || s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "block":
        return s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "unchecked":
        return s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "arena":
        return s.body.stmts.some((x) => this.stmtMayAlloc(x));
      case "defer":
        return false;
      default:
        return false;
    }
  }
  emit(s) {
    this.lines.push("  ".repeat(this.ind) + s);
  }
  fresh(prefix) {
    return "_" + prefix + ++this.tmp;
  }
  unique(base) {
    let n = base;
    let k = 1;
    while (this.used.has(n)) n = `${base}_${++k}`;
    this.used.add(n);
    return n;
  }
  exprTy(e) {
    return this.sema.exprTy.get(e) ?? UNKNOWN;
  }
  structName(name) {
    return `NS_${name}`;
  }
  className(name) {
    return `NC_${name}`;
  }
  ownType(t) {
    if (t === UNKNOWN) return "int64_t";
    if (t === "raw") return "NRaw*";
    if (t === "Map") return "NMap*";
    if (tyIsList(t)) return "NList*";
    if (this.sema.structs.has(t)) return this.structName(t);
    if (this.sema.classes.has(t)) return this.className(t) + "*";
    if (this.sema.enums.has(t)) return "int64_t";
    return cTy(t);
  }
  classOrder() {
    const order = [];
    const seen = /* @__PURE__ */ new Set();
    const visit = (name) => {
      if (seen.has(name)) return;
      seen.add(name);
      const c = this.sema.classes.get(name);
      if (c?.parent) visit(c.parent);
      order.push(name);
    };
    for (const name of this.sema.classes.keys()) visit(name);
    return order;
  }
  structOrder() {
    const order = [];
    const state = /* @__PURE__ */ new Map();
    const visit = (name) => {
      const st = state.get(name) ?? 0;
      if (st === 2) return;
      if (st === 1) {
        const info2 = this.sema.structs.get(name);
        this.diags.push(diag("E031", `The struct \`${name}\` contains itself by value.`, info2.decl.loc, "Use a class, or store the value in a list.", "type"));
        return;
      }
      state.set(name, 1);
      const info = this.sema.structs.get(name);
      for (const f of info.fields) if (this.sema.structs.has(f.ty)) visit(f.ty);
      state.set(name, 2);
      order.push(name);
    };
    for (const name of this.sema.structs.keys()) visit(name);
    return order;
  }
  ownMethods() {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const [name, s] of this.sema.structs) {
      for (const m of s.methods.values()) {
        if (m.implOwner === name && !seen.has(m)) {
          seen.add(m);
          out.push({ kind: "struct", owner: name, m });
        }
      }
    }
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name);
      for (const m of c.methods.values()) {
        if (m.implOwner === name && !seen.has(m)) {
          seen.add(m);
          out.push({ kind: "class", owner: name, m });
        }
      }
      if (c.ctorOwn && !seen.has(c.ctorOwn)) {
        seen.add(c.ctorOwn);
        out.push({ kind: "class", owner: name, m: c.ctorOwn });
      }
    }
    return out;
  }
  methodCName(m) {
    return `nm_${m.implOwner}_${cIdent(m.name)}`;
  }
  methodParamsC(kind, owner, m) {
    const selfC = kind === "class" ? `${this.className(owner)}*` : `${this.structName(owner)}*`;
    const out = [`${selfC} self`];
    const hasSelf = m.decl.params.length > 0 && m.decl.params[0].name === "self";
    const declParams = hasSelf ? m.decl.params.slice(1) : m.decl.params;
    declParams.forEach((p, i) => {
      out.push(`${this.ownType(m.params[i] ?? "i64")} p_${p.name}`);
    });
    return out;
  }
  run() {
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
  emitTypedefs() {
    for (const name of this.structOrder()) this.emit(`typedef struct ${this.structName(name)} ${this.structName(name)};`);
    for (const name of this.classOrder()) this.emit(`typedef struct ${this.className(name)} ${this.className(name)};`);
    this.emit("");
  }
  emitVtableTypes() {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name);
      if (c.vtableOrder.length === 0) {
        this.emit(`typedef struct { int _unused; } NV_${name};`);
      } else {
        const slots = c.vtableOrder.map((m) => `void (*m_${cIdent(m)})(void);`);
        this.emit(`typedef struct { ${slots.join(" ")} } NV_${name};`);
      }
    }
    this.emit("");
  }
  emitStructDefs() {
    for (const name of this.structOrder()) {
      const info = this.sema.structs.get(name);
      if (info.fields.length === 0) {
        this.emit(`struct ${this.structName(name)} { int _empty; };`);
        continue;
      }
      this.emit(`struct ${this.structName(name)} {`);
      this.ind++;
      for (const f of info.fields) this.emit(`${this.ownType(f.ty)} ${f.name};`);
      this.ind--;
      this.emit("};");
    }
    this.emit("");
  }
  emitClassDefs() {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name);
      this.emit(`struct ${this.className(name)} {`);
      this.ind++;
      this.emit("void *vt;");
      for (const f of c.fields) this.emit(`${this.ownType(f.ty)} ${f.name};`);
      this.ind--;
      this.emit("};");
    }
    this.emit("");
  }
  fieldOffsetExprs(t, base) {
    if (this.isGcTy(t)) return [base];
    if (this.sema.structs.has(t)) {
      const info = this.sema.structs.get(t);
      const out = [];
      for (const f of info.fields) out.push(...this.fieldOffsetExprs(f.ty, `${base} + offsetof(${this.structName(t)}, ${f.name})`));
      return out;
    }
    return [];
  }
  classPointerOffsets(name) {
    const c = this.sema.classes.get(name);
    const out = [];
    for (const f of c.fields) out.push(...this.fieldOffsetExprs(f.ty, `offsetof(${this.className(name)}, ${f.name})`));
    return out;
  }
  emitClassDescs() {
    for (const name of this.classOrder()) {
      const offs = this.classPointerOffsets(name);
      if (offs.length > 0) this.emit(`static const uint32_t ndesc_${name}[] = { ${offs.join(", ")} };`);
    }
    this.emit("");
  }
  fnCName(d) {
    if (d.isExport || d.isExtern) return d.name;
    return `nf_${d.name}`;
  }
  emitPrototypes() {
    for (const fn of this.sema.funcs.values()) {
      const d = fn.decl;
      const ret = this.ownType(fn.returnType);
      const params = d.params.map((p, i) => `${this.ownType(fn.params[i] ?? "i64")} p_${p.name}`);
      const sig2 = `(${params.length ? params.join(", ") : "void"})`;
      if (d.isExtern) this.emit(`extern ${ret} ${this.fnCName(d)}${sig2};`);
      else if (d.isExport) this.emit(`${ret} ${this.fnCName(d)}${sig2};`);
      else this.emit(`static ${ret} ${this.fnCName(d)}${sig2};`);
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
    const tests = this.program.decls.filter((d) => d.kind === "test");
    if (this.opts.testMode) {
      tests.forEach((_t, i) => this.emit(`static void nt_${i}(void);`));
    }
    this.emit("");
  }
  emitVtables() {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name);
      if (c.vtableOrder.length === 0) {
        this.emit(`static const NV_${name} nvt_${name} = { 0 };`);
        continue;
      }
      const slots = c.vtableOrder.map((m) => {
        const mi = c.methods.get(m);
        return `(void (*)(void))${this.methodCName(mi)}`;
      });
      this.emit(`static const NV_${name} nvt_${name} = { ${slots.join(", ")} };`);
    }
    this.emit("");
  }
  emitFunctions() {
    for (const fn of this.sema.funcs.values()) {
      const d = fn.decl;
      if (d.isExtern) continue;
      const isStatic = !d.isExport;
      this.scopes = [/* @__PURE__ */ new Map()];
      this.used = /* @__PURE__ */ new Set();
      const params = [];
      const paramRoots = [];
      d.params.forEach((p, i) => {
        const ty = fn.params[i] ?? "i64";
        const c = this.unique("p_" + p.name);
        this.scopes[0].set(p.name, { c, ty });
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
      const tests = this.program.decls.filter((d) => d.kind === "test");
      tests.forEach((t, i) => {
        this.scopes = [/* @__PURE__ */ new Map()];
        this.used = /* @__PURE__ */ new Set();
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
  genMethod(kind, owner, m) {
    this.scopes = [/* @__PURE__ */ new Map()];
    this.used = /* @__PURE__ */ new Set();
    const hasSelf = m.decl.params.length > 0 && m.decl.params[0].name === "self";
    const declParams = hasSelf ? m.decl.params.slice(1) : m.decl.params;
    const params = ["self"];
    const sig2 = this.methodParamsC(kind, owner, m);
    const paramRoots = [];
    declParams.forEach((p, i) => {
      const ty = m.params[i] ?? "i64";
      const c = this.unique("p_" + p.name);
      this.scopes[0].set(p.name, { c, ty });
      params.push(c);
      paramRoots.push({ c, ty });
    });
    const retTy = m.name === "new" ? "void" : m.returnType;
    this.cur = { retTy, selfOwner: owner, selfKind: kind, name: m.name, file: this.opts.file ?? "<input>", isTest: false };
    this.curAlloc = true;
    this.emit(`static ${this.ownType(retTy)} ${this.methodCName(m)}(${sig2.join(", ")}) {`);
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
  emitMakes() {
    for (const name of this.classOrder()) {
      const c = this.sema.classes.get(name);
      const ctor = this.sema.effectiveCtor(name);
      const params = (ctor?.params ?? []).map((t, i) => `${this.ownType(t)} a${i}`);
      this.emit(`static ${this.className(name)}* nm_${name}_make(${params.length ? params.join(", ") : "void"}) {`);
      this.ind++;
      const self = this.fresh("self");
      const offs = this.classPointerOffsets(name);
      const alloc = offs.length > 0 ? `n_gc_alloc_desc(sizeof(${this.className(name)}), N_SCAN_DESC, ndesc_${name}, ${offs.length})` : `n_gc_alloc(sizeof(${this.className(name)}))`;
      this.emit(`${this.className(name)}* ${self} = (${this.className(name)}*)${alloc};`);
      this.emit(`N_ROOT(${this.fresh("root")}, ${self});`);
      this.emit(`${self}->vt = (void *)&nvt_${name};`);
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
  emitMainWrapper() {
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
  emitTestRunner() {
    const tests = this.program.decls.filter((d) => d.kind === "test");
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
    this.emit("if (strcmp(argv[1], nt_names[i]) == 0) { nt_fns[i](); n_shutdown(); return 0; }");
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
  isGcTy(t) {
    return t === "str" || t === "Map" || tyIsList(t) || this.sema.classes.has(t);
  }
  gcLeafPaths(t, base, sep = ".") {
    if (this.isGcTy(t)) return [base];
    if (this.sema.structs.has(t)) {
      const info = this.sema.structs.get(t);
      const out = [];
      for (const f of info.fields) out.push(...this.gcLeafPaths(f.ty, `${base}${sep}${f.name}`, "."));
      return out;
    }
    return [];
  }
  emitRoots(v, ty) {
    for (const p of this.gcLeafPaths(ty, v)) this.emit(`N_ROOT(${this.fresh("root")}, ${p});`);
  }
  isScalarListTy(ty) {
    if (!tyIsList(ty)) return false;
    const e = tyListElem(ty);
    return e === "i64" || e === "f64" || e === "bool" || this.sema.enums.has(e);
  }
  // True when this block uses `name` in a way that lets the value escape or be reassigned.
  nameEscapes(name, stmts, decl) {
    let bad = false;
    const scanExpr = (e, ctx = "value") => {
      if (!e || bad) return;
      switch (e.kind) {
        case "ident":
          if (e.name === name && ctx === "value") bad = true;
          return;
        case "member": {
          if (e.object.kind === "ident" && e.object.name === name) {
            if (e.name === "len") {
              scanExpr(e.object, "methodObj");
              return;
            }
            bad = true;
            return;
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
              bad = true;
              return;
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
        case "binary":
          scanExpr(e.left, "value");
          scanExpr(e.right, "value");
          return;
        case "unary":
          scanExpr(e.expr, "value");
          return;
        case "structInit":
          for (const f of e.fields) scanExpr(f.value, "value");
          return;
        case "array":
          for (const it of e.items) scanExpr(it, "value");
          return;
        default:
          return;
      }
    };
    const scanBlock = (b) => {
      for (const st of b.stmts) scanStmt(st);
    };
    const scanStmt = (st) => {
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
          if (st.target.kind === "ident" && st.target.name === name) {
            bad = true;
            return;
          }
          if (st.target.kind === "index" && st.target.object.kind === "ident" && st.target.object.name === name) {
            scanExpr(st.target.object, "indexObj");
            scanExpr(st.target.index, "value");
            scanExpr(st.value, "value");
            return;
          }
          scanExpr(st.target, "value");
          scanExpr(st.value, "value");
          return;
        case "expr":
          scanExpr(st.expr, "value");
          return;
        case "return":
          scanExpr(st.value, "value");
          return;
        case "if":
          scanExpr(st.cond, "value");
          scanBlock(st.then);
          if (st.else) {
            if (st.else.kind === "block") scanBlock(st.else);
            else scanStmt(st.else);
          }
          return;
        case "while":
          scanExpr(st.cond, "value");
          scanBlock(st.body);
          return;
        case "forRange":
          scanExpr(st.start, "value");
          scanExpr(st.end, "value");
          if (st.varName === name) {
            bad = true;
            return;
          }
          scanBlock(st.body);
          return;
        case "forEach":
          if (st.iterable.kind === "ident" && st.iterable.name === name) scanExpr(st.iterable, "iterable");
          else scanExpr(st.iterable, "value");
          if (st.varName === name) {
            bad = true;
            return;
          }
          scanBlock(st.body);
          return;
        case "block":
          scanBlock(st.body);
          return;
        case "fail":
          scanExpr(st.value, "value");
          return;
        default:
          return;
      }
    };
    for (const st of stmts) scanStmt(st);
    return bad;
  }
  collectEligible(stmts) {
    const map = /* @__PURE__ */ new Map();
    for (const s of stmts) {
      if (s.kind !== "let" || !s.value || s.value.kind !== "array") continue;
      const ty = s.ty ?? this.exprTy(s.value);
      if (ty === UNKNOWN || !this.isScalarListTy(ty)) continue;
      if (this.nameEscapes(s.name, stmts, s)) continue;
      map.set(s.name, { mode: "owned", arena: null });
    }
    return map;
  }
  genStmtsWithMap(stmts, map = this.collectEligible(stmts)) {
    const prev = this.blockEligible;
    this.blockEligible = map;
    this.genStmts(stmts);
    this.blockEligible = prev;
  }
  arenaForLoop(body) {
    const map = this.collectEligible(body.stmts);
    if (map.size === 0) return null;
    const arena = this.fresh("arena");
    this.emit(`N_ARENA(${arena});`);
    for (const v of map.values()) {
      v.mode = "arena";
      v.arena = arena;
    }
    return { name: arena, map };
  }
  genLoopBody(body, arena) {
    const prev = this.blockEligible;
    this.blockEligible = arena ? arena.map : this.collectEligible(body.stmts);
    this.genStmts(body.stmts);
    this.blockEligible = prev;
  }
  // ---------- statements ----------
  genStmts(stmts) {
    for (const s of stmts) this.genStmt(s);
  }
  genStmt(s) {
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
        this.scopes[this.scopes.length - 1].set(s.name, { c, ty });
        if (elig?.mode === "arena" && elig.arena) {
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
            const ownerInfo = res.ownerKind === "class" ? this.sema.classes.get(res.owner) : this.sema.structs.get(res.owner);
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
            let val2;
            if (s.op === "=") val2 = this.coerce(s.value, "i64");
            else val2 = this.compoundValue(slot, s.op, s.value, "i64");
            this.emit(`${slot} = ${val2};`);
            this.ind--;
            this.emit("}");
            return;
          }
          const elem = tyIsList(listTy) ? tyListElem(listTy) : tt;
          this.emit(`{ NList* ${l} = ${this.genExpr(s.target.object)}; int64_t ${i} = ${this.genExpr(s.target.index)};`);
          this.ind++;
          let val;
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
        this.scopes[this.scopes.length - 1].set(s.varName, { c: v, ty: "i64" });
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
        this.scopes[this.scopes.length - 1].set(s.varName, { c: v, ty: elem });
        this.emitRoots(v, elem);
        this.genLoopBody(s.body, arena);
        this.popScope();
        this.ind--;
        this.emit("}");
        this.ind--;
        this.emit("}");
        return;
      }
      case "break":
        this.emit("break;");
        return;
      case "continue":
        this.emit("continue;");
        return;
      case "fail": {
        if (!s.value) {
          this.emit('n_fail("failed");');
          return;
        }
        if (s.value.kind === "ident") {
          this.emit(`n_fail(${cStr(s.value.name)});`);
          return;
        }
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
  pushScope() {
    this.scopes.push(/* @__PURE__ */ new Map());
  }
  popScope() {
    this.scopes.pop();
  }
  compoundValue(lhs, op, value, ty) {
    const ch = op[0];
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
  zero(ty) {
    switch (ty) {
      case "i64":
        return "0";
      case "f64":
        return "0.0";
      case "bool":
        return "false";
      case "str":
        return 'n_str_lit("")';
      case "cstr":
        return '""';
      case "raw":
        return "NULL";
      case "void":
        return "0";
    }
    if (tyIsList(ty)) return `n_list_new(${listKind(tyListElem(ty), this.sema)})`;
    if (this.sema.structs.has(ty)) return `((${this.structName(ty)}){0})`;
    if (this.sema.classes.has(ty)) return "NULL";
    if (this.sema.enums.has(ty)) return "0";
    return "0";
  }
  genLValue(e) {
    if (e.kind === "ident") {
      if (e.name === "self" && this.cur?.selfOwner) return "self";
      const res = this.sema.identRes.get(e);
      if (res?.kind === "self") return "self";
      if (res?.kind === "selfField") return `self->${res.name}`;
      for (let i = this.scopes.length - 1; i >= 0; i--) {
        const v = this.scopes[i].get(e.name);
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
  fieldIsPointer(obj) {
    if (obj.kind === "ident" && obj.name === "self" && this.cur?.selfKind === "struct") return true;
    return this.sema.classes.has(this.exprTy(obj));
  }
  // ---------- expressions ----------
  coerce(e, expected) {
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
  genArgs(args, params) {
    return args.map((a, i) => i < params.length ? this.coerce(a, params[i]) : this.genExpr(a));
  }
  toStringCode(e) {
    const ty = this.exprTy(e);
    const code = this.genExpr(e);
    if (ty === "str") return code;
    if (ty === "i64" || this.sema.enums.has(ty)) return `n_from_i64((int64_t)(${code}))`;
    if (ty === "f64") return `n_from_f64((double)(${code}))`;
    if (ty === "bool") return `n_from_bool((bool)(${code}))`;
    if (ty === "cstr") return `n_str_from_cstr(${code})`;
    return code;
  }
  listGet(list, idx, elem, unchecked = false) {
    const u = unchecked ? "_unchecked" : "";
    if (elem === "f64") return `n_list_get_f${u}(${list}, ${idx})`;
    if (elem === "bool") return `n_list_get_b${u}(${list}, ${idx})`;
    if (elem === "str") return `((NStr*)n_list_get_p${u}(${list}, ${idx}))`;
    if (this.sema.classes.has(elem)) return `((${this.className(elem)}*)n_list_get_p${u}(${list}, ${idx}))`;
    return `n_list_get_i${u}(${list}, ${idx})`;
  }
  listSet(list, idx, elem, val, unchecked = false) {
    const u = unchecked ? "_unchecked" : "";
    if (elem === "f64") return `n_list_set_f${u}(${list}, ${idx}, (double)(${val}))`;
    if (elem === "bool") return `n_list_set_b${u}(${list}, ${idx}, (bool)(${val}))`;
    if (elem === "str") return `n_list_set_p${u}(${list}, ${idx}, (void*)(${val}))`;
    if (this.sema.classes.has(elem)) return `n_list_set_p${u}(${list}, ${idx}, (void*)(${val}))`;
    return `n_list_set_i${u}(${list}, ${idx}, (int64_t)(${val}))`;
  }
  pushCall(elem, list, val) {
    if (elem === "f64") return `n_list_push_f(${list}, (double)(${val}))`;
    if (elem === "bool") return `n_list_push_b(${list}, (bool)(${val}))`;
    if (elem === "str") return `n_list_push_p(${list}, (void*)(${val}))`;
    if (this.sema.classes.has(elem)) return `n_list_push_p(${list}, (void*)(${val}))`;
    if (elem === "i64" || this.sema.enums.has(elem)) return `n_list_push_i(${list}, (int64_t)(${val}))`;
    return `n_list_push_p(${list}, (void*)(intptr_t)(${val}))`;
  }
  popCall(elem, list) {
    if (elem === "f64") return `n_list_pop_f(${list})`;
    if (elem === "bool") return `n_list_pop_b(${list})`;
    if (elem === "str") return `((NStr*)n_list_pop_p(${list}))`;
    if (this.sema.classes.has(elem)) return `((${this.className(elem)}*)n_list_pop_p(${list}))`;
    if (elem === "i64" || this.sema.enums.has(elem)) return `n_list_pop_i(${list})`;
    return "0";
  }
  printValue(a) {
    const ty = this.exprTy(a);
    const code = this.genExpr(a);
    if (ty === "f64") return `n_print_f64((double)(${code}))`;
    if (ty === "bool") return `n_print_bool((bool)(${code}))`;
    if (ty === "str") return `n_print_str(${code})`;
    if (ty === "cstr") return `n_print_cstr(${code})`;
    if (tyIsList(ty)) return `n_print_list(${code})`;
    return `n_print_i64((int64_t)(${code}))`;
  }
  printCall(args) {
    if (args.length === 0) return "n_print_nl()";
    const parts = [];
    args.forEach((a, i) => {
      if (i > 0) parts.push("n_print_space()");
      parts.push(this.printValue(a));
    });
    parts.push("n_print_nl()");
    return `(${parts.join(", ")})`;
  }
  genExpr(e) {
    switch (e.kind) {
      case "int":
        return `((int64_t)${e.value.replace(/_/g, "")}LL)`;
      case "float":
        return `(${e.value.replace(/_/g, "")})`;
      case "bool":
        return e.value ? "true" : "false";
      case "str":
        return `n_str_lit(${cStr(e.value)})`;
      case "ident": {
        if (e.name === "self" && this.cur?.selfOwner) return "self";
        const res = this.sema.identRes.get(e);
        if (res?.kind === "self") return "self";
        if (res?.kind === "selfField") return `self->${res.name}`;
        for (let i = this.scopes.length - 1; i >= 0; i--) {
          const v = this.scopes[i].get(e.name);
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
          const ownerInfo = res.ownerKind === "class" ? this.sema.classes.get(res.owner) : this.sema.structs.get(res.owner);
          const info = ownerInfo?.props.get(res.prop);
          const key = info?.getMethod ?? null;
          if (!key) return "0";
          const m = ownerInfo.methods.get(key);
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
      case "binary":
        return this.genBinary(e);
      case "structInit": {
        const info = this.sema.structs.get(e.name);
        if (!info) return "(int64_t)0";
        const parts = [];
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
      case "call":
        return this.genCall(e);
    }
  }
  genBinary(e) {
    const op = e.op;
    if (BINARY_OPS2.includes(op)) {
      const lt2 = this.exprTy(e.left);
      const rt2 = this.exprTy(e.right);
      const m = this.sema.findOperator(op, lt2, rt2, e.loc);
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
    const numeric = lt === "f64" || rt === "f64";
    if (numeric) {
      l = `((double)(${l}))`;
      r = `((double)(${r}))`;
    }
    return `((${l}) ${op} (${r}))`;
  }
  genMethodCallCode(objExpr, ownerKind, owner, method, args) {
    if (ownerKind === "class") {
      const cls = this.sema.classes.get(owner);
      const m2 = cls.methods.get(method);
      const recv = this.genExpr(objExpr);
      const argVals2 = args.map((a, i) => i < m2.params.length ? this.coerce(a, m2.params[i]) : this.genExpr(a));
      const r = this.fresh("r");
      const ret = this.ownType(m2.returnType);
      const argTypes = [`${this.className(owner)}*`, ...m2.params.map((p) => this.ownType(p))].join(", ");
      return `({ ${this.className(owner)}* ${r} = (${this.className(owner)}*)(${recv}); ((${ret} (*)(${argTypes}))((NV_${owner}*)${r}->vt)->m_${cIdent(method)})(${[r, ...argVals2].join(", ")}); })`;
    }
    const si = this.sema.structs.get(owner);
    const m = si.methods.get(method);
    const argVals = args.map((a, i) => i < m.params.length ? this.coerce(a, m.params[i]) : this.genExpr(a));
    const lv = this.genLValue(objExpr);
    if (lv !== null) return `${this.methodCName(m)}(&${lv}${argVals.length ? ", " + argVals.join(", ") : ""})`;
    const t = this.fresh("s");
    return `({ ${this.structName(owner)} ${t} = ${this.genExpr(objExpr)}; ${this.methodCName(m)}(&${t}${argVals.length ? ", " + argVals.join(", ") : ""}); })`;
  }
  genCall(e) {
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
      case "builtin":
        return this.genBuiltin(res.name, e);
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
          const val = this.coerce(e.args[0], elem);
          return `({ NList* ${l} = ${obj}; ${this.pushCall(elem, l, val)}; })`;
        }
        return this.popCall(elem, obj);
      }
    }
  }
  genBuiltin(name, e) {
    const args = e.args;
    const arg = (i) => args[i];
    const firstTy = () => arg(0) ? this.exprTy(arg(0)) : UNKNOWN;
    switch (name) {
      case "alloc": {
        const n = this.coerce(args[0], "i64");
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
        return `n_raw_sys_new(${this.coerce(args[0], "i64")})`;
      case "raw_free": {
        const lv = args[0] ? this.genLValue(args[0]) : null;
        return lv ? `({ n_raw_sys_release(&${lv}); (void)0; })` : "0";
      }
      case "std.mem.live_bytes":
        return "n_mem_live_bytes()";
      case "std.mem.live_objects":
        return "n_mem_live_objects()";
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
        const msg = arg(1) ? this.genExpr(arg(1)) : "NULL";
        const file = cStr(e.loc.file ?? this.cur?.file ?? this.opts.file ?? "<input>");
        return `({ if (!(${condCode})) n_assert_fail(${file}, ${e.loc.line}, ${msg}); })`;
      }
      case "std.fs.read":
        return `n_fs_read(${this.coerce(args[0], "str")})`;
      case "std.fs.write":
        return `n_fs_write(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.fs.exists":
        return `n_fs_exists(${this.coerce(args[0], "str")})`;
      case "std.cli.args":
        return "n_args()";
      case "std.env.get":
        return `n_env_get(${this.coerce(args[0], "str")})`;
      case "std.time.now_ms":
        return "n_now_ms()";
      case "std.time.sleep":
        return `n_sleep_ms(${this.coerce(args[0], "i64")})`;
      case "std.random.next":
        return "n_random_next()";
      case "std.math.sqrt":
        return `sqrt((double)(${this.coerce(args[0], "f64")}))`;
      case "std.math.floor":
        return `floor((double)(${this.coerce(args[0], "f64")}))`;
      case "std.math.ceil":
        return `ceil((double)(${this.coerce(args[0], "f64")}))`;
      case "std.math.sin":
        return `sin((double)(${this.coerce(args[0], "f64")}))`;
      case "std.math.cos":
        return `cos((double)(${this.coerce(args[0], "f64")}))`;
      case "std.math.pow":
        return `pow((double)(${this.coerce(args[0], "f64")}), (double)(${this.coerce(args[1], "f64")}))`;
      case "std.json.encode_str":
        return `n_json_encode_str(${this.coerce(args[0], "str")})`;
      case "std.json.encode_i64":
        return `n_json_encode_i64(${this.coerce(args[0], "i64")})`;
      case "std.json.encode_f64":
        return `n_json_encode_f64(${this.coerce(args[0], "f64")})`;
      case "std.json.encode_bool":
        return `n_json_encode_bool(${this.coerce(args[0], "bool")})`;
      case "std.json.object":
        return `n_json_object(${this.coerce(args[0], "[str]")}, ${this.coerce(args[1], "[str]")})`;
      case "std.json.array":
        return `n_json_array(${this.coerce(args[0], "[str]")})`;
      case "std.json.has":
        return `n_json_has(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.json.get_str":
        return `n_json_get_str(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.json.get_raw":
        return `n_json_get_raw(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.json.get_i64":
        return `n_json_get_i64(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.json.get_f64":
        return `n_json_get_f64(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.json.get_bool":
        return `n_json_get_bool(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.json.keys":
        return `n_json_keys(${this.coerce(args[0], "str")})`;
      case "std.date.now_ms":
        return "n_date_now_ms()";
      case "std.date.format":
        return `n_date_format(${this.coerce(args[0], "i64")}, ${this.coerce(args[1], "str")})`;
      case "std.date.parse":
        return `n_date_parse(${this.coerce(args[0], "str")})`;
      case "std.path.join":
        return `n_path_join(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.path.dirname":
        return `n_path_dirname(${this.coerce(args[0], "str")})`;
      case "std.path.basename":
        return `n_path_basename(${this.coerce(args[0], "str")})`;
      case "std.path.ext":
        return `n_path_ext(${this.coerce(args[0], "str")})`;
      case "std.map.new":
        return "n_map_new()";
      case "std.map.set":
        return `n_map_set(${this.coerce(args[0], "Map")}, ${this.coerce(args[1], "str")}, ${this.coerce(args[2], "str")})`;
      case "std.map.get":
        return `n_map_get(${this.coerce(args[0], "Map")}, ${this.coerce(args[1], "str")}, ${this.coerce(args[2], "str")})`;
      case "std.map.has":
        return `n_map_has(${this.coerce(args[0], "Map")}, ${this.coerce(args[1], "str")})`;
      case "std.map.delete":
        return `n_map_delete(${this.coerce(args[0], "Map")}, ${this.coerce(args[1], "str")})`;
      case "std.map.keys":
        return `n_map_keys(${this.coerce(args[0], "Map")})`;
      case "std.map.len":
        return `n_map_len(${this.coerce(args[0], "Map")})`;
      case "std.map.set_i64":
        return `n_map_set_i64(${this.coerce(args[0], "Map")}, ${this.coerce(args[1], "str")}, ${this.coerce(args[2], "i64")})`;
      case "std.map.get_i64":
        return `n_map_get_i64(${this.coerce(args[0], "Map")}, ${this.coerce(args[1], "str")}, ${this.coerce(args[2], "i64")})`;
      case "std.str.split":
        return `n_str_split(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.str.trim":
        return `n_str_trim(${this.coerce(args[0], "str")})`;
      case "std.str.upper":
        return `n_str_upper(${this.coerce(args[0], "str")})`;
      case "std.str.lower":
        return `n_str_lower(${this.coerce(args[0], "str")})`;
      case "std.str.contains":
        return `n_str_contains(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.str.starts_with":
        return `n_str_starts_with(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.str.ends_with":
        return `n_str_ends_with(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.str.replace":
        return `n_str_replace(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")}, ${this.coerce(args[2], "str")})`;
      case "std.log.info":
        return `n_log_info(${this.coerce(args[0], "str")})`;
      case "std.log.warn":
        return `n_log_warn(${this.coerce(args[0], "str")})`;
      case "std.log.error":
        return `n_log_error(${this.coerce(args[0], "str")})`;
      case "std.regex.is_match":
        return `n_regex_is_match(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.regex.find":
        return `n_regex_find(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.regex.replace":
        return `n_regex_replace(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")}, ${this.coerce(args[2], "str")})`;
      case "std.http.get":
        return `n_http_get(${this.coerce(args[0], "str")})`;
      case "std.http.post":
        return `n_http_post(${this.coerce(args[0], "str")}, ${this.coerce(args[1], "str")})`;
      case "std.math.abs": {
        const t = this.exprTy(args[0]);
        const code = this.genExpr(args[0]);
        return t === "f64" ? `fabs((double)(${code}))` : `n_iabs((int64_t)(${code}))`;
      }
      case "std.math.min":
      case "std.math.max": {
        const t0 = this.exprTy(args[0]);
        const t1 = this.exprTy(args[1]);
        const a = this.genExpr(args[0]);
        const b = this.genExpr(args[1]);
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
};
function generateC(program, sema, opts = {}) {
  return new CGen(program, sema, opts).run();
}

// compiler/src/codegen_wasm.ts
var I32 = 127;
var I64 = 126;
var F64 = 124;
var IMP_PRINT_I64 = 0;
var IMP_PRINT_F64 = 1;
var IMP_PRINT_BOOL = 2;
var IMP_PRINT_STR = 3;
var IMP_PRINT_NL = 4;
var IMP_PRINT_SPACE = 5;
var NUM_IMPORTS = 6;
var DATA_START = 1024;
function uleb(n) {
  let v = BigInt(n);
  const out = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) b |= 128;
    out.push(b);
  } while (v !== 0n);
  return out;
}
function sleb(n) {
  const out = [];
  let v = n;
  let more = true;
  while (more) {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v === 0n && (b & 64) === 0 || v === -1n && (b & 64) !== 0) more = false;
    else b |= 128;
    out.push(b);
  }
  return out;
}
function f64Bytes(v) {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, v, true);
  return [...new Uint8Array(buf)];
}
function section(id, content) {
  return [id, ...uleb(content.length), ...content];
}
function vec(items) {
  const out = [...uleb(items.length)];
  for (const it of items) out.push(...it);
  return out;
}
function nameBytes(s) {
  const b = [...new TextEncoder().encode(s)];
  return [...uleb(b.length), ...b];
}
var WasmGen = class {
  constructor(program, sema, opts = {}) {
    this.program = program;
    this.sema = sema;
    this.opts = opts;
    this.curFile = opts.file ?? "<input>";
  }
  diags = [];
  types = [];
  typeMap = /* @__PURE__ */ new Map();
  fnIdx = /* @__PURE__ */ new Map();
  funcs = [];
  strings = /* @__PURE__ */ new Map();
  dataBytes = [];
  nextAddr = DATA_START;
  importedTypes = [];
  code = [];
  locals = [];
  scopes = [];
  ctrl = [];
  retTy = "void";
  paramCount = 0;
  scratch = -1;
  curName = "";
  curFile;
  unsupported(loc, what) {
    this.diags.push(diag("E090", `${what} is not supported in the browser playground.`, loc, "Run this program with the native compiler: `noctis run file.noct`.", "type"));
  }
  tyIdx(params, result) {
    const key = params.join(",") + "->" + result.join(",");
    const found = this.typeMap.get(key);
    if (found !== void 0) return found;
    const idx = this.types.length;
    this.types.push({ params, result });
    this.typeMap.set(key, idx);
    return idx;
  }
  valtype(t) {
    if (t === "i64") return I64;
    if (t === "f64") return F64;
    if (t === "bool" || t === "str" || t === "cstr") return I32;
    if (this.sema.enums.has(t)) return I64;
    return null;
  }
  run() {
    this.importedTypes = [
      this.tyIdx([I64], []),
      this.tyIdx([F64], []),
      this.tyIdx([I32], []),
      this.tyIdx([I32, I32], []),
      this.tyIdx([], []),
      this.tyIdx([], [])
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
      const paramVts = [];
      let ok = true;
      fn.params.forEach((p, i) => {
        const vt = this.valtype(p);
        if (vt === null) {
          this.unsupported(d.params[i]?.loc ?? d.loc, `The type \`${p}\` in \`${d.name}\``);
          ok = false;
        } else paramVts.push(vt);
      });
      let resVts = [];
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
    const bodies = this.funcs.map(({ fn, typeIdx }) => this.genFunc(fn, typeIdx));
    let mainIndex;
    const mainFn = this.sema.funcs.get("main");
    if (mainFn) mainIndex = this.fnIdx.get("main");
    if (this.diags.length === 0 && mainIndex === void 0) {
      this.diags.push(diag("E090", "The browser playground needs a `main` function.", { line: 1, col: 1, endCol: 1, file: this.curFile }, "Add `main { ... }` to the program.", "type"));
    }
    const wasm = this.assemble(bodies, mainIndex);
    return { wasm, diagnostics: this.diags };
  }
  assemble(bodies, mainIndex) {
    const out = [0, 97, 115, 109, 1, 0, 0, 0];
    out.push(...section(1, vec(this.types.map((t) => [96, ...vec(t.params.map((p) => [p])), ...vec(t.result.map((r) => [r]))]))));
    const importNames = ["print_i64", "print_f64", "print_bool", "print_str", "print_nl", "print_space"];
    out.push(...section(2, vec(importNames.map((n, i) => [...nameBytes("env"), ...nameBytes(n), 0, ...uleb(this.importedTypes[i])]))));
    out.push(...section(3, vec(bodies.map((b) => uleb(b.typeIdx)))));
    const endAddr = DATA_START + this.dataBytes.length;
    const pages = Math.max(1, Math.ceil(endAddr / 65536));
    out.push(...section(5, vec([[0, ...uleb(pages)]])));
    const exports = [[...nameBytes("memory"), 2, ...uleb(0)]];
    if (mainIndex !== void 0) exports.push([...nameBytes("main"), 0, ...uleb(mainIndex)]);
    out.push(...section(7, vec(exports)));
    out.push(...section(10, vec(bodies.map((b) => {
      const localDecls = [];
      for (const vt of b.locals) localDecls.push([1, vt]);
      const bodyBytes = [...vec(localDecls), ...b.code, 11];
      return [...uleb(bodyBytes.length), ...bodyBytes];
    }))));
    if (this.dataBytes.length > 0) {
      out.push(...section(11, vec([[
        0,
        65,
        ...sleb(BigInt(DATA_START)),
        11,
        ...uleb(this.dataBytes.length),
        ...this.dataBytes
      ]])));
    }
    return new Uint8Array(out);
  }
  // ---------- function body ----------
  genFunc(fn, typeIdx) {
    this.code = [];
    this.locals = [];
    this.scopes = [/* @__PURE__ */ new Map()];
    this.ctrl = [];
    this.retTy = fn.returnType;
    this.curName = fn.name;
    this.paramCount = fn.decl.params.length;
    this.scratch = -1;
    fn.decl.params.forEach((p, i) => {
      const ty = fn.params[i] ?? "i64";
      this.scopes[0].set(p.name, { idx: i, ty });
    });
    this.genStmts(fn.decl.body.stmts);
    if (this.retTy !== "void") this.zero(this.retTy);
    return { typeIdx, locals: this.locals, code: this.code };
  }
  newLocal(ty) {
    const vt = this.valtype(ty) ?? I64;
    this.locals.push(vt);
    return this.paramCount + this.locals.length - 1;
  }
  getScratch() {
    if (this.scratch < 0) this.scratch = this.newLocal("bool");
    return this.scratch;
  }
  i32c(v) {
    this.code.push(65, ...sleb(BigInt(v)));
  }
  i64c(v) {
    this.code.push(66, ...sleb(v));
  }
  localGet(idx) {
    this.code.push(32, ...uleb(idx));
  }
  localSet(idx) {
    this.code.push(33, ...uleb(idx));
  }
  call(idx) {
    this.code.push(16, ...uleb(idx));
  }
  br(depth) {
    this.code.push(12, ...uleb(depth));
  }
  brIf(depth) {
    this.code.push(13, ...uleb(depth));
  }
  zero(ty) {
    if (ty === "f64") this.code.push(68, ...f64Bytes(0));
    else if (ty === "bool" || ty === "str" || ty === "cstr") this.i32c(0);
    else this.i64c(0n);
  }
  pushScope() {
    this.scopes.push(/* @__PURE__ */ new Map());
  }
  popScope() {
    this.scopes.pop();
  }
  lookup(name) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const v = this.scopes[i].get(name);
      if (v) return v;
    }
    return void 0;
  }
  exprTy(e) {
    return this.sema.exprTy.get(e) ?? UNKNOWN;
  }
  depthTo(kind) {
    for (let i = this.ctrl.length - 1; i >= 0; i--) {
      if (this.ctrl[i] === kind) return this.ctrl.length - 1 - i;
    }
    return -1;
  }
  genStmts(stmts) {
    for (const s of stmts) this.genStmt(s);
  }
  genStmt(s) {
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
        this.scopes[this.scopes.length - 1].set(s.name, { idx, ty });
        return;
      }
      case "assign": {
        if (s.target.kind !== "ident") {
          this.unsupported(s.loc, "This kind of assignment");
          return;
        }
        const v = this.lookup(s.target.name);
        if (!v) {
          this.unsupported(s.loc, "This assignment");
          return;
        }
        if (s.op === "=") {
          this.genCoerced(s.value, v.ty);
          this.localSet(v.idx);
          return;
        }
        if (v.ty === "str") {
          this.unsupported(s.loc, "Joining text with `+=`");
          return;
        }
        this.localGet(v.idx);
        this.genCoerced(s.value, v.ty);
        const ch = s.op[0];
        if (v.ty === "f64") {
          const op = ch === "+" ? 160 : ch === "-" ? 161 : ch === "*" ? 162 : 163;
          this.code.push(op);
        } else {
          if (ch === "%") this.unsupported(s.loc, "`%=` in the browser playground");
          const op = ch === "+" ? 124 : ch === "-" ? 125 : ch === "*" ? 126 : 127;
          this.code.push(op);
        }
        this.localSet(v.idx);
        return;
      }
      case "expr": {
        const ty = this.exprTy(s.expr);
        this.genExpr(s.expr);
        if (ty !== "void") this.code.push(26);
        return;
      }
      case "return": {
        if (s.value && this.retTy !== "void") this.genCoerced(s.value, this.retTy);
        else if (s.value) {
          this.genExpr(s.value);
          this.code.push(26);
        }
        this.code.push(15);
        return;
      }
      case "if": {
        this.genCoerced(s.cond, "bool");
        this.code.push(4, 64);
        this.ctrl.push("if");
        this.pushScope();
        this.genStmts(s.then.stmts);
        this.popScope();
        if (s.else) {
          this.code.push(5);
          if (s.else.kind === "block") {
            this.pushScope();
            this.genStmts(s.else.stmts);
            this.popScope();
          } else {
            this.genStmt(s.else);
          }
        }
        this.code.push(11);
        this.ctrl.pop();
        return;
      }
      case "while": {
        this.code.push(2, 64);
        this.ctrl.push("breakBlock");
        this.code.push(3, 64);
        this.ctrl.push("continueLoop");
        this.genCoerced(s.cond, "bool");
        this.code.push(69);
        this.brIf(this.depthTo("breakBlock"));
        this.pushScope();
        this.genStmts(s.body.stmts);
        this.popScope();
        this.br(this.depthTo("continueLoop"));
        this.code.push(11);
        this.ctrl.pop();
        this.code.push(11);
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
        this.code.push(2, 64);
        this.ctrl.push("breakBlock");
        this.code.push(3, 64);
        this.ctrl.push("continueLoop");
        this.localGet(idx);
        this.localGet(endL);
        this.code.push(83);
        this.code.push(69);
        this.brIf(this.depthTo("breakBlock"));
        this.pushScope();
        this.scopes[this.scopes.length - 1].set(s.varName, { idx, ty: "i64" });
        this.genStmts(s.body.stmts);
        this.popScope();
        this.localGet(idx);
        this.i64c(1n);
        this.code.push(124);
        this.localSet(idx);
        this.br(this.depthTo("continueLoop"));
        this.code.push(11);
        this.ctrl.pop();
        this.code.push(11);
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
        this.code.push(0);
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
  genCoerced(e, expected) {
    const actual = this.exprTy(e);
    if (expected === "f64" && actual === "i64") {
      this.genExpr(e);
      this.code.push(185);
      return;
    }
    if (expected === "i64" && actual === "enum") {
      this.genExpr(e);
      return;
    }
    if (expected === "void") {
      this.genExpr(e);
      if (actual !== "void") this.code.push(26);
      return;
    }
    if (expected === "f64" && actual === UNKNOWN) {
      this.genExpr(e);
      return;
    }
    this.genExpr(e);
  }
  intern(s) {
    const existing = this.strings.get(s);
    if (existing) return existing;
    const bytes = [...new TextEncoder().encode(s)];
    this.nextAddr = this.nextAddr + 3 & ~3;
    const addr = this.nextAddr;
    while (this.dataBytes.length < addr - DATA_START) this.dataBytes.push(0);
    this.dataBytes.push(bytes.length & 255, bytes.length >> 8 & 255, bytes.length >> 16 & 255, bytes.length >> 24 & 255);
    this.dataBytes.push(...bytes);
    this.nextAddr = addr + 4 + bytes.length;
    const entry = { addr, len: bytes.length };
    this.strings.set(s, entry);
    return entry;
  }
  genExpr(e) {
    switch (e.kind) {
      case "int": {
        const raw = e.value.replace(/_/g, "");
        let v;
        try {
          v = BigInt.asIntN(64, raw.startsWith("0x") || raw.startsWith("0X") ? BigInt(raw) : BigInt(raw));
        } catch {
          v = 0n;
        }
        this.i64c(v);
        return;
      }
      case "float":
        this.code.push(68, ...f64Bytes(Number(e.value.replace(/_/g, "")) || 0));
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
        if (v) {
          this.localGet(v.idx);
          return;
        }
        if (res?.kind === "local") {
          this.zero(res.ty);
          return;
        }
        this.unsupported(e.loc, `The name \`${e.name}\``);
        this.zero(this.exprTy(e));
        return;
      }
      case "member": {
        const res = this.sema.memberRes.get(e);
        if (res?.kind === "enumVariant") {
          this.i64c(BigInt(res.index));
          return;
        }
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
        if (e.op === "mut" || e.op === "move") {
          this.genExpr(e.expr);
          return;
        }
        if (e.op === "!") {
          this.genExpr(e.expr);
          this.code.push(69);
          return;
        }
        const t = this.exprTy(e);
        if (t === "f64") {
          this.genExpr(e.expr);
          this.code.push(154);
          return;
        }
        this.i64c(0n);
        this.genExpr(e.expr);
        this.code.push(125);
        return;
      }
      case "binary":
        this.genBinary(e);
        return;
      case "call":
        this.genCall(e);
        return;
    }
  }
  genBinary(e) {
    const op = e.op;
    const lt = this.exprTy(e.left);
    const rt = this.exprTy(e.right);
    const resultTy = this.exprTy(e);
    if (op === "&&" || op === "||") {
      this.genCoerced(e.left, "bool");
      this.code.push(4, I32);
      if (op === "&&") {
        this.genCoerced(e.right, "bool");
        this.code.push(5);
        this.i32c(0);
      } else {
        this.i32c(1);
        this.code.push(5);
        this.genCoerced(e.right, "bool");
      }
      this.code.push(11);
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
        this.code.push(op === "==" ? 70 : 71);
        return;
      }
      const useF2 = lt === "f64" || rt === "f64";
      this.genCoerced(e.left, useF2 ? "f64" : "i64");
      this.genCoerced(e.right, useF2 ? "f64" : "i64");
      if (useF2) this.code.push(op === "==" ? 97 : 98);
      else this.code.push(op === "==" ? 81 : 82);
      return;
    }
    if (["<", "<=", ">", ">="].includes(op)) {
      const useF2 = lt === "f64" || rt === "f64";
      this.genCoerced(e.left, useF2 ? "f64" : "i64");
      this.genCoerced(e.right, useF2 ? "f64" : "i64");
      if (useF2) {
        this.code.push(op === "<" ? 99 : op === ">" ? 100 : op === "<=" ? 101 : 102);
      } else {
        this.code.push(op === "<" ? 83 : op === ">" ? 85 : op === "<=" ? 87 : 89);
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
      this.code.push(op === "+" ? 160 : op === "-" ? 161 : op === "*" ? 162 : 163);
    } else {
      this.code.push(op === "+" ? 124 : op === "-" ? 125 : op === "*" ? 126 : op === "/" ? 127 : 129);
    }
  }
  genPrint(args) {
    args.forEach((a, i) => {
      if (i > 0) this.call(IMP_PRINT_SPACE);
      this.printValue(a);
    });
    this.call(IMP_PRINT_NL);
  }
  printValue(a) {
    if (a.kind === "unary" && (a.op === "mut" || a.op === "move")) {
      this.printValue(a.expr);
      return;
    }
    const t = this.exprTy(a);
    if (t === "i64" || t !== "void" && this.sema.enums.has(t)) {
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
      this.code.push(106);
      this.localGet(sc);
      this.code.push(40, 2, 0);
      this.call(IMP_PRINT_STR);
      return;
    }
    this.unsupported(a.loc, `Printing a value of type \`${t}\``);
    this.zero(t);
  }
  genCall(e) {
    const res = this.sema.callRes.get(e);
    if (!res) {
      this.zero(this.exprTy(e));
      return;
    }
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
      if (!fn || idx === void 0) {
        this.unsupported(e.loc, `The function \`${res.name}\``);
        this.zero(this.exprTy(e));
        return;
      }
      for (let i = 0; i < fn.params.length; i++) {
        const p = fn.params[i];
        const a = e.args[i];
        if (!a) {
          this.zero(p);
          continue;
        }
        if (this.valtype(p) === null) {
          this.unsupported(a.loc, `A value of type \`${p}\``);
          continue;
        }
        this.genCoerced(a, p);
      }
      this.call(idx);
      return;
    }
    this.unsupported(e.loc, "Methods, constructors, lists, and standard library calls other than print");
    this.zero(this.exprTy(e));
  }
};
function generateWasm(program, sema, opts = {}) {
  return new WasmGen(program, sema, opts).run();
}

// compiler/src/ir.ts
function memoryModeOf(sema) {
  const a = sema.settings.allocator;
  if (a === "default") return "gc";
  return a;
}
function tyOf(e, sema) {
  return sema.exprTy.get(e) ?? "?";
}
function buildTypedIr(program, sema) {
  const memoryMode = memoryModeOf(sema);
  const mod = {
    edition: sema.edition,
    memoryMode,
    structs: [],
    classes: [],
    enums: [],
    functions: [],
    tests: []
  };
  const lowerBlock = (b) => ({ stmts: b.stmts.map(lowerStmt) });
  const lowerStmt = (s) => {
    switch (s.kind) {
      case "let":
        return {
          kind: "let",
          name: s.name,
          ty: s.ty ?? (s.value ? tyOf(s.value, sema) : "?"),
          init: s.value ? lowerExpr(s.value) : null,
          isConst: s.isConst,
          loc: s.loc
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
          else: s.else ? s.else.kind === "block" ? lowerBlock(s.else) : { stmts: [lowerStmt(s.else)] } : null,
          loc: s.loc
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
      case "break":
        return { kind: "break", loc: s.loc };
      case "continue":
        return { kind: "continue", loc: s.loc };
      case "fail":
        return { kind: "fail", value: s.value ? lowerExpr(s.value) : null, loc: s.loc };
      case "block":
        return { kind: "block", body: lowerBlock(s.body), loc: s.loc };
      case "defer":
        return { kind: "defer", stmt: lowerStmt(s.stmt), loc: s.loc };
      case "unchecked":
        return { kind: "unchecked", body: lowerBlock(s.body), loc: s.loc };
      case "arena":
        return { kind: "arena", name: s.name, body: lowerBlock(s.body), loc: s.loc };
    }
  };
  const lowerExpr = (e) => {
    const ty = tyOf(e, sema);
    switch (e.kind) {
      case "int":
        return { kind: "int", value: e.value, ty, loc: e.loc };
      case "float":
        return { kind: "float", value: e.value, ty, loc: e.loc };
      case "str":
        return { kind: "str", value: e.value, ty, loc: e.loc };
      case "bool":
        return { kind: "bool", value: e.value, ty, loc: e.loc };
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
        let callee = null;
        if (r) {
          if (r.kind === "func") {
            name = r.name;
            resolved = "func";
          } else if (r.kind === "builtin") {
            name = r.name;
            resolved = "builtin";
          } else if (r.kind === "ctor") {
            name = r.cls;
            resolved = "ctor";
          } else if (r.kind === "method") {
            name = `${r.owner}.${r.method}`;
            resolved = "method";
          } else if (r.kind === "strMethod") {
            name = `str.${r.method}`;
            resolved = "strMethod";
          } else if (r.kind === "listMethod") {
            name = `list.${r.method}`;
            resolved = "listMethod";
          }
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
  const lowerParam = (p) => ({
    name: p.name,
    ty: p.ty ?? "?",
    isMut: p.isMut,
    isMove: p.isMove
  });
  const lowerFunc = (d, isMethod, owner) => {
    const info = !isMethod && !owner ? sema.funcs.get(d.name) : void 0;
    return {
      name: d.name,
      params: d.params.map(lowerParam),
      returnType: info?.returnType ?? d.returnType ?? "void",
      needs: [...info?.needs ?? d.needs ?? []],
      fails: [...info?.fails ?? d.fails ?? []],
      memoryMode,
      lenient: info?.lenient ?? !d.strict,
      isMethod,
      isExtern: d.isExtern,
      isExport: d.isExport,
      owner,
      body: lowerBlock(d.body),
      loc: d.loc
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
          methods: info?.methodOrder ?? d.methods.map((m) => m.name)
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
          methods: d.methods.map((m) => m.name)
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
function formatIr(mod) {
  const out = [];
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
      f.fails.length ? ` fails ${f.fails.join(" ")}` : ""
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
function formatBlock(b, depth, out) {
  for (const s of b.stmts) formatStmt(s, depth, out);
}
function formatStmt(s, depth, out) {
  const pad = "  ".repeat(depth);
  switch (s.kind) {
    case "let":
      out.push(`${pad}let ${s.name}: ${s.ty}${s.init ? " = " + formatExpr(s.init) : ""}`);
      break;
    case "assign":
      out.push(`${pad}${formatExpr(s.target)} ${s.op} ${formatExpr(s.value)}`);
      break;
    case "expr":
      out.push(`${pad}${formatExpr(s.expr)}`);
      break;
    case "return":
      out.push(`${pad}return${s.value ? " " + formatExpr(s.value) : ""}`);
      break;
    case "if":
      out.push(`${pad}if ${formatExpr(s.cond)} {`);
      formatBlock(s.then, depth + 1, out);
      if (s.else) {
        out.push(`${pad}} else {`);
        formatBlock(s.else, depth + 1, out);
      }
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
    case "break":
      out.push(`${pad}break`);
      break;
    case "continue":
      out.push(`${pad}continue`);
      break;
    case "fail":
      out.push(`${pad}fail${s.value ? " " + formatExpr(s.value) : ""}`);
      break;
    case "block":
      out.push(`${pad}{`);
      formatBlock(s.body, depth + 1, out);
      out.push(`${pad}}`);
      break;
    case "defer":
      out.push(`${pad}defer {`);
      formatStmt(s.stmt, depth + 1, out);
      out.push(`${pad}}`);
      break;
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
function formatExpr(e) {
  switch (e.kind) {
    case "int":
      return e.value;
    case "float":
      return e.value;
    case "str":
      return JSON.stringify(e.value);
    case "bool":
      return e.value ? "true" : "false";
    case "local":
      return e.name;
    case "member":
      return `${formatExpr(e.object)}.${e.name}`;
    case "call":
      return `${e.name}(${e.args.map(formatExpr).join(", ")})`;
    case "index":
      return `${formatExpr(e.object)}[${formatExpr(e.index)}]`;
    case "binary":
      return `(${formatExpr(e.left)} ${e.op} ${formatExpr(e.right)})`;
    case "unary":
      return `${e.op}${formatExpr(e.expr)}`;
    case "structInit":
      return `${e.name} { ${e.fields.map((f) => `${f.name}: ${formatExpr(f.value)}`).join(", ")} }`;
    case "array":
      return `[${e.items.map(formatExpr).join(", ")}]`;
  }
}

// compiler/src/llvm.ts
var SCALAR = { i64: "i64", f64: "double", bool: "i1", void: "void" };
var ELEM_SUFFIX = { i64: "i", f64: "f", bool: "b", str: "p" };
function llvmType(t) {
  if (t === "str") return "ptr";
  if (tyIsList(t)) return ELEM_SUFFIX[tyListElem(t)] ? "ptr" : null;
  return SCALAR[t] ?? null;
}
function elemSuffix(t) {
  if (!tyIsList(t)) return null;
  return ELEM_SUFFIX[tyListElem(t)] ?? null;
}
function elemSize(t) {
  return tyListElem(t) === "bool" ? "1" : "8";
}
function llName(name) {
  const sym = name === "main" ? "__noctis_main" : name;
  return `@"${sym.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}
function cstrBytes(s) {
  const bytes = new TextEncoder().encode(s);
  let out = "";
  for (const b of bytes) {
    if (b >= 32 && b < 127 && b !== 34 && b !== 92) out += String.fromCharCode(b);
    else out += "\\" + b.toString(16).toUpperCase().padStart(2, "0");
  }
  out += "\\00";
  return { text: out, len: bytes.length };
}
function cstrGlobal(name, value) {
  const { text, len } = cstrBytes(value);
  return `@${name} = private unnamed_addr constant [${len + 1} x i8] c"${text}", align 1`;
}
function isNonNegIntLit(value) {
  const t = value.trim().replace(/_/g, "");
  try {
    return BigInt(t) >= 0n;
  } catch {
    return false;
  }
}
function exprHasCall(e) {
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
function lenOfLocal(e) {
  if (e.kind === "call" && e.name === "len" && e.args.length === 1 && e.args[0].kind === "local") return e.args[0].name;
  if (e.kind === "member" && e.resolved === "len" && e.object.kind === "local") return e.object.name;
  return null;
}
function stmtExprs(s) {
  switch (s.kind) {
    case "let":
      return s.init ? [s.init] : [];
    case "assign":
      return [s.target, s.value];
    case "expr":
      return [s.expr];
    case "return":
      return s.value ? [s.value] : [];
    case "if":
      return [s.cond];
    case "while":
      return [s.cond];
    case "forRange":
      return [s.start, s.end];
    case "forEach":
      return [s.iterable];
    case "fail":
      return s.value ? [s.value] : [];
    case "defer":
      return stmtExprs(s.stmt);
    default:
      return [];
  }
}
function blockKeepsListLength(b, counter, list) {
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
function blockAssignsName(b, name) {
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
var FnEmitter = class {
  lines = [];
  allocas = [];
  tmp = 0;
  labelN = 0;
  vars = /* @__PURE__ */ new Map();
  /** i64 locals currently proved non-negative (cleared when the body may assign them). */
  nonnegVars = /* @__PURE__ */ new Set();
  /** "counter|list" pairs proved in range: `for i in 0..len(list)` with a body that cannot change len. */
  safeIndex = /* @__PURE__ */ new Set();
  terminated = false;
  loops = [];
  returnType = "void";
  ctx;
  constructor(ctx) {
    this.ctx = ctx;
  }
  fail(loc, what) {
    this.ctx.diags.push({
      code: "E160",
      severity: "error",
      message: `The LLVM backend does not support ${what} yet.`,
      file: this.ctx.file,
      line: loc.line || 1,
      column: loc.col || 1,
      phase: "build",
      fix: "Build with the C backend (`--target c`) or use `--emit c`."
    });
  }
  fresh(prefix) {
    return `%${prefix}${++this.tmp}`;
  }
  label(prefix) {
    return `${prefix}${++this.labelN}`;
  }
  emit(line) {
    this.lines.push("  " + line);
  }
  /** Allocas go in the entry block so loops do not grow the stack. */
  emitAlloca(line) {
    this.allocas.push("  " + line);
  }
  emitLabel(l) {
    this.lines.push(l + ":");
  }
  emitBlock(b) {
    for (const s of b.stmts) {
      if (this.terminated) break;
      this.emitStmt(s);
    }
  }
  allocVar(name, ty) {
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
  internStr(value) {
    let id = this.ctx.strIds.get(value);
    const len = new TextEncoder().encode(value).length;
    if (id === void 0) {
      id = this.ctx.strIds.size;
      this.ctx.strIds.set(value, id);
      this.ctx.globals.push(cstrGlobal(`.str.${id}`, value));
      this.ctx.globals.push(
        `@.nstr.${id} = private unnamed_addr constant { i64, ptr } { i64 ${len}, ptr @.str.${id} }, align 8`
      );
    }
    return { g: `@.str.${id}`, len, nstr: `@.nstr.${id}` };
  }
  coerce(v, to) {
    if (v.ty === to) return v;
    if (v.ty === "i64" && to === "f64") {
      const r = this.fresh("t");
      this.emit(`${r} = sitofp i64 ${v.op} to double`);
      return { ty: "f64", op: r };
    }
    return v;
  }
  zextToI64(v) {
    const z = this.fresh("t");
    this.emit(`${z} = zext i1 ${v.op} to i64`);
    return z;
  }
  callRet(ret, fn, args) {
    const t = this.fresh("t");
    this.emit(`${t} = call ${ret} @${fn}(${args.join(", ")})`);
    return t;
  }
  callVoid(fn, args) {
    this.emit(`call void @${fn}(${args.join(", ")})`);
  }
  /** Convert a value to text with the runtime helpers (same formatting as the C backend). */
  toStringVal(v, loc) {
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
  printValue(v, loc) {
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
  printCall(args, loc) {
    for (let i = 0; i < args.length; i++) {
      const v = this.emitExpr(args[i]);
      if (!v) return null;
      if (i > 0) this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_space)`);
      this.printValue(v, args[i].loc);
    }
    this.emit(`call i32 (ptr, ...) @printf(ptr @.fmt_nl)`);
    void loc;
    return { ty: "void", op: "" };
  }
  /** Length field (offset 0) of NStr / NList. Both are non-null values in the IR. */
  listLenOp(listOp) {
    const t = this.fresh("t");
    this.emit(`${t} = load i64, ptr ${listOp}, align 8`);
    return t;
  }
  strLenOp(strOp) {
    const t = this.fresh("t");
    this.emit(`${t} = load i64, ptr ${strOp}, align 8`);
    return t;
  }
  /** `getelementptr` to field 1 (cap), 2 (esize), or 3 (data) of NList { i64 len, i64 cap, i64 esize, ptr data }. */
  listField(listOp, index) {
    const p = this.fresh("t");
    this.emit(`${p} = getelementptr inbounds { i64, i64, i64, ptr }, ptr ${listOp}, i32 0, i32 ${index}`);
    return p;
  }
  /** Address of element `idxOp` in the list data array (no bounds check). */
  elemAddr(listOp, idxOp, suf) {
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
  boundsCheck(listOp, idxOp) {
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
  loadElem(suf, listOp, idxOp, checked = true) {
    if (checked) this.boundsCheck(listOp, idxOp);
    const addr = this.elemAddr(listOp, idxOp, suf);
    if (suf === "i") {
      const t2 = this.fresh("t");
      this.emit(`${t2} = load i64, ptr ${addr}, align 8`);
      return { ty: "i64", op: t2 };
    }
    if (suf === "f") {
      const t2 = this.fresh("t");
      this.emit(`${t2} = load double, ptr ${addr}, align 8`);
      return { ty: "f64", op: t2 };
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
  pushElem(suf, listOp, val) {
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
  storeElem(suf, listOp, idxOp, val, checked = true) {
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
  popElem(suf, listOp) {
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
      const t2 = this.fresh("t");
      this.emit(`${t2} = load i64, ptr ${addr}, align 8`);
      return { ty: "i64", op: t2 };
    }
    if (suf === "f") {
      const t2 = this.fresh("t");
      this.emit(`${t2} = load double, ptr ${addr}, align 8`);
      return { ty: "f64", op: t2 };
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
  emitStmt(s) {
    switch (s.kind) {
      case "let": {
        const llTy = llvmType(s.ty);
        if (!llTy) {
          this.fail(s.loc, `type \`${s.ty}\``);
          return;
        }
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
          if (!suf) {
            this.fail(s.loc, `index assignment to \`${objTy}\``);
            return;
          }
          if (s.op !== "=") {
            this.fail(s.loc, `compound assignment to an index`);
            return;
          }
          const obj = this.emitExpr(s.target.object);
          if (!obj) return;
          const idxV = this.emitExpr(s.target.index);
          if (!idxV) return;
          const idx = this.coerce(idxV, "i64");
          const rv2 = this.emitExpr(s.value);
          if (!rv2) return;
          const val2 = this.coerce(rv2, tyListElem(objTy));
          if (!val2) return;
          const safe = s.target.object.kind === "local" && s.target.index.kind === "local" && this.safeIndex.has(`${s.target.index.name}|${s.target.object.name}`);
          this.storeElem(suf, obj.op, idx.op, val2, !safe);
          return;
        }
        if (s.target.kind !== "local") {
          this.fail(s.loc, `assignment to ${s.target.kind}`);
          return;
        }
        const v = this.vars.get(s.target.name);
        if (!v) {
          this.fail(s.loc, `assignment to unknown name \`${s.target.name}\``);
          return;
        }
        this.nonnegVars.delete(s.target.name);
        const llTy = llvmType(v.ty);
        if (!llTy) {
          this.fail(s.loc, `assignment to type \`${v.ty}\``);
          return;
        }
        const rv = this.emitExpr(s.value);
        if (!rv) return;
        const val = this.coerce(rv, v.ty);
        if (s.op === "=") {
          this.emit(`store ${llTy} ${val.op}, ptr ${v.ptr}`);
          return;
        }
        const binop = s.op.endsWith("=") ? s.op.slice(0, -1) : s.op;
        if (!["+", "-", "*", "/", "%"].includes(binop)) {
          this.fail(s.loc, `assignment operator \`${s.op}\``);
          return;
        }
        if (v.ty !== "i64" && v.ty !== "f64") {
          this.fail(s.loc, `assignment operator \`${s.op}\` on \`${v.ty}\``);
          return;
        }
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
        if (!suf) {
          this.fail(s.loc, `for loop over \`${s.iterable.ty}\``);
          return;
        }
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
        if (!loop) {
          this.fail(s.loc, "`break` outside a loop");
          return;
        }
        this.emit(`br label %${loop.brk}`);
        this.terminated = true;
        return;
      }
      case "continue": {
        const loop = this.loops[this.loops.length - 1];
        if (!loop) {
          this.fail(s.loc, "`continue` outside a loop");
          return;
        }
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
  emitReturn(value, loc) {
    const rt = this.returnType;
    const llRt = llvmType(rt);
    if (!llRt) {
      this.fail(loc, `return type \`${rt}\``);
      return;
    }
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
  arith(op, l, r, loc) {
    if (l.ty === "str" || r.ty === "str") {
      if (op === "+") {
        const ls = this.toStringVal(l, loc);
        if (!ls) return null;
        const rs = this.toStringVal(r, loc);
        if (!rs) return null;
        return { ty: "str", op: this.callRet("ptr", "n_str_concat", [`ptr ${ls.op}`, `ptr ${rs.op}`]) };
      }
      if (op === "==" || op === "!=") {
        if (l.ty !== "str" || r.ty !== "str") {
          this.fail(loc, `operator \`${op}\` on text and \`${l.ty === "str" ? r.ty : l.ty}\``);
          return null;
        }
        const eq = this.callRet("i64", "n_str_eq", [`ptr ${l.op}`, `ptr ${r.op}`]);
        const t2 = this.fresh("t");
        this.emit(`${t2} = icmp ${op === "==" ? "ne" : "eq"} i64 ${eq}, 0`);
        return { ty: "bool", op: t2 };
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
      const t2 = this.fresh("t");
      if (["+", "-", "*", "/", "%"].includes(op)) {
        const ins = { "+": "fadd", "-": "fsub", "*": "fmul", "/": "fdiv", "%": "frem" }[op];
        this.emit(`${t2} = ${ins} double ${lv.op}, ${rv.op}`);
        return { ty: "f64", op: t2 };
      }
      if (["==", "!=", "<", "<=", ">", ">="].includes(op)) {
        const pred = { "==": "oeq", "!=": "one", "<": "olt", "<=": "ole", ">": "ogt", ">=": "oge" }[op];
        this.emit(`${t2} = fcmp ${pred} double ${lv.op}, ${rv.op}`);
        return { ty: "bool", op: t2 };
      }
      this.fail(loc, `operator \`${op}\``);
      return null;
    }
    if (l.ty === "bool" || r.ty === "bool") {
      if (op === "==" || op === "!=") {
        const t2 = this.fresh("t");
        this.emit(`${t2} = icmp ${op === "==" ? "eq" : "ne"} i1 ${l.op}, ${r.op}`);
        return { ty: "bool", op: t2 };
      }
      if (op === "&&" || op === "||") {
        const t2 = this.fresh("t");
        this.emit(`${t2} = ${op === "&&" ? "and" : "or"} i1 ${l.op}, ${r.op}`);
        return { ty: "bool", op: t2 };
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
      const instr = op === "/" ? unsigned ? "udiv" : "sdiv" : unsigned ? "urem" : "srem";
      this.emit(`${t} = ${instr} i64 ${l.op}, ${r.op}`);
      return { ty: "i64", op: t, nonneg: true };
    }
    if (["+", "-", "*"].includes(op)) {
      const ins = { "+": "add", "-": "sub", "*": "mul" }[op];
      this.emit(`${t} = ${ins} nsw i64 ${l.op}, ${r.op}`);
      const nonneg = op === "-" ? false : l.nonneg === true && r.nonneg === true;
      return { ty: "i64", op: t, nonneg };
    }
    if (["==", "!=", "<", "<=", ">", ">="].includes(op)) {
      const pred = { "==": "eq", "!=": "ne", "<": "slt", "<=": "sle", ">": "sgt", ">=": "sge" }[op];
      this.emit(`${t} = icmp ${pred} i64 ${l.op}, ${r.op}`);
      return { ty: "bool", op: t };
    }
    this.fail(loc, `operator \`${op}\``);
    return null;
  }
  emitBuiltin(e) {
    if (e.name === "print" || e.name === "println" || e.name === "std.io.print" || e.name === "std.io.println") {
      return this.printCall(e.args, e.loc);
    }
    if (e.name === "len") {
      if (e.args.length !== 1) {
        this.fail(e.loc, `len with ${e.args.length} arguments`);
        return null;
      }
      const a = this.emitExpr(e.args[0]);
      if (!a) return null;
      if (a.ty === "str") return { ty: "i64", op: this.strLenOp(a.op) };
      if (tyIsList(a.ty)) return { ty: "i64", op: this.listLenOp(a.op) };
      this.fail(e.loc, `len of \`${a.ty}\``);
      return null;
    }
    if (e.name === "str") {
      if (e.args.length !== 1) {
        this.fail(e.loc, `str with ${e.args.length} arguments`);
        return null;
      }
      const a = this.emitExpr(e.args[0]);
      if (!a) return null;
      return this.toStringVal(a, e.loc);
    }
    this.fail(e.loc, `call \`${e.name}\``);
    return null;
  }
  emitListMethod(e) {
    const callee = e.callee;
    if (!callee || callee.kind !== "member") {
      this.fail(e.loc, `call \`${e.name}\``);
      return null;
    }
    const objTy = callee.object.ty;
    const suf = elemSuffix(objTy);
    if (!suf) {
      this.fail(e.loc, `list method \`${e.name}\` on \`${objTy}\``);
      return null;
    }
    const obj = this.emitExpr(callee.object);
    if (!obj) return null;
    const method = e.name.startsWith("list.") ? e.name.slice(5) : e.name;
    if (method === "len") return { ty: "i64", op: this.listLenOp(obj.op) };
    if (method === "push") {
      const a = this.emitExpr(e.args[0]);
      if (!a) return null;
      const val = this.coerce(a, tyListElem(objTy));
      this.pushElem(suf, obj.op, val);
      return { ty: "void", op: "" };
    }
    if (method === "pop") return this.popElem(suf, obj.op);
    this.fail(e.loc, `list method \`${method}\``);
    return null;
  }
  emitExpr(e) {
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
        if (!v) {
          this.fail(e.loc, `reference to \`${e.name}\``);
          return null;
        }
        const llTy = llvmType(v.ty);
        if (!llTy) {
          this.fail(e.loc, `reference to type \`${v.ty}\``);
          return null;
        }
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
          if (v.ty !== "bool") {
            this.fail(e.loc, `unary \`!\` on \`${v.ty}\``);
            return null;
          }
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
          if (!callee) {
            this.fail(e.loc, `call \`${e.name}\``);
            return null;
          }
          const retTy = llvmType(callee.returnType);
          if (!retTy) {
            this.fail(e.loc, `return type \`${callee.returnType}\``);
            return null;
          }
          const argOps = [];
          for (let i = 0; i < e.args.length; i++) {
            const a = this.emitExpr(e.args[i]);
            if (!a) return null;
            const p = callee.params[i];
            const want = p?.ty ?? a.ty;
            const wantLl = llvmType(want);
            if (!wantLl) {
              this.fail(e.loc, `parameter type \`${want}\``);
              return null;
            }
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
        if (!suf) {
          this.fail(e.loc, `index of \`${e.object.ty}\``);
          return null;
        }
        const obj = this.emitExpr(e.object);
        if (!obj) return null;
        const idxV = this.emitExpr(e.index);
        if (!idxV) return null;
        const idx = this.coerce(idxV, "i64");
        const safe = e.object.kind === "local" && e.index.kind === "local" && this.safeIndex.has(`${e.index.name}|${e.object.name}`);
        return this.loadElem(suf, obj.op, idx.op, !safe);
      }
      case "array": {
        const suf = elemSuffix(e.ty);
        if (!suf) {
          this.fail(e.loc, `list type \`${e.ty}\``);
          return null;
        }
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
};
function sig(fn) {
  const ret = llvmType(fn.returnType) ?? "i64";
  const ps = fn.params.map((p, i) => `${llvmType(p.ty) ?? "i64"} %a${i}`);
  return `${ret} ${llName(fn.name)}(${ps.join(", ")})`;
}
var RUNTIME_DECLS = [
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
  "declare void @n_list_pop_fail() #1"
];
var RT_HELPERS = `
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
function lowerToLlvm(mod, opts = {}) {
  const file = opts.file ?? "<input>";
  const ctx = { file, diags: [], moduleFns: /* @__PURE__ */ new Map(), strIds: /* @__PURE__ */ new Map(), globals: [] };
  const byName = ctx.moduleFns;
  for (const f of mod.functions) if (!byName.has(f.name)) byName.set(f.name, f);
  const body = [];
  const externDecls = [];
  const declared = /* @__PURE__ */ new Set();
  for (const fn of mod.functions) {
    if (!llvmType(fn.returnType)) {
      ctx.diags.push({
        code: "E160",
        severity: "error",
        message: `The LLVM backend does not support return type \`${fn.returnType}\` yet.`,
        file,
        line: fn.loc.line || 1,
        column: fn.loc.col || 1,
        phase: "build",
        fix: "Build with the C backend (`--target c`) or use `--emit c`."
      });
      continue;
    }
    for (const p of fn.params) {
      if (!llvmType(p.ty)) {
        ctx.diags.push({
          code: "E160",
          severity: "error",
          message: `The LLVM backend does not support parameter type \`${p.ty}\` yet.`,
          file,
          line: fn.loc.line || 1,
          column: fn.loc.col || 1,
          phase: "build",
          fix: "Build with the C backend (`--target c`) or use `--emit c`."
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
      const p = fn.params[i];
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
  const out = [];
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

// compiler/src/migrate.ts
var MIGRATE_EDITIONS = ["0.1", "0.2"];
var OP_SUFFIX = {
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "div",
  "%": "mod",
  "==": "eq",
  "!=": "ne",
  "<": "lt",
  "<=": "le",
  ">": "gt",
  ">=": "ge"
};
var Source = class {
  text;
  starts = [0];
  constructor(text) {
    this.text = text;
    for (let i = 0; i < text.length; i++) if (text[i] === "\n") this.starts.push(i + 1);
  }
  offset(line, col) {
    const base = this.starts[line - 1] ?? 0;
    return Math.min(this.text.length, base + Math.max(0, col - 1));
  }
  locStart(loc) {
    return this.offset(loc.line, loc.col);
  }
  lineStart(pos) {
    let i = pos;
    while (i > 0 && this.text[i - 1] !== "\n") i--;
    return i;
  }
  indentAt(pos) {
    const ls = this.lineStart(pos);
    const m = /^[ \t]*/.exec(this.text.slice(ls));
    return m ? m[0] : "";
  }
  lineOf(pos) {
    let lo = 0, hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = lo + hi + 1 >> 1;
      if (this.starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
};
function collapse(s) {
  return s.replace(/\s+/g, " ").trim();
}
function clip(s, n = 140) {
  const c = collapse(s);
  return c.length > n ? c.slice(0, n - 3) + "..." : c;
}
function matchDelim(text, openPos, open, close) {
  let depth = 0;
  let i = openPos;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      i++;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          i++;
          break;
        }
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
function skipTrivia(text, pos) {
  let i = pos;
  while (i < text.length) {
    const ch = text[i];
    if (ch === " " || ch === "	" || ch === "\r" || ch === "\n") {
      i++;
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
    break;
  }
  return i;
}
function tokenEnd(text, pos) {
  if (text[pos] === '"') {
    let i2 = pos + 1;
    while (i2 < text.length) {
      if (text[i2] === "\\") {
        i2 += 2;
        continue;
      }
      if (text[i2] === '"') return i2 + 1;
      i2++;
    }
    return text.length;
  }
  let i = pos;
  while (i < text.length && /[A-Za-z0-9_.]/.test(text[i])) i++;
  return i;
}
function exprStart(src, e) {
  switch (e.kind) {
    case "member":
      return exprStart(src, e.object);
    case "call":
      return exprStart(src, e.callee);
    case "index":
      return exprStart(src, e.object);
    case "binary":
      return exprStart(src, e.left);
    case "unary":
      return src.locStart(e.loc);
    case "structInit":
      return src.locStart(e.nameLoc);
    case "array":
      return src.locStart(e.loc);
    default:
      return src.locStart(e.loc);
  }
}
function exprEnd(src, e) {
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
function applyEdits(text, edits) {
  if (edits.length === 0) return text;
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) continue;
    out += text.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + text.slice(pos);
}
function hasErrors(diags) {
  return diags.some((d) => d.severity === "error");
}
function walkExpr(e, fn) {
  fn(e);
  switch (e.kind) {
    case "member":
      walkExpr(e.object, fn);
      break;
    case "call":
      walkExpr(e.callee, fn);
      for (const a of e.args) walkExpr(a, fn);
      break;
    case "index":
      walkExpr(e.object, fn);
      walkExpr(e.index, fn);
      break;
    case "binary":
      walkExpr(e.left, fn);
      walkExpr(e.right, fn);
      break;
    case "unary":
      walkExpr(e.expr, fn);
      break;
    case "structInit":
      for (const f of e.fields) walkExpr(f.value, fn);
      break;
    case "array":
      for (const it of e.items) walkExpr(it, fn);
      break;
    default:
      break;
  }
}
function walkStmt(s, fn, exprFn) {
  fn(s);
  switch (s.kind) {
    case "let":
      if (s.value) walkExpr(s.value, exprFn);
      break;
    case "assign":
      walkExpr(s.target, exprFn);
      walkExpr(s.value, exprFn);
      break;
    case "expr":
      walkExpr(s.expr, exprFn);
      break;
    case "return":
      if (s.value) walkExpr(s.value, exprFn);
      break;
    case "if":
      walkExpr(s.cond, exprFn);
      walkBlock(s.then, fn, exprFn);
      if (s.else) {
        if (s.else.kind === "block") walkBlock(s.else, fn, exprFn);
        else walkStmt(s.else, fn, exprFn);
      }
      break;
    case "while":
      walkExpr(s.cond, exprFn);
      walkBlock(s.body, fn, exprFn);
      break;
    case "forRange":
      walkExpr(s.start, exprFn);
      walkExpr(s.end, exprFn);
      walkBlock(s.body, fn, exprFn);
      break;
    case "forEach":
      walkExpr(s.iterable, exprFn);
      walkBlock(s.body, fn, exprFn);
      break;
    case "fail":
      if (s.value) walkExpr(s.value, exprFn);
      break;
    case "block":
    case "unchecked":
    case "arena":
      walkBlock(s.body, fn, exprFn);
      break;
    case "defer":
      walkStmt(s.stmt, fn, exprFn);
      break;
    default:
      break;
  }
}
function walkBlock(b, fn, exprFn) {
  for (const s of b.stmts) walkStmt(s, fn, exprFn);
}
function analyzeFeatures(program, sema) {
  const counts = /* @__PURE__ */ new Map();
  const add = (name, n = 1) => {
    counts.set(name, (counts.get(name) ?? 0) + n);
  };
  const builtins = /* @__PURE__ */ new Set();
  const typeHasList = (t) => {
    if (!t) return false;
    if (tyIsList(t)) return true;
    return t.includes("[");
  };
  const visitFunc = (d) => {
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
      case "func":
        visitFunc(d);
        break;
      case "struct": {
        add("structs");
        for (const m of d.methods) visitFunc(m);
        for (const p of d.properties ?? []) {
          add("properties");
          if (p.hasGet) add("property get blocks");
          if (p.setBody) add("property set blocks");
          if (p.getBody) walkBlock(p.getBody, () => {
          }, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") {
              const r = sema.callRes.get(e);
              if (r?.kind === "builtin") builtins.add(r.name);
            }
          });
          if (p.setBody) walkBlock(p.setBody, () => {
          }, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") {
              const r = sema.callRes.get(e);
              if (r?.kind === "builtin") builtins.add(r.name);
            }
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
          if (p.getBody) walkBlock(p.getBody, () => {
          }, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") {
              const r = sema.callRes.get(e);
              if (r?.kind === "builtin") builtins.add(r.name);
            }
          });
          if (p.setBody) walkBlock(p.setBody, () => {
          }, (e) => {
            if (e.kind === "binary" && e.op === "+" && sema.exprTy.get(e) === "str") add("text joins");
            if (e.kind === "call") {
              const r = sema.callRes.get(e);
              if (r?.kind === "builtin") builtins.add(r.name);
            }
          });
          if (typeHasList(p.ty)) add("list types");
        }
        for (const f of d.fields) if (typeHasList(f.ty)) add("list types");
        break;
      }
      case "enum":
        add("enums");
        break;
      case "test": {
        add("tests");
        walkBlock(d.body, (st) => {
          if (st.kind === "fail") {
            if (st.value && st.value.kind === "str") add("string failures (deprecated in edition 0.2)");
            else if (st.value && st.value.kind === "ident") add("named failures (fail Name)");
          }
        }, (e) => {
          if (e.kind === "call") {
            const r = sema.callRes.get(e);
            if (r?.kind === "builtin") builtins.add(r.name);
          }
        });
        break;
      }
      case "settings":
        add("settings blocks");
        break;
      case "edition":
        break;
      case "import":
        add("imports");
        break;
      case "fileNeeds":
        add("file effects (needs/fails)");
        break;
    }
  }
  const features = [];
  const needs = "Noctis 0.1.0 (edition 0.1 and 0.2)";
  for (const [name, count] of counts) features.push({ name, count, needs });
  return { features, builtins: [...builtins].sort() };
}
function buildNameMaps(program) {
  const propNames = /* @__PURE__ */ new Map();
  const opNames = /* @__PURE__ */ new Map();
  for (const d of program.decls) {
    if (d.kind !== "struct" && d.kind !== "class") continue;
    const used = /* @__PURE__ */ new Set();
    for (const m of d.methods) if (!m.name.startsWith("operator")) used.add(m.name);
    const unique = (base) => {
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
        hasSet: !!p.setBody
      });
    }
    const ops = /* @__PURE__ */ new Map();
    for (const m of d.methods) {
      if (!m.name.startsWith("operator")) continue;
      const op = m.name.slice("operator".length);
      ops.set(op, unique(`op_${OP_SUFFIX[op] ?? "op"}`));
    }
    if (ops.size) opNames.set(d.name, ops);
  }
  return { propNames, opNames };
}
function loweredOperatorName(ctx, ty, op) {
  let cur = ty;
  const seen = /* @__PURE__ */ new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const m = ctx.opNames.get(cur);
    if (m?.has(op)) return m.get(op);
    const cls = ctx.sema.classes.get(cur);
    cur = cls?.parent ?? null;
  }
  return null;
}
function isSimpleReceiver(text) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(text.trim());
}
function findPropInfo(ctx, e) {
  if (e.kind !== "member") return null;
  const r = ctx.sema.memberRes.get(e);
  if (!r || r.kind !== "prop") return null;
  const info = ctx.propNames.get(`${r.owner}.${r.prop}`);
  if (!info) return null;
  return { owner: r.owner, prop: r.prop, ...info };
}
function renderExpr(ctx, e) {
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
        const obj2 = renderExpr(ctx, e.object);
        return { text: `${obj2.text}.${prop.get}()`, changed: true, line };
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
          const l2 = renderExpr(ctx, e.left);
          const r2 = renderExpr(ctx, e.right);
          return { text: `${l2.text}.${method}(${r2.text})`, changed: true, line };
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
function collectExprEdits(ctx, e) {
  const src = ctx.src;
  const start = exprStart(src, e);
  const end = exprEnd(src, e);
  const line = src.lineOf(start);
  const raw = src.text.slice(start, end);
  const push = (edit, r) => {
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
      const method = loweredOperatorName(ctx, lt, e.op);
      const r = renderExpr(ctx, e);
      ctx.edits.push({
        start,
        end,
        text: r.text,
        kind: `operator \`${e.op}\` to plain call \`${method}\``
      });
      return true;
    }
    let changed2 = false;
    if (collectExprEdits(ctx, e.left)) changed2 = true;
    if (collectExprEdits(ctx, e.right)) changed2 = true;
    return changed2;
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
function addChange(ctx, kind, start, end, next, unsure) {
  ctx.changes.push({
    line: ctx.src.lineOf(start),
    kind,
    old: clip(ctx.src.text.slice(start, end)),
    next: clip(next),
    unsure
  });
}
function withUnsureComment(ctx, start, replacement, reason) {
  const indent = ctx.src.indentAt(start);
  return `// migrate (unsure): ${reason}
${indent}${replacement}`;
}
function collectStmtEdits(ctx, s) {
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
              help: "Add a set block before lowering, or change the assignment by hand."
            });
            return;
          }
          const next2 = `${objText}.${prop.set}(${valText})`;
          ctx.edits.push({ start, end, text: next2, kind: `property write \`${prop.prop}\` to \`${prop.set}\` call`, noted: true });
          addChange(ctx, `property write \`${prop.prop}\` to \`${prop.set}\` call`, start, end, next2);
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
            help: "Add both get and set blocks before lowering, or change the assignment by hand."
          });
          return;
        }
        const baseOp = s.op.slice(0, -1);
        const next = `${objText}.${prop.set}(${objText}.${prop.get}() ${baseOp} ${valText})`;
        let unsure;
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
    case "block":
    case "unchecked":
    case "arena":
      collectBlockEdits(ctx, s.body);
      return;
    case "defer":
      collectStmtEdits(ctx, s.stmt);
      return;
    default:
      return;
  }
}
function collectBlockEdits(ctx, b) {
  for (const s of b.stmts) collectStmtEdits(ctx, s);
}
function walkFuncEdits(ctx, d) {
  collectBlockEdits(ctx, d.body);
}
function setEditionRule(target) {
  return {
    id: `edition-${target}`,
    description: `pin \`edition ${target}\` at the top of the file`,
    apply(ctx) {
      const src = ctx.src;
      const decl = ctx.program.decls.find((d) => d.kind === "edition");
      if (decl && decl.kind === "edition") {
        const start = src.locStart(decl.loc);
        const m = /^edition\s+[^\s]+/.exec(src.text.slice(start));
        const end = start + (m ? m[0].length : "edition".length);
        const current = src.text.slice(start, end);
        const next2 = `edition ${target}`;
        if (current !== next2) {
          ctx.edits.push({ start, end, text: next2, kind: "edition directive", noted: true });
          addChange(ctx, "edition directive", start, end, next2);
        }
        return;
      }
      const next = `edition ${target}

`;
      ctx.edits.push({ start: 0, end: 0, text: next, kind: "edition directive added", noted: true });
      addChange(ctx, "edition directive added", 0, 0, `edition ${target}`);
    }
  };
}
function lowerPropertiesRule() {
  return {
    id: "property-methods",
    description: "lower properties to explicit get_/set_ methods and rewrite reads and writes",
    apply(ctx) {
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
          const info = ctx.propNames.get(`${d.name}.${p.name}`);
          const indent = src.indentAt(propStart);
          const bodyInner = (b, open) => {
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
          const methods = [];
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
          const next = methods.join(`
${indent}`);
          ctx.edits.push({ start: propStart, end: propEnd, text: next, kind: `property \`${p.name}\` to methods`, noted: true });
          addChange(ctx, `property \`${p.name}\` on \`${d.name}\` to get/set methods`, propStart, propEnd, next);
        }
      }
    }
  };
}
function lowerOperatorsRule() {
  return {
    id: "operator-calls",
    description: "lower overloaded operators to plain method calls",
    apply(ctx) {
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
    }
  };
}
function deriveFailureName(text, used) {
  const words = text.match(/[A-Za-z0-9]+/g) ?? [];
  let base = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  if (!base || !/^[A-Za-z_]/.test(base)) base = "Failure";
  let name = base;
  let n = 2;
  while (used.has(name)) name = `${base}${n++}`;
  used.add(name);
  return name;
}
function failsInsertion(src, d, names) {
  const bodyOpen = src.locStart(d.body.loc);
  if (names.length === 0) return null;
  const declStart = src.locStart(d.loc);
  const header = src.text.slice(declStart, bodyOpen);
  const failsIdx = header.search(/\bfails\b/);
  if (failsIdx < 0) {
    const before2 = src.text[bodyOpen - 1] ?? "";
    const lead = before2 === " " || before2 === "	" || before2 === "\n" ? "" : " ";
    return { start: bodyOpen, end: bodyOpen, text: `${lead}fails ${names.join(", ")} ` };
  }
  const absFails = declStart + failsIdx;
  const afterFails = skipTrivia(src.text, absFails + "fails".length);
  if (src.text[afterFails] === "{") {
    const close = matchDelim(src.text, afterFails, "{", "}");
    return { start: close, end: close, text: `, ${names.join(", ")} ` };
  }
  const before = src.text[bodyOpen - 1] ?? "";
  const sep = before === " " || before === "	" || before === "\n" ? ", " : ", ";
  return { start: bodyOpen, end: bodyOpen, text: `${sep}${names.join(", ")} ` };
}
function upFailStringRule() {
  return {
    id: "fail-named",
    description: 'rewrite `fail "text"` to a named failure (`fails Name`, `fail Name`); marked unsure because the stderr text changes',
    apply(ctx) {
      const src = ctx.src;
      const used = /* @__PURE__ */ new Set();
      for (const d of ctx.program.decls) {
        if (d.kind === "func") for (const f of d.fails) used.add(f);
        if (d.kind === "struct" || d.kind === "class") for (const m of d.methods) for (const f of m.fails) used.add(f);
        if (d.kind === "fileNeeds") for (const f of d.fails) used.add(f);
      }
      const byText = /* @__PURE__ */ new Map();
      const nameFor = (text) => {
        let n = byText.get(text);
        if (!n) {
          n = deriveFailureName(text, used);
          byText.set(text, n);
        }
        return n;
      };
      const handleFunc = (d) => {
        const newNames = [];
        const existing = new Set(d.fails);
        const processBlock = (b) => {
          walkBlock(b, (st) => {
            if (st.kind !== "fail" || !st.value || st.value.kind === "ident") return;
            if (st.value.kind !== "str") {
              ctx.cannotLower.push({
                line: src.lineOf(src.locStart(st.loc)),
                feature: "dynamic fail (the message is not a string literal)",
                help: "Replace it with a named failure by hand: add `fails Name` to the function header and write `fail Name`."
              });
              return;
            }
            const msg = st.value.value;
            const name = nameFor(msg);
            if (!existing.has(name)) {
              existing.add(name);
              newNames.push(name);
            }
            const start = src.locStart(st.loc);
            const end = exprEnd(src, st.value);
            const reason = `failure name \`${name}\` was derived from the message text; the stderr message changes from "${msg}" to "fail: ${name}". Check this spot.`;
            const replacement = withUnsureComment(ctx, start, `fail ${name}`, reason);
            ctx.edits.push({ start, end, text: replacement, kind: `string fail to named failure \`${name}\``, unsure: reason, noted: true });
            addChange(ctx, "string fail to named failure", start, end, `fail ${name}`, reason);
            ctx.unsure.push({ line: src.lineOf(start), reason });
          }, () => {
          });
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
              const fake = { kind: "func", name: `${d.name}.${p.name}.get`, params: [], returnType: p.ty, needs: [], fails: [], body: p.getBody, loc: p.loc, isPublic: true, isExport: false, isExtern: false, strict: true, isMethod: true, owner: d.name };
              handleFunc(fake);
            }
            if (p.setBody) {
              const fake = { kind: "func", name: `${d.name}.${p.name}.set`, params: [], returnType: "void", needs: [], fails: [], body: p.setBody, loc: p.loc, isPublic: true, isExport: false, isExtern: false, strict: true, isMethod: true, owner: d.name };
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
                help: "Replace it with a named failure by hand: write `fail Name` inside a lenient test block."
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
          }, () => {
          });
        }
      }
    }
  };
}
var REWRITE_RULES = {
  "0.1->0.1": [setEditionRule("0.1")],
  "0.2->0.2": [setEditionRule("0.2"), upFailStringRule()],
  "0.2->0.1": [setEditionRule("0.1"), lowerPropertiesRule(), lowerOperatorsRule()],
  "0.1->0.2": [setEditionRule("0.2"), upFailStringRule()]
};
var REWRITE_RULE_TABLE = Object.fromEntries(
  Object.entries(REWRITE_RULES).map(([pair, rules]) => [pair, rules.map((r) => ({ id: r.id, description: r.description }))])
);
function emitStructuralEdits(ctx) {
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
function applyChangesToEdits(ctx) {
  for (const e of ctx.edits) {
    if (e.noted) continue;
    addChange(ctx, e.kind, e.start, e.end, e.text, e.unsure);
    e.noted = true;
  }
}
function migrateSource(text, opts) {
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
      note: ""
    };
  }
  const parsed = parse(text, file);
  const program = parsed.program;
  const editionDecl = program.decls.find((d) => d.kind === "edition");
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
      note: "The file has errors; migrate did not rewrite it. Fix the errors first."
    };
  }
  const src = new Source(text);
  const { propNames, opNames } = buildNameMaps(program);
  const ctx = {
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
    fromDeclared: fromEdition
  };
  const pair = `${fromEffective}->${to}`;
  const rules = REWRITE_RULES[pair] ?? [];
  const needStructural = rules.some((r) => r.id === "property-methods" || r.id === "operator-calls" || r.id === "fail-named");
  if (rules.some((r) => r.id === "property-methods" || r.id === "operator-calls")) emitStructuralEdits(ctx);
  const ordered = [...rules].sort((a, b) => rank(a.id) - rank(b.id));
  for (const rule of ordered) rule.apply(ctx);
  applyChangesToEdits(ctx);
  const seen = /* @__PURE__ */ new Set();
  const uniqueEdits = [];
  for (const e of ctx.edits) {
    const k = `${e.start}:${e.end}:${e.kind}`;
    if (seen.has(k)) continue;
    seen.add(k);
    uniqueEdits.push(e);
  }
  const output = applyEdits(text, uniqueEdits);
  void needStructural;
  const changed = output !== text;
  const note = changed ? `Wrote a rewrite toward edition ${to}. The result may not be trusted as it is. Review the diff (git diff) or the backup, and run your own tests and checks. Even when check and tests pass, a pass is not proof that the program still does what it did.` : `No rewrite was needed for edition ${to}.`;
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
    note
  };
}
function rank(id) {
  switch (id) {
    case "property-methods":
      return 1;
    case "operator-calls":
      return 2;
    case "edition-0.1":
    case "edition-0.2":
      return 3;
    case "fail-named":
      return 4;
    default:
      return 5;
  }
}

// compiler/src/index.ts
function hasErrors2(diags) {
  return diags.some((d) => d.severity === "error");
}
function compile(source, options = {}) {
  const target = options.target ?? "check";
  const file = options.file ?? "<input>";
  const parsed = parse(source, file);
  if (hasErrors2(parsed.diagnostics)) {
    return { ok: false, diagnostics: parsed.diagnostics };
  }
  const sema = analyze(parsed.program, { lint: options.lint });
  let diagnostics = [...parsed.diagnostics, ...sema.diags];
  if (hasErrors2(diagnostics)) {
    return { ok: false, diagnostics, sema };
  }
  if (target === "ir") {
    const ir = buildTypedIr(parsed.program, sema);
    return { ok: true, diagnostics, ir, sema };
  }
  if (target === "llvm") {
    const ir = buildTypedIr(parsed.program, sema);
    const lr = lowerToLlvm(ir, { file });
    diagnostics = [...diagnostics, ...lr.diagnostics];
    return { ok: !hasErrors2(diagnostics), diagnostics, ir, llvm: lr.ll, sema };
  }
  if (target === "c" || options.testMode) {
    const cgen = generateC(parsed.program, sema, { file, testMode: options.testMode });
    diagnostics = [...diagnostics, ...cgen.diagnostics];
    return { ok: !hasErrors2(diagnostics), diagnostics, c: cgen.code, sema };
  }
  if (target === "wasm") {
    const wgen = generateWasm(parsed.program, sema, { file });
    diagnostics = [...diagnostics, ...wgen.diagnostics];
    return { ok: !hasErrors2(diagnostics), diagnostics, wasm: wgen.wasm, sema };
  }
  return { ok: true, diagnostics, sema };
}

// compiler/src/runtime_llvm.ts
var LLVM_RUNTIME_C = `/* Noctis LLVM backend runtime shim: failure exits and process entry. */
#include <stdio.h>
#include <stdlib.h>

static void n_fail_msg(const char *msg) __attribute__((noreturn));
static void n_fail_msg(const char *msg) {
  fprintf(stderr, "noctis: %s\\n", msg);
  exit(1);
}
void n_div_fail(void) { n_fail_msg("division by zero"); }
void n_mod_fail(void) { n_fail_msg("modulo by zero"); }
void n_oom(void) { n_fail_msg("out of memory"); }
void n_list_oob_fail(void) { n_fail_msg("list index out of range"); }
void n_list_pop_fail(void) { n_fail_msg("pop from an empty list"); }

/* ---- process entry: the Noctis main function is lowered as __noctis_main ---- */
extern void __noctis_main(void);
int main(void) {
  __noctis_main();
  return 0;
}
`;

// compiler/src/project.ts
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { createHash } from "node:crypto";
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}
function displayPath(p) {
  const rel = relative(process.cwd(), p);
  return rel && !rel.startsWith("..") ? rel : p;
}
function loadProject(entryPath) {
  let entryAbs = resolve(entryPath);
  if (!existsSync(entryAbs) && !entryPath.endsWith(".noct")) {
    const withExt = resolve(entryPath + ".noct");
    if (existsSync(withExt)) entryAbs = withExt;
  }
  const files = [];
  const diagnostics = [];
  const seen = /* @__PURE__ */ new Map();
  const sources = {};
  const load = (abs, stack, from) => {
    if (stack.includes(abs)) {
      diagnostics.push(diag("E061", `Import cycle: \`${from?.imp ?? abs}\` is already being loaded.`, from?.loc ?? { line: 1, col: 1, endCol: 1, file: displayPath(abs) }, "Remove one of the imports in the cycle.", "parse"));
      return null;
    }
    const already = seen.get(abs);
    if (already) return already;
    let source;
    try {
      if (!existsSync(abs) || statSync(abs).isDirectory()) throw new Error("missing");
      source = readFileSync(abs, "utf8");
    } catch {
      diagnostics.push(diag("E060", `Cannot read file \`${displayPath(abs)}\`.`, from?.loc ?? { line: 1, col: 1, endCol: 1, file: displayPath(abs) }, from ? `Check the import path \`${from.imp}\` relative to this file.` : "Check the file path.", "parse"));
      return null;
    }
    const shown = displayPath(abs);
    const parsed = parse(source, shown);
    diagnostics.push(...parsed.diagnostics);
    sources[shown] = source;
    const file = { path: shown, abs, source, program: parsed.program, decls: [] };
    seen.set(abs, file);
    const nextStack = [...stack, abs];
    for (const d of parsed.program.decls) {
      if (d.kind !== "import") {
        file.decls.push(d);
        continue;
      }
      let cand = resolve(dirname(abs), d.path);
      if (!existsSync(cand) && !cand.endsWith(".noct")) {
        const withExt = cand + ".noct";
        if (existsSync(withExt)) cand = withExt;
      }
      load(cand, nextStack, { loc: d.loc, imp: d.path });
    }
    files.push(file);
    return file;
  };
  if (!existsSync(entryAbs)) {
    diagnostics.push(diag("E060", `Cannot find the file \`${displayPath(entryAbs)}\`.`, { line: 1, col: 1, endCol: 1, file: displayPath(entryAbs) }, "Check the file name, or create it with `noctis new`.", "parse"));
    return { entry: displayPath(entryAbs), files, program: { decls: [] }, diagnostics, sources };
  }
  load(entryAbs, []);
  const decls = [];
  for (const f of files) {
    if (resolve(f.abs) !== entryAbs) decls.push(...f.decls);
  }
  const entryFile = seen.get(entryAbs);
  if (entryFile) decls.push(...entryFile.decls);
  return {
    entry: displayPath(entryAbs),
    files,
    program: { decls, file: displayPath(entryAbs) },
    diagnostics,
    sources
  };
}
function projectHash(project) {
  const parts = Object.keys(project.sources).sort().map((k) => k + "\0" + project.sources[k]);
  return sha256(parts.join("\0"));
}

// compiler/src/guide.ts
var GUIDE = String.raw`Noctis 0.1 guide
================

Noctis has two styles in one language. Plain code has no type names and no
setup. Typed code adds types, effects, and memory rules. You can mix both in
one file.

1. Hello
--------

    main {
        greet("Night")
    }

    greet(name) {
        print("hi", name)
    }

Run it:

    noctis run hello.noct

~print~ takes any number of values and prints them on one line.

2. Typed code
-------------

    needs Console

    fn greet(name: str) -> void needs Console {
        let msg: str = "hi " + name
        std.io.print(mut msg)
    }

Types: i64 (whole number), f64 (decimal number), bool, str (text), cstr
(text for C), void, [T] (list of T), and the names of your structs and
classes. Other names: int, float, string, text, boolean are accepted as
aliases.

Functions that use ~fn~, types, or ~needs~ are strict. A strict function
must list every effect it uses. Plain functions are lenient, so beginners
do not write effect lists.

Effects:
    Console     print, println, input
    FileSystem  std.fs.read, std.fs.write, std.fs.exists
    Env         std.cli.args, std.env.get
    Clock       std.time.now_ms, std.time.sleep
    Random      std.random.next

~fails Name~ works like ~needs~: a strict caller must list the same failure.
~fail "message"~ and ~fail ErrorName~ stop the program with a message in 0.1.

3. Values and variables
-----------------------

    let n = 42            // i64
    let x: f64 = 1.5      // f64
    let ok = true         // bool
    let name = "Night"    // str
    const limit = 10      // cannot be assigned again

Numbers convert to f64 where a float is needed. Use ~str(x)~, ~int(x)~,
~float(x)~ for other conversions. Text joins with ~+~:

    let label = "count: " + 3

~mut~ marks a value at a call. ~move x~ hands a variable over; using it
again is an error.

4. Control flow
---------------

    if n > 10 {
        print("big")
    } else if n == 10 {
        print("ten")
    } else {
        print("small")
    }

    let i = 0
    while i < 3 {
        print(i)
        i += 1
    }

    for i in 0..5 {       // 0, 1, 2, 3, 4
        print(i)
    }

    for value in items {  // walk a list
        print(value)
    }

~break~ leaves the loop. ~continue~ goes to the next step.

5. Functions
------------

    fn add(a: i64, b: i64) -> i64 {
        return a + b
    }

    double(2) {           // plain style, types are inferred
        return 2 * 2
    }

6. Structs (value types)
------------------------

    struct Vec2 {
        x: f64
        y: f64

        fn length(self) -> f64 {
            return std.math.sqrt(self.x * self.x + self.y * self.y)
        }
    }

    let p = Vec2 { x: 3.0, y: 4.0 }
    print(p.x, p.length())    // 3 5

Struct values copy on assignment. Fields you leave out of a literal
start at zero.

7. Classes (reference types)
----------------------------

    class Animal {
        name: str

        fn new(name: str) {
            self.name = name
        }

        fn speak(self) -> str {
            return "..."
        }
    }

    class Dog extends Animal {
        fn new(name: str) {
            self.name = name
        }

        fn speak(self) -> str {
            return self.name + " says woof"
        }
    }

    let a: Animal = Dog("Rex")
    print(a.speak())          // Rex says woof

Classes have single inheritance, virtual methods, and a ~new~ constructor.
Make a value with ~Dog("Rex")~. A zero-argument base ~new~ runs
automatically. Methods use the fields of ~self~ directly or through
~self.field~. Overrides must have the same number of parameters.

8. Lists and text
-----------------

    let xs: [i64] = [1, 2, 3]
    xs.push(4)
    print(xs.len(), xs[0], xs.pop())   // 4 1 4

    let name = "Night"
    print(name.len(), name[0])         // 5 N

Lists hold i64, f64, bool, str, or class values. Lists of struct values
are not supported in 0.1.

9. Standard functions
---------------------

Built in:
    print(...)          print values and a new line
    len(x)              length of text or a list
    str(x), int(x), float(x)
    assert(cond)        stop if cond is false
    assert(cond, msg)   stop with a message
    input()             read one line from the keyboard

    std.io.print(...), std.io.println(...), std.io.input()
    std.fs.read(path) -> str
    std.fs.write(path, text) -> bool
    std.fs.exists(path) -> bool
    std.cli.args() -> [str]
    std.env.get(name) -> str
    std.time.now_ms() -> i64
    std.time.sleep(ms)
    std.date.now_ms() -> i64
    std.date.format(ms, "YYYY-MM-DD HH:mm:SS") -> str
    std.date.parse("2027-01-02 06:50:00") -> i64
    std.path.join(a, b), dirname(p), basename(p), ext(p) -> str
    std.str.split(text, sep) -> [str]
    std.str.trim, upper, lower -> str
    std.str.contains(text, sub), starts_with, ends_with -> bool
    std.str.replace(text, from, to) -> str
    std.map.new() -> Map
    std.map.set(m, key, text), set_i64(m, key, n)
    std.map.get(m, key, default) -> str, get_i64(m, key, default) -> i64
    std.map.has(m, key), delete(m, key) -> bool
    std.map.keys(m) -> [str], len(m) -> i64
    std.log.info(text), std.log.warn(text), std.log.error(text)
    std.random.next() -> i64
    std.math.sqrt, floor, ceil, sin, cos, pow, abs, min, max

Not in 0.1 (on the roadmap): maps, JSON, HTTP, dates, regex, SQLite,
logging, paths, audio, window, and UI helpers.

10. Tests
---------

    test "addition works" {
        assert(2 + 2 == 4)
    }

    noctis test            // runs tests, skips tests that cannot have changed

11. Memory
----------

Plain code uses a managed heap. The runtime has a conservative mark-sweep
collector: it scans the C stack and live objects for pointers, then frees
objects that nothing points to. Set NOCTIS_GC_STRESS=1 to collect on every
allocation. Set NOCTIS_GC_STATS=1 to print collection counts at exit.

Manual memory:

    let b = alloc(4)          // raw buffer of 4 slots
    defer free(b)             // free on block exit
    unchecked { b[0] = 7 }    // slot access needs unchecked
    let c = raw_alloc(2)      // raw_alloc(n) uses system memory
    raw_free(c)

Custom memory (top of file):

    settings gc { allocator: frame, frame_limit: 4096 }
    // allocators: default, frame, pool, custom, c
    // custom also needs: alloc: my_alloc, free: my_free
    // c needs linked C functions noctis_alloc and noctis_free

An arena block frees raw buffers made inside it:

    arena scratch { let b = alloc(2) }

~&~ and ~*~ in type positions are accepted but behave as plain values.
Manual and custom memory work on the C backend only.

12. C interop
-------------

Call C:

    extern "C" fn c_add(a: i64, b: i64) -> i64

    main {
        print(c_add(2, 3))
    }

Build with the C file:

    noctis build app.noct --link helper.c -o app

Export to C (the program has no main; build a library object or link a C
main):

    export fn add(a: i64, b: i64) -> i64 {
        return a + b
    }

    noctis build lib.noct --lib --link c_main.c -o app

Only i64, f64, bool, cstr, and void cross the C boundary. A str argument
converts to cstr automatically at the call.

13. Commands
------------

    noctis new <name> [--template cli|game|web]
    noctis check [files] [--json] [--lint] [--no-cache]
    noctis test [files] [--json] [--no-cache] [--force]
    noctis build <file> [-o out] [--emit c] [--target c|wasm] [--lib] [--link file.c]
    noctis run <file> [-- args...]
    noctis fmt [files] [--check]
    noctis lint [files] [--json]
    noctis fix [files]
    noctis doc [files]
    noctis explain <code>
    noctis guide
    noctis migrate
    noctis

~noctis~ with no arguments starts a small REPL. Each line runs on its own;
variables do not carry over.

~noctis check~ stores results in .noctis/cache.json. A file whose source
and imports did not change is reported as up to date in about a
millisecond. ~noctis test~ stores the result and dependency hash of every
test, so unchanged tests are skipped.

~noctis doc~ writes .noctis/codebase.md, a plain map of files, functions,
types, and tests for people and agents.

~noctis fmt~ is minimal in 0.1: it trims trailing spaces and extra blank
lines. It does not re-indent code.

14. Browser playground
----------------------

The website playground compiles a subset to WebAssembly: functions without
structs, classes, or lists; i64, f64, bool, and str values; print,
arithmetic, comparisons, if, while, for ranges, and calls. Text joins with
+ and standard library calls other than print are not in the playground
subset. Use the native build for the full language.

15. Limits in 0.1
-----------------

No interfaces or default methods, no generics, no
namespaces or traits, no packages from git yet (relative imports work), no
LSP, debugger, profiler, bind generator, game targets, Android, iOS, or
editor extensions. See docs/roadmap.md.
`.replace(/~/g, String.fromCharCode(96));

// compiler/src/cli.ts
var SKIP_DIRS = /* @__PURE__ */ new Set([".noctis", "node_modules", ".git", "dist", "target", "coverage", "site", "compiler", ".vite"]);
function hasErrors3(diags) {
  return diags.some((d) => d.severity === "error");
}
function formatDiag(d) {
  const file = d.file ?? "<input>";
  const col = d.column ?? 1;
  let s = `${file}:${d.line}:${col}: ${d.severity} ${d.code}: ${d.message}`;
  if (d.fix) s += `
  help: ${d.fix}`;
  return s;
}
function printDiags(diags) {
  for (const d of diags) process.stderr.write(formatDiag(d) + "\n");
}
function walkNoct(dir, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return acc;
  }
  entries.sort();
  for (const e of entries) {
    if (SKIP_DIRS.has(e)) continue;
    const p = dir === "." ? e : join(dir, e);
    let st;
    try {
      st = statSync2(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walkNoct(p, acc);
    else if (e.endsWith(FILE_EXT)) acc.push(p);
  }
  return acc;
}
function discoverTargets(args) {
  if (args.length) {
    const out = [];
    for (const a of args) {
      if (existsSync2(a) && statSync2(a).isDirectory()) out.push(...walkNoct(a));
      else out.push(a);
    }
    return out;
  }
  for (const cand of ["main.noct", "src/main.noct"]) if (existsSync2(cand)) return [cand];
  return walkNoct(".");
}
function runTool(cmd2, args, inherit = false) {
  const r = spawnSync(cmd2, args, inherit ? { stdio: "inherit" } : { encoding: "utf8" });
  const missing = !!(r.error && r.error.code === "ENOENT");
  return {
    status: r.status ?? -1,
    stdout: typeof r.stdout === "string" ? r.stdout : "",
    stderr: typeof r.stderr === "string" ? r.stderr : "",
    missing
  };
}
function buildNative(cCode, outPath, linkFiles, opt = 2) {
  const dir = mkdtempSync(join(tmpdir(), "noctis-"));
  try {
    const cfile = join(dir, "main.c");
    writeFileSync(cfile, cCode);
    const mainObj = join(dir, "main.o");
    let r = runTool("gcc", [`-O${opt}`, "-fno-strict-aliasing", "-std=gnu11", "-w", "-c", cfile, "-o", mainObj]);
    if (r.missing) return { ok: false, error: "gcc was not found. Install gcc to build native programs." };
    if (r.status !== 0) return { ok: false, error: r.stderr || "gcc failed to compile the generated C" };
    const objs = [mainObj];
    let cxx = false;
    for (let i = 0; i < linkFiles.length; i++) {
      const abs = resolve2(linkFiles[i]);
      if (!existsSync2(abs)) return { ok: false, error: `Link file not found: ${linkFiles[i]}` };
      const isCxx = /\.(cpp|cc|cxx)$/i.test(abs);
      if (isCxx) cxx = true;
      const obj = join(dir, `extra${i}.o`);
      const tool = isCxx ? "g++" : "gcc";
      const flags = isCxx ? [`-O${opt}`, "-std=gnu++17", "-w", "-c"] : [`-O${opt}`, "-std=gnu11", "-w", "-c"];
      const rr = runTool(tool, [...flags, abs, "-o", obj]);
      if (rr.missing) return { ok: false, error: `${tool} was not found.` };
      if (rr.status !== 0) return { ok: false, error: rr.stderr || `${tool} failed on ${linkFiles[i]}` };
      objs.push(obj);
    }
    const linker = cxx ? "g++" : "gcc";
    r = runTool(linker, [...objs, "-o", outPath, "-lm"]);
    if (r.status !== 0) return { ok: false, error: r.stderr || `${linker} failed to link` };
    return { ok: true, error: "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function hashFilesWith(absFiles, lintFlag) {
  const sorted = [...absFiles].sort();
  const parts = [];
  for (const f of sorted) {
    try {
      parts.push(resolve2(f) + "\0" + readFileSync2(f, "utf8"));
    } catch {
      return null;
    }
  }
  return sha256(parts.join("\0")) + (lintFlag ? "|lint" : "");
}
function loadCache() {
  try {
    const parsed = JSON.parse(readFileSync2(".noctis/cache.json", "utf8"));
    return { check: parsed.check ?? {}, tests: parsed.tests ?? {} };
  } catch {
    return { check: {}, tests: {} };
  }
}
function saveCache(c) {
  mkdirSync(".noctis", { recursive: true });
  writeFileSync(".noctis/cache.json", JSON.stringify(c, null, 2) + "\n");
}
function cmdCheck(args, lint) {
  let json = false, noCache = false;
  const files = [];
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--no-cache") noCache = true;
    else if (a === "--lint") lint = true;
    else if (a.startsWith("-")) {
      process.stderr.write(`${CLI_NAME}: unknown flag ${a}
`);
      return 2;
    } else files.push(a);
  }
  const targets = discoverTargets(files);
  if (targets.length === 0) {
    process.stderr.write(`${CLI_NAME}: no ${FILE_EXT} files found
`);
    return 1;
  }
  const cache = loadCache();
  const results = [];
  let anyFail = false, changed = false;
  for (const target of targets) {
    const t0 = performance.now();
    const key = target + (lint ? "|lint" : "");
    const cachedEntry = !noCache ? cache.check[key] : void 0;
    if (cachedEntry && cachedEntry.files) {
      const h = hashFilesWith(cachedEntry.files, lint);
      if (h !== null && h === cachedEntry.hash) {
        const dt2 = performance.now() - t0;
        results.push({ file: target, ok: cachedEntry.ok, cached: true, timeMs: dt2, diagnostics: cachedEntry.diagnostics });
        if (!cachedEntry.ok) anyFail = true;
        if (!json) {
          process.stdout.write(`${cachedEntry.ok ? "ok  " : "fail"} ${target} (up to date, ${dt2.toFixed(1)} ms)
`);
          printDiags(cachedEntry.diagnostics);
        }
        continue;
      }
    }
    const project = loadProject(target);
    const absFiles = [.../* @__PURE__ */ new Set([...project.files.map((f) => f.abs), resolve2(target)])].sort();
    const hash = hashFilesWith(absFiles, lint) ?? sha256(projectHash(project) + (lint ? "|lint" : ""));
    if (cachedEntry && cachedEntry.hash === hash) {
      const dt2 = performance.now() - t0;
      results.push({ file: target, ok: cachedEntry.ok, cached: true, timeMs: dt2, diagnostics: cachedEntry.diagnostics });
      if (!cachedEntry.ok) anyFail = true;
      if (!json) {
        process.stdout.write(`${cachedEntry.ok ? "ok  " : "fail"} ${target} (up to date, ${dt2.toFixed(1)} ms)
`);
        printDiags(cachedEntry.diagnostics);
      }
      continue;
    }
    const diags = [...project.diagnostics];
    if (!hasErrors3(diags)) {
      const sema = analyze(project.program, { lint });
      diags.push(...sema.diags);
    }
    const ok = !hasErrors3(diags);
    const dt = performance.now() - t0;
    if (!noCache) {
      cache.check[key] = { hash, ok, diagnostics: diags, files: absFiles };
      changed = true;
    }
    results.push({ file: target, ok, cached: false, timeMs: dt, diagnostics: diags });
    if (!ok) anyFail = true;
    if (!json) {
      const errs = diags.filter((d) => d.severity === "error").length;
      process.stdout.write(`${ok ? "ok  " : "fail"} ${target} (${dt.toFixed(1)} ms${ok ? "" : `, ${errs} error${errs === 1 ? "" : "s"}`})
`);
      printDiags(diags);
    }
  }
  if (changed && !noCache) saveCache(cache);
  if (json) process.stdout.write(JSON.stringify({ ok: !anyFail, files: results }, null, 2) + "\n");
  return anyFail ? 1 : 0;
}
function cmdLint(args) {
  return cmdCheck(args, true);
}
function declName(d) {
  if (d.kind === "func" || d.kind === "struct" || d.kind === "class" || d.kind === "enum") return d.name;
  return null;
}
function collectNames(node, out) {
  if (Array.isArray(node)) {
    for (const x of node) collectNames(x, out);
    return;
  }
  if (node && typeof node === "object") {
    const obj = node;
    if (typeof obj.name === "string") out.add(obj.name);
    for (const k of Object.keys(obj)) {
      if (k === "loc" || k === "nameLoc" || k === "file") continue;
      collectNames(obj[k], out);
    }
  }
}
function testDependencyHash(program, test) {
  const byName = /* @__PURE__ */ new Map();
  for (const d of program.decls) {
    const n = declName(d);
    if (n && !byName.has(n)) byName.set(n, d);
  }
  const included = /* @__PURE__ */ new Map();
  const queue = [];
  const seen = /* @__PURE__ */ new Set();
  const first = /* @__PURE__ */ new Set();
  collectNames(test.body, first);
  for (const n of first) queue.push(n);
  while (queue.length) {
    const n = queue.pop();
    if (seen.has(n)) continue;
    seen.add(n);
    const d = byName.get(n);
    if (!d) continue;
    included.set(n, d);
    const more = /* @__PURE__ */ new Set();
    collectNames(d, more);
    for (const m of more) if (!seen.has(m)) queue.push(m);
  }
  const parts = [...included.keys()].sort().map((k) => k + ":" + JSON.stringify(included.get(k)));
  return sha256(JSON.stringify(test) + "\0" + parts.join("\0"));
}
function cmdTest(args) {
  let json = false, noCache = false, force = false;
  const files = [];
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--no-cache") noCache = true;
    else if (a === "--force") force = true;
    else if (a.startsWith("-")) {
      process.stderr.write(`${CLI_NAME}: unknown flag ${a}
`);
      return 2;
    } else files.push(a);
  }
  const targets = discoverTargets(files);
  const cache = loadCache();
  const results = [];
  const compileErrors = [];
  let anyFail = false, dirty = false, buildMs = 0;
  const totalStart = performance.now();
  for (const target of targets) {
    const project = loadProject(target);
    const tests = project.program.decls.filter((d) => d.kind === "test");
    if (tests.length === 0) {
      if (hasErrors3(project.diagnostics)) {
        anyFail = true;
        compileErrors.push(...project.diagnostics);
        if (!json) printDiags(project.diagnostics);
      } else if (!json) {
        process.stdout.write(`no tests in ${target}
`);
      }
      continue;
    }
    const sema = analyze(project.program, {});
    const diags = [...project.diagnostics, ...sema.diags];
    if (hasErrors3(diags)) {
      anyFail = true;
      compileErrors.push(...diags);
      for (const t of tests) results.push({ file: target, name: t.name, status: "fail", timeMs: 0, message: "compile error" });
      if (!json) {
        process.stdout.write(`fail ${target}: compile errors
`);
        printDiags(diags);
      }
      continue;
    }
    const depHashes = /* @__PURE__ */ new Map();
    for (const t of tests) depHashes.set(t.name, testDependencyHash(project.program, t));
    const selected = tests.filter((t) => {
      if (force || noCache) return true;
      const c = cache.tests[`${target}::${t.name}`];
      return !(c && c.hash === depHashes.get(t.name));
    });
    if (selected.length === 0) {
      for (const t of tests) {
        const c = cache.tests[`${target}::${t.name}`];
        if (!c.ok) anyFail = true;
        results.push({ file: target, name: t.name, status: c.ok ? "skip" : "fail", timeMs: 0 });
        if (!json) {
          process.stdout.write(c.ok ? `skip - ${t.name} (unchanged)
` : `fail - ${t.name} (unchanged, failed before)
`);
        }
      }
      continue;
    }
    const ph = sha256(projectHash(project) + "|tests|" + target).slice(0, 16);
    const binDir = ".noctis/bin";
    const binPath = join(binDir, `tests-${ph}`);
    if (!existsSync2(binPath)) {
      mkdirSync(binDir, { recursive: true });
      const cgen = generateC(project.program, sema, { file: project.entry, testMode: true });
      const all = [...diags, ...cgen.diagnostics];
      if (hasErrors3(all)) {
        anyFail = true;
        compileErrors.push(...all);
        for (const t of tests) results.push({ file: target, name: t.name, status: "fail", timeMs: 0, message: "compile error" });
        if (!json) {
          printDiags(all);
        }
        continue;
      }
      const b0 = performance.now();
      const built = buildNative(cgen.code, binPath, []);
      buildMs += performance.now() - b0;
      if (!built.ok) {
        anyFail = true;
        if (!json) process.stderr.write(`${CLI_NAME}: ${built.error}
`);
        for (const t of tests) results.push({ file: target, name: t.name, status: "fail", timeMs: 0, message: "build error" });
        continue;
      }
    }
    for (const t of tests) {
      const cacheKey = `${target}::${t.name}`;
      if (!selected.includes(t)) {
        const c = cache.tests[cacheKey];
        const prevOk = !!c?.ok;
        if (!prevOk) anyFail = true;
        results.push({ file: target, name: t.name, status: prevOk ? "skip" : "fail", timeMs: 0 });
        if (!json) {
          process.stdout.write(prevOk ? `skip - ${t.name} (unchanged)
` : `fail - ${t.name} (unchanged, failed before)
`);
        }
        continue;
      }
      const t0 = performance.now();
      const r = spawnSync(binPath, [t.name], { encoding: "utf8" });
      const dt = performance.now() - t0;
      const ok = r.status === 0;
      if (!ok) anyFail = true;
      cache.tests[cacheKey] = { hash: depHashes.get(t.name), ok };
      dirty = true;
      const err = ok ? "" : (r.stderr || "").trim() || `exit code ${r.status}`;
      results.push({ file: target, name: t.name, status: ok ? "pass" : "fail", timeMs: dt, message: ok ? void 0 : err });
      if (!json) {
        process.stdout.write(`${ok ? "pass" : "fail"} - ${t.name} (${dt.toFixed(1)} ms)
`);
        if (!ok && err) process.stderr.write(err + "\n");
      }
    }
  }
  if (dirty && !noCache) saveCache(cache);
  const totalMs = performance.now() - totalStart;
  const passed = results.filter((r) => r.status === "pass").length;
  const failed = results.filter((r) => r.status === "fail").length;
  const skipped = results.filter((r) => r.status === "skip").length;
  if (json) {
    process.stdout.write(JSON.stringify({ ok: !anyFail, passed, failed, skipped, timeMs: Math.round(totalMs * 10) / 10, buildMs: Math.round(buildMs * 10) / 10, tests: results, diagnostics: compileErrors }, null, 2) + "\n");
  } else {
    const buildNote = buildMs > 0 ? ` (test binary built in ${buildMs.toFixed(1)} ms)` : "";
    process.stdout.write(`
${passed} passed, ${failed} failed, ${skipped} skipped in ${totalMs.toFixed(1)} ms${buildNote}
`);
  }
  return anyFail ? 1 : 0;
}
function findLlvmTool() {
  const ok = (cmd2) => {
    const r = spawnSync(cmd2, ["--version"], { stdio: "ignore" });
    return r.status === 0;
  };
  return { clang: ok("clang") ? "clang" : null, llc: ok("llc") ? "llc" : null };
}
function toolVersion(cmd2) {
  const r = spawnSync(cmd2, ["--version"], { encoding: "utf8" });
  if (r.status !== 0) return "unknown";
  return (r.stdout || r.stderr || "").split("\n")[0].trim();
}
function buildWithLlvm(llSrc, outPath, linkFiles, opt, lto = "off") {
  const tools = findLlvmTool();
  const dir = mkdtempSync(join(tmpdir(), "noctis-llvm-"));
  try {
    const llPath = join(dir, "module.ll");
    const rtPath = join(dir, "runtime_llvm.c");
    writeFileSync(llPath, llSrc);
    writeFileSync(rtPath, LLVM_RUNTIME_C);
    const libm = /\ndeclare\s+[^\n]*@"/.test(llSrc) ? ["-lm"] : [];
    if (tools.clang) {
      const ltoArgs = lto === "thin" ? ["-flto=thin", "-fuse-ld=lld"] : [];
      const r = spawnSync(
        tools.clang,
        ["-x", "ir", llPath, "-x", "c", rtPath, `-O${opt}`, ...ltoArgs, ...linkFiles, "-o", outPath, ...libm],
        { encoding: "utf8" }
      );
      if (r.status !== 0) return { ok: false, error: (r.stderr || "clang failed").trim(), tool: "clang" };
      return { ok: true, error: "", tool: "clang" };
    }
    if (tools.llc) {
      if (lto === "thin") return { ok: false, error: "ThinLTO needs clang and ld.lld.", tool: "llc" };
      const objPath = join(dir, "module.o");
      const r1 = spawnSync(tools.llc, ["-filetype=obj", `-O${opt}`, llPath, "-o", objPath], { encoding: "utf8" });
      if (r1.status !== 0) return { ok: false, error: (r1.stderr || "llc failed").trim(), tool: "llc" };
      const r2 = spawnSync("gcc", [objPath, rtPath, `-O${opt}`, ...linkFiles, "-o", outPath, ...libm], { encoding: "utf8" });
      if (r2.status !== 0) return { ok: false, error: (r2.stderr || "gcc failed").trim(), tool: "llc" };
      return { ok: true, error: "", tool: "llc" };
    }
    return { ok: false, error: "LLVM tools (clang or llc) are not installed.", tool: "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function buildOrRun(args, runAfter) {
  let out = "";
  let emit = null;
  let target = null;
  let testMode = false;
  let lib = false;
  let json = false;
  let opt = null;
  let lto = "off";
  const linkFiles = [];
  const positional = [];
  const programArgs = [];
  let sawDashDash = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (sawDashDash) {
      programArgs.push(a);
      continue;
    }
    if (a === "--") {
      sawDashDash = true;
      continue;
    }
    if (a === "-o" || a === "--out") {
      out = args[++i] ?? "";
      continue;
    }
    if (a === "--emit") {
      const v = args[++i] ?? "";
      if (v === "c" || v === "llvm" || v === "ir") emit = v;
      else {
        process.stderr.write(`${CLI_NAME}: --emit must be c, llvm, or ir
`);
        return 2;
      }
      continue;
    }
    if (a === "--target") {
      const t = args[++i];
      if (t !== "c" && t !== "wasm" && t !== "llvm") {
        process.stderr.write(`${CLI_NAME}: --target must be c, wasm, or llvm
`);
        return 2;
      }
      target = t;
      continue;
    }
    if (a === "--test") {
      testMode = true;
      continue;
    }
    if (a === "--opt") {
      const v = args[++i] ?? "";
      if (!["0", "1", "2", "3"].includes(v)) {
        process.stderr.write(`${CLI_NAME}: --opt takes 0, 1, 2, or 3
`);
        return 2;
      }
      opt = Number(v);
      continue;
    }
    if (a === "--lto") {
      const v = args[++i] ?? "";
      if (v !== "off" && v !== "thin") {
        process.stderr.write(`${CLI_NAME}: --lto must be off or thin
`);
        return 2;
      }
      lto = v;
      continue;
    }
    if (a === "--lib") {
      lib = true;
      continue;
    }
    if (a === "--json") {
      json = true;
      continue;
    }
    if (a === "--link") {
      const f = args[++i];
      if (!f) {
        process.stderr.write(`${CLI_NAME}: --link needs a file
`);
        return 2;
      }
      linkFiles.push(f);
      continue;
    }
    if (a.startsWith("-") && a !== "-") {
      process.stderr.write(`${CLI_NAME}: unknown flag ${a}
`);
      return 2;
    }
    positional.push(a);
  }
  const entry = positional[0];
  if (!entry) {
    process.stderr.write(`${CLI_NAME}: give a ${FILE_EXT} file to ${runAfter ? "run" : "build"}
`);
    return 2;
  }
  const project = loadProject(entry);
  const sema = analyze(project.program, {});
  const diagnostics = [...project.diagnostics, ...sema.diags];
  if (hasErrors3(diagnostics)) {
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics }, null, 2) + "\n");
    else printDiags(diagnostics);
    return 1;
  }
  if (target === "wasm") {
    const wgen = generateWasm(project.program, sema, { file: project.entry });
    const all2 = [...diagnostics, ...wgen.diagnostics];
    if (hasErrors3(all2) || !wgen.wasm) {
      if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: all2 }, null, 2) + "\n");
      else printDiags(all2);
      return 1;
    }
    const dest2 = out || basename(entry).replace(/\.noct$/, ".wasm");
    writeFileSync(dest2, wgen.wasm);
    if (json) process.stdout.write(JSON.stringify({ ok: true, out: dest2, bytes: wgen.wasm.length }) + "\n");
    else process.stdout.write(`built ${dest2} (${wgen.wasm.length} bytes)
`);
    return 0;
  }
  const ir = buildTypedIr(project.program, sema);
  const lower = lowerToLlvm(ir, { file: project.entry });
  const llvmTools = findLlvmTool();
  const llvmAvailable = !!(llvmTools.clang || llvmTools.llc);
  if (emit === "ir") {
    process.stdout.write(formatIr(ir));
    return 0;
  }
  if (emit === "llvm") {
    if (!lower.ok) {
      if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: lower.diagnostics }, null, 2) + "\n");
      else printDiags(lower.diagnostics);
      return 1;
    }
    process.stdout.write(lower.ll);
    return 0;
  }
  if (target === "llvm" && !llvmAvailable) {
    process.stderr.write(`${CLI_NAME}: LLVM tools (clang or llc) are not installed; the LLVM path needs one of them
`);
    return 1;
  }
  if (emit === "c") {
    const cgen2 = generateC(project.program, sema, { file: project.entry, testMode });
    const all2 = [...diagnostics, ...cgen2.diagnostics];
    if (hasErrors3(all2)) {
      if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: all2 }, null, 2) + "\n");
      else printDiags(all2);
      return 1;
    }
    process.stdout.write(cgen2.code);
    return 0;
  }
  if (!testMode && !lib && !sema.funcs.has("main")) {
    const d = {
      code: "E037",
      severity: "error",
      message: "No `main` function found.",
      file: project.entry,
      line: 1,
      column: 1,
      phase: "type",
      fix: "Add `main { ... }`, or build a library with `--lib`."
    };
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: [d] }, null, 2) + "\n");
    else {
      printDiags([d]);
      process.stderr.write(`
${CLI_NAME}: no \`main\` function found in ${entry}
`);
    }
    return 1;
  }
  const cOpt = opt ?? 2;
  const llvmOpt = opt ?? 3;
  const useLlvm = target === "llvm" ? lower.ok : target !== "c" && llvmAvailable && lower.ok && !testMode && !lib;
  let runCachePath = null;
  if (runAfter) {
    try {
      const llvmToolName = findLlvmTool().clang ?? "llc";
      const tool = useLlvm ? `${llvmToolName} ${toolVersion(llvmToolName)}; gcc ${toolVersion("gcc")}` : `gcc ${toolVersion("gcc")}`;
      const flags = useLlvm ? `llvm|opt=${llvmOpt}|lto=${lto}` : `c|opt=${cOpt}`;
      const links = linkFiles.map((f) => {
        const abs = resolve2(f);
        return `${abs}\0${existsSync2(abs) ? sha256(readFileSync2(abs).toString("base64")) : "missing"}`;
      });
      const key = sha256([`noctis ${VERSION}`, projectHash(project), project.entry, flags, tool, ...links].join("\0"));
      const cached = join(process.cwd(), ".noctis", "run-cache", key);
      if (existsSync2(cached)) {
        const r = spawnSync(cached, programArgs, { stdio: "inherit", env: process.env });
        return r.status ?? 1;
      }
      runCachePath = cached;
    } catch {
      runCachePath = null;
    }
  }
  let tempDir = null;
  let dest = out;
  if (runAfter) {
    tempDir = mkdtempSync(join(tmpdir(), "noctis-run-"));
    dest = join(tempDir, basename(entry).replace(/\.noct$/, "") || "app");
  } else if (!dest) {
    dest = basename(entry).replace(/\.noct$/, "") || "a.out";
  }
  if (dest.includes("/") || dest.includes("\\")) mkdirSync(dirname2(dest), { recursive: true });
  if (useLlvm) {
    const lb = buildWithLlvm(lower.ll, dest, linkFiles, llvmOpt, lto);
    if (!lb.ok) {
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      process.stderr.write(`${CLI_NAME}: ${lb.error}
`);
      return 1;
    }
    if (runAfter) {
      if (runCachePath) {
        try {
          mkdirSync(dirname2(runCachePath), { recursive: true });
          renameSync(dest, runCachePath);
          dest = runCachePath;
        } catch {
        }
      }
      const r = spawnSync(dest, programArgs, { stdio: "inherit", env: process.env });
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
      return r.status ?? 1;
    }
    if (json) process.stdout.write(JSON.stringify({ ok: true, out: dest, backend: "llvm", tool: lb.tool }) + "\n");
    else process.stdout.write(`built ${dest} (LLVM backend)
`);
    return 0;
  }
  if (target === "llvm") {
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: lower.diagnostics }, null, 2) + "\n");
    else printDiags(lower.diagnostics);
    return 1;
  }
  const cgen = generateC(project.program, sema, { file: project.entry, testMode });
  const all = [...diagnostics, ...cgen.diagnostics];
  if (hasErrors3(all)) {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    if (json) process.stdout.write(JSON.stringify({ ok: false, diagnostics: all }, null, 2) + "\n");
    else printDiags(all);
    return 1;
  }
  const built = buildNative(cgen.code, dest, linkFiles, cOpt);
  if (!built.ok) {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    process.stderr.write(`${CLI_NAME}: ${built.error}
`);
    return 1;
  }
  if (runAfter) {
    if (runCachePath) {
      try {
        mkdirSync(dirname2(runCachePath), { recursive: true });
        renameSync(dest, runCachePath);
        dest = runCachePath;
      } catch {
      }
    }
    const r = spawnSync(dest, programArgs, { stdio: "inherit", env: process.env });
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    return r.status ?? 1;
  }
  if (json) process.stdout.write(JSON.stringify({ ok: true, out: dest, backend: "c" }) + "\n");
  else process.stdout.write(`built ${dest} (C backend)
`);
  return 0;
}
function cliTemplate(name) {
  return `main {
    print("hello from ${name}")
}

test "arithmetic works" {
    assert(2 + 2 == 4)
}
`;
}
function gameTemplate(name) {
  return `// ${name}: a small moving ball. Build it, then run it.
class Ball {
    x: f64
    dx: f64

    fn new(x: f64, dx: f64) {
        self.x = x
        self.dx = dx
    }

    fn step(self) {
        self.x = self.x + self.dx
        if self.x > 10.0 {
            self.dx = -self.dx
        }
    }
}

main {
    let b = Ball(0.0, 2.5)
    for frame in 0..6 {
        b.step()
        print("frame", frame, "x", b.x)
    }
}

test "ball starts where it is made" {
    let b = Ball(3.0, 1.0)
    assert(b.x == 3.0)
}
`;
}
function webTemplate(name) {
  return `// ${name}: writes a static index.html file. The HTTP server library is on the roadmap.
main {
    let page = "<!doctype html>\\n<html lang='en'>\\n<head>\\n<meta charset='utf-8'>\\n<title>${name}</title>\\n<style>body{font-family:system-ui,sans-serif;margin:3rem;max-width:40rem;line-height:1.5}</style>\\n</head>\\n<body>\\n<h1>${name}</h1>\\n<p>Built with Noctis.</p>\\n</body>\\n</html>\\n"
    if std.fs.write("index.html", page) {
        print("wrote index.html")
    } else {
        fail "could not write index.html"
    }
}
`;
}
function cmdNew(args) {
  let template = "cli";
  let name = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--template" || a === "-t") {
      template = args[++i] ?? "";
      continue;
    }
    if (a.startsWith("-")) {
      process.stderr.write(`${CLI_NAME}: unknown flag ${a}
`);
      return 2;
    }
    if (!name) name = a;
  }
  if (!name) {
    process.stderr.write(`${CLI_NAME}: usage: ${CLI_NAME} new <name> [--template cli|game|web]
`);
    return 2;
  }
  if (!["cli", "game", "web"].includes(template)) {
    process.stderr.write(`${CLI_NAME}: unknown template \`${template}\`. Use cli, game, or web.
`);
    return 2;
  }
  if (existsSync2(name) && statSync2(name).isDirectory() && readdirSync(name).length > 0) {
    process.stderr.write(`${CLI_NAME}: \`${name}\` already exists and is not empty.
`);
    return 1;
  }
  const modules = basename(resolve2(name)).replace(/[^A-Za-z0-9_]/g, "_");
  mkdirSync(name, { recursive: true });
  const src = template === "game" ? gameTemplate(modules) : template === "web" ? webTemplate(modules) : cliTemplate(modules);
  writeFileSync(join(name, "main.noct"), src);
  writeFileSync(join(name, ".gitignore"), ".noctis/\n");
  writeFileSync(join(name, "README.md"), `# ${modules}

A ${LANGUAGE} project.

    ${CLI_NAME} run main.noct

Template: ${template}.
`);
  process.stdout.write(`created ${name}/main.noct (${template} template)
run it with: cd ${name} && ${CLI_NAME} run main.noct
`);
  return 0;
}
function minimalFormat(src) {
  const lines = src.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, ""));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const out = [];
  let blank = 0;
  for (const l of lines) {
    if (l === "") {
      blank++;
      if (blank <= 1) out.push(l);
    } else {
      blank = 0;
      out.push(l);
    }
  }
  return out.join("\n") + "\n";
}
function cmdFmt(args) {
  let check = false;
  const files = [];
  for (const a of args) {
    if (a === "--check") check = true;
    else if (a.startsWith("-")) {
      process.stderr.write(`${CLI_NAME}: unknown flag ${a}
`);
      return 2;
    } else files.push(a);
  }
  const targets = discoverTargets(files);
  let changed = 0;
  for (const f of targets) {
    let src;
    try {
      src = readFileSync2(f, "utf8");
    } catch {
      process.stderr.write(`${CLI_NAME}: cannot read ${f}
`);
      return 1;
    }
    const next = minimalFormat(src);
    if (next !== src) {
      changed++;
      if (check) process.stdout.write(`would reformat ${f}
`);
      else {
        writeFileSync(f, next);
        process.stdout.write(`formatted ${f}
`);
      }
    }
  }
  if (check) {
    if (changed === 0) process.stdout.write("all files are formatted\n");
    return changed === 0 ? 0 : 1;
  }
  if (changed === 0) process.stdout.write("all files are formatted\n");
  return 0;
}
function addHeaderItem(header, kind, effect) {
  const listRe = new RegExp(`(\\b${kind}\\s+)([A-Za-z0-9_.]+(?:\\s*,\\s*[A-Za-z0-9_.]+)*)`);
  if (listRe.test(header)) return header.replace(listRe, `$1$2, ${effect}`);
  if (kind === "needs" && /\bfails\b/.test(header)) return header.replace(/\bfails\b/, `needs ${effect} fails`);
  return header.replace(/[ \t]+$/, "") + ` ${kind} ${effect}`;
}
function insertEffect(source, fnName, kind, effect) {
  const lines = source.split("\n");
  const startRe = new RegExp(`^[ \\t]*(?:pub[ \\t]+|export[ \\t]+)?(?:fn[ \\t]+)?${fnName}[ \\t]*\\(`);
  for (let i = 0; i < lines.length; i++) {
    if (!startRe.test(lines[i])) continue;
    for (let j = i; j < lines.length && j < i + 6; j++) {
      const idx = lines[j].indexOf("{");
      if (idx < 0) continue;
      const joined = lines.slice(i, j + 1).join("\n");
      const brace = joined.indexOf("{");
      const header = joined.slice(0, brace).replace(/[ \t]+$/, "");
      const rest2 = joined.slice(brace);
      const nextHeader = addHeaderItem(header, kind, effect);
      const newJoined = nextHeader + " " + rest2;
      return [...lines.slice(0, i), ...newJoined.split("\n"), ...lines.slice(j + 1)].join("\n");
    }
  }
  return null;
}
function cmdFix(args) {
  const files = args.filter((a) => !a.startsWith("-"));
  const targets = discoverTargets(files);
  let applied = 0;
  for (const target of targets) {
    const project = loadProject(target);
    const sema = analyze(project.program, {});
    const diags = [...project.diagnostics, ...sema.diags].filter((d) => d.severity === "error" && d.fix);
    const absByDisplay = /* @__PURE__ */ new Map();
    for (const f of project.files) absByDisplay.set(f.path, f.abs);
    for (const d of diags) {
      const m = /Add `(needs|fails) ([A-Za-z0-9_]+)` to the header of `([A-Za-z0-9_]+)`/.exec(d.fix ?? "");
      if (!m) continue;
      const kind = m[1], effect = m[2], fnName = m[3];
      let real = null;
      if (d.file) {
        const mapped = absByDisplay.get(d.file);
        if (mapped && existsSync2(mapped)) real = mapped;
        else if (existsSync2(d.file)) real = d.file;
      }
      if (!real) continue;
      const src = readFileSync2(real, "utf8");
      const updated = insertEffect(src, fnName, kind, effect);
      if (updated !== null && updated !== src) {
        writeFileSync(real, updated);
        applied++;
        process.stdout.write(`fixed ${d.file ?? real}: added ${kind} ${effect} to ${fnName}
`);
      }
    }
  }
  if (applied === 0) {
    process.stdout.write("no automatic fixes found\n");
    return 0;
  }
  process.stdout.write(`
${applied} fix${applied === 1 ? "" : "es"} applied. Checking again:
`);
  return cmdCheck(files, false);
}
function parseTypeParams(params) {
  return params.map((p) => `${p.name}${p.ty ? ": " + p.ty : ""}`).join(", ");
}
function cmdDoc(args) {
  const files = [...new Set(discoverTargets(args))];
  if (files.length === 0) {
    process.stderr.write(`${CLI_NAME}: no ${FILE_EXT} files found
`);
    return 1;
  }
  const lines = [];
  let fnCount = 0, typeCount = 0, testCount = 0;
  const sections = [];
  for (const f of files) {
    let src;
    try {
      src = readFileSync2(f, "utf8");
    } catch {
      continue;
    }
    const parsed = parse(src, f);
    const decls = parsed.program.decls;
    const out = [`## ${f}`, ""];
    const imports = decls.filter((d) => d.kind === "import").map((d) => `\`${d.path}\``);
    if (imports.length) {
      out.push(`Imports: ${imports.join(", ")}`, "");
    }
    const items = [];
    for (const d of decls) {
      if (d.kind === "func") {
        fnCount++;
        const ret = d.returnType ? ` -> ${d.returnType}` : "";
        const needs = d.needs.length ? ` needs ${d.needs.join(", ")}` : "";
        const fails = d.fails.length ? ` fails ${d.fails.join(", ")}` : "";
        const prefix = d.isExport ? "export " : d.isExtern ? "extern " : d.isPublic ? "pub " : "";
        items.push(`- ${prefix}fn ${d.name}(${parseTypeParams(d.params)})${ret}${needs}${fails}`);
      } else if (d.kind === "struct") {
        typeCount++;
        items.push(`- struct ${d.name} { ${d.fields.map((x) => `${x.name}: ${x.ty}`).join(", ")} }`);
        for (const m of d.methods) {
          fnCount++;
          const ps = parseTypeParams(m.params.filter((p) => p.name !== "self"));
          items.push(`  - method ${m.name}(${ps})${m.returnType ? " -> " + m.returnType : ""}`);
        }
      } else if (d.kind === "class") {
        typeCount++;
        items.push(`- class ${d.name}${d.extends ? " extends " + d.extends : ""} { ${d.fields.map((x) => `${x.name}: ${x.ty}`).join(", ")} }`);
        for (const m of d.methods) {
          fnCount++;
          const ps = parseTypeParams(m.params.filter((p) => p.name !== "self"));
          const ret = m.name !== "new" && m.returnType ? " -> " + m.returnType : "";
          items.push(`  - method ${m.name}(${ps})${ret}`);
        }
      } else if (d.kind === "enum") {
        typeCount++;
        items.push(`- enum ${d.name} { ${d.variants.join(", ")} }`);
      } else if (d.kind === "test") {
        testCount++;
        items.push(`- test "${d.name}"`);
      }
    }
    if (items.length) {
      out.push(...items);
      out.push("");
    }
    sections.push(out.join("\n"));
  }
  lines.push(`# ${LANGUAGE} codebase map`, "");
  lines.push(`Generated by \`${CLI_NAME} doc\` for ${LANGUAGE} ${VERSION} (edition ${EDITION}).`, "");
  lines.push(`Files: ${files.length}. Functions and methods: ${fnCount}. Types: ${typeCount}. Tests: ${testCount}.`, "");
  lines.push(...sections);
  mkdirSync(".noctis", { recursive: true });
  writeFileSync(".noctis/codebase.md", lines.join("\n") + "\n");
  process.stdout.write(`wrote .noctis/codebase.md (${files.length} files, ${fnCount} functions, ${typeCount} types, ${testCount} tests)
`);
  return 0;
}
var EXPLAIN = {
  E000: { title: "The file has a character or comment Noctis cannot read.", body: 'Example: an unclosed `/*` comment, an unclosed text string, or a stray symbol.\nFix: close the comment with `*/`, close the string with `"`, or move the symbol inside a string.' },
  E001: { title: "The syntax does not fit the grammar here.", body: "Example: `fn greet(name {` is missing `)`.\nFix: the message names the token that was expected. Add it, or remove the extra token." },
  E002: { title: "An import or test is missing its text.", body: 'Example: `import other` should be `import "other.noct"`.\nFix: put the path or test name in double quotes.' },
  E003: { title: "`mut` or `move` has no value after it.", body: "Example: `print(mut)`.\nFix: write `mut value` or `move value`." },
  E010: { title: "A variable has no value and no type.", body: "Example: `let x`.\nFix: write `let x = 0` or `let x: i64`." },
  E020: { title: "A name is declared twice at the top level.", body: "Example: two functions named `greet` in one program.\nFix: rename one of them." },
  E021: { title: "A name is declared twice in the same place.", body: "Example: two fields named `x` in one struct, or a repeated test enum variant.\nFix: rename one, or assign to the existing variable instead of declaring it again." },
  E022: { title: "A type name does not exist.", body: "Example: `struct Bad extends Missing` or `let p = Point { x: 1 }` without `struct Point`.\nFix: check the spelling, or declare the type." },
  E030: { title: "A value has the wrong type for this place.", body: 'Example: `let n: i64 = "text"`.\nFix: the help line names a conversion when one exists, such as `int(text)` or `str(n)`.' },
  E031: { title: "A field or variant does not exist.", body: "Example: `Vec2 { z: 1.0 }` when Vec2 has only x and y.\nFix: use a listed field name." },
  E032: { title: "A struct or class is used the wrong way.", body: 'Example: `Vector(1, 2)` on a struct, or `Dog { name: "Rex" }` on a class.\nFix: write `Vector { x: 1, y: 2 }` for a struct, or `Dog("Rex")` for a class.' },
  E033: { title: "A type has no such member, method, or override shape.", body: "Example: `p.z` where z is not a field.\nFix: use a listed member. An override must have the same parameter count as the base method." },
  E034: { title: "An unknown standard library function.", body: 'Example: `std.io.prnt("hi")`.\nFix: check the name. Run `noctis guide` for the full list.' },
  E035: { title: "A value is used like a function, or a function like a value.", body: "Example: `print` without parentheses, or `let f = greet`.\nFix: call functions with `name(...)`. Noctis 0.1 has no function values." },
  E036: { title: "A name is not defined.", body: "Example: `print(gretng)`.\nFix: declare the name with `let`, or fix the spelling. The help line may show a close name." },
  E037: { title: "The number of arguments is wrong.", body: "Example: `add(1)` when `add` takes two values, or `main(argc)`.\nFix: pass the expected number of arguments. Read command line values with `std.cli.args()`." },
  E040: { title: "A function is missing an effect it needs.", body: 'Example: `fn greet() -> void { print("hi") }`. `print` needs `Console`.\nFix: add `needs Console` to the header. `noctis fix` can do this.' },
  E041: { title: "A function is missing a failure it can cause.", body: "Example: a strict function uses `fail` without `fails ErrorName` in its header, or calls a function that fails.\nFix: add the `fails` name to the header." },
  E050: { title: "A value is used after `move`.", body: "Example: `let b = move a` and then `print(a)`.\nFix: do not move the value, or declare a new variable for the copy." },
  E051: { title: "A constant is assigned again.", body: "Example: `const limit = 10` then `limit = 20`.\nFix: declare it with `let`, or use another name." },
  E053: { title: "Class inheritance forms a cycle.", body: "Example: `class A extends B` and `class B extends A`.\nFix: remove one `extends`." },
  E060: { title: "A file cannot be found or read.", body: 'Example: `import "missing.noct"`.\nFix: check the path. Import paths are relative to the file that imports.' },
  E061: { title: "Files import each other in a cycle.", body: "Example: a.noct imports b.noct and b.noct imports a.noct.\nFix: move the shared code into a third file." },
  E070: { title: "A value of this type cannot be printed.", body: "Example: `print(dog)` where `dog` is a class value.\nFix: print its fields, such as `print(dog.name)`." },
  E090: { title: "This feature is not in the browser playground subset.", body: "The playground compiles to WebAssembly and keeps a small core: numbers, text values, print, control flow, and functions.\nFix: run the program with the native compiler: `noctis run file.noct`." },
  E095: { title: "A type cannot cross the C boundary.", body: "Example: `export fn greet(name: str) -> void`.\nFix: use `cstr` in extern and export signatures. A `str` call argument converts to `cstr` automatically." },
  E097: { title: "An operator token is not supported.", body: "Example: `operator << (other: T) -> T`.\nFix: supported operators: + - * / % == != < <= > >=." },
  E150: { title: "An operator or property has the wrong shape.", body: "Example: `operator + (a: i64, b: i64)`, or `a.label = 5` when the property has no set block.\nFix: a binary operator needs exactly one typed operand; reading a property needs a get block and assigning it needs a set block." },
  E098: { title: "This keyword is not part of Noctis 0.2.", body: "Example: `interface`, `trait`, `impl`, or `namespace`.\nFix: use a struct, class, or top level function. These keywords are on the roadmap." },
  E160: { title: "The LLVM backend does not support this feature yet.", body: "Fix: build with the C backend (`--target c`) or use `--emit c`." },
  E170: { title: "This file pins an edition that this compiler does not support.", body: "Example: `edition 0.2`.\nFix: use a compiler that supports that edition, or change the directive to a supported edition." },
  E171: { title: "The `edition` directive has no version number.", body: "Example: `edition 0.1` at the top of the file." },
  W010: { title: "The string form of `fail` is deprecated in edition 0.2.", body: "Fix: add `fails Name` to the function header and write `fail Name`, or pin `edition 0.1`." },
  W001: { title: "A local variable is never used.", body: "Reported by `noctis lint`.\nFix: remove the variable, or use it. Names that start with `_` are ignored." }
};
function cmdExplain(args) {
  const code = (args[0] ?? "").toUpperCase();
  if (!code) {
    process.stdout.write(`usage: ${CLI_NAME} explain <code>
codes: ${Object.keys(EXPLAIN).join(", ")}
`);
    return 0;
  }
  const e = EXPLAIN[code];
  if (!e) {
    process.stderr.write(`${CLI_NAME}: no explanation for ${code}
known codes: ${Object.keys(EXPLAIN).join(", ")}
`);
    return 1;
  }
  process.stdout.write(`${code}: ${e.title}

${e.body}
`);
  return 0;
}
function evalReplLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  const isTop = /^(fn|struct|class|test|import|needs|fails)\b/.test(trimmed);
  const wrap = (body) => `main {
${body}
}`;
  const isStmt = /^(let|const|var|if|while|for|return|print|println|assert|fail)\b/.test(trimmed) || /^[A-Za-z_][A-Za-z0-9_]*\s*(?:[+\-*/%]?=)(?!=)/.test(trimmed);
  const firstSource = isTop ? trimmed : wrap(isStmt ? trimmed : `print(${trimmed})`);
  let res = compile(firstSource, { target: "c", file: "<repl>" });
  if (!res.ok && !isStmt && !isTop) {
    const alt = compile(wrap(trimmed), { target: "c", file: "<repl>" });
    if (alt.ok) res = alt;
  }
  if (!res.ok || !res.c) {
    for (const d of res.diagnostics.filter((x) => x.severity === "error")) process.stderr.write(formatDiag(d) + "\n");
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "noctis-repl-"));
  try {
    const bin = join(dir, "app");
    const built = buildNative(res.c, bin, []);
    if (!built.ok) {
      process.stderr.write(built.error + "\n");
      return;
    }
    const r = spawnSync(bin, [], { encoding: "utf8" });
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.status !== 0 && r.stderr) process.stderr.write(r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function cmdRepl() {
  if (!process.stdin.isTTY) {
    const input = readFileSync2(0, "utf8");
    for (const line of input.split("\n")) evalReplLine(line);
    return 0;
  }
  process.stdout.write(`${LANGUAGE} ${VERSION} REPL. Each line runs on its own. Ctrl+D exits.
`);
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "noctis> " });
  rl.prompt();
  rl.on("line", (line) => {
    evalReplLine(line);
    rl.prompt();
  });
  rl.on("close", () => {
    process.stdout.write("\n");
    process.exit(0);
  });
  return 0;
}
function printMigrateFeatures(r) {
  if (r.features.length === 0) process.stdout.write("  (none found)\n");
  else for (const f of r.features) process.stdout.write(`  ${f.name}: ${f.count} (needs ${f.needs})
`);
  if (r.builtins.length) process.stdout.write(`Builtin and stdlib calls: ${r.builtins.join(", ")}
`);
  const sf = r.features.find((f) => f.name.startsWith("string failures"));
  const n = sf?.count ?? 0;
  if (n > 0) {
    process.stdout.write(`Compatibility: ${n} string \`fail\` statement(s). Edition 0.2 warns W010 and names the replacement (a named failure); edition 0.1 accepts them without a warning.
`);
  } else {
    process.stdout.write("Compatibility: every feature used is available in editions 0.1 and 0.2 (Noctis 0.2.0). No unsupported future feature found.\n");
  }
}
function cmdMigrate(args) {
  let to = null;
  let file = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--to") {
      to = args[++i] ?? "";
      continue;
    }
    if (a === "--help" || a === "-h") {
      process.stdout.write(`usage: ${CLI_NAME} migrate <file> [--to 0.1|0.2]

Without --to, report the language features and stdlib calls the file uses and which edition needs them.
With --to, rewrite the file toward that edition, keep a backup at <file>.bak, and run check and test on the result.
`);
      return 0;
    }
    if (a.startsWith("-")) {
      process.stderr.write(`${CLI_NAME}: unknown flag ${a}
`);
      return 2;
    }
    if (file) {
      process.stderr.write(`${CLI_NAME}: migrate takes one file
`);
      return 2;
    }
    file = a;
  }
  if (!file) {
    process.stdout.write(`${LANGUAGE} ${VERSION} supports editions ${MIGRATE_EDITIONS.join(" and ")}.
`);
    process.stdout.write(`Usage: ${CLI_NAME} migrate <file> [--to 0.1|0.2]
`);
    process.stdout.write("Without --to, it reports the features the file uses and the edition they need.\n");
    process.stdout.write("With --to, it rewrites the file and then runs check and test.\n");
    return 0;
  }
  if (to !== null && !MIGRATE_EDITIONS.includes(to)) {
    process.stderr.write(`${CLI_NAME}: --to must be ${MIGRATE_EDITIONS.join(" or ")}
`);
    return 2;
  }
  if (!existsSync2(file)) {
    process.stderr.write(`${CLI_NAME}: file not found: ${file}
`);
    return 1;
  }
  const text = readFileSync2(file, "utf8");
  if (to === null) {
    const r2 = migrateSource(text, { to: "0.2", file });
    process.stdout.write(`File: ${file}
`);
    process.stdout.write(`Edition: ${r2.fromEdition ? `edition ${r2.fromEdition} (from the directive)` : `no directive; default edition ${r2.fromEffective}`}
`);
    if (r2.diagnostics.some((d) => d.severity === "error")) {
      printDiags(r2.diagnostics.filter((d) => d.severity === "error"));
      process.stdout.write("The file has errors; the feature report may be incomplete.\n");
      return 1;
    }
    process.stdout.write("Features used:\n");
    printMigrateFeatures(r2);
    process.stdout.write(`Rewrite: run \`${CLI_NAME} migrate ${file} --to 0.1\` or \`--to 0.2\`.
`);
    return 0;
  }
  const r = migrateSource(text, { to, file });
  if (!r.ok) {
    printDiags(r.diagnostics);
    process.stderr.write(`${CLI_NAME}: migrate did not rewrite ${file}: ${r.note}
`);
    return 1;
  }
  process.stdout.write(`Rewriting ${file} toward edition ${to} (from ${r.fromEffective}${r.fromEdition ? "" : " default"}).
`);
  process.stdout.write("Features used:\n");
  printMigrateFeatures(r);
  process.stdout.write(`
Changes (${r.changes.length}):
`);
  if (r.changes.length === 0) process.stdout.write("  none\n");
  for (const c of r.changes) {
    process.stdout.write(`  line ${c.line}: ${c.kind}: \`${c.old}\` -> \`${c.next}\`${c.unsure ? " [unsure]" : ""}
`);
  }
  if (r.unsure.length > 0) {
    process.stdout.write(`
Unsure spots (${r.unsure.length}): the migration is not sure about these. Each is marked in the code with a \`// migrate (unsure): ...\` comment.
`);
    for (const u of r.unsure) process.stdout.write(`  line ${u.line}: ${u.reason}
`);
  } else {
    process.stdout.write("\nUnsure spots: none.\n");
  }
  if (r.cannotLower.length > 0) {
    process.stdout.write(`
Cannot be lowered (${r.cannotLower.length}); left as is, change by hand:
`);
    for (const c of r.cannotLower) process.stdout.write(`  line ${c.line}: ${c.feature}. ${c.help}
`);
  } else {
    process.stdout.write("Cannot be lowered: none.\n");
  }
  const backup = `${file}.bak`;
  const changed = r.output !== text;
  process.stdout.write("\nWARNING: migrated code may not be trusted as it is. A rewrite changes the code itself, so the result can behave differently.\n");
  process.stdout.write(`Review the diff (git diff) or the backup (${backup}), and run your own tests and checks. Even when check and tests pass below, a pass is not proof that the program still does what it did.

`);
  if (changed) {
    writeFileSync(backup, text);
    writeFileSync(file, r.output);
    process.stdout.write(`Wrote ${file}. Backup: ${backup}.
`);
  } else {
    process.stdout.write(`No text change was needed for edition ${to}; the file is unchanged.
`);
  }
  const cliPath = process.argv[1];
  const check = spawnSync(process.execPath, [cliPath, "check", file], { encoding: "utf8" });
  process.stdout.write(`check: ${check.status === 0 ? "ok" : "failed"}
`);
  if (check.status !== 0) process.stdout.write((check.stdout || "") + (check.stderr || ""));
  const testR = spawnSync(process.execPath, [cliPath, "test", file, "--force"], { encoding: "utf8" });
  const noTests = /no tests in /.test(testR.stdout || "");
  const tm = /(\d+) passed, (\d+) failed, (\d+) skipped/.exec(testR.stdout || "");
  const testLabel = testR.status !== 0 ? "failed" : noTests ? "ok (no tests in this file)" : tm ? `ok (${tm[1]} passed, ${tm[2]} failed, ${tm[3]} skipped)` : "ok";
  process.stdout.write(`test: ${testLabel}
`);
  if (testR.status !== 0) process.stdout.write((testR.stdout || "") + (testR.stderr || ""));
  if (changed) process.stdout.write("migrate: kept the rewritten file and the backup. A passing check or test run is not proof that the program still does what it did.\n");
  return check.status === 0 && testR.status === 0 ? 0 : 1;
}
function helpText() {
  return `${LANGUAGE} ${VERSION} (edition ${EDITION})

usage: ${CLI_NAME} <command> [options]

  new <name> [--template cli|game|web]   create a project
  check [files] [--json] [--lint]        check code; reuses .noctis/cache.json
  test [files] [--json] [--force]        run tests; skips tests that cannot have changed
  build <file> [-o out] [--emit c|llvm|ir] [--target c|wasm|llvm] [--opt 0-3] [--lto off|thin] [--lib] [--link file.c]
  run <file> [-- args...]                build and run
  fmt [files] [--check]                  trim trailing spaces and extra blank lines
  lint [files] [--json]                  check and report unused variables
  fix [files]                            add missing needs/fails from diagnostics
  doc [files]                            write .noctis/codebase.md
  explain <code>                         explain a diagnostic code
  guide                                  print the offline user guide
  migrate <file> [--to 0.1|0.2]          report features; rewrite toward an edition, then check and test
  ${CLI_NAME}                             start the REPL

Not in 0.2: debug, profile, tune, bind, lsp, packages from git, Android, iOS.
See docs/roadmap.md and \`${CLI_NAME} guide\`.
`;
}
var argv = process.argv.slice(2);
var cmd = argv[0] ?? "";
var rest = argv.slice(1);
var exitCode = 0;
switch (cmd) {
  case "":
    exitCode = cmdRepl();
    break;
  case "--help":
  case "-h":
  case "help":
    process.stdout.write(helpText());
    break;
  case "--version":
  case "-v":
  case "version":
    process.stdout.write(`${LANGUAGE} ${VERSION} (edition ${EDITION})
`);
    break;
  case "new":
    exitCode = cmdNew(rest);
    break;
  case "check":
    exitCode = cmdCheck(rest, false);
    break;
  case "lint":
    exitCode = cmdLint(rest);
    break;
  case "test":
    exitCode = cmdTest(rest);
    break;
  case "build":
    exitCode = buildOrRun(rest, false);
    break;
  case "run":
    exitCode = buildOrRun(rest, true);
    break;
  case "fmt":
    exitCode = cmdFmt(rest);
    break;
  case "fix":
    exitCode = cmdFix(rest);
    break;
  case "doc":
    exitCode = cmdDoc(rest);
    break;
  case "explain":
    exitCode = cmdExplain(rest);
    break;
  case "guide":
    process.stdout.write(GUIDE);
    break;
  case "migrate":
    exitCode = cmdMigrate(rest);
    break;
  case "debug":
  case "profile":
  case "tune":
  case "bind":
  case "lsp":
    process.stderr.write(`${CLI_NAME}: \`${cmd}\` is not implemented in 0.2. See docs/roadmap.md.
`);
    exitCode = 2;
    break;
  default:
    process.stderr.write(`${CLI_NAME}: unknown command \`${cmd}\`. Run \`${CLI_NAME} --help\`.
`);
    exitCode = 2;
}
if (exitCode !== 0) process.exitCode = exitCode;
