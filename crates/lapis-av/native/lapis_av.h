/* The C boundary of liblapis_av.so: everything the runtime sees of FFmpeg. One reader thread per lav. No FFmpeg type crosses it. */
#ifndef LAPIS_AV_H
#define LAPIS_AV_H
#include <stdint.h>
#define LAV_ABI 2

typedef struct lav lav;

/* Bytes come only from here. read: up to n bytes at the current place, 0 at the end, negative when it failed or was cancelled.
   seek: positive when it succeeded; 0 or negative when it failed. size: -1 when unknown, and then the source cannot seek. */
typedef struct {
  void *opaque;
  int32_t (*read)(void *opaque, uint8_t *to, int32_t n);
  int32_t (*seek)(void *opaque, int64_t to);
  int64_t size;
} lav_source;

typedef struct {
  int32_t max_width, max_height;   /* a larger picture is LAV_TOO_LARGE */
  int32_t sample_rate, channels;   /* sound is given in this form, interleaved f32 */
  int32_t threads;
  int32_t want_video, want_audio;
} lav_options;

enum { LAV_OK = 0, LAV_END = 1, LAV_CORRUPT = -1, LAV_UNSUPPORTED = -2, LAV_TOO_LARGE = -3, LAV_SOURCE = -4, LAV_MEMORY = -5 };
enum { LAV_VIDEO = 1, LAV_AUDIO = 2, LAV_TRANSFER = 3 };
enum { LAV_UNKNOWN = -1, LAV_SDR = 0, LAV_PQ = 1, LAV_HLG = 2 };

typedef struct {
  int64_t duration_us;             /* -1 unknown */
  int32_t seekable;
  int32_t has_video, has_audio;
  int32_t width, height;           /* before the turn, with sample aspect ratio applied unless coded size exceeded the limit */
  int32_t turns;                   /* clockwise quarters */
  char container[32], video_codec[32], audio_codec[32]; /* all known names even on refusal */
  int32_t transfer, refused;       /* refused: VIDEO or AUDIO codec, TRANSFER, or VIDEO on picture size limit */
} lav_info;

/* Valid until the next call on this lav. */
typedef struct {
  int32_t kind;                    /* also identifies the refused codec, or VIDEO on picture size limit */
  int64_t pts_us;
  /* video: planar or two-plane YUV, or grey */
  int32_t width, height;
  const uint8_t *plane[3];
  int32_t stride[3];
  int32_t step;                    /* bytes from one colour sample to the next: 1, 2, or 4 for two-plane 16 bit */
  int32_t bits;                    /* 8, 10 or 12; above 8 little-endian 16-bit samples, value in the low bits */
  int32_t chroma_w, chroma_h;      /* log2 of the subsampling */
  int32_t matrix;                  /* 601, 709 or 2020 */
  int32_t full_range;
  int32_t transfer;                /* same as lav_info */
  /* audio */
  const float *samples;
  int32_t frames;
} lav_output;

int32_t lav_abi(void);
int32_t lav_open(const lav_source *source, const lav_options *options, lav **out, lav_info *info);
/* The next picture or piece of sound in the order of the file. One damaged packet is passed over; LAV_CORRUPT when nothing more can be read. */
int32_t lav_next(lav *av, lav_output *out);
/* Then lav_next starts at the key frame at or before `us`; pictures before it carry their own pts. LAV_END means positioned at EOF. */
int32_t lav_seek(lav *av, int64_t us);
/* A text for the last failure, English, without the content of the file. */
const char *lav_error(const lav *av);
void lav_close(lav *av);
#endif
