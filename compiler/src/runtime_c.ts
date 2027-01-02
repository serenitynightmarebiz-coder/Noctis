// C runtime embedded in every native build. It is intentionally small and readable.
// Memory: exact mark-sweep collector. Generated code registers every GC-typed variable
// as a root slot (N_ROOT), and each object carries a scan kind: raw (no pointers),
// all-words pointer array, or a descriptor with pointer field offsets. Collection runs
// only at statement safe points (n_gc_maybe), never in the middle of an expression.
export const RUNTIME_C = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <string.h>
#include <math.h>
#include <time.h>
#include <sys/stat.h>
#include <sys/socket.h>
#include <netdb.h>
#include <unistd.h>
#include <errno.h>
#include <ctype.h>
#include <regex.h>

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

/* ---- exact mark-sweep collector ---- */
typedef struct NObj {
  struct NObj *next, *prev;
  size_t size;
  uint8_t mark;
  uint8_t scan;
  uint32_t nptrs;
  const uint32_t *offs;
} NObj;
enum { N_SCAN_NONE = 0, N_SCAN_ALL = 1, N_SCAN_DESC = 2 };
typedef struct NRoot { struct NRoot *prev; void **slot; } NRoot;
static NObj *n_objs = NULL;
static NRoot *n_roots = NULL;
static size_t n_heap_bytes = 0, n_threshold = 4u * 1024u * 1024u;
static size_t n_allocs = 0, n_gcs = 0, n_live = 0, n_arena_allocs = 0;
static int n_gc_stress = 0, n_gc_stats = 0, n_time_report = 0;
static struct timespec n_bench_start;

static void n_root_pop(NRoot *r) { n_roots = r->prev; }
#define N_ROOT(name, lvalue) NRoot name __attribute__((cleanup(n_root_pop))) = { n_roots, (void **)&(lvalue) }; n_roots = &name;
#define N_ARENA(name) NArena name __attribute__((cleanup(n_arena_cleanup))) = { NULL };

static void *n_gc_alloc_desc(size_t size, uint8_t scan, const uint32_t *offs, uint32_t nptrs) {
  NObj *o = (NObj *)malloc(sizeof(NObj) + size);
  if (!o) { fputs("noctis: out of memory\n", stderr); exit(1); }
  o->size = size; o->mark = 0; o->scan = scan; o->offs = offs; o->nptrs = nptrs;
  o->prev = NULL; o->next = n_objs;
  if (n_objs) n_objs->prev = o;
  n_objs = o;
  n_heap_bytes += size + sizeof(NObj); n_allocs++;
  memset((void *)(o + 1), 0, size);
  return (void *)(o + 1);
}
static void *n_gc_alloc(size_t size) { return n_gc_alloc_desc(size, N_SCAN_NONE, NULL, 0); }
static void *n_gc_alloc_ptr_array(size_t size) { return n_gc_alloc_desc(size, N_SCAN_ALL, NULL, 0); }
static void n_gc_free(void *p) {
  if (!p) return;
  NObj *o = ((NObj *)p) - 1;
  if (o->prev) o->prev->next = o->next; else n_objs = o->next;
  if (o->next) o->next->prev = o->prev;
  if (n_heap_bytes >= o->size + sizeof(NObj)) n_heap_bytes -= o->size + sizeof(NObj);
  free(o);
}
static void n_mark_ptr(void *p) {
  if (!p) return;
  NObj *o = ((NObj *)p) - 1;
  if (o->mark) return;
  o->mark = 1;
  if (o->scan == N_SCAN_ALL) {
    void **ptrs = (void **)p;
    size_t n = o->size / sizeof(void *);
    for (size_t i = 0; i < n; i++) n_mark_ptr(ptrs[i]);
  } else if (o->scan == N_SCAN_DESC) {
    char *base = (char *)p;
    for (uint32_t i = 0; i < o->nptrs; i++) n_mark_ptr(*(void **)(base + o->offs[i]));
  }
}
static void n_gc(void) {
  for (NRoot *r = n_roots; r; r = r->prev) {
    void *p = *r->slot;
    if (p) n_mark_ptr(p);
  }
  NObj *o = n_objs;
  n_live = 0; n_heap_bytes = 0;
  while (o) {
    NObj *next = o->next;
    if (o->mark) {
      o->mark = 0; n_live++; n_heap_bytes += o->size + sizeof(NObj);
    } else {
      if (o->prev) o->prev->next = o->next; else n_objs = o->next;
      if (o->next) o->next->prev = o->prev;
      free(o);
    }
    o = next;
  }
  n_gcs++;
  n_threshold = n_heap_bytes * 2 + 4u * 1024u * 1024u;
}
static inline __attribute__((always_inline)) void n_gc_maybe(void) {
  if (__builtin_expect(n_gc_stress || (n_objs != NULL && n_heap_bytes > n_threshold), 0)) n_gc();
}

/* ---- per-scope arenas (bump allocation, reset at scope or loop iteration) ---- */
typedef struct NArenaChunk { struct NArenaChunk *next; size_t used, cap; } NArenaChunk;
typedef struct NArena { NArenaChunk *head; } NArena;
static void n_arena_init(NArena *a) { a->head = NULL; }
static void n_arena_reset(NArena *a) {
  for (NArenaChunk *c = a->head; c; c = c->next) c->used = 0;
}
static void n_arena_free(NArena *a) {
  NArenaChunk *c = a->head;
  while (c) { NArenaChunk *next = c->next; free(c); c = next; }
  a->head = NULL;
}
static void n_arena_cleanup(NArena *a) { n_arena_free(a); }
static void *n_arena_alloc(NArena *a, size_t size) {
  size = (size + 15u) & ~(size_t)15u;
  if (size == 0) size = 16u;
  NArenaChunk *c = a->head;
  while (c && c->used + size > c->cap) c = c->next;
  if (!c) {
    size_t cap = size > 65536u ? size : 65536u;
    c = (NArenaChunk *)malloc(sizeof(NArenaChunk) + cap);
    if (!c) { fputs("noctis: out of memory\n", stderr); exit(1); }
    c->next = a->head; c->used = 0; c->cap = cap;
    a->head = c;
  }
  void *p = (void *)((char *)(c + 1) + c->used);
  c->used += size;
  n_arena_allocs++;
  return p;
}

