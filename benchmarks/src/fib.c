#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static long long now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000000000LL + t.tv_nsec;
}

static int64_t fib(int64_t n) {
    if (n < 2) return n;
    return fib(n - 1) + fib(n - 2);
}

int main(void) {
    int report = getenv("NOCTIS_TIME_REPORT") != NULL;
    long long t0 = now_ns();
    printf("%lld\n", (long long)fib(30));
    if (report) fprintf(stderr, "[c time] %lld\n", now_ns() - t0);
    return 0;
}
