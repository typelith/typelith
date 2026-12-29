/* One demuxer, one decoder per requested track. All FFmpeg objects stay in this DLL. */
#include "lapis_av.h"
#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/avstring.h>
#include <libavutil/common.h>
#include <libavutil/display.h>
#include <libavutil/mem.h>
#include <libavutil/opt.h>
#include <libavutil/pixdesc.h>
#include <libswresample/swresample.h>

#ifdef _WIN32
#define EXPORT __declspec(dllexport)
#else
#define EXPORT
#endif

enum { STREAMS = 32, PROBE = 2 << 20, PACKET = 16 << 20, BUFFER = 32768, SAMPLES = 1 << 20 };

typedef struct {
    AVStream *stream;
    AVCodecContext *decoder;
    int drained;
    int64_t next_us;
} track;

struct lav {
    lav_source source;
    lav_options opts;
    AVFormatContext *fmt;
    AVIOContext *io;
    AVPacket *packet;
    AVFrame *frame;
    track video, audio, *active;
    SwrContext *swr;
    AVChannelLayout layout;
    int rate, format;
    float *samples;
    int capacity;
    int64_t pos, origin;
    int budget, calls, failed, last, eof, damaged, past;
    int failed_width, failed_height;
    enum AVColorTransferCharacteristic failed_transfer;
};

/* The statically linked copy is private (-Bsymbolic and the export map).
   Set its process-wide knobs once, before any readers can race. */
static void initialize(void) {
    av_log_set_level(AV_LOG_QUIET);
    av_max_alloc(128 << 20);
}
#ifdef _WIN32
#include <windows.h>
BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved) {
    if (reason == DLL_PROCESS_ATTACH) initialize();
    return TRUE;
}
#else
__attribute__((constructor)) static void load(void) { initialize(); }
#endif

EXPORT int32_t lav_abi(void) { return LAV_ABI; }

EXPORT const char *lav_error(const lav *a) {
    switch (a ? a->last : LAV_CORRUPT) {
    case LAV_OK: return "";
    case LAV_END: return "End of file";
    case LAV_UNSUPPORTED: return "Unsupported media format or operation";
    case LAV_TOO_LARGE: return "Media exceeds a decoding limit";
    case LAV_SOURCE: return "Source failed or was cancelled";
    case LAV_MEMORY: return "Out of memory";
    default: return "Invalid or damaged media";
    }
}

static int error_code(int err) {
    if (err == AVERROR(ENOMEM)) return LAV_MEMORY;
    if (err == AVERROR_DECODER_NOT_FOUND || err == AVERROR_DEMUXER_NOT_FOUND) return LAV_UNSUPPORTED;
    return LAV_CORRUPT;
}

static void begin_io(lav *a) {
    a->budget = 64 << 20;
    a->calls = 65536;
}

static int interrupt(void *opaque) {
    lav *a = opaque;
    if (!a->failed && --a->calls <= 0) a->failed = LAV_TOO_LARGE;
    return a->failed != 0;
}

static int read_bytes(void *opaque, uint8_t *to, int n) {
    lav *a = opaque;
    if (interrupt(a)) return AVERROR_EXIT;
    int64_t left = (a->source.size < 0 ? INT64_MAX : a->source.size) - a->pos;
    if (!left) return AVERROR_EOF;
    if (!a->budget) { a->failed = LAV_TOO_LARGE; return AVERROR_EXIT; }
    n = FFMIN(FFMIN(left, a->budget), n);
    int got = a->source.read(a->source.opaque, to, n);
    if (got < 0 || got > n) { a->failed = LAV_SOURCE; return AVERROR_EXIT; }
    if (!got) return AVERROR_EOF;
    a->budget -= got;
    a->pos += got;
    return got;
}

static int64_t seek_bytes(void *opaque, int64_t offset, int whence) {
    lav *a = opaque;
    if (interrupt(a)) return AVERROR_EXIT;
    whence &= ~AVSEEK_FORCE;
    if (whence == AVSEEK_SIZE) return a->source.size;
    int64_t base = whence == SEEK_SET ? 0 : whence == SEEK_CUR ? a->pos : whence == SEEK_END ? a->source.size : -1;
    if (base < 0 || offset < -base || offset > a->source.size - base) return AVERROR(EINVAL);
    int64_t to = base + offset;
    if (a->source.seek(a->source.opaque, to) <= 0) { a->failed = LAV_SOURCE; return AVERROR_EXIT; }
    return a->pos = to;
}