/* ---- manual raw buffers: malloc/free, arena frame, fixed-size pool, custom ---- */
typedef struct NRaw { int64_t len; int64_t *data; int32_t mode; } NRaw;
enum { N_RAW_SYS = 0, N_RAW_ARENA = 1, N_RAW_POOL = 2, N_RAW_CUSTOM_C = 3 };
extern void *noctis_alloc(size_t size) __attribute__((weak));
extern void noctis_free(void *p) __attribute__((weak));
static int n_raw_mode = 0; /* 0 default (system), 1 frame arena, 2 fixed pool, 3 custom C */
static int64_t n_raw_limit = 0, n_frame_used = 0;
static NArena *n_frame_arena = NULL;
static void *n_pool_free = NULL;
typedef struct NFrameGuard { NArena *prev; NArena arena; int64_t prev_used; } NFrameGuard;
static void n_frame_guard_cleanup(NFrameGuard *g) {
  n_frame_arena = g->prev;
  n_frame_used = g->prev_used;
  n_arena_free(&g->arena);
}
#define N_FRAME(name) NFrameGuard name __attribute__((cleanup(n_frame_guard_cleanup))) = { n_frame_arena, { NULL }, n_frame_used }; n_frame_arena = &name.arena;
static void n_set_raw_mode(int mode, int64_t limit) { n_raw_mode = mode; n_raw_limit = limit; }
static NRaw *n_raw_sys_new(int64_t n) {
  if (n < 0) n = 0;
  NRaw *r = (NRaw *)malloc(sizeof(NRaw));
  if (!r) { fputs("noctis: out of memory\n", stderr); exit(1); }
  r->len = n; r->mode = N_RAW_SYS;
  r->data = n ? (int64_t *)calloc((size_t)n, sizeof(int64_t)) : NULL;
  if (n && !r->data) { fputs("noctis: out of memory\n", stderr); exit(1); }
  return r;
}
static NRaw *n_raw_new(int64_t n) {
  if (n < 0) n = 0;
  size_t bytes = (size_t)n * sizeof(int64_t);
  if (n_frame_arena) {
    if (n_raw_limit > 0 && n_frame_used + (int64_t)bytes + (int64_t)sizeof(NRaw) > n_raw_limit) {
      n_fail("frame memory limit exceeded");
    }
    n_frame_used += (int64_t)bytes + (int64_t)sizeof(NRaw);
    NRaw *r = (NRaw *)n_arena_alloc(n_frame_arena, sizeof(NRaw));
    memset(r, 0, sizeof(NRaw));
    r->len = n; r->mode = N_RAW_ARENA;
    r->data = n ? (int64_t *)n_arena_alloc(n_frame_arena, bytes) : NULL;
    if (n) memset(r->data, 0, bytes);
    return r;
  }
  if (n_raw_mode == 2) {
    size_t hdr = (sizeof(NRaw) + 15u) & ~(size_t)15u;
    size_t payload = 1024u - hdr;
    if (bytes > payload) n_fail("pool allocator block is 1024 bytes: at most 124 whole slots per buffer");
    void *mem;
    if (n_pool_free) { mem = n_pool_free; n_pool_free = *(void **)mem; }
    else { mem = malloc(1024u); if (!mem) { fputs("noctis: out of memory\n", stderr); exit(1); } }
    NRaw *r = (NRaw *)mem;
    r->len = n; r->mode = N_RAW_POOL;
    r->data = (int64_t *)((char *)mem + hdr);
    if (n) memset(r->data, 0, bytes);
    return r;
  }
  if (n_raw_mode == 3) {
    if (!noctis_alloc || !noctis_free) n_fail("settings gc allocator c needs linked noctis_alloc and noctis_free");
    NRaw *r = (NRaw *)malloc(sizeof(NRaw));
    if (!r) { fputs("noctis: out of memory\n", stderr); exit(1); }
    r->len = n; r->mode = N_RAW_CUSTOM_C;
    r->data = n ? (int64_t *)noctis_alloc(bytes) : NULL;
    if (n && !r->data) { free(r); n_fail("custom allocator returned null"); }
    if (n) memset(r->data, 0, bytes);
    return r;
  }
  return n_raw_sys_new(n);
}
static void n_raw_release(NRaw **p) {
  if (!p || !*p) return;
  NRaw *r = *p;
  if (r->mode == N_RAW_ARENA) { *p = NULL; return; }
  if (r->mode == N_RAW_POOL) { *(void **)r = n_pool_free; n_pool_free = (void *)r; *p = NULL; return; }
  if (r->mode == N_RAW_CUSTOM_C) { if (noctis_free && r->data) noctis_free(r->data); free(r); *p = NULL; return; }
  free(r->data); free(r); *p = NULL;
}
static void n_raw_sys_release(NRaw **p) {
  if (!p || !*p) return;
  NRaw *r = *p;
  free(r->data); free(r); *p = NULL;
}
static void n_raw_defer_cleanup(NRaw ***slot) {
  if (slot && *slot) { n_raw_release(*slot); *slot = NULL; }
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
static NStr *n_str_at_unchecked(NStr *s, int64_t i) {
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

/* Fast decimal to double. The common case (short mantissa, small decimal exponent)
   is converted exactly with one multiply or one divide by a power of ten, which is
   the Clinger path: the mantissa fits a double exactly, the power of ten is exact,
   and the single operation is correctly rounded. Anything outside that window
   (long mantissas, huge exponents, inf/nan, invalid text) goes to strtod, which
   keeps the old behaviour bit for bit. */
static const double n_pow10[23] = { 1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11,
                                    1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22 };
static bool n_f64_fast(const char *s, const char *end, double *out) {
  const char *p = s;
  bool neg = false;
  if (p < end && (*p == '-' || *p == '+')) { neg = (*p == '-'); p++; }
  if (p >= end || *p < '0' || *p > '9') return false;
  uint64_t mant = 0;
  int exp10 = 0;
  int sig = 0;
  bool full = false;
  while (p < end && *p >= '0' && *p <= '9') {
    if (!full) {
      if (mant > (UINT64_MAX - 9) / 10) { full = true; }
      else { mant = mant * 10 + (uint64_t)(*p - '0'); if (mant != 0) sig++; }
    }
    p++;
  }
  if (p < end && *p == '.') {
    p++;
    if (p >= end || *p < '0' || *p > '9') return false;
    while (p < end && *p >= '0' && *p <= '9') {
      if (!full) {
        if (mant > (UINT64_MAX - 9) / 10) { full = true; }
        else { mant = mant * 10 + (uint64_t)(*p - '0'); exp10--; if (mant != 0) sig++; }
      }
      p++;
    }
  }
  if (p < end && (*p == 'e' || *p == 'E')) {
    p++;
    bool eneg = false;
    if (p < end && (*p == '-' || *p == '+')) { eneg = (*p == '-'); p++; }
    if (p >= end || *p < '0' || *p > '9') return false;
    int e = 0;
    while (p < end && *p >= '0' && *p <= '9') { if (e < 100000) e = e * 10 + (*p - '0'); p++; }
    exp10 += eneg ? -e : e;
  }
  if (p != end) return false;
  if (full || sig > 17) return false;
  if (mant == 0) { *out = neg ? -0.0 : 0.0; return true; }
  if (mant > ((uint64_t)1 << 53)) return false;
  double v;
  if (exp10 >= 0 && exp10 <= 22) v = (double)mant * n_pow10[exp10];
  else if (exp10 < 0 && exp10 >= -22) v = (double)mant / n_pow10[-exp10];
  else return false;
  *out = neg ? -v : v;
  return true;
}
static double n_f64_slice(const char *s, const char *end) {
  double v;
  if (n_f64_fast(s, end, &v)) return v;
  ptrdiff_t n = end - s;
  if (n < 0) return 0.0;
  char small[64];
  if (n < (ptrdiff_t)sizeof small) {
    memcpy(small, s, (size_t)n);
    small[n] = 0;
    return strtod(small, NULL);
  }
  char *tmp = (char *)malloc((size_t)n + 1);
  if (!tmp) return 0.0;
  memcpy(tmp, s, (size_t)n);
  tmp[n] = 0;
  v = strtod(tmp, NULL);
  free(tmp);
  return v;
}
static double n_parse_f64(NStr *s) {
  if (!s || s->len == 0) return 0.0;
  return n_f64_slice(s->data, s->data + s->len);
}
static void n_fail_str(NStr *s) { n_fail(s ? s->data : "(no message)"); }
static inline int64_t n_div_i64(int64_t a, int64_t b) {
  if (b == 0) n_fail("division by zero");
  return a / b;
}
static inline int64_t n_mod_i64(int64_t a, int64_t b) {
  if (b == 0) n_fail("modulo by zero");
  return a % b;
}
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
typedef struct NList { int64_t len; int64_t cap; int64_t kind; void *data; void *arena; } NList;
enum { N_LIST_I64 = 0, N_LIST_F64 = 1, N_LIST_BOOL = 2, N_LIST_STR = 3, N_LIST_PTR = 4 };
static const uint32_t n_list_desc[] = { offsetof(NList, data) };
static NList *n_list_new(int64_t kind) {
  NList *l = (NList *)n_gc_alloc_desc(sizeof(NList), N_SCAN_DESC, n_list_desc, 1);
  l->kind = kind;
  return l;
}
static NList *n_list_new_arena(NArena *a, int64_t kind) {
  NList *l = (NList *)n_arena_alloc(a, sizeof(NList));
  memset(l, 0, sizeof(NList));
  l->kind = kind;
  l->arena = a;
  return l;
}
static void n_list_grow(NList *l, int64_t need) {
  if (need <= l->cap) return;
  int64_t cap = l->cap ? l->cap * 2 : 4;
  while (cap < need) cap *= 2;
  size_t esize = (l->kind == N_LIST_BOOL) ? 1u : 8u;
  void *nd;
  if (l->arena) {
    nd = n_arena_alloc((NArena *)l->arena, (size_t)cap * esize);
  } else if (l->kind == N_LIST_STR || l->kind == N_LIST_PTR) {
    nd = n_gc_alloc_ptr_array((size_t)cap * 8u);
  } else {
    nd = n_gc_alloc((size_t)cap * esize);
  }
  if (l->len > 0 && l->data) memcpy(nd, l->data, (size_t)l->len * esize);
  if (!l->arena && l->data) n_gc_free(l->data);
  l->data = nd; l->cap = cap;
}
static void n_list_free(NList *l) {
  if (!l || l->arena) return;
  if (l->data) n_gc_free(l->data);
  n_gc_free(l);
}
static void n_list_cleanup(NList **p) { if (*p) n_list_free(*p); }
typedef struct NOwned { NRoot root; NList *list; } NOwned;
static void n_owned_cleanup(NOwned *o) { n_root_pop(&o->root); if (o->list) n_list_free(o->list); }
#define N_OWNED(name, lvalue) NList *name##_held = (lvalue); NOwned name __attribute__((cleanup(n_owned_cleanup))) = { { n_roots, (void **)&name##_held }, name##_held }; n_roots = &name.root;
static void n_push_bits(NList *l, int64_t bits) {
  n_list_grow(l, l->len + 1);
  ((int64_t *)l->data)[l->len++] = bits;
}
static void n_list_push_i(NList *l, int64_t v) { n_push_bits(l, v); }
static void n_list_push_f(NList *l, double v) {
  union { double d; int64_t i; } u;
  u.d = v; n_push_bits(l, u.i);
}
static void n_list_push_b(NList *l, bool v) {
  n_list_grow(l, l->len + 1);
  ((uint8_t *)l->data)[l->len++] = v ? 1 : 0;
}
static void n_list_push_p(NList *l, void *v) { n_push_bits(l, (int64_t)(intptr_t)v); }
static inline int64_t n_list_check(NList *l, int64_t i) {
  if (!l) n_fail("list is null");
  if (i < 0 || i >= l->len) n_bounds_fail("list index");
  return i;
}
static inline int64_t n_list_get_i(NList *l, int64_t i) { return ((int64_t *)l->data)[n_list_check(l, i)]; }
static inline double n_list_get_f(NList *l, int64_t i) {
  union { int64_t i; double d; } u;
  u.i = ((int64_t *)l->data)[n_list_check(l, i)]; return u.d;
}
static inline bool n_list_get_b(NList *l, int64_t i) { return ((uint8_t *)l->data)[n_list_check(l, i)] != 0; }
static inline void *n_list_get_p(NList *l, int64_t i) { return (void *)(intptr_t)((int64_t *)l->data)[n_list_check(l, i)]; }
static inline int64_t n_list_get_i_unchecked(NList *l, int64_t i) { return ((int64_t *)l->data)[i]; }
static inline double n_list_get_f_unchecked(NList *l, int64_t i) {
  union { int64_t i; double d; } u;
  u.i = ((int64_t *)l->data)[i]; return u.d;
}
static inline bool n_list_get_b_unchecked(NList *l, int64_t i) { return ((uint8_t *)l->data)[i] != 0; }
static inline void *n_list_get_p_unchecked(NList *l, int64_t i) { return (void *)(intptr_t)((int64_t *)l->data)[i]; }
static inline void n_list_set_i(NList *l, int64_t i, int64_t v) { ((int64_t *)l->data)[n_list_check(l, i)] = v; }
static inline void n_list_set_f(NList *l, int64_t i, double v) {
  union { double d; int64_t i; } u;
  u.d = v; ((int64_t *)l->data)[n_list_check(l, i)] = u.i;
}
static inline void n_list_set_b(NList *l, int64_t i, bool v) { ((uint8_t *)l->data)[n_list_check(l, i)] = v ? 1 : 0; }
static inline void n_list_set_p(NList *l, int64_t i, void *v) { ((int64_t *)l->data)[n_list_check(l, i)] = (int64_t)(intptr_t)v; }
static inline void n_list_set_i_unchecked(NList *l, int64_t i, int64_t v) { ((int64_t *)l->data)[i] = v; }
static inline void n_list_set_f_unchecked(NList *l, int64_t i, double v) {
  union { double d; int64_t i; } u;
  u.d = v; ((int64_t *)l->data)[i] = u.i;
}
static inline void n_list_set_b_unchecked(NList *l, int64_t i, bool v) { ((uint8_t *)l->data)[i] = v ? 1 : 0; }
static inline void n_list_set_p_unchecked(NList *l, int64_t i, void *v) { ((int64_t *)l->data)[i] = (int64_t)(intptr_t)v; }
static int64_t n_list_pop_bits(NList *l) {
  if (!l || l->len <= 0) n_fail("pop from an empty list");
  return ((int64_t *)l->data)[--l->len];
}
static int64_t n_list_pop_i(NList *l) { return n_list_pop_bits(l); }
static double n_list_pop_f(NList *l) {
  union { int64_t i; double d; } u;
  u.i = n_list_pop_bits(l); return u.d;
}
static bool n_list_pop_b(NList *l) {
  if (!l || l->len <= 0) n_fail("pop from an empty list");
  return ((uint8_t *)l->data)[--l->len] != 0;
}
static void *n_list_pop_p(NList *l) { return (void *)(intptr_t)n_list_pop_bits(l); }
static void n_print_list(NList *l) {
  if (!l) { fputs("[]", stdout); return; }
  putchar('[');
  for (int64_t i = 0; i < l->len; i++) {
    if (i) fputs(", ", stdout);
    switch (l->kind) {
      case N_LIST_I64: n_print_i64(((int64_t *)l->data)[i]); break;
      case N_LIST_F64: { union { int64_t i; double d; } u; u.i = ((int64_t *)l->data)[i]; n_print_f64(u.d); break; }
      case N_LIST_BOOL: n_print_bool(((uint8_t *)l->data)[i] != 0); break;
      case N_LIST_STR: n_print_str((NStr *)(intptr_t)((int64_t *)l->data)[i]); break;
      default: fputs("<value>", stdout); break;
    }
  }
  putchar(']');
}

/* ---- maps (text keys and text values, open-addressed hash table) ---- */
typedef struct NMap { size_t cap; size_t count; NStr **keys; NStr **vals; } NMap;
static const uint32_t n_map_desc[] = { offsetof(NMap, keys), offsetof(NMap, vals) };
static uint64_t n_map_hash(NStr *k) {
  uint64_t h = 1469598103934665603ULL;
  const unsigned char *p = (const unsigned char *)n_cstr(k);
  int64_t n = k ? k->len : 0;
  for (int64_t i = 0; i < n; i++) { h ^= p[i]; h *= 1099511628211ULL; }
  return h;
}
static bool n_map_keq(NStr *a, NStr *b) {
  if (a == b) return true;
  if (!a || !b) return false;
  return a->len == b->len && (a->len == 0 || memcmp(a->data, b->data, (size_t)a->len) == 0);
}
static NMap *n_map_new(void) {
  NMap *m = (NMap *)n_gc_alloc_desc(sizeof(NMap), N_SCAN_DESC, n_map_desc, 2);
  m->cap = 8; m->count = 0;
  m->keys = (NStr **)n_gc_alloc_ptr_array(8 * sizeof(NStr *));
  m->vals = (NStr **)n_gc_alloc_ptr_array(8 * sizeof(NStr *));
  return m;
}
static void n_map_grow(NMap *m) {
  size_t nc = m->cap * 2;
  NStr **nk = (NStr **)n_gc_alloc_ptr_array(nc * sizeof(NStr *));
  NStr **nv = (NStr **)n_gc_alloc_ptr_array(nc * sizeof(NStr *));
  for (size_t i = 0; i < m->cap; i++) {
    if (!m->keys[i]) continue;
    size_t s = (size_t)n_map_hash(m->keys[i]) & (nc - 1);
    while (nk[s]) s = (s + 1) & (nc - 1);
    nk[s] = m->keys[i];
    nv[s] = m->vals[i];
  }
  m->keys = nk; m->vals = nv; m->cap = nc;
}
static void n_map_set(NMap *m, NStr *key, NStr *val) {
  if (!m) n_fail("map is null");
  if ((m->count + 1) * 2 >= m->cap) n_map_grow(m);
  size_t mask = m->cap - 1;
  size_t s = (size_t)n_map_hash(key) & mask;
  for (;;) {
    if (!m->keys[s]) { m->keys[s] = key; m->vals[s] = val; m->count++; return; }
    if (n_map_keq(m->keys[s], key)) { m->vals[s] = val; return; }
    s = (s + 1) & mask;
  }
}
static NStr *n_map_get(NMap *m, NStr *key, NStr *dflt) {
  if (!m) return dflt;
  size_t mask = m->cap - 1;
  size_t s = (size_t)n_map_hash(key) & mask;
  for (;;) {
    if (!m->keys[s]) return dflt;
    if (n_map_keq(m->keys[s], key)) return m->vals[s] ? m->vals[s] : dflt;
    s = (s + 1) & mask;
  }
}
static bool n_map_has(NMap *m, NStr *key) { return n_map_get(m, key, NULL) != NULL; }
static bool n_map_delete(NMap *m, NStr *key) {
  if (!m) return false;
  size_t mask = m->cap - 1;
  size_t s = (size_t)n_map_hash(key) & mask;
  for (;;) {
    if (!m->keys[s]) return false;
    if (n_map_keq(m->keys[s], key)) break;
    s = (s + 1) & mask;
  }
  m->count--;
  size_t hole = s;
  size_t i = (s + 1) & mask;
  while (m->keys[i]) {
    size_t want = (size_t)n_map_hash(m->keys[i]) & mask;
    bool move;
    if (hole < i) move = (want <= hole) || (want > i);
    else move = (want > i) && (want <= hole);
    if (move) { m->keys[hole] = m->keys[i]; m->vals[hole] = m->vals[i]; hole = i; }
    i = (i + 1) & mask;
  }
  m->keys[hole] = NULL; m->vals[hole] = NULL;
  return true;
}
static NList *n_map_keys(NMap *m) {
  NList *out = n_list_new(N_LIST_STR);
  if (!m) return out;
  for (size_t i = 0; i < m->cap; i++) if (m->keys[i]) n_list_push_p(out, (void *)m->keys[i]);
  return out;
}
static int64_t n_map_len(NMap *m) { return m ? (int64_t)m->count : 0; }
static void n_map_set_i64(NMap *m, NStr *key, int64_t v) {
  char tmp[32];
  snprintf(tmp, sizeof(tmp), "%lld", (long long)v);
  n_map_set(m, key, n_str_from_cstr(tmp));
}
static int64_t n_map_get_i64(NMap *m, NStr *key, int64_t dflt) {
  NStr *v = n_map_get(m, key, NULL);
  if (!v) return dflt;
  return (int64_t)strtoll(n_cstr(v), NULL, 10);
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
  fprintf(stderr, "[noctis gc] allocations=%zu collections=%zu live_objects=%zu live_bytes=%zu arena_allocations=%zu\n", n_allocs, n_gcs, live, bytes, n_arena_allocs);
}
static void n_init(int argc, char **argv) {
  n_argc = argc; n_argv = argv;
  if (getenv("NOCTIS_GC_STRESS")) n_gc_stress = 1;
  if (getenv("NOCTIS_GC_STATS")) n_gc_stats = 1;
  n_time_report = getenv("NOCTIS_TIME_REPORT") != NULL;
  clock_gettime(CLOCK_MONOTONIC, &n_bench_start);
}
static void n_shutdown(void) {
  if (n_gc_stats) n_gc_report();
  if (n_time_report) {
    struct timespec end;
    clock_gettime(CLOCK_MONOTONIC, &end);
    long long ns = (long long)(end.tv_sec - n_bench_start.tv_sec) * 1000000000LL + (long long)(end.tv_nsec - n_bench_start.tv_nsec);
    fprintf(stderr, "[noctis time] %lld\n", ns);
  }
}

/* ---- JSON (small, exact reader and writer) ---- */
typedef struct { char *data; size_t len, cap; } NStrBuf;
static void n_sb_init(NStrBuf *b) { b->cap = 64; b->len = 0; b->data = (char *)malloc(b->cap); if (!b->data) { fputs("noctis: out of memory\n", stderr); exit(1); } b->data[0] = 0; }
static void n_sb_putn(NStrBuf *b, const char *s, size_t n) {
  if (b->len + n + 1 > b->cap) { while (b->len + n + 1 > b->cap) b->cap *= 2; char *nd = (char *)realloc(b->data, b->cap); if (!nd) { fputs("noctis: out of memory\n", stderr); exit(1); } b->data = nd; }
  memcpy(b->data + b->len, s, n); b->len += n; b->data[b->len] = 0;
}
static void n_sb_puts(NStrBuf *b, const char *s) { n_sb_putn(b, s, strlen(s)); }
static void n_sb_putc(NStrBuf *b, char c) { n_sb_putn(b, &c, 1); }
static NStr *n_sb_finish(NStrBuf *b) { NStr *r = n_str_new(b->data, (int64_t)b->len); free(b->data); return r; }

/* ---- dates (UTC) ---- */
extern time_t timegm(struct tm *tm);
static int64_t n_date_now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);
  return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}
