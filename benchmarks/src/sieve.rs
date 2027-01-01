fn main() {
    let n = 1_000_000usize;
    let mut flags = vec![true; n];
    flags[0] = false;
    flags[1] = false;
    let mut p = 2usize;
    while p * p < n {
        if flags[p] {
            let mut m = p * p;
            while m < n {
                flags[m] = false;
                m += p;
            }
        }
        p += 1;
    }
    let count = flags.iter().filter(|&&x| x).count();
    println!("{}", count);
}