static int refuse(AVFormatContext *fmt, AVIOContext **pb, const char *url, int flags, AVDictionary **opts) {
    return AVERROR(EACCES);
}

static int too_large(lav *a, int w, int h) {
    return w > a->opts.max_width || h > a->opts.max_height;
}

static int64_t pixel_limit(lav *a) {
    return a->opts.want_video ? (int64_t)a->opts.max_width * a->opts.max_height : 1;
}

/* Enforce the axes as well as max_pixels on mid-stream format changes. Only slice threads are enabled. */
static int frame_buffer(AVCodecContext *ctx, AVFrame *f, int flags) {
    lav *a = ctx->opaque;
    if (too_large(a, f->width, f->height)) {
        a->failed_width = f->width;
        a->failed_height = f->height;
        a->failed_transfer = f->color_trc;
        a->failed = LAV_TOO_LARGE;
        return AVERROR(EINVAL);
    }
    return avcodec_default_get_buffer2(ctx, f, flags);
}

static int transfer(enum AVColorTransferCharacteristic trc) {
    if (trc == AVCOL_TRC_SMPTE2084) return LAV_PQ;
    if (trc == AVCOL_TRC_ARIB_STD_B67) return LAV_HLG;
    if (trc == AVCOL_TRC_UNSPECIFIED || trc == AVCOL_TRC_RESERVED || trc == AVCOL_TRC_RESERVED0) return LAV_UNKNOWN;
    return av_color_transfer_name(trc) ? LAV_SDR : LAV_UNKNOWN;
}

static int select_track(lav *a, track *t, enum AVMediaType type, char name[32]) {
    int best = t->stream ? t->stream->index : av_find_best_stream(a->fmt, type, -1, -1, NULL, 0);
    for (unsigned i = 0; i < a->fmt->nb_streams; ++i) {
        AVStream *s = a->fmt->streams[i];
        if (s->codecpar->codec_type != type || (s->disposition & AV_DISPOSITION_ATTACHED_PIC)) continue;
        if (!t->stream || (int)i == best) t->stream = s;
    }
    if (!t->stream) return 0;
    av_strlcpy(name, avcodec_get_name(t->stream->codecpar->codec_id), 32);
    return 1;
}

static int open_track(lav *a, track *t) {
    AVCodecParameters *p = t->stream->codecpar;
    if (t->stream->time_base.num <= 0 || t->stream->time_base.den <= 0) return LAV_CORRUPT;
    if (p->extradata_size > PACKET) return LAV_TOO_LARGE;
    const AVCodec *codec = avcodec_find_decoder(p->codec_id);
    if (!codec || !av_match_name(codec->name, LAV_DECODERS)) return LAV_UNSUPPORTED;
    AVCodecContext *ctx = t->decoder = avcodec_alloc_context3(codec);
    if (!ctx) return LAV_MEMORY;
    int ret = avcodec_parameters_to_context(ctx, p);
    if (ret < 0) return error_code(ret);
    ctx->pkt_timebase = t->stream->time_base;
    ctx->thread_count = av_clip(a->opts.threads, 1, 16);
    ctx->thread_type = FF_THREAD_SLICE;
    ctx->max_samples = SAMPLES;
    if (t == &a->video) {
        ctx->max_pixels = pixel_limit(a);
        ctx->opaque = a;
        ctx->get_buffer2 = frame_buffer;
    }
    ret = avcodec_open2(ctx, codec, NULL);
    return ret < 0 ? error_code(ret) : LAV_OK;
}

