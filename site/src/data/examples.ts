export interface Example {
  id: string;
  label: string;
  code: string;
}

// These examples stay inside the WebAssembly subset:
// i64, f64, bool, str values; print; arithmetic; if/while; for ranges; calls.
export const EXAMPLES: Example[] = [
  {
    id: "hello",
    label: "Hello",
    code: `main {
    greet("Night")
}

greet(name) {
    print("hi", name)
}
`,
  },
  {
    id: "fib",
    label: "Fibonacci",
    code: `fn fib(n: i64) -> i64 {
    if n < 2 {
        return n
    }
    return fib(n - 1) + fib(n - 2)
}

main {
    for i in 0..10 {
        print(i, fib(i))
    }
}
`,
  },
  {
    id: "fizzbuzz",
    label: "FizzBuzz",
    code: `main {
    for i in 1..16 {
        if i % 15 == 0 {
            print("FizzBuzz")
        } else if i % 3 == 0 {
            print("Fizz")
        } else if i % 5 == 0 {
            print("Buzz")
        } else {
            print(i)
        }
    }
}
`,
  },
  {
    id: "gcd",
    label: "GCD and floats",
    code: `fn gcd(a: i64, b: i64) -> i64 {
    while b != 0 {
        let t = b
        b = a % b
        a = t
    }
    return a
}

fn average(a: f64, b: f64) -> f64 {
    return (a + b) / 2.0
}

main {
    print("gcd(84, 36) =", gcd(84, 36))
    print("average =", average(2.5, 7.5))
}
`,
  },
  {
    id: "total",
    label: "Loop and break",
    code: `main {
    let total = 0
    for i in 1..100 {
        if i > 10 {
            break
        }
        total += i
    }
    print("sum 1..10 =", total)
    let n = 3
    let power = 1
    while n > 0 {
        power = power * 2
        n -= 1
    }
    print("2 to the 3rd =", power)
}
`,
  },
];