static NStr *n_date_format(int64_t ms, NStr *fmt) {
  const char *f = n_cstr(fmt);
  NStrBuf fbuf; n_sb_init(&fbuf);
  for (const char *p = f; *p; ) {
    if (strncmp(p, "YYYY", 4) == 0) { n_sb_puts(&fbuf, "%Y"); p += 4; }
    else if (strncmp(p, "MM", 2) == 0) { n_sb_puts(&fbuf, "%m"); p += 2; }
    else if (strncmp(p, "DD", 2) == 0) { n_sb_puts(&fbuf, "%d"); p += 2; }
    else if (strncmp(p, "HH", 2) == 0) { n_sb_puts(&fbuf, "%H"); p += 2; }
    else if (strncmp(p, "mm", 2) == 0) { n_sb_puts(&fbuf, "%M"); p += 2; }
    else if (strncmp(p, "SS", 2) == 0) { n_sb_puts(&fbuf, "%S"); p += 2; }
    else { n_sb_putc(&fbuf, *p); p++; }
  }
  NStr *nf = n_sb_finish(&fbuf);
  time_t secs = (time_t)(ms / 1000);
  struct tm tmv;
  gmtime_r(&secs, &tmv);
  char buf[512];
  size_t n = strftime(buf, sizeof(buf), n_cstr(nf), &tmv);
  return n_str_new(buf, (int64_t)n);
}
static int64_t n_date_parse(NStr *text) {
  int y = 0, mo = 0, d = 0, h = 0, mi = 0, se = 0;
  int got = sscanf(n_cstr(text), "%d-%d-%d %d:%d:%d", &y, &mo, &d, &h, &mi, &se);
  if (got < 3) return 0;
  struct tm tmv;
  memset(&tmv, 0, sizeof tmv);
  tmv.tm_year = y - 1900; tmv.tm_mon = mo - 1; tmv.tm_mday = d;
  tmv.tm_hour = h; tmv.tm_min = mi; tmv.tm_sec = se;
  return (int64_t)timegm(&tmv) * 1000;
}

