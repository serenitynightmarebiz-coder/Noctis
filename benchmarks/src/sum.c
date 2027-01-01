#include <stdint.h>
#include <stdio.h>

static int64_t work(int64_t n) {
    int64_t acc = 0;
    for (int64_t i = 0; i < n; i++) {
        acc += i * 3 - (i % 7);
    }
    return acc;
}

int main(void) {
    printf("%lld\n", (long long)work(50000000LL));
    return 0;
}
