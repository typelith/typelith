/* Public ABI only. The generated fixtures are in memory, never given to the library by name. */
#include "../lapis_av.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "fixtures.h"

typedef struct {
    const uint8_t *data;
    size_t length, pos;
    int cancel, repeat, seeks, failures;
} memory;

static int32_t read_mem(void *opaque, uint8_t *dst, int32_t n) {
    memory *m = opaque;
    assert(n > 0);
    if (m->cancel) { ++m->failures; return -1; }
    if (m->pos == m->length && m->repeat) m->pos = 44;
    size_t left = m->length - m->pos;
    if (n > 997) n = 997; /* short reads */
    if ((size_t)n > left) n = (int32_t)left;
    memcpy(dst, m->data + m->pos, n);
    m->pos += n;
    return n;
}

static int32_t seek_mem(void *opaque, int64_t pos) {
    memory *m = opaque;
    ++m->seeks;
    assert(pos >= 0 && (uint64_t)pos <= m->length);
    m->pos = (size_t)pos;
    return 1;
}

static lav_options options(void) {
    return (lav_options){ .max_width = 1920, .max_height = 1080, .sample_rate = 8000, .channels = 2,
                          .threads = 1, .want_video = 1, .want_audio = 1 };
}

static int open_mem(memory *m, int known, lav_options opt, lav **av, lav_info *info) {
    lav_source source = { m, read_mem, seek_mem, known ? (int64_t)m->length : -1 };
    return lav_open(&source, &opt, av, info);
}

static void pcm(void) {
    lav *av;
    lav_info info;
    lav_output o;
    memory m = { .data = wave, .length = sizeof(wave) };
    assert(open_mem(&m, 1, options(), &av, &info) == LAV_OK);
    assert(info.seekable && info.has_audio && !info.has_video && info.duration_us == 1000000);
    assert(!strcmp(info.container, "wav") && !strcmp(info.audio_codec, "pcm_s16le"));
    int total = 0, rc;
    while ((rc = lav_next(av, &o)) == LAV_OK) {
        assert(o.kind == LAV_AUDIO && o.frames > 0 && o.pts_us == total * 125);
        for (int i = 0; i < o.frames; ++i, ++total) {
            assert(o.samples[i * 2] == total / 32768.f);
            assert(o.samples[i * 2 + 1] == (16384 - total) / 32768.f);
        }
    }
    assert(rc == LAV_END && total == 8000);
    assert(lav_seek(av, 500000) == LAV_OK && lav_next(av, &o) == LAV_OK);
    assert(o.pts_us == 500000 && o.samples[0] == 4000 / 32768.f);
    assert(lav_seek(av, INT64_MAX) == LAV_END && lav_next(av, &o) == LAV_END);
    assert(lav_seek(av, 0) == LAV_OK && lav_next(av, &o) == LAV_OK);
    assert(o.pts_us == 0 && o.samples[0] == 0);
    lav_close(av);

    m = (memory){ .data = wave, .length = sizeof(wave) };
    lav_options opt = options();
    opt.channels = 1;
    opt.sample_rate = 16000;
    assert(open_mem(&m, 0, opt, &av, &info) == LAV_OK);
    assert(!info.seekable && lav_seek(av, 0) == LAV_UNSUPPORTED);
    assert(strlen(lav_error(av)) > 0);
    total = 0;
    while ((rc = lav_next(av, &o)) == LAV_OK) {
        assert(o.kind == LAV_AUDIO && o.frames > 0 && o.frames <= 16000 - total);
        for (int i = 0; i < o.frames; ++i) assert(fabsf(o.samples[i] - .25f) < .001f);
        total += o.frames;
    }
    assert(rc == LAV_END && total == 16000 && !m.seeks);
    lav_close(av);
}

static void check_flac(void) {
    lav *av;
    lav_info info;
    lav_output o;
    lav_options opt = options();
    opt.channels = 1;
    memory m = { .data = lossless, .length = sizeof(lossless) };
    assert(open_mem(&m, 1, opt, &av, &info) == LAV_OK && !strcmp(info.audio_codec, "flac"));
    int total = 0, rc;
    while ((rc = lav_next(av, &o)) == LAV_OK) {
        assert(o.kind == LAV_AUDIO && o.frames > 0 && o.frames <= 1024 - total);
        for (int i = 0; i < o.frames; ++i) assert(o.samples[i] == (total++ - 512) / 32768.f);
    }
    assert(rc == LAV_END && total == 1024);
    lav_close(av);
}

