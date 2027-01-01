#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static long long now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000000000LL + t.tv_nsec;
}

static int64_t work(int64_t n) {
    int64_t acc = 0;
    for (int64_t i = 0; i < n; i++) {
        acc += i * 3 - (i % 7);
    }
    return acc;
}

int main(void) {
    int report = getenv("NOCTIS_TIME_REPORT") != NULL;
    long long t0 = now_ns();
    printf("%lld\n", (long long)work(50000000LL));
    if (report) fprintf(stderr, "[c time] %lld\n", now_ns() - t0);
    return 0;
}
