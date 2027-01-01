/**
 * C runtime shim compiled with programs on the LLVM path.
 * The hot operations (list length, index read/write, push, for-in, text length,
 * literals) are emitted inline as LLVM IR; text concat/convert/equality and list
 * creation/growth are `alwaysinline` helpers defined in the same LLVM module.
 * This shim only holds the failure exits and the C `main` wrapper, so no shim
 * call sits on a hot path.
 */
export const LLVM_RUNTIME_C = `/* Noctis LLVM backend runtime shim: failure exits and process entry. */
#include <stdio.h>
#include <stdlib.h>

static void n_fail_msg(const char *msg) __attribute__((noreturn));
static void n_fail_msg(const char *msg) {
  fprintf(stderr, "noctis: %s\\n", msg);
  exit(1);
}
void n_div_fail(void) { n_fail_msg("division by zero"); }
void n_mod_fail(void) { n_fail_msg("modulo by zero"); }
void n_oom(void) { n_fail_msg("out of memory"); }
void n_list_oob_fail(void) { n_fail_msg("list index out of range"); }
void n_list_pop_fail(void) { n_fail_msg("pop from an empty list"); }

/* ---- process entry: the Noctis main function is lowered as __noctis_main ---- */
extern void __noctis_main(void);
int main(void) {
  __noctis_main();
  return 0;
}
`;
