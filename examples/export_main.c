#include <stdint.h>
#include <stdio.h>

extern int64_t triple(int64_t x);
extern int64_t forty_two(void);

int main(void) {
    printf("triple(14) = %lld\n", (long long)triple(14));
    printf("forty_two() = %lld\n", (long long)forty_two());
    return 0;
}
