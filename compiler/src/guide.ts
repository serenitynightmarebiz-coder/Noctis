// Offline user guide printed by `noctis guide`.
export const GUIDE = String.raw`Noctis 0.1 guide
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

