// C runtime embedded in every native build. It is intentionally small and readable.
// Memory: conservative mark-sweep collector. Stack words and object payloads are scanned
// for pointers into the allocation table, so no type metadata is needed.
export const RUNTIME_C = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <string.h>
#include <math.h>
#include <time.h>
#include <setjmp.h>
#include <sys/stat.h>

static void n_fail(const char *msg) {
  fprintf(stderr, "noctis: fail: %s\n", msg);
  exit(1);
}
static void n_assert_fail_raw(const char *file, int line) {
  fprintf(stderr, "noctis: assertion failed at %s:%d\n", file, line);
  exit(1);
}
static void n_bounds_fail(const char *what) {
  fprintf(stderr, "noctis: %s out of range\n", what);
  exit(1);
}

/* ---- conservative mark-sweep GC ---- */
typedef struct NObj { struct NObj *next; size_t size; uint8_t mark; } NObj;
static NObj *n_objs = NULL;
static size_t n_heap_bytes = 0, n_threshold = 4u * 1024u * 1024u;
static size_t n_allocs = 0, n_gcs = 0, n_live = 0;
static int n_gc_stress = 0, n_gc_stats = 0;
static char *n_stack_bottom = NULL;
static NObj **n_table = NULL;
static size_t n_table_cap = 0, n_table_len = 0;

static size_t n_hash(void *p) {
  uintptr_t x = (uintptr_t)p;
  x ^= x >> 33; x *= 0xff51afd7ed558ccdULL; x ^= x >> 33;
  return (size_t)x;
}
static NObj *n_table_find(void *p) {
  if (!n_table || n_table_cap == 0 || p == NULL) return NULL;
  size_t mask = n_table_cap - 1, i = n_hash(p) & mask;
  while (n_table[i]) {
    if ((void *)(n_table[i] + 1) == p) return n_table[i];
    i = (i + 1) & mask;
  }
  return NULL;
}
static void n_table_put_raw(NObj **tab, size_t cap, NObj *o) {
  size_t mask = cap - 1, i = n_hash((void *)(o + 1)) & mask;
  while (tab[i]) i = (i + 1) & mask;
  tab[i] = o;
}
static void n_table_rebuild(void) {
  size_t cap = 1024;
  while (cap < (n_table_len + 1) * 2) cap *= 2;
  NObj **tab = (NObj **)calloc(cap, sizeof(NObj *));
  if (!tab) { fputs("noctis: out of memory\n", stderr); exit(1); }
  for (NObj *o = n_objs; o; o = o->next) n_table_put_raw(tab, cap, o);
  free(n_table);
  n_table = tab; n_table_cap = cap;
}
static void n_table_insert(NObj *o) {
  if (!n_table || (n_table_len + 1) * 10 >= n_table_cap * 7) {
    n_table_len++;
    size_t cap = 1024;
    while (cap < (n_table_len + 1) * 2) cap *= 2;
    NObj **tab = (NObj **)calloc(cap, sizeof(NObj *));
    if (!tab) { fputs("noctis: out of memory\n", stderr); exit(1); }
    if (n_table) {
      for (size_t i = 0; i < n_table_cap; i++) if (n_table[i]) n_table_put_raw(tab, cap, n_table[i]);
      free(n_table);
    }
    n_table = tab; n_table_cap = cap;
  }
  n_table_put_raw(n_table, n_table_cap, o);
  n_table_len++;
}
static void n_mark(NObj *o) {
  if (o->mark) return;
  o->mark = 1;
  uintptr_t *w = (uintptr_t *)(o + 1);
  size_t n = o->size / sizeof(uintptr_t);
  for (size_t i = 0; i < n; i++) {
    NObj *c = n_table_find((void *)w[i]);
    if (c) n_mark(c);
  }
}
static void n_scan_words(uintptr_t lo, uintptr_t hi) {
  lo = (lo + 7u) & ~(uintptr_t)7u;
  hi &= ~(uintptr_t)7u;
  for (uintptr_t a = lo; a < hi; a += 8) {
    void *p = *(void **)a;
    NObj *o = n_table_find(p);
    if (o) n_mark(o);
  }
}
static void n_gc(void) {
  jmp_buf regs;
  setjmp(regs);
  n_scan_words((uintptr_t)&regs, (uintptr_t)&regs + sizeof(regs));
  char here;
  uintptr_t cur = (uintptr_t)&here;
  if (n_stack_bottom) {
    uintptr_t bot = (uintptr_t)n_stack_bottom;
    if (cur < bot) n_scan_words(cur, bot); else n_scan_words(bot, cur);
  }
  NObj **pp = &n_objs;
  n_live = 0; n_heap_bytes = 0;
  while (*pp) {
    NObj *o = *pp;
    if (o->mark) {
      o->mark = 0; pp = &o->next;
      n_live++; n_heap_bytes += o->size + sizeof(NObj);
    } else {
      *pp = o->next;
      free(o);
    }
  }
  n_gcs++;
  n_table_rebuild();
}
static void *n_gc_alloc(size_t size) {
  if (n_gc_stress || (n_objs != NULL && n_heap_bytes + size + sizeof(NObj) > n_threshold)) {
    n_gc();
    n_threshold = n_heap_bytes * 2 + 4u * 1024u * 1024u;
  }
  NObj *o = (NObj *)malloc(sizeof(NObj) + size);
  if (!o) { fputs("noctis: out of memory\n", stderr); exit(1); }
  o->size = size; o->mark = 0;
  o->next = n_objs; n_objs = o;
  n_heap_bytes += size + sizeof(NObj); n_allocs++;
  memset((void *)(o + 1), 0, size);
  n_table_insert(o);
  return (void *)(o + 1);
}