/* ---- paths ---- */
static NStr *n_path_join(NStr *a, NStr *b) {
  const char *x = n_cstr(a), *y = n_cstr(b);
  size_t xl = a ? (size_t)a->len : 0, yl = b ? (size_t)b->len : 0;
  if (xl == 0) return n_str_new(y, (int64_t)yl);
  if (yl == 0) return n_str_new(x, (int64_t)xl);
  if (y[0] == '/') return n_str_new(y, (int64_t)yl);
  while (xl > 1 && x[xl - 1] == '/') xl--;
  NStrBuf out; n_sb_init(&out);
  n_sb_putn(&out, x, xl);
  if (x[xl - 1] != '/') n_sb_putc(&out, '/');
  n_sb_putn(&out, y, yl);
  return n_sb_finish(&out);
}
static NStr *n_path_dirname(NStr *p) {
  const char *s = n_cstr(p);
  size_t n = p ? (size_t)p->len : 0;
  while (n > 1 && s[n - 1] == '/') n--;
  size_t i = n;
  while (i > 0 && s[i - 1] != '/') i--;
  if (i == 0) return n_str_from_cstr(".");
  while (i > 1 && s[i - 1] == '/') i--;
  return n_str_new(s, (int64_t)i);
}
static NStr *n_path_basename(NStr *p) {
  const char *s = n_cstr(p);
  size_t n = p ? (size_t)p->len : 0;
  while (n > 1 && s[n - 1] == '/') n--;
  size_t i = n;
  while (i > 0 && s[i - 1] != '/') i--;
  return n_str_new(s + i, (int64_t)(n - i));
}
static NStr *n_path_ext(NStr *p) {
  const char *s = n_cstr(p);
  size_t n = p ? (size_t)p->len : 0;
  size_t start = 0;
  for (size_t k = 0; k < n; k++) if (s[k] == '/') start = k + 1;
  size_t dot = n;
  for (size_t k = n; k > start; k--) if (s[k - 1] == '.') { dot = k - 1; break; }
  if (dot == n || dot == start) return n_str_from_cstr("");
  return n_str_new(s + dot, (int64_t)(n - dot));
}

