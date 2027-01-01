#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

int main(void) {
    int n = 1000000;
    bool *flags = (bool *)malloc((size_t)n);
    if (!flags) return 1;
    for (int i = 0; i < n; i++) flags[i] = true;
    flags[0] = false;
    flags[1] = false;
    for (int p = 2; p * p < n; p++) {
        if (flags[p]) {
            for (int m = p * p; m < n; m += p) flags[m] = false;
        }
    }
    int count = 0;
    for (int i = 0; i < n; i++) if (flags[i]) count++;
    printf("%d\n", count);
    free(flags);
    return 0;
}