/* ---- strings ---- */
typedef struct { int64_t len; char data[]; } NStr;
static NStr *n_str_new(const char *s, int64_t len) {
  NStr *o = (NStr *)n_gc_alloc(sizeof(NStr) + (size_t)len + 1);
  o->len = len;
  if (len > 0) memcpy(o->data, s, (size_t)len);
  o->data[len] = 0;
  return o;
}
static NStr *n_str_lit(const char *s) { return n_str_new(s, (int64_t)strlen(s)); }
static NStr *n_str_from_cstr(const char *s) { return n_str_new(s ? s : "", (int64_t)strlen(s ? s : "")); }
static const char *n_cstr(NStr *s) { return s ? s->data : ""; }
static NStr *n_str_concat(NStr *a, NStr *b) {
  if (!a) a = n_str_lit("");
  if (!b) b = n_str_lit("");
  NStr *o = (NStr *)n_gc_alloc(sizeof(NStr) + (size_t)a->len + (size_t)b->len + 1);
  o->len = a->len + b->len;
  memcpy(o->data, a->data, (size_t)a->len);
  memcpy(o->data + a->len, b->data, (size_t)b->len);
  o->data[o->len] = 0;
  return o;
}
static bool n_str_eq(NStr *a, NStr *b) {
  if (!a || !b) return a == b;
  return a->len == b->len && memcmp(a->data, b->data, (size_t)a->len) == 0;
}
static NStr *n_str_at(NStr *s, int64_t i) {
  if (i < 0 || i >= s->len) n_bounds_fail("string index");
  return n_str_new(s->data + i, 1);
}
static NStr *n_from_i64(int64_t v) {
  char buf[32]; int n = snprintf(buf, sizeof buf, "%lld", (long long)v);
  return n_str_new(buf, (int64_t)n);
}
static NStr *n_from_f64(double v) {
  char buf[64]; int n = snprintf(buf, sizeof buf, "%.15g", v);
  return n_str_new(buf, (int64_t)n);
}
static NStr *n_from_bool(bool v) { return n_str_lit(v ? "true" : "false"); }
static int64_t n_parse_i64(NStr *s) { return strtoll(s ? s->data : "", NULL, 10); }
static double n_parse_f64(NStr *s) { return strtod(s ? s->data : "", NULL); }
static void n_fail_str(NStr *s) { n_fail(s ? s->data : "(no message)"); }
static void n_assert_fail(const char *file, int line, NStr *msg) {
  if (msg) fprintf(stderr, "noctis: assertion failed at %s:%d: %s\n", file, line, msg->data);
  else fprintf(stderr, "noctis: assertion failed at %s:%d\n", file, line);
  exit(1);
}