static void check_avc(const uint8_t *bytes, size_t n, int excluded) {
    memory m = { .data = bytes, .length = n };
    lav *av;
    lav_info info;
    lav_output o;
    int rc = open_mem(&m, 1, options(), &av, &info);
    if (excluded) {
        assert(rc == LAV_UNSUPPORTED && !av && info.refused == LAV_VIDEO);
        assert(!strcmp(info.video_codec, "h264") && info.width == 64 && info.height == 64);
        return;
    }
    assert(rc == LAV_OK && info.has_video && !info.has_audio && !strcmp(info.video_codec, "h264"));
    assert(info.width == 64 && info.height == 64 && info.turns == 1 && info.duration_us == 4000000);
    for (int i = 0; i < 4; ++i) {
        int side = bytes == resized && i == 3 ? 32 : 64;
        assert(lav_next(av, &o) == LAV_OK && o.kind == LAV_VIDEO);
        assert(o.pts_us == i * 1000000 && o.width == side && o.height == side);
        assert(o.bits == 8 && o.step == 1 && o.chroma_w == 1 && o.chroma_h == 1);
        assert(o.matrix == 601 && !o.full_range && o.transfer == LAV_UNKNOWN);
        assert(o.plane[0][(side - 1) * o.stride[0] + side - 1] == (i < 2 ? 81 : 41));
        assert(o.plane[1][0] == (i < 2 ? 90 : 240) && o.plane[2][0] == (i < 2 ? 240 : 110));
    }
    assert(lav_next(av, &o) == LAV_END);
    assert(lav_seek(av, 2500000) == LAV_OK && lav_next(av, &o) == LAV_OK && o.pts_us == 2000000);
    assert(lav_seek(av, 0) == LAV_OK && lav_next(av, &o) == LAV_OK && o.pts_us == 0);
    lav_close(av);
    m.pos = 0;
    lav_options small = options();
    small.max_width = 63;
    assert(open_mem(&m, 1, small, &av, &info) == LAV_TOO_LARGE && !av);
    assert(info.refused == LAV_VIDEO && info.width == 64 && info.height == 64 && !strcmp(info.video_codec, "h264"));
}

static void packet_recovery(void) {
    lav *av;
    lav_info info;
    lav_output o;
    memory m = { .data = broken, .length = sizeof(broken) };
    assert(open_mem(&m, 1, options(), &av, &info) == LAV_OK);
    assert(lav_next(av, &o) == LAV_OK && o.pts_us == 0);
    assert(lav_next(av, &o) == LAV_OK && o.pts_us == 2000000 && o.plane[0][0] == 41);
    assert(lav_next(av, &o) == LAV_CORRUPT);
    lav_close(av);
}

static void failures(int have_pcm) {
    lav *av;
    lav_info info;
    lav_output o;
    memory m = { .data = (const uint8_t *)"unknown", .length = 7 };
    assert(open_mem(&m, 1, options(), &av, &info) == LAV_UNSUPPORTED && !av);
    assert(!info.container[0] && !info.video_codec[0] && !info.audio_codec[0]);
    assert(!info.refused && info.transfer == LAV_UNKNOWN);
    m = (memory){ .data = huge, .length = sizeof(huge) };
    assert(open_mem(&m, 1, options(), &av, &info) == LAV_TOO_LARGE && !av);
    assert(info.refused == LAV_VIDEO && info.width == 60000 && info.height == 60000);
    assert(!strcmp(info.video_codec, "h264") && !strcmp(info.container, "avi"));
    m = (memory){ .data = av1, .length = sizeof(av1) }; /* no decoder: the caller can still name the codec */
    assert(open_mem(&m, 1, options(), &av, &info) == LAV_UNSUPPORTED && !av && !strcmp(info.video_codec, "av1"));
    assert(info.refused == LAV_VIDEO && info.width == 64 && info.height == 64);
    assert(!strcmp(info.container, "mov,mp4,m4a,3gp,3g2,mj2") && !info.audio_codec[0]);
    m = (memory){ .data = pq, .length = sizeof(pq) };
    assert(open_mem(&m, 1, options(), &av, &info) == LAV_UNSUPPORTED && !av);
    assert(info.refused == LAV_TRANSFER && info.transfer == LAV_PQ && !strcmp(info.video_codec, "h264"));
    assert(info.width == 64 && info.height == 64 && !strcmp(info.container, "mov,mp4,m4a,3gp,3g2,mj2"));
    uint8_t stream[sizeof(wave)];
    memcpy(stream, wave, sizeof(stream));
    stream[20] = 7; /* WAVE_FORMAT_MULAW, stereo 8-bit */
    stream[28] = 0x80;
    stream[29] = 0x3e;
    stream[32] = 2;
    stream[34] = 8;
    m = (memory){ .data = stream, .length = sizeof(stream) };
    assert(open_mem(&m, 1, options(), &av, &info) == LAV_UNSUPPORTED && !av);
    assert(info.refused == LAV_AUDIO && !strcmp(info.audio_codec, "pcm_mulaw") && !strcmp(info.container, "wav"));
    m = (memory){ .data = wave, .length = sizeof(wave), .cancel = 1 };
    assert(open_mem(&m, 0, options(), &av, &info) == LAV_SOURCE && !av && m.failures == 1);
    if (!have_pcm) return;
    memcpy(stream, wave, sizeof(stream));
    memset(stream + 4, 255, 4);
    memset(stream + 40, 255, 4);
    m = (memory){ .data = stream, .length = sizeof(stream), .repeat = 1 };
    assert(open_mem(&m, 0, options(), &av, &info) == LAV_OK);
    m.cancel = 1;
    int rc = LAV_OK;
    for (int i = 0; i < 8192 && rc == LAV_OK; ++i) rc = lav_next(av, &o);
    assert(rc == LAV_SOURCE && m.failures == 1 && lav_next(av, &o) == LAV_SOURCE && m.failures == 1);
    lav_close(av);
}

