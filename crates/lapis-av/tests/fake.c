// Run by player/tests.rs. The first input byte selects normal, failure or a blocking read.
#include "../../../crates/lapis-av/native/lapis_av.h"
#include <stdlib.h>
#include <string.h>
struct lav { lav_source source; int frame; uint8_t mode, pixels[4]; float samples[80]; };
int32_t lav_abi(void) { return LAV_ABI; }
int32_t lav_open(const lav_source *s, const lav_options *o, lav **out, lav_info *i) {
    if (o->channels != 2 || o->want_video == o->want_audio) return LAV_UNSUPPORTED;
    uint8_t mode;
    *out = NULL;
    if (s->read(s->opaque, &mode, 1) != 1) return LAV_SOURCE;
    *i = (lav_info){ .transfer = LAV_UNKNOWN };
    if (mode == 'U') return LAV_UNSUPPORTED;
    strcpy(i->container, "matroska,webm");
    strcpy(i->video_codec, "h264");
    strcpy(i->audio_codec, "aac");
    i->width = i->height = 2;
    switch (mode) {
    case 'A': i->refused = LAV_AUDIO; strcpy(i->audio_codec, "x"); return LAV_UNSUPPORTED;
    case 'X': i->refused = LAV_VIDEO; strcpy(i->video_codec, "av1"); return LAV_UNSUPPORTED;
    case 'P': i->refused = LAV_TRANSFER; i->transfer = LAV_PQ; return LAV_UNSUPPORTED;
    case 'W': i->refused = LAV_VIDEO; i->width = 4096; i->transfer = LAV_HLG; return LAV_TOO_LARGE;
    case 'L': return LAV_TOO_LARGE;
    case 'C': return LAV_CORRUPT;
    case 'S': return LAV_SOURCE;
    case 'M': return LAV_MEMORY;
    }
    lav *d = calloc(1, sizeof(lav));
    *out = d;
    d->source = *s;
    d->mode = mode;
    if (o->want_audio) {
        i->has_audio = 1;
        if (mode == 'T' || mode == 'R') {
            i->duration_us = 1000000;
            i->seekable = s->size > 0;
            return LAV_OK;
        }
        i->duration_us = 3000;
        for (int j = 0; j < 10; ++j) d->samples[j] = d->mode + j / 2;
        return LAV_OK;
    }
    i->has_video = 1;
    i->duration_us = 200000;
    i->seekable = s->size > 0;
    return LAV_OK;
}
int32_t lav_next(lav *d, lav_output *o) {
    if (d->mode == 'T' || d->mode == 'R') {
        if (d->frame == 1200) return LAV_END;
        if (d->mode == 'R') {
            if (d->frame == 12 && d->source.read(d->source.opaque, d->pixels, 1) != 1) return LAV_SOURCE;
            if (d->frame == 14) return LAV_CORRUPT;
        }
        o->kind = LAV_AUDIO;
        o->pts_us = d->frame * 1000000 / 1200;
        o->frames = 40;
        o->samples = d->samples;
        for (int j = 0; j < 80; ++j) d->samples[j] = d->frame;
        ++d->frame;
        return LAV_OK;
    }
    if (d->mode == 'N' && !d->frame) {
        if (d->source.read(d->source.opaque, d->pixels, 1) != 1) return LAV_SOURCE;
        d->mode = 0;
    }
    if (d->mode == 0 || d->mode == 3 || d->mode == 'Z') {
        if (d->frame++) return LAV_END;
        o->kind = LAV_AUDIO;
        o->pts_us = d->mode == 'Z' ? 0 : -1000;
        o->samples = d->samples;
        o->frames = 5;
        return LAV_OK;
    }
    if (d->mode == 'F' && d->frame == 1) { o->kind = LAV_AUDIO; return LAV_UNSUPPORTED; }
    if (d->mode == 'E' && d->frame == 1) return LAV_CORRUPT;
    if (d->mode == 'B' && d->frame == 1 && d->source.read(d->source.opaque, d->pixels, 1) < 0) return LAV_SOURCE;
    if (d->frame == 10) return LAV_END;
    o->kind = LAV_VIDEO;
    o->pts_us = d->frame * 20000;
    o->width = o->height = 2;
    o->plane[0] = d->pixels;
    o->stride[0] = 2;
    o->bits = 8;
    o->step = 1;
    o->full_range = 1;
    o->transfer = d->mode == 'H' || (d->mode == 'Q' && d->frame == 1);
    if (d->mode == 'D' && d->frame == 1) { o->width = 4096; o->transfer = LAV_HLG; return LAV_TOO_LARGE; }
    d->pixels[0] = ++d->frame;
    if (d->mode == 'G') {
        static const uint8_t color[] = { 192 };
        memset(d->pixels, 128, 4);
        o->plane[1] = o->plane[2] = color;
        o->stride[1] = o->stride[2] = o->chroma_w = o->chroma_h = 1;
        o->matrix = 601;
        o->transfer = 2;
    }
    return LAV_OK;
}
int32_t lav_seek(lav *d, int64_t at) {
    if (d->mode == 'T') { d->frame = at * 1200 / 1000000; return LAV_OK; }
    if (at >= 200000) { d->frame = 10; return LAV_END; }
    if (d->source.seek(d->source.opaque, 0) <= 0) return LAV_SOURCE;
    d->frame = at / 100000 * 5;
    return LAV_OK;
}
const char *lav_error(const lav *d) { return "fake decoder error"; }
void lav_close(lav *d) { free(d); }
