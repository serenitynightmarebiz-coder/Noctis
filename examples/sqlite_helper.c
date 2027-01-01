/* Small C shim that opens libsqlite3.so.0 with dlopen, so Noctis code can use
   SQLite through the existing C interop without sqlite3.h or a dev package. */
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct sqlite3 sqlite3;
typedef struct sqlite3_stmt sqlite3_stmt;

static void *lib = NULL;
static int (*p_open)(const char *, sqlite3 **);
static int (*p_close)(sqlite3 *);
static int (*p_exec)(sqlite3 *, const char *, void *, void *, void *);
static int (*p_prepare)(sqlite3 *, const char *, int, sqlite3_stmt **, const char **);
static int (*p_step)(sqlite3_stmt *);
static int (*p_finalize)(sqlite3_stmt *);
static int (*p_bind_text)(sqlite3_stmt *, int, const char *, int, void (*)(void *));
static int (*p_bind_int64)(sqlite3_stmt *, int, int64_t);
static int64_t (*p_column_int64)(sqlite3_stmt *, int);
static const unsigned char *(*p_column_text)(sqlite3_stmt *, int);
static const char *(*p_errmsg)(sqlite3 *);

static int ensure_lib(void) {
    if (lib) return 0;
    lib = dlopen("libsqlite3.so.0", RTLD_LAZY);
    if (!lib) lib = dlopen("libsqlite3.so", RTLD_LAZY);
    if (!lib) return -1;
    p_open = dlsym(lib, "sqlite3_open");
    p_close = dlsym(lib, "sqlite3_close");
    p_exec = dlsym(lib, "sqlite3_exec");
    p_prepare = dlsym(lib, "sqlite3_prepare_v2");
    p_step = dlsym(lib, "sqlite3_step");
    p_finalize = dlsym(lib, "sqlite3_finalize");
    p_bind_text = dlsym(lib, "sqlite3_bind_text");
    p_bind_int64 = dlsym(lib, "sqlite3_bind_int64");
    p_column_int64 = dlsym(lib, "sqlite3_column_int64");
    p_column_text = dlsym(lib, "sqlite3_column_text");
    p_errmsg = dlsym(lib, "sqlite3_errmsg");
    return (p_open && p_close && p_exec && p_prepare && p_step && p_finalize && p_bind_text && p_bind_int64 && p_column_int64 && p_column_text && p_errmsg) ? 0 : -1;
}

long long sqlite_open(const char *path) {
    if (ensure_lib() != 0) return 0;
    sqlite3 *db = NULL;
    if (p_open(path, &db) != 0) return 0;
    return (long long)(intptr_t)db;
}
void sqlite_close(long long h) {
    if (h && p_close) p_close((sqlite3 *)(intptr_t)h);
}
const char *sqlite_error(long long h) {
    if (!h || !p_errmsg) return "sqlite is not open";
    return p_errmsg((sqlite3 *)(intptr_t)h);
}
long long sqlite_exec(long long h, const char *sql) {
    if (!h) return -1;
    return p_exec((sqlite3 *)(intptr_t)h, sql, NULL, NULL, NULL) == 0 ? 0 : -1;
}
long long sqlite_insert_user(long long h, const char *name, long long age) {
    if (!h) return -1;
    sqlite3_stmt *st = NULL;
    if (p_prepare((sqlite3 *)(intptr_t)h, "INSERT INTO users(name, age) VALUES(?, ?)", -1, &st, NULL) != 0) return -1;
    p_bind_text(st, 1, name, -1, (void (*)(void *))-1);
    p_bind_int64(st, 2, age);
    int rc = p_step(st);
    p_finalize(st);
    return rc == 101 ? 0 : -1;
}
static long long query_i64(long long h, const char *sql) {
    if (!h) return 0;
    sqlite3_stmt *st = NULL;
    if (p_prepare((sqlite3 *)(intptr_t)h, sql, -1, &st, NULL) != 0) return 0;
    long long out = 0;
    if (p_step(st) == 100) out = (long long)p_column_int64(st, 0);
    p_finalize(st);
    return out;
}
long long sqlite_count(long long h) { return query_i64(h, "SELECT COUNT(*) FROM users"); }
long long sqlite_total_age(long long h) { return query_i64(h, "SELECT COALESCE(SUM(age), 0) FROM users"); }
static char name_buf[256];
const char *sqlite_name(long long h, long long id) {
    name_buf[0] = 0;
    if (!h) return name_buf;
    sqlite3_stmt *st = NULL;
    if (p_prepare((sqlite3 *)(intptr_t)h, "SELECT name FROM users WHERE id = ?", -1, &st, NULL) != 0) return name_buf;
    p_bind_int64(st, 1, id);
    if (p_step(st) == 100) {
        const unsigned char *t = p_column_text(st, 0);
        if (t) { snprintf(name_buf, sizeof(name_buf), "%s", (const char *)t); }
    }
    p_finalize(st);
    return name_buf;
}