/* ---- text helpers ---- */
static NList *n_str_split(NStr *text, NStr *sep) {
  NList *out = n_list_new(N_LIST_STR);
  const char *s = n_cstr(text);
  size_t n = text ? (size_t)text->len : 0;
  const char *d = n_cstr(sep);
  size_t dl = sep ? (size_t)sep->len : 0;
  if (dl == 0) { n_list_push_p(out, (void *)n_str_new(s, (int64_t)n)); return out; }
  size_t start = 0;
  while (start <= n) {
    const char *hit = strstr(s + start, d);
    if (!hit) break;
    size_t at = (size_t)(hit - s);
    n_list_push_p(out, (void *)n_str_new(s + start, (int64_t)(at - start)));
    start = at + dl;
  }
  n_list_push_p(out, (void *)n_str_new(s + start, (int64_t)(n - start)));
  return out;
}
static NStr *n_str_trim(NStr *text) {
  const char *s = n_cstr(text);
  size_t a = 0, b = text ? (size_t)text->len : 0;
  while (a < b && (s[a] == ' ' || s[a] == '\t' || s[a] == '\n' || s[a] == '\r')) a++;
  while (b > a && (s[b - 1] == ' ' || s[b - 1] == '\t' || s[b - 1] == '\n' || s[b - 1] == '\r')) b--;
  return n_str_new(s + a, (int64_t)(b - a));
}
static NStr *n_str_case(NStr *text, bool up) {
  size_t n = text ? (size_t)text->len : 0;
  NStrBuf out; n_sb_init(&out);
  for (size_t i = 0; i < n; i++) {
    unsigned char c = (unsigned char)n_cstr(text)[i];
    n_sb_putc(&out, (char)(up ? toupper(c) : tolower(c)));
  }
  return n_sb_finish(&out);
}
static NStr *n_str_upper(NStr *text) { return n_str_case(text, true); }
static NStr *n_str_lower(NStr *text) { return n_str_case(text, false); }
static bool n_str_contains(NStr *text, NStr *sub) {
  return strstr(n_cstr(text), n_cstr(sub)) != NULL;
}
static bool n_str_starts_with(NStr *text, NStr *pre) {
  size_t n = text ? (size_t)text->len : 0, k = pre ? (size_t)pre->len : 0;
  return n >= k && memcmp(n_cstr(text), n_cstr(pre), k) == 0;
}
static bool n_str_ends_with(NStr *text, NStr *suf) {
  size_t n = text ? (size_t)text->len : 0, k = suf ? (size_t)suf->len : 0;
  return n >= k && memcmp(n_cstr(text) + (n - k), n_cstr(suf), k) == 0;
}
static NStr *n_str_replace(NStr *text, NStr *from, NStr *to) {
  const char *s = n_cstr(text);
  size_t n = text ? (size_t)text->len : 0;
  const char *f = n_cstr(from);
  size_t fl = from ? (size_t)from->len : 0;
  const char *t = n_cstr(to);
  size_t tl = to ? (size_t)to->len : 0;
  NStrBuf out; n_sb_init(&out);
  if (fl == 0) { n_sb_putn(&out, s, n); return n_sb_finish(&out); }
  size_t pos = 0;
  while (pos < n) {
    const char *hit = strstr(s + pos, f);
    if (!hit) break;
    size_t at = (size_t)(hit - s);
    n_sb_putn(&out, s + pos, at - pos);
    n_sb_putn(&out, t, tl);
    pos = at + fl;
  }
  n_sb_putn(&out, s + pos, n - pos);
  return n_sb_finish(&out);
}

