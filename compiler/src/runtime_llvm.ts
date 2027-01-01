/**
 * C runtime shim compiled with programs on the LLVM path.
 * The LLVM IR uses printf directly for output; this shim provides text
 * concat/convert helpers, len, and growable lists (i64, f64, bool, str).
 * Layout of NStr ({ i64 len, ptr data }) matches the IR's { i64, ptr }.
 */
export const LLVM_RUNTIME_C = `/* Noctis LLVM backend runtime shim: strings and lists. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct NStr { int64_t len; char *data; } NStr;
typedef struct NList { int64_t len; int64_t cap; int64_t esize; char *data; } NList;

static void n_oom(void) { fputs("noctis: out of memory\\n", stderr); exit(1); }
static void n_fail_msg(const char *msg) { fprintf(stderr, "noctis: %s\\n", msg); exit(1); }
static void *n_alloc(int64_t n) {
  void *p = malloc((size_t)(n > 0 ? n : 1));
  if (!p) n_oom();
  return p;
}

/* ---- whole number division and modulo failure messages ---- */
void n_div_fail(void) { n_fail_msg("division by zero"); }
void n_mod_fail(void) { n_fail_msg("modulo by zero"); }

/* ---- strings ---- */
static NStr *n_str_new(const char *data, int64_t len) {
  NStr *s = (NStr *)n_alloc((int64_t)sizeof(NStr));
  char *d = (char *)n_alloc(len + 1);
  if (len > 0) memcpy(d, data, (size_t)len);
  d[len] = 0;
  s->len = len;
  s->data = d;
  return s;
}
NStr *n_str_lit(const char *data, int64_t len) { return n_str_new(data, len); }
NStr *n_str_concat(NStr *a, NStr *b) {
  int64_t al = a ? a->len : 0;
  int64_t bl = b ? b->len : 0;
  NStr *s = (NStr *)n_alloc((int64_t)sizeof(NStr));
  char *d = (char *)n_alloc(al + bl + 1);
  if (al > 0) memcpy(d, a->data, (size_t)al);
  if (bl > 0) memcpy(d + al, b->data, (size_t)bl);
  d[al + bl] = 0;
  s->len = al + bl;
  s->data = d;
  return s;
}
NStr *n_from_i64(int64_t v) {
  char buf[32];
  int n = snprintf(buf, sizeof buf, "%lld", (long long)v);
  return n_str_new(buf, (int64_t)n);
}
NStr *n_from_f64(double v) {
  char buf[64];
  int n = snprintf(buf, sizeof buf, "%.15g", v);
  return n_str_new(buf, (int64_t)n);
}
NStr *n_from_bool(int64_t v) { return n_str_new(v ? "true" : "false", v ? 4 : 5); }
int64_t n_str_len(NStr *s) { return s ? s->len : 0; }
int64_t n_str_eq(NStr *a, NStr *b) {
  int64_t al = a ? a->len : 0;
  int64_t bl = b ? b->len : 0;
  if (al != bl) return 0;
  if (al == 0) return 1;
  return memcmp(a->data, b->data, (size_t)al) == 0 ? 1 : 0;
}

/* ---- lists ---- */
NList *n_list_new(int64_t esize) {
  NList *l = (NList *)n_alloc((int64_t)sizeof(NList));
  l->len = 0;
  l->cap = 0;
  l->esize = esize;
  l->data = NULL;
  return l;
}
int64_t n_list_len(NList *l) { return l ? l->len : 0; }
static void n_list_grow(NList *l, int64_t need) {
  if (!l) n_fail_msg("list is null");
  if (need <= l->cap) return;
  int64_t cap = l->cap ? l->cap * 2 : 8;
  while (cap < need) cap *= 2;
  char *d = (char *)n_alloc(cap * l->esize);
  if (l->len > 0 && l->data) memcpy(d, l->data, (size_t)(l->len * l->esize));
  free(l->data);
  l->data = d;
  l->cap = cap;
}
static int64_t n_list_index(NList *l, int64_t i) {
  if (!l) n_fail_msg("list is null");
  if (i < 0 || i >= l->len) n_fail_msg("list index out of range");
  return i;
}
void n_list_push_i(NList *l, int64_t v) { n_list_grow(l, l->len + 1); memcpy(l->data + l->len * 8, &v, 8); l->len++; }
void n_list_push_f(NList *l, double v) { n_list_grow(l, l->len + 1); memcpy(l->data + l->len * 8, &v, 8); l->len++; }
void n_list_push_b(NList *l, int64_t v) {
  n_list_grow(l, l->len + 1);
  uint8_t b = v ? 1 : 0;
  memcpy(l->data + l->len, &b, 1);
  l->len++;
}
void n_list_push_p(NList *l, void *v) { n_list_grow(l, l->len + 1); memcpy(l->data + l->len * 8, &v, 8); l->len++; }
int64_t n_list_get_i(NList *l, int64_t i) { int64_t v = 0; memcpy(&v, l->data + n_list_index(l, i) * 8, 8); return v; }
double n_list_get_f(NList *l, int64_t i) { double v = 0; memcpy(&v, l->data + n_list_index(l, i) * 8, 8); return v; }
int64_t n_list_get_b(NList *l, int64_t i) {
  uint8_t b = 0;
  memcpy(&b, l->data + n_list_index(l, i), 1);
  return b ? 1 : 0;
}
void *n_list_get_p(NList *l, int64_t i) { void *v = NULL; memcpy(&v, l->data + n_list_index(l, i) * 8, 8); return v; }
void n_list_set_i(NList *l, int64_t i, int64_t v) { memcpy(l->data + n_list_index(l, i) * 8, &v, 8); }
void n_list_set_f(NList *l, int64_t i, double v) { memcpy(l->data + n_list_index(l, i) * 8, &v, 8); }
void n_list_set_b(NList *l, int64_t i, int64_t v) {
  uint8_t b = v ? 1 : 0;
  memcpy(l->data + n_list_index(l, i), &b, 1);
}
void n_list_set_p(NList *l, int64_t i, void *v) { memcpy(l->data + n_list_index(l, i) * 8, &v, 8); }
static int64_t n_list_pop_bits(NList *l) {
  if (!l || l->len <= 0) n_fail_msg("pop from an empty list");
  int64_t v = 0;
  memcpy(&v, l->data + (--l->len) * 8, 8);
  return v;
}
int64_t n_list_pop_i(NList *l) { return n_list_pop_bits(l); }
double n_list_pop_f(NList *l) {
  int64_t bits = n_list_pop_bits(l);
  double d = 0;
  memcpy(&d, &bits, 8);
  return d;
}
int64_t n_list_pop_b(NList *l) {
  if (!l || l->len <= 0) n_fail_msg("pop from an empty list");
  uint8_t b = 0;
  memcpy(&b, l->data + (--l->len), 1);
  return b ? 1 : 0;
}
void *n_list_pop_p(NList *l) {
  int64_t bits = n_list_pop_bits(l);
  void *p = NULL;
  memcpy(&p, &bits, 8);
  return p;
}

/* ---- process entry: the Noctis main function is lowered as __noctis_main ---- */
extern void __noctis_main(void);
int main(void) {
  __noctis_main();
  return 0;
}
`;
