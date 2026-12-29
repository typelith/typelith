#ifndef LITH_EMBED_H
#define LITH_EMBED_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct LithIsolateReference LithIsolateReference;
typedef struct LithDetached LithDetached;
typedef uint32_t LithStatus;
enum { LITH_OK=0, LITH_EXCEPTION=1, LITH_DONE=2, LITH_CANCELLED=3,
       LITH_OVERFLOW=4, LITH_CLOSED=5, LITH_INVALID_ARGUMENT=6, LITH_OUT_OF_MEMORY=7 };
enum { LITH_MESSAGE_PORT=1, LITH_MESSAGE_ERROR_PORT=2, LITH_SIGNAL_PORT=3, LITH_HOST_EVENT_PORT=4 };
typedef struct LithExternalBytes {
    uint8_t *data;
    size_t length;
    void *owner;
    void (*release)(void *owner);
} LithExternalBytes;
/* Mirrors lith-abi repr(C,u32) Payload on its supported 64-bit targets.
   Immediate is a lith-abi encoded non-heap Value; it is NOT a C double.
   Hosts generally use Bytes. Detached handles come only from runtime APIs. */
enum { LITH_PAYLOAD_IMMEDIATE=0, LITH_PAYLOAD_BYTES=1, LITH_PAYLOAD_DETACHED=2 };
typedef struct LithPayload {
    uint32_t tag;
    union { uint64_t immediate; LithExternalBytes bytes; LithDetached *detached; } value;
} LithPayload;
typedef struct LithMessage { uint64_t port; LithStatus status; LithPayload payload; } LithMessage;
/* Takes ownership of one reference. Called on lith_main's thread before init.
   Host must eventually release this reference, including after main returns. */
typedef void (*LithOnReady)(LithIsolateReference *, void *ctx);
int32_t lith_main(int32_t argc, const char *const *argv, LithOnReady on_ready, void *ctx);
/* Thread safe. Consumes payload even if isolate/port has closed. */
void lith_post(LithIsolateReference *, LithMessage);
void lith_request_exit(LithIsolateReference *, int32_t code);
LithIsolateReference *lith_reference_clone(LithIsolateReference *);
void lith_reference_release(LithIsolateReference *);
#ifdef __cplusplus
}
#endif
#endif