/* ---- logging (stderr) ---- */
static void n_log_line(const char *level, NStr *msg) {
  time_t secs = time(NULL);
  struct tm tmv;
  gmtime_r(&secs, &tmv);
  char stamp[32];
  strftime(stamp, sizeof(stamp), "%Y-%m-%d %H:%M:%S", &tmv);
  fprintf(stderr, "%s [%s] %s\n", stamp, level, n_cstr(msg));
}
static void n_log_info(NStr *msg) { n_log_line("INFO", msg); }
static void n_log_warn(NStr *msg) { n_log_line("WARN", msg); }
static void n_log_error(NStr *msg) { n_log_line("ERROR", msg); }

static void n_sb_escape(NStrBuf *b, NStr *s) {
  n_sb_putc(b, '"');
  const unsigned char *p = (const unsigned char *)(s ? s->data : "");
  int64_t n = s ? s->len : 0;
  for (int64_t i = 0; i < n; i++) {
    unsigned char c = p[i];
    if (c == '"') n_sb_puts(b, "\\\"");
    else if (c == '\\') n_sb_puts(b, "\\\\");
    else if (c == '\n') n_sb_puts(b, "\\n");
    else if (c == '\r') n_sb_puts(b, "\\r");
    else if (c == '\t') n_sb_puts(b, "\\t");
    else if (c < 0x20) { char tmp[8]; snprintf(tmp, sizeof(tmp), "\\u%04x", (unsigned)c); n_sb_puts(b, tmp); }
    else n_sb_putc(b, (char)c);
  }
  n_sb_putc(b, '"');
}
static NStr *n_json_encode_str(NStr *s) { NStrBuf b; n_sb_init(&b); n_sb_escape(&b, s); return n_sb_finish(&b); }
static NStr *n_json_encode_i64(int64_t v) { char tmp[64]; snprintf(tmp, sizeof(tmp), "%lld", (long long)v); return n_str_from_cstr(tmp); }
static NStr *n_json_encode_f64(double v) { char tmp[64]; if (isnan(v) || isinf(v)) return n_str_from_cstr("null"); snprintf(tmp, sizeof(tmp), "%.15g", v); return n_str_from_cstr(tmp); }
static NStr *n_json_encode_bool(bool v) { return n_str_from_cstr(v ? "true" : "false"); }
static NStr *n_json_object(NList *keys, NList *vals) {
  NStrBuf b; n_sb_init(&b); n_sb_putc(&b, '{');
  int64_t n = keys ? keys->len : 0;
  for (int64_t i = 0; i < n; i++) {
    if (i) n_sb_putc(&b, ',');
    NStr *k = (NStr *)(intptr_t)((int64_t *)keys->data)[i];
    NStr *v = (vals && i < vals->len) ? (NStr *)(intptr_t)((int64_t *)vals->data)[i] : NULL;
    n_sb_escape(&b, k); n_sb_putc(&b, ':');
    if (v) n_sb_putn(&b, v->data, (size_t)v->len); else n_sb_puts(&b, "null");
  }
  n_sb_putc(&b, '}');
  return n_sb_finish(&b);
}
static NStr *n_json_array(NList *items) {
  NStrBuf b; n_sb_init(&b); n_sb_putc(&b, '[');
  int64_t n = items ? items->len : 0;
  for (int64_t i = 0; i < n; i++) {
    if (i) n_sb_putc(&b, ',');
    NStr *v = (NStr *)(intptr_t)((int64_t *)items->data)[i];
    if (v) n_sb_putn(&b, v->data, (size_t)v->len); else n_sb_puts(&b, "null");
  }
  n_sb_putc(&b, ']');
  return n_sb_finish(&b);
}
static const char *n_json_ws(const char *p) { while (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t') p++; return p; }
static const char *n_json_skip_value(const char *p) {
  p = n_json_ws(p);
  if (*p == '"') {
    p++;
    while (*p) { if (*p == '\\' && p[1]) { p += 2; continue; } if (*p == '"') return p + 1; p++; }
    return p;
  }
  if (*p == '{' || *p == '[') {
    char open = *p, close = open == '{' ? '}' : ']';
    p = n_json_ws(p + 1);
    if (*p == close) return p + 1;
    for (;;) {
      if (open == '{') {
        p = n_json_ws(p);
        if (*p != '"') return p;
        p = n_json_skip_value(p);
        p = n_json_ws(p);
        if (*p != ':') return p;
        p++;
      }
      p = n_json_skip_value(p);
      p = n_json_ws(p);
      if (*p == ',') { p++; continue; }
      if (*p == close) return p + 1;
      return p;
    }
  }
  while (*p && *p != ',' && *p != '}' && *p != ']' && *p != ' ' && *p != '\n' && *p != '\r' && *p != '\t') p++;
  return p;
}
static void n_json_utf8(NStrBuf *b, unsigned cp) {
  if (cp < 0x80) n_sb_putc(b, (char)cp);
  else if (cp < 0x800) { n_sb_putc(b, (char)(0xC0 | (cp >> 6))); n_sb_putc(b, (char)(0x80 | (cp & 0x3F))); }
  else { n_sb_putc(b, (char)(0xE0 | (cp >> 12))); n_sb_putc(b, (char)(0x80 | ((cp >> 6) & 0x3F))); n_sb_putc(b, (char)(0x80 | (cp & 0x3F))); }
}
static NStr *n_json_decode_string(const char *p, const char *end) {
  NStrBuf b; n_sb_init(&b);
  if (p < end && *p == '"') p++;
  while (p < end && *p != '"') {
    if (*p == '\\' && p + 1 < end) {
      p++;
      char e = *p++;
      if (e == 'n') n_sb_putc(&b, '\n');
      else if (e == 'r') n_sb_putc(&b, '\r');
      else if (e == 't') n_sb_putc(&b, '\t');
      else if (e == 'b') n_sb_putc(&b, '\b');
      else if (e == 'f') n_sb_putc(&b, '\f');
      else if (e == 'u' && p + 4 <= end) {
        unsigned cp = 0;
        for (int i = 0; i < 4; i++) { char h = *p++; cp <<= 4; if (h >= '0' && h <= '9') cp |= (unsigned)(h - '0'); else if (h >= 'a' && h <= 'f') cp |= (unsigned)(h - 'a' + 10); else if (h >= 'A' && h <= 'F') cp |= (unsigned)(h - 'A' + 10); }
        n_json_utf8(&b, cp);
      } else n_sb_putc(&b, e);
    } else n_sb_putc(&b, *p++);
  }
  return n_sb_finish(&b);
}
/* One-pass cache of the top-level object: key and value slices, plus a hash index.
   The text string stays rooted while it is cached, so the slices never dangle. */
typedef struct { const char *ks, *ke; const char *vs, *ve; } NJsonMem;
static NJsonMem *n_jmem = NULL;
static int n_jmem_n = 0, n_jmem_cap = 0;
static int *n_jslots = NULL;
static int n_jslot_cap = 0;
static NStr *n_jtext = NULL;
static NRoot n_jroot;
static bool n_jrooted = false;

static uint64_t n_jhash(const char *p, size_t n) {
  uint64_t h = 1469598103934665603ULL;
  for (size_t i = 0; i < n; i++) { h ^= (unsigned char)p[i]; h *= 1099511628211ULL; }
  return h;
}
static bool n_jmem_eq(const NJsonMem *m, NStr *key) {
  const char *k = key ? key->data : "";
  size_t kl = key ? (size_t)key->len : 0;
  size_t rl = (size_t)(m->ke - m->ks);
  if (rl == kl + 2 && (kl == 0 || memcmp(m->ks + 1, k, kl) == 0)) {
    bool esc = false;
    for (const char *q = m->ks + 1; q < m->ke - 1; q++) if (*q == '\\') { esc = true; break; }
    if (!esc) return true;
  }
  NStr *dec = n_json_decode_string(m->ks, m->ke);
  bool eq = dec->len == (int64_t)kl && (kl == 0 || memcmp(dec->data, k, kl) == 0);
  n_gc_free(dec);
  return eq;
}
static void n_json_cache_build(NStr *text) {
  const char *base = text ? text->data : "";
  int64_t len = text ? text->len : 0;
  if (!n_jrooted) {
    n_jroot.prev = n_roots;
    n_jroot.slot = (void **)&n_jtext;
    n_roots = &n_jroot;
    n_jrooted = true;
  }
  n_jtext = text;
  n_jmem_n = 0;
  const char *p = n_json_ws(base);
  const char *end = base + len;
  if (*p != '{') { if (n_jslot_cap > 0) memset(n_jslots, 0, (size_t)n_jslot_cap * sizeof(int)); return; }
  p = n_json_ws(p + 1);
  if (*p == '}') { if (n_jslot_cap > 0) memset(n_jslots, 0, (size_t)n_jslot_cap * sizeof(int)); return; }
  while (p < end) {
    p = n_json_ws(p);
    if (*p != '"') break;
    const char *ks = p, *ke = n_json_skip_value(p);
    p = n_json_ws(ke);
    if (*p != ':') break;
    p = n_json_ws(p + 1);
    const char *vs = p, *ve = n_json_skip_value(p);
    if (n_jmem_n == n_jmem_cap) {
      int nc = n_jmem_cap ? n_jmem_cap * 2 : 16;
      n_jmem = (NJsonMem *)realloc(n_jmem, (size_t)nc * sizeof(NJsonMem));
      if (!n_jmem) n_fail("out of memory");
      n_jmem_cap = nc;
    }
    n_jmem[n_jmem_n].ks = ks; n_jmem[n_jmem_n].ke = ke;
    n_jmem[n_jmem_n].vs = vs; n_jmem[n_jmem_n].ve = ve;
    n_jmem_n++;
    p = n_json_ws(ve);
    if (*p == ',') { p++; continue; }
    break;
  }
  int cap = 16;
  while (cap < n_jmem_n * 2) cap <<= 1;
  if (cap > n_jslot_cap) {
    free(n_jslots);
    n_jslots = (int *)malloc((size_t)cap * sizeof(int));
    if (!n_jslots) n_fail("out of memory");
    n_jslot_cap = cap;
  }
  memset(n_jslots, 0, (size_t)n_jslot_cap * sizeof(int));
  unsigned mask = (unsigned)n_jslot_cap - 1;
  for (int i = 0; i < n_jmem_n; i++) {
    uint64_t h = n_jhash(n_jmem[i].ks + 1, (size_t)(n_jmem[i].ke - n_jmem[i].ks - 2));
    unsigned s = (unsigned)h & mask;
    while (n_jslots[s]) s = (s + 1) & mask;
    n_jslots[s] = i + 1;
  }
}
static const char *n_json_member(NStr *text, NStr *key, const char **endOut) {
  if (n_jtext != text) n_json_cache_build(text);
  if (n_jmem_n == 0) return NULL;
  const char *k = key ? key->data : "";
  size_t kl = key ? (size_t)key->len : 0;
  unsigned mask = (unsigned)n_jslot_cap - 1;
  unsigned s = (unsigned)n_jhash(k, kl) & mask;
  for (;;) {
    int idx = n_jslots[s];
    if (!idx) return NULL;
    const NJsonMem *m = &n_jmem[idx - 1];
    if (n_jmem_eq(m, key)) { if (endOut) *endOut = m->ve; return m->vs; }
    s = (s + 1) & mask;
  }
}
static bool n_json_has(NStr *text, NStr *key) { return n_json_member(text, key, NULL) != NULL; }
static NStr *n_json_get_str(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v || *v != '"') return n_str_from_cstr("");
  return n_json_decode_string(v, end);
}
static NStr *n_json_get_raw(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v) return n_str_from_cstr("");
  return n_str_new(v, (int64_t)(end - v));
}
static int64_t n_json_get_i64(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v) return 0;
  char tmp[64]; size_t n = (size_t)(end - v); if (n >= sizeof(tmp)) n = sizeof(tmp) - 1;
  memcpy(tmp, v, n); tmp[n] = 0;
  return (int64_t)strtoll(tmp, NULL, 10);
}
static double n_json_get_f64(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  if (!v) return 0.0;
  return n_f64_slice(v, end);
}
static bool n_json_get_bool(NStr *text, NStr *key) {
  const char *end = NULL;
  const char *v = n_json_member(text, key, &end);
  return v && strncmp(v, "true", 4) == 0;
}
static NList *n_json_keys(NStr *text) {
  NList *out = n_list_new(N_LIST_STR);
  if (n_jtext != text) n_json_cache_build(text);
  for (int i = 0; i < n_jmem_n; i++) {
    NStr *k = n_json_decode_string(n_jmem[i].ks, n_jmem[i].ke);
    n_list_push_p(out, (void *)k);
  }
  return out;
}