static int describe(lav *a, lav_info *info) {
    AVFormatContext *fmt = a->fmt;
    av_strlcpy(info->container, fmt->iformat->name, sizeof(info->container));
    info->has_video = select_track(a, &a->video, AVMEDIA_TYPE_VIDEO, info->video_codec);
    info->has_audio = select_track(a, &a->audio, AVMEDIA_TYPE_AUDIO, info->audio_codec);
    info->duration_us = fmt->duration >= 0 ? fmt->duration : -1;
    info->seekable = !!a->io->seekable;
    a->origin = fmt->start_time == AV_NOPTS_VALUE ? 0 : fmt->start_time;
    if (info->has_video) {
        AVCodecParameters *p = a->video.stream->codecpar;
        AVRational sar = av_guess_sample_aspect_ratio(fmt, a->video.stream, NULL);
        int64_t width = sar.num > 0 && sar.den > 0 ? av_rescale(p->width, sar.num, sar.den) : p->width;
        info->transfer = transfer(p->color_trc);
        int oversized = too_large(a, p->width, p->height);
        info->width = oversized || width > INT32_MAX ? p->width : (int32_t)width;
        info->height = p->height;
        if (a->opts.want_video && (oversized || width > a->opts.max_width)) {
            info->refused = LAV_VIDEO;
            return LAV_TOO_LARGE;
        }
        if (a->opts.want_video && info->transfer == LAV_PQ) {
            info->refused = LAV_TRANSFER;
            return LAV_UNSUPPORTED;
        }
        const AVPacketSideData *data = av_packet_side_data_get(p->coded_side_data, p->nb_coded_side_data, AV_PKT_DATA_DISPLAYMATRIX);
        if (data && data->size >= 9 * sizeof(int32_t)) {
            double angle = av_display_rotation_get((const int32_t *)data->data);
            if (isfinite(angle)) info->turns = (4 - (int)lround(angle / 90)) % 4;
        }
    }
    int ret = LAV_OK;
    if (info->has_video && a->opts.want_video) ret = open_track(a, &a->video);
    if (ret == LAV_UNSUPPORTED) info->refused = LAV_VIDEO;
    if (!ret && info->has_audio && a->opts.want_audio) {
        ret = open_track(a, &a->audio);
        if (ret == LAV_UNSUPPORTED) info->refused = LAV_AUDIO;
    }
    if (ret) return ret;
    if (!a->video.decoder && !a->audio.decoder) return LAV_UNSUPPORTED;
    for (unsigned i = 0; i < fmt->nb_streams; ++i) {
        AVStream *s = fmt->streams[i];
        if (!(s == a->video.stream && a->video.decoder) && !(s == a->audio.stream && a->audio.decoder))
            s->discard = AVDISCARD_ALL;
    }
    return LAV_OK;
}

static int probe(lav *a) {
    AVFormatContext *fmt = a->fmt;
    if (fmt->nb_streams > STREAMS) return LAV_TOO_LARGE;
    AVDictionary *opts[STREAMS] = {0};
    int ret = 0;
    for (unsigned i = 0; i < fmt->nb_streams; ++i) {
        AVStream *s = fmt->streams[i];
        AVCodecParameters *p = s->codecpar;
        if (a->opts.want_video && p->codec_type == AVMEDIA_TYPE_VIDEO &&
            !(s->disposition & AV_DISPOSITION_ATTACHED_PIC) && too_large(a, p->width, p->height)) {
            a->video.stream = s; /* describe this refusal without probing oversized pictures */
            break;
        }
        if (av_dict_set_int(&opts[i], "max_pixels", pixel_limit(a), 0) < 0 ||
            av_dict_set_int(&opts[i], "max_samples", SAMPLES, 0) < 0 ||
            av_dict_set_int(&opts[i], "threads", 1, 0) < 0) {
            ret = LAV_MEMORY;
            break;
        }
    }
    if (!ret && !a->video.stream) {
        int result = avformat_find_stream_info(fmt, opts);
        /* Some elementary streams only disclose their channel layout on first decode. */
        if (result < 0 && (!fmt->nb_streams || (result != AVERROR_INVALIDDATA && result != -1)))
            ret = error_code(result);
    }
    for (int i = 0; i < STREAMS; ++i) av_dict_free(&opts[i]);
    return ret;
}

