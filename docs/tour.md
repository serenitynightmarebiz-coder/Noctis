# A tour of Noctis 0.1

This page walks through every feature that works in Noctis 0.1.0. Each example
is a complete program you can save as `name.noct` and run with
`noctis run name.noct`. Everything here was run with the 0.1.0 compiler on
Linux x86-64. The rules behind it are in [spec.md](spec.md); what is missing is
in [limits.md](limits.md).

## 1. Two styles in one file

Noctis lets beginners write short, plain code and experts add types, effects
and failure sets. Both can live in the same file.

Plain style:

```noctis
main {
    greet("Night")
}

greet(name) {
    print("hi", name)
}
```

Output: `hi Night`

Typed, strict style:

```noctis
needs Console

fn greet(name: str) -> void needs Console {
    let msg: str = "hi " + name
    print(msg)
}

main {
    greet("Night")
}
```

Output: `hi Night`

- `fn` functions are strict. `print` needs `Console`, files need `FileSystem`,
  arguments and env need `Env`, time needs `Clock`, `std.random` needs `Random`.
  A missing effect is error E040; a missing `fails` set for `fail` is E041.
- Plain functions infer parameter types from their call sites and skip effect
  checks. `main` is always lenient.
- The two styles can call each other. A strict function that calls a plain one
  takes on the plain function's effects.

## 2. Values and types

Types: `i64`, `f64`, `bool`, `str`, `cstr`, `void`, `[T]`, structs, classes,
enums (declared and checked; enum values are not constructible yet).

```noctis
main {
    let n = 7
    let pi: f64 = 3.5
    let ok = true
    let name = "Noctis"
    print(n, pi, ok, name)
}
```

Output: `7 3.5 true Noctis`

- `let x = ...` infers a type. `let x: T = ...` fixes it.
- `const` forbids reassignment (E051).
- `move x` hands a value to a call; using `x` later is E050.
- `+` joins text with `str`, `i64`, `f64` or `bool` on the right.
- `i64` is 64-bit. `/` or `%` by zero stops the program. `f64` is IEEE double.
- Conversions: `int(x)`, `float(x)`, `str(x)`.
- `assert(cond, msg)` stops the program with your message when `cond` is false.

## 3. Control flow

```noctis
main {
    let total = 0
    for i in 1..6 {
        if i % 2 == 0 {
            continue
        }
        total += i
    }
    let k = 0
    while k < 3 {
        k += 1
    }
    print(total, k)
}
```

Output: `9 3`

- `if`/`else`, `while`, `for i in a..b` (end is exclusive), `break`,
  `continue`, `return`, `fail [message]`.
- `fail` prints the message and exits with code 1. Inside a strict function it
  requires a `fails` entry in the header.

## 4. Functions and recursion

```noctis
fn fib(n: i64) -> i64 {
    if n < 2 {
        return n
    }
    return fib(n - 1) + fib(n - 2)
}

main {
    print(fib(10))
}
```

Output: `55`

Declarations are order-independent across the whole project.

## 5. Lists

```noctis
main {
    let xs: [i64] = []
    xs.push(3)
    xs.push(5)
    xs.push(8)
    print(len(xs), xs[0], xs.pop(), xs)
}
```

Output: `3 3 8 [3, 5]`

- Lists grow as needed. Operations: `len(xs)`, `xs.push(v)`, `xs.pop()`,
  `xs[i]`, `xs[i] = v`, and `for x in xs`.
- Out-of-range index stops the program with a message.
- Lists of struct values and lists of `void` are errors.

## 6. Text

```noctis
main {
    let s = "hello" + ", " + "world" + " " + 42
    print(s, len(s))
}
```

Output: `hello, world 42 15`

Text joins with `+`; the right side can be `str`, `i64`, `f64` or `bool`.

## 7. Structs

Structs are value types with methods:

```noctis
struct Vec2 {
    x: i64
    y: i64

    fn describe(self) -> str {
        return "(" + self.x + ", " + self.y + ")"
    }
}

main {
    let v = Vec2 { x: 3, y: 4 }
    print(v.describe())
}
```

Output: `(3, 4)`

## 8. Classes and inheritance

Classes are reference types with single inheritance, virtual methods and a
`fn new(...)` constructor:

```noctis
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

main {
    let d = Dog("Rex")
    print(d.speak())
}
```

Output: `Rex says woof`

A base constructor with no parameters runs automatically before the derived
one. Calls through a base-typed variable dispatch to the derived method.

The full example is `examples/classes.noct`.

## 9. Operator overloading

Inside a struct or class body, declare a binary operator with one typed operand
and an optional return type:

```noctis
struct Vec2 {
    x: f64
    y: f64

    operator + (other: Vec2) -> Vec2 {
        return Vec2 { x: self.x + other.x, y: self.y + other.y }
    }
}

main {
    let a = Vec2 { x: 1.0, y: 2.0 }
    let b = Vec2 { x: 3.0, y: 4.0 }
    let c = a + b
    print(c.x, c.y)
}
```

Output: `4 6`