/* ---- regex (POSIX extended regular expressions, compiled patterns cached) ---- */
#define N_REGEX_CACHE 16
static struct { char *pat; regex_t re; } n_regex_cache[N_REGEX_CACHE];
static int n_regex_n = 0, n_regex_next = 0;
static regex_t *n_regex_get(NStr *pat) {
  const char *p = n_cstr(pat);
  for (int i = 0; i < n_regex_n; i++) {
    if (strcmp(n_regex_cache[i].pat, p) == 0) return &n_regex_cache[i].re;
  }
  size_t n = strlen(p);
  char *copy = (char *)malloc(n + 1);
  if (!copy) n_fail("out of memory");
  memcpy(copy, p, n + 1);
  regex_t tmp;
  if (regcomp(&tmp, copy, REG_EXTENDED) != 0) { free(copy); n_fail("invalid regular expression"); }
  int slot;
  if (n_regex_n < N_REGEX_CACHE) slot = n_regex_n++;
  else {
    slot = n_regex_next; n_regex_next = (n_regex_next + 1) % N_REGEX_CACHE;
    regfree(&n_regex_cache[slot].re);
    free(n_regex_cache[slot].pat);
  }
  n_regex_cache[slot].pat = copy;
  n_regex_cache[slot].re = tmp;
  return &n_regex_cache[slot].re;
}
static bool n_regex_literal(const char *p) {
  for (; *p; p++) {
    char c = *p;
    if (c == '\\' || c == '.' || c == '^' || c == '$' || c == '*' || c == '+' || c == '?' || c == '[' || c == ']' || c == '(' || c == ')' || c == '|' || c == '{' || c == '}') return false;
  }
  return true;
}
static bool n_regex_is_match(NStr *pat, NStr *text) {
  const char *p = n_cstr(pat);
  if (n_regex_literal(p)) return strstr(n_cstr(text), p) != NULL;
  regex_t *re = n_regex_get(pat);
  return regexec(re, n_cstr(text), 0, NULL, 0) == 0;
}
static NStr *n_regex_find(NStr *pat, NStr *text) {
  regex_t *re = n_regex_get(pat);
  regmatch_t m;
  const char *s = n_cstr(text);
  if (regexec(re, s, 1, &m, 0) != 0 || m.rm_so < 0) return n_str_from_cstr("");
  return n_str_new(s + m.rm_so, (int64_t)(m.rm_eo - m.rm_so));
}
static NStr *n_regex_replace(NStr *pat, NStr *text, NStr *rep) {
  regex_t *re = n_regex_get(pat);
  const char *s = n_cstr(text);
  const char *p = s;
  NStrBuf b; n_sb_init(&b);
  for (;;) {
    regmatch_t m;
    if (regexec(re, p, 1, &m, 0) != 0 || m.rm_so < 0) break;
    n_sb_putn(&b, p, (size_t)m.rm_so);
    n_sb_putn(&b, n_cstr(rep), (size_t)(rep ? rep->len : 0));
    if (m.rm_eo == m.rm_so) {
      if (!*p) break;
      n_sb_putc(&b, *p);
      p++;
    } else p += m.rm_eo;
  }
  n_sb_puts(&b, p);
  return n_sb_finish(&b);
}

