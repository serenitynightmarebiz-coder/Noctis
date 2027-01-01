#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static long long now_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000000000LL + t.tv_nsec;
}

int main(void) {
    int report = getenv("NOCTIS_TIME_REPORT") != NULL;
    long long t0 = now_ns();
    int n = 1000000;
    bool *flags = (bool *)malloc((size_t)n);
    if (!flags) return 1;
    int count = 0;
    for (int round = 0; round < 10; round++) {
        for (int i = 0; i < n; i++) flags[i] = true;
        flags[0] = false;
        flags[1] = false;
        for (int p = 2; p * p < n; p++) {
            if (flags[p]) {
                for (int m = p * p; m < n; m += p) flags[m] = false;
            }
        }
        count = 0;
        for (int i = 0; i < n; i++) if (flags[i]) count++;
    }
    printf("%d\n", count);
    free(flags);
    if (report) fprintf(stderr, "[c time] %lld\n", now_ns() - t0);
    return 0;
}
