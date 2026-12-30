/* Preloaded into every process of a traced run (trace.mjs): writes down which files of the repository it opens, lists or looks for.
 * One line for each: O opened, D listed, S asked about, then what became of it (+ there, - not), then the path from the root. */
#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

static char root[PATH_MAX], unit_log[PATH_MAX];
static size_t root_length;
static int out = -1;

/* The unit is the test file that a process was started for; what that starts inherits it. The first process is the gates: it reads the
 * whole repository to find the tests, which is no input of a suite. */
__attribute__((constructor)) static void start(void) {
  const char *at = getenv("LITH_TRACE_ROOT"), *to = getenv("LITH_TRACE_OUT"), *unit = getenv("LITH_TRACE_UNIT");
  static char line[1 << 16], name[PATH_MAX];
  if (!at || !to || strlen(at) >= sizeof root) return;
  strcpy(root, at);
  root_length = strlen(root);
  int fd = syscall(SYS_openat, AT_FDCWD, "/proc/self/cmdline", O_RDONLY | O_CLOEXEC);
  ssize_t length = fd < 0 ? 0 : read(fd, line, sizeof line - 1);
  if (fd >= 0) close(fd);
  /* git lists every directory to answer what is tracked */
  int git = !strcmp(program_invocation_short_name, "git");
  if (git) { root_length = 0; return; }
  if (unit && !strcmp(unit, "gates")) setenv("LITH_TRACE_UNIT", "suite", 1);
  else if (!unit || !strcmp(unit, "suite")) for (char *arg = line; arg < line + length; arg += strlen(arg) + 1) {
    size_t size = strlen(arg);
    if (size > 9 && size < sizeof name && !strcmp(arg + size - 9, ".test.mjs")) {
      strcpy(name, strncmp(arg, root, root_length) ? arg : arg + root_length + 1);
      for (char *c = name; *c; c++) if (*c == '/') *c = '+';
      setenv("LITH_TRACE_UNIT", name, 1);
      unit = name;
    }
  }
  snprintf(unit_log, sizeof unit_log, "%s/%s", to, unit ? unit : "suite");
}

static void note(char kind, int dir, const char *path, int there) {
  char full[2 * PATH_MAX], line[2 * PATH_MAX + 8];
  int saved = errno;
  if (!root_length || !path || !*path) return;
  if (*path == '/') { if (strlen(path) >= PATH_MAX) return; strcpy(full, path); }
  else {
    char link[64];
    ssize_t length;
    if (dir == AT_FDCWD) strcpy(link, "/proc/self/cwd"); else snprintf(link, sizeof link, "/proc/self/fd/%d", dir);
    length = readlink(link, full, PATH_MAX - 1);
    if (length < 0 || strlen(path) >= PATH_MAX) { errno = saved; return; }
    snprintf(full + length, sizeof full - length, "/%s", path);
  }
  if (!strncmp(full, root, root_length) && (full[root_length] == '/' || !full[root_length])) {
    if (out < 0) out = syscall(SYS_openat, AT_FDCWD, unit_log, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0644);
    int length = snprintf(line, sizeof line, "%c%c%s\n", kind, there ? '+' : '-', full[root_length] ? full + root_length + 1 : "");
    if (out >= 0 && write(out, line, length) < 0) out = -1;
  }
  errno = saved;
}

#define REAL(name) static __typeof__(name) *real; if (!real) real = dlsym(RTLD_NEXT, #name)
#define MODE va_list more; va_start(more, flags); mode_t mode = flags & (O_CREAT | __O_TMPFILE) ? va_arg(more, mode_t) : 0; va_end(more)
/* what a process writes is no input */
#define READS(flags) (((flags) & O_ACCMODE) != O_WRONLY && !((flags) & (O_CREAT | O_TRUNC)))

int open(const char *path, int flags, ...) { REAL(open); MODE; int fd = real(path, flags, mode); if (READS(flags)) note(flags & O_DIRECTORY ? 'D' : 'O', AT_FDCWD, path, fd >= 0); return fd; }
int open64(const char *path, int flags, ...) { REAL(open64); MODE; int fd = real(path, flags, mode); if (READS(flags)) note(flags & O_DIRECTORY ? 'D' : 'O', AT_FDCWD, path, fd >= 0); return fd; }
int openat(int dir, const char *path, int flags, ...) { REAL(openat); MODE; int fd = real(dir, path, flags, mode); if (READS(flags)) note(flags & O_DIRECTORY ? 'D' : 'O', dir, path, fd >= 0); return fd; }
int openat64(int dir, const char *path, int flags, ...) { REAL(openat64); MODE; int fd = real(dir, path, flags, mode); if (READS(flags)) note(flags & O_DIRECTORY ? 'D' : 'O', dir, path, fd >= 0); return fd; }
FILE *fopen(const char *path, const char *mode) { REAL(fopen); FILE *file = real(path, mode); if (*mode == 'r') note('O', AT_FDCWD, path, file != NULL); return file; }
FILE *fopen64(const char *path, const char *mode) { REAL(fopen64); FILE *file = real(path, mode); if (*mode == 'r') note('O', AT_FDCWD, path, file != NULL); return file; }
DIR *opendir(const char *path) { REAL(opendir); DIR *dir = real(path); note('D', AT_FDCWD, path, dir != NULL); return dir; }
int scandir(const char *path, struct dirent ***list, int (*pick)(const struct dirent *), int (*order)(const struct dirent **, const struct dirent **)) { REAL(scandir); int n = real(path, list, pick, order); note('D', AT_FDCWD, path, n >= 0); return n; }
int scandir64(const char *path, struct dirent64 ***list, int (*pick)(const struct dirent64 *), int (*order)(const struct dirent64 **, const struct dirent64 **)) { REAL(scandir64); int n = real(path, list, pick, order); note('D', AT_FDCWD, path, n >= 0); return n; }
int access(const char *path, int how) { REAL(access); int r = real(path, how); note('S', AT_FDCWD, path, r == 0); return r; }
int stat(const char *restrict path, struct stat *restrict s) { REAL(stat); int r = real(path, s); note('S', AT_FDCWD, path, r == 0); return r; }
int lstat(const char *restrict path, struct stat *restrict s) { REAL(lstat); int r = real(path, s); note('S', AT_FDCWD, path, r == 0); return r; }
int stat64(const char *restrict path, struct stat64 *restrict s) { REAL(stat64); int r = real(path, s); note('S', AT_FDCWD, path, r == 0); return r; }
int lstat64(const char *restrict path, struct stat64 *restrict s) { REAL(lstat64); int r = real(path, s); note('S', AT_FDCWD, path, r == 0); return r; }
int statx(int dir, const char *restrict path, int flags, unsigned mask, struct statx *restrict s) { REAL(statx); int r = real(dir, path, flags, mask, s); note('S', dir, path, r == 0); return r; }
