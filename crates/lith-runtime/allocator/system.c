#include "lithalloc.h"
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <malloc.h>
#endif

void *lithalloc_alloc(size_t size, size_t align) {
    if (size == 0) size = 1;
    if (align < sizeof(void *)) align = sizeof(void *);
#ifdef _WIN32
    return _aligned_malloc(size, align);
#else
    // malloc already returns blocks aligned for max_align_t: the usual alignments (≤ 16 on x86_64 / aarch64 glibc) take its
    // fast path; posix_memalign is for over-aligned requests only. free / realloc accept both kinds of block.
    if (align <= _Alignof(max_align_t)) return malloc(size);
    void *ptr = NULL;
    return posix_memalign(&ptr, align, size) == 0 ? ptr : NULL;
#endif
}

void lithalloc_free(void *ptr, size_t size, size_t align) {
    (void)size; (void)align;
#ifdef _WIN32
    _aligned_free(ptr);
#else
    free(ptr);
#endif
}

void *lithalloc_realloc(void *ptr, size_t old_size, size_t align, size_t new_size) {
    if (ptr == NULL) return lithalloc_alloc(new_size, align);
    if (new_size == 0) { lithalloc_free(ptr, old_size, align); return NULL; }
#ifdef _WIN32
    return _aligned_realloc(ptr, new_size, align < sizeof(void *) ? sizeof(void *) : align);
#else
    // realloc guarantees only fundamental alignment. An over-aligned block must be copied so the old block's alignment guarantee is not lost.
    if (align <= _Alignof(max_align_t)) return realloc(ptr, new_size);
    void *next = lithalloc_alloc(new_size, align);
    if (next != NULL) {
        memcpy(next, ptr, old_size < new_size ? old_size : new_size);
        free(ptr);
    }
    return next;
#endif
}