/* ---- HTTP client (http:// only; one request per call) ---- */
static bool n_http_ci_has(const char *hay, size_t n, const char *needle) {
  size_t nl = strlen(needle);
  if (nl == 0 || n < nl) return false;
  for (size_t i = 0; i + nl <= n; i++) {
    size_t j = 0;
    while (j < nl && tolower((unsigned char)hay[i + j]) == tolower((unsigned char)needle[j])) j++;
    if (j == nl) return true;
  }
  return false;
}
static NStr *n_http_request(const char *method, NStr *url, NStr *body) {
  const char *u = n_cstr(url);
  if (strncmp(u, "https://", 8) == 0) n_fail("https is not supported by the 0.1 HTTP client; use http://");
  if (strncmp(u, "http://", 7) != 0) n_fail("HTTP URL must start with http://");
  const char *p = u + 7;
  const char *slash = strchr(p, '/');
  const char *hostEnd = slash ? slash : p + strlen(p);
  char host[256];
  size_t hl = (size_t)(hostEnd - p);
  if (hl >= sizeof(host)) hl = sizeof(host) - 1;
  memcpy(host, p, hl); host[hl] = 0;
  char port[16] = "80";
  char *colon = strchr(host, ':');
  if (colon) { strncpy(port, colon + 1, sizeof(port) - 1); port[sizeof(port) - 1] = 0; *colon = 0; }
  const char *path = slash ? slash : "/";
  struct addrinfo hints, *res = NULL;
  memset(&hints, 0, sizeof(hints));
  hints.ai_family = AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;
  if (getaddrinfo(host, port, &hints, &res) != 0 || !res) n_fail("HTTP host lookup failed");
  int fd = -1;
  for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
    fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
    if (fd < 0) continue;
    if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) break;
    close(fd); fd = -1;
  }
  freeaddrinfo(res);
  if (fd < 0) n_fail("HTTP connect failed");
  size_t blen = body ? (size_t)body->len : 0;
  size_t cap = strlen(method) + strlen(path) + strlen(host) + 512 + blen + 32;
  char *req = (char *)malloc(cap);
  if (!req) { close(fd); n_fail("out of memory"); }
  int rl;
  if (body) rl = snprintf(req, cap, "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\nContent-Length: %zu\r\nContent-Type: text/plain\r\n\r\n", method, path, host, blen);
  else rl = snprintf(req, cap, "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\n\r\n", method, path, host);
  if (body && blen) memcpy(req + rl, body->data, blen);
  size_t sent = 0, total = (size_t)rl + blen;
  while (sent < total) {
    ssize_t w = send(fd, req + sent, total - sent, 0);
    if (w <= 0) { free(req); close(fd); n_fail("HTTP send failed"); }
    sent += (size_t)w;
  }
  free(req);
  size_t rcap = 4096, rlen = 0;
  char *rbuf = (char *)malloc(rcap);
  if (!rbuf) { close(fd); n_fail("out of memory"); }
  for (;;) {
    if (rlen + 1 >= rcap) {
      rcap *= 2;
      char *nb = (char *)realloc(rbuf, rcap);
      if (!nb) { free(rbuf); close(fd); n_fail("out of memory"); }
      rbuf = nb;
    }
    ssize_t n = recv(fd, rbuf + rlen, rcap - rlen - 1, 0);
    if (n < 0) { free(rbuf); close(fd); n_fail("HTTP receive failed"); }
    if (n == 0) break;
    rlen += (size_t)n;
  }
  close(fd);
  rbuf[rlen] = 0;
  char *sep = strstr(rbuf, "\r\n\r\n");
  char *bstart = sep ? sep + 4 : rbuf;
  size_t bodylen = (size_t)(rbuf + rlen - bstart);
  NStr *out;
  if (sep && n_http_ci_has(rbuf, (size_t)(sep - rbuf), "Transfer-Encoding: chunked")) {
    NStrBuf b; n_sb_init(&b);
    char *q = bstart, *lim = rbuf + rlen;
    while (q < lim) {
      char *lineEnd = strstr(q, "\r\n");
      if (!lineEnd) break;
      long sz = strtol(q, NULL, 16);
      q = lineEnd + 2;
      if (sz <= 0) break;
      if (q + sz > lim) sz = (long)(lim - q);
      n_sb_putn(&b, q, (size_t)sz);
      q += sz;
      if (q + 2 <= lim && q[0] == '\r' && q[1] == '\n') q += 2;
    }
    out = n_sb_finish(&b);
  } else {
    out = n_str_new(bstart, (int64_t)bodylen);
  }
  free(rbuf);
  return out;
}
static NStr *n_http_get(NStr *url) { return n_http_request("GET", url, NULL); }
static NStr *n_http_post(NStr *url, NStr *body) { return n_http_request("POST", url, body); }


static int64_t n_mem_live_bytes(void) { return (int64_t)n_heap_bytes; }
static int64_t n_mem_live_objects(void) {
  int64_t n = 0;
  for (NObj *o = n_objs; o; o = o->next) n++;
  return n;
}

`;
