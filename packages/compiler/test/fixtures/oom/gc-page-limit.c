// Test-only preload (emit-alloc-oom.test.mjs): the allocator maps each GC page with
// lith-core memory::map(PAGE_SIZE), i.e. one anonymous mmap of PAGE_SIZE + ALIGNMENT = 128 KiB.
// After LITH_TEST_GC_PAGES such maps the next one fails with ENOMEM, so the program's next
// fixed-size allocation that needs a fresh page returns null. Other mappings are untouched.
#define _GNU_SOURCE
#include <errno.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/types.h>

#define GC_PAGE_MAP (128 * 1024)

static long budget = -1;

static int refuse(size_t len, int flags) {
  if (len != GC_PAGE_MAP || !(flags & MAP_ANON)) return 0;
  if (budget < 0) {
    const char *s = getenv("LITH_TEST_GC_PAGES");
    budget = s ? atol(s) : (1L << 40);
  }
  if (budget == 0) return 1;
  budget--;
  return 0;
}

#ifdef __APPLE__
// dyld interposition: calls from this image itself reach the real mmap.
static void *limited_mmap(void *addr, size_t len, int prot, int flags, int fd, off_t off) {
  if (refuse(len, flags)) { errno = ENOMEM; return MAP_FAILED; }
  return mmap(addr, len, prot, flags, fd, off);
}
__attribute__((used)) static const struct { const void *replacement; const void *replacee; } interposers[]
    __attribute__((section("__DATA,__interpose"))) = { { (const void *)limited_mmap, (const void *)mmap } };
#else
#include <dlfcn.h>
void *mmap(void *addr, size_t len, int prot, int flags, int fd, off_t off) {
  static void *(*real)(void *, size_t, int, int, int, off_t);
  if (!real) real = (void *(*)(void *, size_t, int, int, int, off_t))dlsym(RTLD_NEXT, "mmap");
  if (refuse(len, flags)) { errno = ENOMEM; return MAP_FAILED; }
  return real(addr, len, prot, flags, fd, off);
}
#endif
