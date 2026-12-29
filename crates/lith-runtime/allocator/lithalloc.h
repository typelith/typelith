#ifndef LITHALLOC_H
#define LITHALLOC_H
#include <stddef.h>
// size/align of a Layout; align is a non-zero power of 2. NULL on failure; a failed realloc keeps the old block.
// realloc(NULL, ...) is alloc; new_size == 0 frees and returns NULL.
void *lithalloc_alloc(size_t size, size_t align);
void lithalloc_free(void *ptr, size_t size, size_t align);
void *lithalloc_realloc(void *ptr, size_t old_size, size_t align, size_t new_size);
#endif
