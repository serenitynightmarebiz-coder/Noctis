# How to code in Noctis

This course takes you from your first program to classes, the standard library, tests and C calls. Every chapter has a short example you can run. You need Node 20 or newer and gcc.

Run any example by saving it to a file that ends in `.noct`.

```sh
node compiler/dist/noctis.mjs run hello.noct
```

## What makes Noctis different

Noctis looks like other languages at first. A few rules are its own, so read this page first.

- **Two styles in one file.** A plain function has no `fn` and takes whatever types you pass. A strict function starts with `fn` and lists the powers it uses (`needs`) and the failures it can raise (`fails`). You mix both styles in the same file, and they can call each other.
- **Braces, no semicolons.** Blocks sit inside `{ }`. A statement ends at the end of the line. Indentation is for people.
- **Types are optional.** `let n = 7` works out the type. `let n: i64 = 7` fixes it. You can start plain and add types later.
- **Effects are listed, not guessed.** `Console`, `FileSystem`, `Env`, `Clock`, `Random`, `Network` are powers. A strict function that prints must say `needs Console`. The compiler checks this, so a test can see what a function touches.
- **Memory is handled for you, unless you want control.** Values live on a managed heap with a built-in collector that runs only between statements. You do not free memory by hand. When you want to, `alloc`, `free`, `unchecked` and `settings gc` give you manual and custom memory.
- **Errors point to the fix.** Each error has a code such as `E001`, a line and a column. Many add a `help:` line. `noctis explain E001` explains the code, and `noctis fix` repairs simple mistakes for you.
- **Editions keep old code working.** A file can pin `edition 0.1` or `edition 0.2`. `noctis migrate` reports the features a file uses and rewrites code for another edition, and it warns that a rewrite can change behavior.
- **Tests live in the same file.** Write `test "name" { ... }` under your code. `noctis test` runs them and skips tests whose code did not change.
- **Fast by default.** The compiler builds native binaries through C. A newer LLVM path exists for a subset of the language.

Not built yet: interfaces with default methods, generics, a JSON tree type, and recoverable error values. The rest of this course uses only what works today.

## 1. Your first program

```noctis
main {
    print("Hello, world!")
}
```

`main` is where the program starts. `print` shows values on the screen and adds a newline.

Noctis has no semicolons. Lines end when they end. Indentation is for people; the braces `{ }` mark blocks.

## 2. Values and variables

```noctis
main {
    let n = 7
    let pi: f64 = 3.5
    let ok = true
    let name = "Noctis"
    print(n, pi, ok, name)
}
```

- `let` makes a variable. Noctis works out the type from the value, or you write it after `:`.
- `const` makes a value that cannot change. Changing it is an error, and the error says why.
- The main types are `i64` (whole number), `f64` (decimal), `bool` (`true` or `false`) and `str` (text).
- `int(x)`, `float(x)` and `str(x)` convert between types.

Text joins with `+`:

```noctis
main {
    let who = "Night"
    print("hi " + who + ", you are " + 20 + " years old")
}
```

## 3. Decisions and loops

```noctis
main {
    let total = 0
    for i in 1..6 {
        if i % 2 == 0 {
            continue
        }
        total += i
    }
    print(total)
}
```

- `for i in 1..6` counts from 1 up to 5. The end value is not included.
- `if` and `else` pick a path. `%` is the remainder of a division.
- `continue` skips to the next round. `break` leaves the loop.
- `while cond { }` repeats while a condition is true.

## 4. Functions

```noctis
fn add(a: i64, b: i64) -> i64 {
    return a + b
}

main {
    print(add(2, 3))
    print(add(add(1, 1), 10))
}
```

A function can take values and return a value. `return` sends the value back.

Functions can call each other in any order. They can also call themselves:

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

The output is `55`.

## 5. Lists

```noctis
main {
    let xs: [i64] = []
    xs.push(3)
    xs.push(5)
    xs.push(8)
    print(xs[0], xs[2], len(xs))
    print(xs.pop())
    for x in xs {
        print(x)
    }
}
```

- `[i64]` is a list of whole numbers.
- `push` adds to the end, `pop` removes the last item and returns it.
- Indexes start at 0. `len(xs)` is the number of items.
- Reading or writing an index that is too large stops the program with a clear message.

## 6. Text

```noctis
main {
    let s = "hello" + ", " + "world"
    print(s, len(s))
}
```

`len` on text gives the number of bytes. `+` joins text with text, numbers or `true`/`false`.

## 7. Structs