- Supported operators: `+ - * / % == != < <= > >=`.
- The left operand is the receiver; the right operand must match the declared
  type, or you get E150.
- Inside the container the operator is lowered to a method call. From outside,
  the compiler emits the same direct call for structs and a vtable call for
  classes.
- Wrong arity or operand type is E150. The full example is
  `examples/operators.noct`.

## 10. Properties

A property declares a name, a type and a `get` and/or `set` block:

```noctis
struct Counter {
    n: i64
    property value: i64 { get { return self.n } set(v) { self.n = v } }
}

main {
    let c = Counter { n: 0 }
    c.value = 5
    c.value = c.value + 2
    print(c.value, c.n)
}
```

Output: `7 7`

- Reading `x.p` calls `get_p` with `x` as `self`; it needs a `get` block.
- Assigning `x.p = v` calls `set_p` with `v`; it needs a `set` block.
- A property without a `get` or `set` block is E021.
- The full example is `examples/properties.noct`.

## 11. Modules and imports

`import "file.noct"` loads a file relative to the importing file. Names from it
are used directly, with no prefix.

`shapes.noct`:

```noctis
class Point {
    x: i64
    y: i64

    fn new(x: i64, y: i64) {
        self.x = x
        self.y = y
    }

    fn sum(self) -> i64 {
        return self.x + self.y
    }
}

fn make_point(x: i64, y: i64) -> Point {
    return Point(x, y)
}
```

`util.noct`:

```noctis
import "shapes.noct"

fn label(p: Point) -> str {
    return "pt"
}
```

`app.noct`:

```noctis
import "shapes.noct"
import "util.noct"

main {
    let p = make_point(3, 4)
    print(p.sum())
    print(label(p))
}
```

Output:

```text
7
pt
```

- Paths may go into sub-folders (`import "sub/helper.noct"`).
- Two files may import the same file; it loads once.
- A missing file is E060. An import cycle is E061. Duplicate top-level names
  are E020.
- The repo keeps a tested three-file example under `examples/project/`.

## 12. Standard library

| Call | Needs effect | Does |
|---|---|---|
| `print(...)`, `println(...)` | `Console` (in strict code) | Print values separated by spaces, with or without a newline |
| `input()` | `Console` | Read one line from the terminal |
| `std.io.print`, `std.io.println`, `std.io.input` | `Console` | Same as above |
| `std.fs.read(path) -> str` | `FileSystem` | Read a text file |
| `std.fs.write(path, text) -> bool` | `FileSystem` | Write a text file |
| `std.fs.exists(path) -> bool` | `FileSystem` | Check a path |
| `std.cli.args() -> [str]` | `Env` | Arguments after `--` |
| `std.env.get(name) -> str` | `Env` | Environment variable |
| `std.time.now_ms() -> i64` | `Clock` | Milliseconds |
| `std.time.sleep(ms)` | `Clock` | Sleep |
| `std.date.now_ms() -> i64` | `Clock` | Current time in milliseconds since 1970 |
| `std.date.format(ms, "YYYY-MM-DD HH:mm:SS") -> str` | none | Format a time in UTC |
| `std.date.parse("YYYY-MM-DD HH:MM:SS") -> i64` | none | Read a UTC time into milliseconds |
| `std.path.join`, `dirname`, `basename`, `ext` | none | Work with paths as text |
| `std.str.split`, `trim`, `upper`, `lower`, `replace` | none | Text helpers |
| `std.str.contains`, `starts_with`, `ends_with` | none | Text checks |
| `std.map.new`, `set`, `set_i64`, `get`, `get_i64`, `has`, `delete`, `keys`, `len` | none | Hash map with text keys; `Map` type |
| `std.log.info`, `std.log.warn`, `std.log.error` | `Console` | Write a timed log line to the error output |
| `std.random.next() -> i64` | `Random` | Pseudo random number |
| `std.math.sqrt`, `floor`, `ceil`, `sin`, `cos`, `pow`, `abs` | none | Math helpers |
| `len(x)`, `int(x)`, `float(x)`, `str(x)`, `assert(c, msg)` | none | Builtins |

Example:

```noctis
needs FileSystem, Console

fn main_work() -> void needs FileSystem, Console {
    let ok = std.fs.write("note.txt", "hello file")
    let text = std.fs.read("note.txt")
    print(ok, text)
}

main {
    main_work()
}
```

Output: `true hello file`

## 13. Tests

Put `test` blocks in any file:

```noctis
fn add(a: i64, b: i64) -> i64 {
    return a + b
}

test "add works" {
    assert(add(2, 3) == 5, "2 + 3 must be 5")
}
```

Run `noctis test name.noct` (or a folder). Results are cached in `.noctis/`,
so a second run skips tests whose code did not change. `--force` reruns all.

## 14. Calling C

Declare an external function and link its C file:

```noctis
extern "C" fn c_mul(a: i64, b: i64) -> i64

main {
    print(c_mul(6, 7))
}
```

```c
#include <stdint.h>
int64_t c_mul(int64_t a, int64_t b) { return a * b; }
```