static int open_media(lav *a, lav_info *info) {
    AVFormatContext *fmt = a->fmt = avformat_alloc_context();
    a->packet = av_packet_alloc();
    a->frame = av_frame_alloc();
    if (!fmt || !a->packet || !a->frame) return LAV_MEMORY;
    uint8_t *buf = av_malloc(BUFFER);
    if (!buf) return LAV_MEMORY;
    int seekable = a->source.size >= 0 && a->source.seek;
    fmt->pb = a->io = avio_alloc_context(buf, BUFFER, 0, a, read_bytes, NULL, seekable ? seek_bytes : NULL);
    if (!a->io) { av_free(buf); return LAV_MEMORY; }
    fmt->flags |= AVFMT_FLAG_CUSTOM_IO;
    fmt->io_open = refuse;
    fmt->interrupt_callback = (AVIOInterruptCB){ interrupt, a };
    fmt->max_streams = STREAMS;
    fmt->max_probe_packets = 256;
    fmt->format_probesize = fmt->probesize = PROBE;
    fmt->max_analyze_duration = 2 * AV_TIME_BASE;
    fmt->protocol_whitelist = av_strdup("");
    fmt->format_whitelist = av_strdup("mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,flac,ogg,wav,aac,mpegts,avi");
    /* Probe with parsers only. A demuxer can create more streams during find_stream_info,
       so per-stream options alone would not bound the probe's implicit decoders. */
    fmt->codec_whitelist = av_strdup("");
    if (!fmt->protocol_whitelist || !fmt->format_whitelist || !fmt->codec_whitelist) return LAV_MEMORY;
    const AVInputFormat *format = NULL;
    int score = av_probe_input_buffer2(a->io, &format, NULL, NULL, 0, PROBE);
    if (score < 0) return score == AVERROR_INVALIDDATA ? LAV_UNSUPPORTED : error_code(score);
    AVDictionary *opts = NULL;
    if (av_dict_set(&opts, "enable_drefs", "0", 0) < 0) return LAV_MEMORY;
    int ret = avformat_open_input(&a->fmt, NULL, format, &opts);
    av_dict_free(&opts);
    if (ret < 0 || a->failed) return error_code(ret);
    ret = probe(a);
    if (ret || a->failed) return ret;
    if (fmt->nb_streams > STREAMS) return LAV_TOO_LARGE;
    return describe(a, info);
}

EXPORT void lav_close(lav *a) {
    if (!a) return;
    avcodec_free_context(&a->video.decoder);
    avcodec_free_context(&a->audio.decoder);
    av_packet_free(&a->packet);
    av_frame_free(&a->frame);
    swr_free(&a->swr);
    av_channel_layout_uninit(&a->layout);
    av_free(a->samples);
    if (a->fmt && !a->fmt->iformat) avformat_free_context(a->fmt);
    else avformat_close_input(&a->fmt);
    if (a->io) av_freep(&a->io->buffer);
    avio_context_free(&a->io);
    av_free(a);
}

EXPORT int32_t lav_open(const lav_source *s, const lav_options *o, lav **out, lav_info *info) {
    if (!out) return LAV_SOURCE;
    *out = NULL;
    if (!s || !s->read || s->size < -1 || !o || !info) return LAV_SOURCE;
    *info = (lav_info){ .transfer = LAV_UNKNOWN };
    if (o->want_video && (o->max_width <= 0 || o->max_height <= 0)) return LAV_TOO_LARGE;
    if (o->want_audio && (o->channels < 1 || o->channels > 8 || o->sample_rate < 1000 || o->sample_rate > 384000))
        return LAV_UNSUPPORTED;
    lav *a = av_mallocz(sizeof(*a));
    if (!a) return LAV_MEMORY;
    a->source = *s;
    a->opts = *o;
    begin_io(a);
    int ret = open_media(a, info);
    if (a->failed) ret = a->failed;
    if (ret) lav_close(a);
    else *out = a;
    return ret;
}

static int picture(lav *a, lav_output *out) {
    AVFrame *f = a->frame;
    out->kind = LAV_VIDEO;
    out->width = f->width;
    out->height = f->height;
    out->transfer = transfer(f->color_trc);
    if (too_large(a, f->width, f->height)) return LAV_TOO_LARGE;
    if (f->width <= 0 || f->height <= 0) return LAV_CORRUPT;
    const AVPixFmtDescriptor *d = av_pix_fmt_desc_get(f->format);
    if (!d || (d->flags & ~AV_PIX_FMT_FLAG_PLANAR) || (d->nb_components != 1 && d->nb_components != 3))
        return LAV_UNSUPPORTED;
    int bits = d->comp[0].depth;
    if (bits != 8 && bits != 10 && bits != 12) return LAV_UNSUPPORTED;
    int bytes = bits == 8 ? 1 : 2;
    int paired = d->nb_components == 3 && d->comp[2].plane == 1;
    for (int i = 0; i < d->nb_components; ++i) {
        const AVComponentDescriptor *c = d->comp + i;
        int plane = paired && i == 2 ? 1 : i;
        int step = i && paired ? 2 * bytes : bytes;
        if (c->plane != plane || c->step != step || c->depth != bits || c->shift || c->offset != (i - plane) * bytes)
            return LAV_UNSUPPORTED;
        if (!f->data[plane] || !f->linesize[plane]) return LAV_CORRUPT;
        out->plane[plane] = f->data[plane];
        out->stride[plane] = f->linesize[plane];
    }
    out->step = paired ? 2 * bytes : bytes;
    out->bits = bits;
    out->chroma_w = d->log2_chroma_w;
    out->chroma_h = d->log2_chroma_h;
    out->matrix = f->colorspace == AVCOL_SPC_BT709 ? 709 :
        f->colorspace == AVCOL_SPC_BT2020_NCL || f->colorspace == AVCOL_SPC_BT2020_CL ? 2020 : 601;
    out->full_range = f->color_range == AVCOL_RANGE_JPEG;
    return LAV_OK;
}