/* ---- printing ---- */
static void n_print_i64(int64_t v) { printf("%lld", (long long)v); }
static void n_print_f64(double v) { printf("%.15g", v); }
static void n_print_bool(bool v) { fputs(v ? "true" : "false", stdout); }
static void n_print_str(NStr *s) { if (s) fwrite(s->data, 1, (size_t)s->len, stdout); }
static void n_print_cstr(const char *s) { fputs(s ? s : "", stdout); }
static void n_print_space(void) { putchar(' '); }
static void n_print_nl(void) { putchar('\n'); }

/* ---- lists ---- */
typedef struct { int64_t len; int64_t cap; int64_t kind; int64_t *data; } NList;
enum { N_LIST_I64 = 0, N_LIST_F64 = 1, N_LIST_BOOL = 2, N_LIST_STR = 3, N_LIST_PTR = 4 };
static NList *n_list_new(int64_t kind) {
  NList *l = (NList *)n_gc_alloc(sizeof(NList));
  l->kind = kind;
  return l;
}
static void n_list_grow(NList *l, int64_t need) {
  if (need <= l->cap) return;
  int64_t cap = l->cap ? l->cap * 2 : 4;
  while (cap < need) cap *= 2;
  int64_t *nd = (int64_t *)n_gc_alloc((size_t)cap * 8u);
  if (l->len > 0 && l->data) memcpy(nd, l->data, (size_t)l->len * 8u);
  l->data = nd; l->cap = cap;
}
static void n_push_bits(NList *l, int64_t bits) {
  n_list_grow(l, l->len + 1);
  l->data[l->len++] = bits;
}
static void n_list_push_i(NList *l, int64_t v) { n_push_bits(l, v); }
static void n_list_push_f(NList *l, double v) {
  union { double d; int64_t i; } u;
  u.d = v; n_push_bits(l, u.i);
}
static void n_list_push_b(NList *l, bool v) { n_push_bits(l, v ? 1 : 0); }
static void n_list_push_p(NList *l, void *v) { n_push_bits(l, (int64_t)(intptr_t)v); }
static int64_t n_list_check(NList *l, int64_t i) {
  if (!l) n_fail("list is null");
  if (i < 0 || i >= l->len) n_bounds_fail("list index");
  return i;
}
static int64_t n_list_get_i(NList *l, int64_t i) { return l->data[n_list_check(l, i)]; }
static double n_list_get_f(NList *l, int64_t i) {
  union { int64_t i; double d; } u;
  u.i = l->data[n_list_check(l, i)]; return u.d;
}
static bool n_list_get_b(NList *l, int64_t i) { return l->data[n_list_check(l, i)] != 0; }
static void *n_list_get_p(NList *l, int64_t i) { return (void *)(intptr_t)l->data[n_list_check(l, i)]; }
static void n_list_set_i(NList *l, int64_t i, int64_t v) { l->data[n_list_check(l, i)] = v; }
static void n_list_set_f(NList *l, int64_t i, double v) {
  union { double d; int64_t i; } u;
  u.d = v; l->data[n_list_check(l, i)] = u.i;
}
static void n_list_set_b(NList *l, int64_t i, bool v) { l->data[n_list_check(l, i)] = v ? 1 : 0; }
static void n_list_set_p(NList *l, int64_t i, void *v) { l->data[n_list_check(l, i)] = (int64_t)(intptr_t)v; }
static int64_t n_list_pop_bits(NList *l) {
  if (!l || l->len <= 0) n_fail("pop from an empty list");
  return l->data[--l->len];
}
static int64_t n_list_pop_i(NList *l) { return n_list_pop_bits(l); }
static double n_list_pop_f(NList *l) {
  union { int64_t i; double d; } u;
  u.i = n_list_pop_bits(l); return u.d;
}
static bool n_list_pop_b(NList *l) { return n_list_pop_bits(l) != 0; }
static void *n_list_pop_p(NList *l) { return (void *)(intptr_t)n_list_pop_bits(l); }
static void n_print_list(NList *l) {
  if (!l) { fputs("[]", stdout); return; }
  putchar('[');
  for (int64_t i = 0; i < l->len; i++) {
    if (i) fputs(", ", stdout);
    switch (l->kind) {
      case N_LIST_I64: n_print_i64(l->data[i]); break;
      case N_LIST_F64: { union { int64_t i; double d; } u; u.i = l->data[i]; n_print_f64(u.d); break; }
      case N_LIST_BOOL: n_print_bool(l->data[i] != 0); break;
      case N_LIST_STR: n_print_str((NStr *)(intptr_t)l->data[i]); break;
      default: fputs("<value>", stdout); break;
    }
  }
  putchar(']');
}