static void damaged(const uint8_t *bytes, size_t len, int known) {
    lav *av;
    lav_info info;
    lav_output o;
    memory m = { .data = bytes, .length = len };
    int rc = open_mem(&m, known, options(), &av, &info);
    if (rc != LAV_OK) { assert(rc < 0 && rc >= LAV_MEMORY && !av); return; }
    for (int i = 0; i < 4096 && (rc = lav_next(av, &o)) == LAV_OK; ++i) {
        if (o.kind == LAV_VIDEO) {
            assert(o.width > 0 && o.width <= 1920 && o.height > 0 && o.height <= 1080 && o.plane[0]);
        } else assert(o.kind == LAV_AUDIO && o.samples && o.frames > 0 && o.frames <= (1 << 20));
    }
    assert(rc != LAV_OK && rc <= LAV_END && rc >= LAV_MEMORY);
    lav_close(av);
}

static uint32_t random_word(uint32_t *state) {
    *state ^= *state << 13;
    *state ^= *state >> 17;
    *state ^= *state << 5;
    return *state;
}

static void stress(void) {
    const uint8_t *clips[] = { wave, lossless, video };
    const size_t sizes[] = { sizeof(wave), sizeof(lossless), sizeof(video) };
    for (int k = 0; k < 3; ++k) {
        for (size_t cut = 0; cut < sizes[k]; cut += cut < 128 ? 1 : 157) damaged(clips[k], cut, cut & 1);
        damaged(clips[k], sizes[k] - 1, 1);
    }
    uint8_t buf[40000];
    uint32_t state = 0x7d4f621b;
    for (int i = 0; i < 2000; ++i) {
        int k = i % 3;
        size_t n = sizes[k];
        memcpy(buf, clips[k], n);
        int changes = 1 + random_word(&state) % 8;
        for (int j = 0; j < changes; ++j) {
            size_t at = random_word(&state) % (j == 0 ? 48 : n);
            buf[at] ^= 1 + random_word(&state) % 255;
        }
        damaged(buf, n, i & 1);
    }
    // A non-terminating RIFF chunk size with no payload, both seekable and streaming.
    memcpy(buf, wave, 44);
    memcpy(buf + 36, "JUNK\xff\xff\xff\xff", 8);
    damaged(buf, 44, 1);
    damaged(buf, 44, 0);
}

int main(int argc, char **argv) {
    int have_pcm = 1, have_flac = 1, have_avc = 1;
    for (int i = 1; i < argc; ++i) {
        if (!strcmp(argv[i], "pcm_s16le")) have_pcm = 0;
        if (!strcmp(argv[i], "flac")) have_flac = 0;
        if (!strcmp(argv[i], "h264")) have_avc = 0;
    }
    assert(lav_abi() == LAV_ABI);
    if (have_pcm) pcm();
    else puts("NOT RUN: PCM decoder excluded");
    if (have_flac) check_flac();
    else puts("NOT RUN: FLAC decoder excluded");
    check_avc(video, sizeof(video), !have_avc);
    check_avc(resized, sizeof(resized), !have_avc);
    if (have_avc) packet_recovery();
    else puts("NOT RUN: AVC packet recovery requires the H.264 decoder");
    failures(have_pcm);
    stress();
    puts("lav ABI, decoding, limits, cancellation, seeking, truncation and 2000 mutations checked");
}