static int resampler(lav *a, AVFrame *f) {
    if (f->sample_rate < 1000 || f->sample_rate > 768000 || f->nb_samples < 1 || f->nb_samples > SAMPLES ||
        !av_channel_layout_check(&f->ch_layout) || f->ch_layout.nb_channels > 32) return LAV_UNSUPPORTED;
    if (a->swr && a->rate == f->sample_rate && a->format == f->format &&
        !av_channel_layout_compare(&a->layout, &f->ch_layout)) return LAV_OK;
    swr_free(&a->swr);
    av_channel_layout_uninit(&a->layout);
    if (av_channel_layout_copy(&a->layout, &f->ch_layout) < 0) return LAV_MEMORY;
    a->rate = f->sample_rate;
    a->format = f->format;
    AVChannelLayout dest;
    av_channel_layout_default(&dest, a->opts.channels);
    int ret = swr_alloc_set_opts2(&a->swr, &dest, AV_SAMPLE_FMT_FLT, a->opts.sample_rate,
                                  &a->layout, f->format, f->sample_rate, 0, NULL);
    av_channel_layout_uninit(&dest);
    /* Normalize the mixing coefficients even for float output. */
    if (ret >= 0) ret = av_opt_set_double(a->swr, "rematrix_maxval", 1.0, 0);
    if (ret >= 0) ret = swr_init(a->swr);
    if (ret < 0) {
        swr_free(&a->swr);
        return ret == AVERROR(ENOMEM) ? LAV_MEMORY : LAV_UNSUPPORTED;
    }
    return LAV_OK;
}

/* A NULL frame drains the rate converter, including the last partial block. */
static int sound(lav *a, AVFrame *f, lav_output *out) {
    if (f) {
        int ret = resampler(a, f);
        if (ret) return ret;
    }
    int n = f ? f->nb_samples : 0;
    int bound = swr_get_out_samples(a->swr, n);
    if (bound < 0 || bound > SAMPLES) return LAV_TOO_LARGE;
    if (!bound) return LAV_END;
    if (bound > a->capacity) {
        float *buf = av_realloc_array(a->samples, bound, a->opts.channels * sizeof(float));
        if (!buf) return LAV_MEMORY;
        a->samples = buf;
        a->capacity = bound;
    }
    uint8_t *dst = (uint8_t *)a->samples;
    int got = swr_convert(a->swr, &dst, bound, f ? (const uint8_t **)f->extended_data : NULL, n);
    if (got < 0) return error_code(got);
    if (!got) return LAV_END;
    out->kind = LAV_AUDIO;
    out->samples = a->samples;
    out->frames = got;
    a->audio.next_us = av_sat_add64(out->pts_us, av_rescale(got, AV_TIME_BASE, a->opts.sample_rate));
    return LAV_OK;
}

static int deliver(lav *a, track *t, lav_output *out) {
    AVFrame *f = a->frame;
    int64_t stamp = f->best_effort_timestamp;
    out->pts_us = t->next_us;
    if (stamp != AV_NOPTS_VALUE) {
        int64_t us = av_rescale_q(stamp, t->stream->time_base, AV_TIME_BASE_Q);
        if (us == INT64_MIN) return LAV_CORRUPT;
        out->pts_us = av_sat_sub64(us, a->origin);
        if (t == &a->audio && a->swr)
            out->pts_us = av_sat_sub64(out->pts_us, swr_get_delay(a->swr, AV_TIME_BASE));
    }
    if (t == &a->audio) return sound(a, f, out);
    if (f->duration > 0)
        t->next_us = av_sat_add64(out->pts_us, av_rescale_q(f->duration, t->stream->time_base, AV_TIME_BASE_Q));
    return picture(a, out);
}

static int packet_fits(const AVPacket *p) {
    if (p->size < 0 || p->size > PACKET) return 0;
    size_t left = PACKET - p->size;
    for (int i = 0; i < p->side_data_elems; ++i) {
        if (p->side_data[i].size > left) return 0;
        left -= p->side_data[i].size;
    }
    return 1;
}

