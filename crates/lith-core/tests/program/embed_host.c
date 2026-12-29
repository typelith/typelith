/* A C host that has only lith_embed.h and the library (lith-runtime/tests/embed.rs). */
#include "lith_embed.h"

typedef struct Host {
    void (*observe)(void *ctx, LithIsolateReference *given, LithIsolateReference *clone);
    void *ctx;
    int32_t released;
} Host;

static void bytes_released(void *owner) { ((Host *)owner)->released += 1; }

static void ready(LithIsolateReference *reference, void *ctx) {
    static uint8_t bytes[3] = {1, 2, 3};
    Host *host = ctx;
    LithIsolateReference *clone = lith_reference_clone(reference);
    LithMessage message = {.port = LITH_HOST_EVENT_PORT, .status = LITH_OK,
        .payload = {.tag = LITH_PAYLOAD_BYTES, .value.bytes = {bytes, sizeof bytes, host, bytes_released}}};
    lith_post(clone, message);
    host->observe(host->ctx, reference, clone);
    lith_request_exit(clone, 42);
    lith_reference_release(clone);
    lith_reference_release(reference);
}

/* lith_main's result, or -1 when the message's bytes were not released exactly once. */
int32_t embed_host(void (*observe)(void *, LithIsolateReference *, LithIsolateReference *), void *ctx) {
    Host host = {observe, ctx, 0};
    int32_t code = lith_main(0, NULL, ready, &host);
    return host.released == 1 ? code : -1;
}