Build and run: `noctis run call_c.noct --link helper.c` prints `42`.

- `export fn name(...) -> T` exposes a C symbol. Build with `--lib` when the
  file has no `main`.
- Boundary types: `i64`, `f64`, `bool`, `cstr`, `void`; `str` converts to
  `cstr`. Anything else is E095.
- `.c` files link with gcc; `.cpp`/`.cc` with g++. Only C linking is covered
  by tests. See `examples/ffi.noct` and `examples/export.noct`.

## 15. Memory: managed, custom and manual

Strings, lists and class objects live on a managed heap. The collector is a
mark-sweep collector with exact roots for local values and a stack scan.
Local lists that never escape are freed as soon as their scope ends.

- `NOCTIS_GC_STRESS=1` collects on every allocation. Use it to test a program
  for memory bugs.
- `NOCTIS_GC_STATS=1` prints allocation and collection counts at exit.
- Default builds use gcc `-O0`. Use `--opt 2` for release builds and
  benchmarks. The benchmark suite runs `--opt 2`.

Experts have two more ways to control memory:

- **Manual:** `let b = alloc(4)` makes a raw buffer of 64-bit slots (type
  `raw`). Read and write slots with `b[i]` inside `unchecked { ... }`.
  `defer free(b)` frees on every exit from the block; `free(b)` frees now.
  `raw_alloc(n)` and `raw_free(b)` use system memory directly.
- **Custom:** `settings gc { allocator: frame | pool | custom | c,
  frame_limit: 4096, alloc: my_alloc, free: my_free }` picks the allocator
  for `alloc`. `frame` frees at function exit, `pool` reuses a fixed pool,
  `custom` calls your own functions, and `c` calls linked functions named
  `noctis_alloc` and `noctis_free`. An `arena name { ... }` block frees raw
  buffers at block exit.

Both work on the C backend. The LLVM path reports E160 for `raw`,
`unchecked`, `defer` and the custom allocators. See
[learn.md](learn.md) chapters 12d and 12e.

## 16. WebAssembly

`noctis build file.noct --target wasm` writes a WebAssembly module for the
supported subset: numbers, text, functions, loops, lists and printing. The
website playground runs this backend in the browser. Features outside the
subset report E090 when you target wasm.

## 17. Editions

Pin an edition at the top of a file. This file uses edition 0.1:

```noctis
edition 0.1

main {
    print("hi Night")
}
```

Output: `hi Night`. The same pattern is in `compiler/test/stability/hello_01.noct`, and the
test suite runs it on every change.

Files without the directive use edition 0.2. In 0.2 the string form `fail "boom"` warns W010
and names the replacement: a named failure with `fails Name` and `fail Name`. A future
edition gives E170 and names the compiler version that supports it.

`noctis migrate props.noct` reports what the file uses. `noctis migrate props.noct --to 0.1`
pins edition 0.1, lowers a property to `get_value` and `set_value` methods, rewrites
`c.value = 5` to `c.set_value(5)` and `c.value` to `c.get_value()`, keeps the original in
`props.noct.bak`, then runs `check` and `test`. Overloaded operators lower the same way to
plain method calls such as `op_add`. `--to 0.2` goes the other way: it pins edition 0.2 and
rewrites `fail "text"` to a named failure. Each derived failure name is marked unsure in the
code and in the report, because the stderr message changes. A feature that cannot be lowered
stays as it is and is listed with its line. The run always warns that migrated code may not
be trusted: review the diff and run your own tests. A passing check is not proof that the
program still does what it did.

## 18. Typed IR and the LLVM path (experimental)

`noctis build FILE --emit ir` prints the typed IR. `--emit llvm` prints LLVM IR text for the
supported subset: whole numbers, decimals, booleans, text, lists of these, arithmetic,
comparisons, `if`, `while`, `for a..b`, `for x in list`, direct calls, `print`/`println`,
`len`, `str(x)`, text `+` joins, list index read and write, `push` and `pop`.

The LLVM module calls libc `printf` with format strings in the module. Text joins, number
formatting and list storage come from a small C runtime shim compiled with the program.
Structs, classes, enums, methods, `assert`, `fail`, `defer`, `arena`, and printing a whole
list are not lowered; they give E160.

Default `noctis build` uses the LLVM path when `clang` or `llc` exists and the program lowers.
Otherwise it falls back to C. The build line names the backend. With clang 18 installed:

```text
$ noctis build examples/greet.noct -o greet
built greet (LLVM backend)
$ ./greet
hi Night
$ noctis build examples/greet.noct --target c -o greet_c
built greet_c (C backend)
```

Without `clang` or `llc`, `--target llvm` exits 1 with
`noctis: LLVM tools (clang or llc) are not installed; the LLVM path needs one of them`.
The CI workflow `llvm-check.yml` installs clang and llvm on ubuntu-latest and runs
`compiler/test/llvm.test.mjs`. That test file skips cleanly when clang is absent.

`noctis build examples/hello.noct --emit ir` starts with:

```text
module edition 0.2 memory gc
fn main() -> void [memory gc] {
  greet("Night")
}
```