static int next_output(lav *a, lav_output *out) {
    if (a->past) return LAV_END;
    /* Drain every available frame before reading another packet. Never retry a broken
       packet. At EOF flush both decoders, then the audio converter. */
    for (int attempt = 0; attempt < 8192 && !a->failed; ++attempt) {
        track *t = a->active;
        if (t) {
            int ret = avcodec_receive_frame(t->decoder, a->frame);
            if (ret == 0) {
                a->damaged = 0;
                int code = deliver(a, t, out);
                if (code == LAV_UNSUPPORTED) out->kind = t == &a->video ? LAV_VIDEO : LAV_AUDIO;
                if (code != LAV_END) return code;
                continue;
            }
            a->active = NULL;
            if (ret == AVERROR(ENOMEM)) return LAV_MEMORY;
            if (ret != AVERROR(EAGAIN) && ret != AVERROR_EOF) a->damaged = 1;
        }
        AVPacket *p = a->packet;
        if (a->eof) {
            if (a->video.decoder && !a->video.drained) t = &a->video;
            else if (a->audio.decoder && !a->audio.drained) t = &a->audio;
            else {
                if (a->swr) {
                    out->pts_us = a->audio.next_us;
                    int ret = sound(a, NULL, out);
                    if (ret != LAV_END) return ret;
                }
                return a->damaged ? LAV_CORRUPT : LAV_END;
            }
            t->drained = 1;
            p = NULL;
        } else {
            int ret = av_read_frame(a->fmt, p);
            if (a->failed) return a->failed;
            if (ret == AVERROR_EOF) { a->eof = 1; continue; }
            if (ret == AVERROR_INVALIDDATA) { a->damaged = 1; continue; }
            if (ret < 0) return error_code(ret);
            if (!packet_fits(p)) { av_packet_unref(p); return LAV_TOO_LARGE; }
            t = a->video.decoder && p->stream_index == a->video.stream->index ? &a->video :
                a->audio.decoder && p->stream_index == a->audio.stream->index ? &a->audio : NULL;
            if (!t || (!p->size && !p->side_data_elems)) { av_packet_unref(p); continue; }
            if (p->flags & AV_PKT_FLAG_CORRUPT) { av_packet_unref(p); a->damaged = 1; continue; }
        }
        int ret = avcodec_send_packet(t->decoder, p);
        if (p) av_packet_unref(p);
        if (ret == AVERROR(ENOMEM)) return LAV_MEMORY;
        if (ret < 0) a->damaged = 1;
        else a->active = t;
    }
    return LAV_CORRUPT;
}

EXPORT int32_t lav_next(lav *a, lav_output *out) {
    if (!a || !out) return LAV_SOURCE;
    *out = (lav_output){0};
    av_frame_unref(a->frame);
    begin_io(a);
    int ret = next_output(a, out);
    if (a->failed_width) *out = (lav_output){ .kind = LAV_VIDEO, .width = a->failed_width,
        .height = a->failed_height, .transfer = transfer(a->failed_transfer) };
    return a->last = a->failed ? a->failed : ret;
}

EXPORT int32_t lav_seek(lav *a, int64_t us) {
    if (!a) return LAV_SOURCE;
    if (a->failed) return a->last = a->failed;
    if (!a->io->seekable) return a->last = LAV_UNSUPPORTED;
    if (us < 0) us = 0;
    if (a->fmt->duration > 0 && us >= a->fmt->duration) {
        a->past = 1;
        return a->last = LAV_END;
    }
    track *t = a->video.decoder ? &a->video : &a->audio;
    int64_t stamp = av_rescale_q_rnd(av_sat_add64(us, a->origin), AV_TIME_BASE_Q, t->stream->time_base, AV_ROUND_DOWN);
    if (stamp == INT64_MIN) return a->last = LAV_CORRUPT;
    begin_io(a);
    int ret = av_seek_frame(a->fmt, t->stream->index, stamp, AVSEEK_FLAG_BACKWARD);
    if (a->failed) return a->last = a->failed;
    if (ret < 0) return a->last = error_code(ret);
    if (a->video.decoder) avcodec_flush_buffers(a->video.decoder);
    if (a->audio.decoder) avcodec_flush_buffers(a->audio.decoder);
    swr_free(&a->swr);
    av_frame_unref(a->frame);
    av_packet_unref(a->packet);
    a->video.next_us = a->audio.next_us = us;
    a->video.drained = a->audio.drained = 0;
    a->active = NULL;
    a->eof = a->damaged = a->past = 0;
    return a->last = LAV_OK;
}