/* ---- math helpers ---- */
static int64_t n_iabs(int64_t v) { return v < 0 ? -v : v; }
static int64_t n_imin(int64_t a, int64_t b) { return a < b ? a : b; }
static int64_t n_imax(int64_t a, int64_t b) { return a > b ? a : b; }

/* ---- file system, environment, time, random ---- */
static NStr *n_fs_read(NStr *path) {
  FILE *f = fopen(path->data, "rb");
  if (!f) { fprintf(stderr, "noctis: cannot open file for reading: %s\n", path->data); exit(1); }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  fseek(f, 0, SEEK_SET);
  NStr *s = (NStr *)n_gc_alloc(sizeof(NStr) + (size_t)n + 1);
  s->len = (int64_t)n;
  if (n > 0 && fread(s->data, 1, (size_t)n, f) != (size_t)n) { fclose(f); n_fail("failed to read file"); }
  fclose(f);
  s->data[n] = 0;
  return s;
}
static bool n_fs_write(NStr *path, NStr *text) {
  FILE *f = fopen(path->data, "wb");
  if (!f) return false;
  bool ok = fwrite(text->data, 1, (size_t)text->len, f) == (size_t)text->len;
  fclose(f);
  return ok;
}
static bool n_fs_exists(NStr *path) {
  struct stat st;
  return stat(path->data, &st) == 0;
}
static int n_argc = 0;
static char **n_argv = NULL;
static NList *n_args(void) {
  NList *l = n_list_new(N_LIST_STR);
  for (int i = 1; i < n_argc; i++) n_list_push_p(l, n_str_from_cstr(n_argv[i]));
  return l;
}
static NStr *n_env_get(NStr *name) {
  const char *v = getenv(name->data);
  return v ? n_str_from_cstr(v) : n_str_lit("");
}
static int64_t n_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
static void n_sleep_ms(int64_t ms) {
  struct timespec ts;
  if (ms < 0) ms = 0;
  ts.tv_sec = ms / 1000;
  ts.tv_nsec = (ms % 1000) * 1000000L;
  nanosleep(&ts, NULL);
}
static uint64_t n_rng_state = 0x9E3779B97F4A7C15ULL;
static int64_t n_random_next(void) {
  uint64_t x = n_rng_state;
  x ^= x >> 12; x ^= x << 25; x ^= x >> 27;
  n_rng_state = x;
  return (int64_t)((x * 2685821657736338717ULL) >> 1);
}
static NStr *n_read_line(void) {
  size_t cap = 128, len = 0;
  char *buf = (char *)malloc(cap);
  if (!buf) n_fail("out of memory");
  int ch;
  while ((ch = getchar()) != EOF && ch != '\n') {
    if (len + 1 >= cap) { cap *= 2; buf = (char *)realloc(buf, cap); if (!buf) n_fail("out of memory"); }
    buf[len++] = (char)ch;
  }
  NStr *s = n_str_new(buf, (int64_t)len);
  free(buf);
  return s;
}
static void n_gc_report(void) {
  size_t live = 0, bytes = 0;
  for (NObj *o = n_objs; o; o = o->next) { live++; bytes += o->size + sizeof(NObj); }
  fprintf(stderr, "[noctis gc] allocations=%zu collections=%zu live_objects=%zu live_bytes=%zu\n", n_allocs, n_gcs, live, bytes);
}
static void n_init(int argc, char **argv) {
  char anchor;
  n_stack_bottom = &anchor;
  n_argc = argc; n_argv = argv;
  if (getenv("NOCTIS_GC_STRESS")) n_gc_stress = 1;
  if (getenv("NOCTIS_GC_STATS")) n_gc_stats = 1;
}
static void n_shutdown(void) {
  if (n_gc_stats) n_gc_report();
}
`;