A struct is a small group of values. It can have methods:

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

`self` is the value you called the method on. Structs are values: passing one copies it.

## 8. Classes

Classes are made on the heap and can be shared. They support inheritance:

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

`new` runs when you write `Dog("Rex")`. A child class can replace a method of its parent, and calls use the real type of the object.

## 9. Properties and operators

A property looks like a field, and code runs when you read or write it:

```noctis
struct Counter {
    n: i64
    property value: i64 { get { return self.n } set(v) { self.n = v } }
}

main {
    let c = Counter { n: 0 }
    c.value = 5
    print(c.value, c.n)
}
```

A struct or class can also define what `+` or `-` means for it. The full examples are `examples/properties.noct` and `examples/operators.noct`.

## 10. Errors

`assert` checks what you believe:

```noctis
main {
    let n = 5
    assert(n > 0, "n must be positive")
    print("ok")
}
```

When the check fails, the program stops and prints your message.

`fail` stops the program too:

```noctis
main {
    fail "this branch is not ready"
}
```

You can use `?` in a test or when you run it.

## 11. Reading files and JSON

```noctis
needs Console, FileSystem

fn main_work() -> void needs Console, FileSystem {
    let ok = std.fs.write("note.txt", "{\"count\": 2, \"name\": \"Night\"}")
    let text = std.fs.read("note.txt")
    print(ok, text)
    print(std.json.get_i64(text, "count"))
    print(std.json.get_str(text, "name"))
    print(std.json.has(text, "zz"))
}

main {
    main_work()
}
```

- `std.fs.write(path, text)` writes a file and returns `true` when it works.
- `std.fs.read(path)` returns the text of a file.
- `std.json.get_i64(text, key)`, `std.json.get_str`, `std.json.get_f64`, `std.json.get_bool` and `std.json.has` read top-level fields. `std.json.keys(text)` lists the keys.
- Noctis keeps an index of the JSON object in memory, so reading many keys from the same text is fast.

The word `needs` lists the powers a function uses. A plain function does not have to list them. A function marked `fn` must.

## 12. Other standard library calls

```noctis
main {
    print(std.date.format(0, "YYYY-MM-DD HH:mm:SS"))
    print(std.date.parse("2027-01-02 06:50:00"))
    print(std.path.join("docs", "learn.md"))
    print(std.path.dirname("/a/b/c.txt"))
    print(std.path.basename("/a/b/c.txt"))
    print(std.path.ext("c.txt"))
    std.log.info("this goes to the error output")
}
```

Dates are in UTC. `std.date.now_ms()` gives the current time in milliseconds. `std.log.info`, `std.log.warn` and `std.log.error` write a line with a time and a level to the error output.

## 12b. Text helpers

```noctis
main {
    let parts = std.str.split("a,b,c", ",")
    print(len(parts), parts[0], parts[2])
    print(std.str.trim("  hi  "))
    print(std.str.upper("noctis"), std.str.lower("NOCTIS"))
    print(std.str.contains("hello world", "lo w"))
    print(std.str.starts_with("noctis", "noc"), std.str.ends_with("noctis", "tis"))
    print(std.str.replace("banana", "a", "o"))
}
```

`std.str.replace` replaces plain text, not a regex. Use `std.regex.replace` for patterns.

## 12c. Maps

A map stores values under text keys. `std.map.new()` makes one:

```noctis
main {
    let scores = std.map.new()
    std.map.set(scores, "night", "10")
    std.map.set_i64(scores, "day", 7)
    print(std.map.get(scores, "night", "none"))
    print(std.map.get_i64(scores, "day", 0))
    print(std.map.get(scores, "missing", "none"))
    print(std.map.has(scores, "day"), std.map.len(scores))
    std.map.delete(scores, "day")
    for k in std.map.keys(scores) {
        print(k)
    }
}
```

- `std.map.set` and `std.map.set_i64` add a value or replace the old one.
- `std.map.get` and `std.map.get_i64` return your default when the key is missing.
- `std.map.has`, `std.map.delete` and `std.map.len` check, remove and count keys.
- `std.map.keys` returns the keys as a list of text.
- A map value has type `Map`. You pass it to the `std.map` calls and cannot print it directly.
- Maps work on the C backend. The LLVM path does not support them yet.

## 12d. Manual memory

By default Noctis frees memory for you. When you want control, allocate a raw buffer with `alloc` and free it yourself:

