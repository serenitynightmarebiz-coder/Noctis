fn work(n: i64) -> i64 {
    let mut acc: i64 = 0;
    let mut i: i64 = 0;
    while i < n {
        acc += i * 3 - (i % 7);
        i += 1;
    }
    acc
}

fn main() {
    println!("{}", work(50_000_000));
}