```noctis
fn sum(buf: raw, n: i64) -> i64 {
    let total = 0
    unchecked {
        for i in 0..n {
            total += buf[i]
        }
    }
    return total
}

main {
    let b = alloc(4)
    defer free(b)
    unchecked {
        b[0] = 3
        b[1] = 4
        b[2] = 5
        b[3] = 6
    }
    print(sum(b, 4))
}
```

- `alloc(n)` makes a raw buffer of `n` 64-bit slots. Its type is `raw`.
- `buf[i]` reads or writes a slot. It needs an `unchecked { ... }` block because the compiler cannot check the bounds.
- `defer free(b)` frees the buffer when the block exits, on every return path.
- `free(b)` frees it at that point. Using `b` after that is an error.
- `raw_alloc(n)` and `raw_free(b)` use system memory directly, so a custom allocator never sees them.

## 12e. Custom memory

A `settings gc` block at the top of a file chooses how `alloc` gets its memory:

```noctis
settings gc { allocator: frame }
main {
    let b = alloc(3)
    let total = 0
    unchecked {
        b[0] = 10
        b[1] = 20
        b[2] = 30
        total = b[0] + b[1] + b[2]
    }
    print(total)
}
```

The allocators are:

- `default`: system memory, freed by `free`.
- `frame`: one arena per function call. Buffers are freed when the function exits, and a function may not return a raw buffer. Add `frame_limit: 4096` to cap the bytes used.
- `pool`: a fixed pool of `frame_limit` bytes, reused across allocations.
- `custom`: calls your own functions. Name them with `alloc: my_alloc, free: my_free`. Use `raw_alloc` and `raw_free` inside them to get real memory.
- `c`: calls C functions named `noctis_alloc` and `noctis_free` from a linked C file.

```noctis
settings gc { allocator: custom, alloc: my_alloc, free: my_free }

fn my_alloc(n: i64) -> raw needs Console {
    print("alloc", n)
    return raw_alloc(n)
}
fn my_free(p: raw) needs Console {
    print("free")
    raw_free(p)
}

main {
    let b = alloc(2)
    defer free(b)
    unchecked { b[0] = 11; b[1] = 31 }
    let t = 0
    unchecked { t = b[0] + b[1] }
    print(t)
}
```

An `arena name { ... }` block frees raw buffers made inside it when the block ends:

```noctis
main {
    let out = 0
    arena scratch {
        let b = alloc(2)
        let v = 0
        unchecked { b[0] = 5; v = b[0] }
        out = v + len([1, 2, 3])
    }
    print(out)
}
```

Manual memory and custom allocators work on the C backend. The LLVM path reports E160 for them.

## 13. Regex

```noctis
main {
    if std.regex.is_match("^item [0-9]+ z$", "item 12 z") {
        print("match")
    }
    print(std.regex.find("[0-9]+", "ab123cd"))
    print(std.regex.replace("a+", "baaad", "x"))
}
```

Patterns use POSIX extended syntax. Noctis compiles each pattern once and keeps up to 16 patterns in memory. Plain text patterns use a simple text search.

## 14. Tests

```noctis
fn add(a: i64, b: i64) -> i64 {
    return a + b
}

test "add works" {
    assert(add(2, 3) == 5, "2 + 3 must be 5")
}
```

Run `node compiler/dist/noctis.mjs test myfile.noct` (a file with tests does not need `main`). Noctis remembers results in `.noctis/` and skips tests whose code did not change. Use `--force` to run them all again.

## 15. Calling C

```noctis
extern "C" fn c_mul(a: i64, b: i64) -> i64

main {
    print(c_mul(6, 7))
}
```

Put `long long c_mul(long long a, long long b) { return a * b; }` in `helper.c`, then build with `--link helper.c`. The full pair is in `examples/ffi.noct` and `examples/ffi_helper.c`.

## 16. Editions and migration

A file can name the rules it was written for:

```noctis
edition 0.2

main {
    print("hello from 0.2")
}
```

`noctis migrate myfile.noct` reports which features the file uses and which version they need. `noctis migrate myfile.noct --to 0.2` rewrites the file for another edition. It keeps a backup and warns that rewritten code can behave differently, so check the diff and run your tests.

## 17. Where to go next

- Read [`tour.md`](tour.md) for every working feature with a tested example each.
- Read [`cli.md`](cli.md) to learn every command.
- Read [`limits.md`](limits.md) to see what is planned.
- Run `noctis guide` for a short reminder inside the terminal.
- Run `noctis explain E010` to learn any error code.

Write small programs, run them often, and use `assert` to check what you expect.
