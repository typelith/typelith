#import "metal_surface.h"
// Device side of the Metal backend: Objective-C, used by src/metal/mod.rs through a set of C functions (lgm_*); the structure mirrors src/vulkan/mod.rs.
//
// - Targets: RGBA8Unorm textures (offscreen main target private, read back by blit into a shared buffer; a pool of layers reused by size). On screen (lgm_render_to) the main pass draws into the CAMetalLayer drawable.
// - One pipeline per primitive (shaders/metal/lithui.metal, compiled at run time, math mode safe); instances live in one shared buffer per kind and baseInstance points at the batch start
//   ([[instance_id]] includes baseInstance); one drawPrimitives(TriangleStrip, 4, n) per batch. Blending is premultiplied source-over (One, OneMinusSourceAlpha).
// - Textures: mono atlas (R8Unorm), color atlas (BGRA8Unorm, sampled as RGBA), one mipmapped RGBA8Unorm per image, offscreen layers. Atlases and images are shared storage,
//   written directly with replaceRegion. Two samplers: clamp to edge (atlases, images) and transparent border (layers).
// Three leases isolate CPU-mutated data. Private render targets use ordered
// command buffers on the same queue. Atlas patches are copied before return
// and blitted in queue order. Only explicit reads require GPU completion.
// - Paths: when a frame has PathCover, a mask pass runs before all passes: the path mask atlas (R8Unorm, private, a power-of-two square, rebuilt when the scene needs a larger one)
//   is cleared, and each item is drawn into its region (scissor) with the path_cov pipeline (vertex buffer = CoverVertex, MTLBlendOperationMax). PathSprite batches bind this atlas.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
#if defined(LITH_OS_TESTER)
#import "os_tester_macos.h"
#endif

typedef struct {
  uint32_t layer;  // UINT32_MAX = main target, otherwise the layer-th offscreen layer of this frame
  uint32_t w;
  uint32_t h;
  uint32_t _pad;
  float clear[4];
  uint32_t batch_off;
  uint32_t batch_n;
} LgmPass;

#define LGM_KINDS 6

typedef struct {
  uint32_t kind;      // prim::Kind: 0 Shadow, 1 Quad, 2 Mono, 3 Poly, 4 Composite, 5 Path
  uint32_t tex_kind;  // 0 none, 1 mono atlas, 2 color atlas, 3 image, 4 layer, 5 path mask atlas, 6 External, 7 Destination-Out
  uint32_t tex_id;
  uint32_t first;     // start in this kind's instance array (the pass base already added)
  uint32_t count;
} LgmBatch;

typedef struct {
  uint32_t w;
  uint32_t h;
  const uint8_t *data;
} LgmLevel;

// One mask pass item: draws the vertices [first, first + count) of verts (triangle list, atlas texel coordinates) into (x, y, w, h) of the atlas
typedef struct {
  uint32_t x;
  uint32_t y;
  uint32_t w;
  uint32_t h;
  uint32_t first;
  uint32_t count;
} LgmCover;

// The mask pass of this frame (n = 0: none). extent: side length of the atlas area used; a smaller atlas is enlarged
typedef struct {
  const LgmCover *covers;
  uint32_t n;
  uint32_t extent;
  const uint8_t *verts;  // array of CoverVertex (48 bytes each)
  size_t verts_len;      // byte count
  void *const *targets;
} LgmCovers;

@interface FrameLease : NSObject
@property(strong) NSMutableArray<id<MTLBuffer>> *inst;
@property(strong) id<MTLBuffer> pathVerts;
@property(strong) id<MTLCommandBuffer> fence;
@end
@implementation FrameLease
@end

@interface AtlasPatch : NSObject
@property(strong) id<MTLTexture> source;
@property(strong) id<MTLTexture> destination;
@property MTLOrigin origin;
@end
@implementation AtlasPatch
@end

@interface LgmBackend : NSObject
@property(strong) id<MTLDevice> device;
@property(strong) id<MTLCommandQueue> queue;
@property(strong) NSArray<id<MTLRenderPipelineState>> *pipelines;
@property(strong) NSArray<id<MTLRenderPipelineState>> *pipelinesBGRA; // used when the main target is a drawable (BGRA8Unorm)
@property const LgmHost *host;
@property(strong) DarwinPresenter *presenter;
@property(strong) DarwinPresenter *offscreen;
@property uint64_t generation;
@property(strong) NSArray<FrameLease *> *ring;
@property NSUInteger cursor;
@property(strong) NSArray<id<MTLTexture>> *monoPages;
@property(strong) NSArray<id<MTLTexture>> *polyPages;
@property(strong) NSMutableArray<AtlasPatch *> *patches;
@property double waitUs; // time the last lgm_render_to waited for the previous frame and the drawable (microseconds, for the performance log)
@property(strong) id<MTLSamplerState> samplerEdge;
@property(strong) id<MTLSamplerState> samplerBorder;
@property(strong) id<MTLTexture> main;
@property BOOL initialized;
@property(strong) id<MTLTexture> mono;
@property(strong) id<MTLTexture> poly;
@property(strong) id<MTLRenderPipelineState> pathCov;
@property(strong) id<MTLTexture> pathAtlas;
@property uint32_t pathSize;
@property(strong) NSMutableDictionary<NSNumber *, id<MTLTexture>> *images;
@property(strong) id<MTLBuffer> readback;
@property uint32_t width;
@property uint32_t height;
@end
@implementation LgmBackend
@end

static void set_err(char *err, size_t cap, NSString *s) {
  if (err == NULL || cap == 0) return;
  const char *u = s.UTF8String;
  size_t n = strlen(u);
  if (n >= cap) n = cap - 1;
  memcpy(err, u, n);
  err[n] = 0;
}

static BOOL admitted(LgmBackend *b) {
  return !b.host || b.host->current(b.presenter, b.generation);
}

static BOOL submit(LgmBackend *b, id<MTLCommandBuffer> cb, id<CAMetalDrawable> drawable, id leases) {
  if (b.host) return b.host->submit(b.presenter, b.generation, cb, drawable, leases);
  if (drawable || !cb) return NO;
  [cb commit];
  return YES;
}
static FrameLease *lease(LgmBackend *b) {
  FrameLease *slot = b.ring[b.cursor];
  if (slot.fence && slot.fence.status < MTLCommandBufferStatusCompleted) return nil;
  slot.fence = nil;
  return slot;
}
int lgm_begin(void *p, void *raw) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!b.host) return !raw;
    b.presenter = raw ? b.host->surface((__bridge CAMetalLayer *)raw) : b.offscreen;
    b.generation = b.host->acquire(b.presenter);
    return b.generation != 0 && (!raw || lease(b) != nil);
  }
}

static id<MTLTexture> make_texture(id<MTLDevice> dev, MTLPixelFormat fmt, uint32_t w, uint32_t h, uint32_t levels, MTLStorageMode storage, MTLTextureUsage usage) {
  MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:fmt width:w height:h mipmapped:NO];
  d.mipmapLevelCount = levels;
  d.storageMode = storage;
  d.usage = usage;
  return [dev newTextureWithDescriptor:d];
}

static id<MTLTexture> make_target(id<MTLDevice> dev, uint32_t w, uint32_t h) {
  return make_texture(dev, MTLPixelFormatRGBA8Unorm, w, h, 1, MTLStorageModePrivate, MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead);
}

// Zeroes a shared-storage texture (a new texture's content is undefined)
static BOOL zero_texture(LgmBackend *b, id<MTLTexture> t, uint32_t bpp) {
  size_t row = (size_t)t.width * bpp;
  void *z = calloc(row * t.height, 1);
  if (!z || !admitted(b)) { free(z); return NO; }
  [t replaceRegion:MTLRegionMake2D(0, 0, t.width, t.height) mipmapLevel:0 withBytes:z bytesPerRow:row];
  free(z);
  return YES;
}

// Without a Metal device err starts with "unavailable:"; other failures start with "device:"
static uint32_t pow2_at_least(uint32_t v) {
  uint32_t p = 1;
  while (p < v && p < (1u << 15)) p <<= 1;
  return p;
}

static id<MTLTexture> make_path_atlas(id<MTLDevice> dev, uint32_t side) {
  return make_texture(dev, MTLPixelFormatR8Unorm, side, side, 1, MTLStorageModePrivate, MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead);
}

void *lgm_create(const LgmHost *host, uint32_t w, uint32_t h, uint32_t mono, uint32_t poly, uint32_t path, const char *msl, size_t msl_len, char *err, size_t cap) {
  @autoreleasepool {
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    if (dev == nil) {
      set_err(err, cap, @"unavailable: no Metal device");
      return NULL;
    }
    LgmBackend *b = [[LgmBackend alloc] init];
    b.host = host;
    if (host) {
      b.offscreen = host->surface(nil);
      b.presenter = b.offscreen;
      b.generation = host->acquire(b.presenter);
    }
    b.device = dev;
    b.queue = [dev newCommandQueue];
    NSString *src = [[NSString alloc] initWithBytes:msl length:msl_len encoding:NSUTF8StringEncoding];
    MTLCompileOptions *co = [[MTLCompileOptions alloc] init];
    if (@available(macOS 15.0, iOS 18.0, *)) {
      co.mathMode = MTLMathModeSafe;
    } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
      co.fastMathEnabled = NO;
#pragma clang diagnostic pop
    }
    NSError *e = nil;
    id<MTLLibrary> lib = [dev newLibraryWithSource:src options:co error:&e];
    if (lib == nil) {
      set_err(err, cap, [NSString stringWithFormat:@"device: compiling lithui.metal: %@", e.localizedDescription]);
      return NULL;
    }
    // Same order as prim::Kind (pipelines[kind])
    NSArray<NSString *> *names = @[ @"shadow", @"quad", @"mono", @"poly", @"composite", @"path_sprite", @"external", @"destination_out" ];
    NSMutableArray *pipes = [NSMutableArray array];
    NSMutableArray *pipesBGRA = [NSMutableArray array];
    for (NSString *n in names) {
      MTLRenderPipelineDescriptor *pd = [[MTLRenderPipelineDescriptor alloc] init];
      // Two pipeline variants reuse the Poly/Quad instance buffers.
      BOOL hole = [n isEqualToString:@"destination_out"];
      NSString *vertex = hole ? @"quad" : [n isEqualToString:@"external"] ? @"poly" : n;
      pd.vertexFunction = [lib newFunctionWithName:[vertex stringByAppendingString:@"_vs"]];
      pd.fragmentFunction = [lib newFunctionWithName:[(hole ? @"quad" : n) stringByAppendingString:@"_fs"]];
      if (pd.vertexFunction == nil || pd.fragmentFunction == nil) {
        set_err(err, cap, [NSString stringWithFormat:@"device: lithui.metal has no %@_vs / %@_fs", n, n]);
        return NULL;
      }
      MTLRenderPipelineColorAttachmentDescriptor *ca = pd.colorAttachments[0];
      ca.pixelFormat = MTLPixelFormatRGBA8Unorm;
      ca.blendingEnabled = YES;
      ca.sourceRGBBlendFactor = hole ? MTLBlendFactorZero : MTLBlendFactorOne;
      ca.destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
      ca.rgbBlendOperation = MTLBlendOperationAdd;
      ca.sourceAlphaBlendFactor = hole ? MTLBlendFactorZero : MTLBlendFactorOne;
      ca.destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
      ca.alphaBlendOperation = MTLBlendOperationAdd;
      id<MTLRenderPipelineState> ps = [dev newRenderPipelineStateWithDescriptor:pd error:&e];
      if (ps == nil) {
        set_err(err, cap, [NSString stringWithFormat:@"device: pipeline %@: %@", n, e.localizedDescription]);
        return NULL;
      }
      [pipes addObject:ps];
      // BGRA8Unorm variant of the same pipeline (draws into the CAMetalLayer drawable): shader output and blend arithmetic are identical, only the stored channel order differs
      ca.pixelFormat = MTLPixelFormatBGRA8Unorm;
      ps = [dev newRenderPipelineStateWithDescriptor:pd error:&e];
      if (ps == nil) {
        set_err(err, cap, [NSString stringWithFormat:@"device: pipeline %@ (BGRA): %@", n, e.localizedDescription]);
        return NULL;
      }
      [pipesBGRA addObject:ps];
    }
    b.pipelines = pipes;
    b.pipelinesBGRA = pipesBGRA;
    {
      // Mask pass: R8Unorm, dst = max(dst, src) (MAX ignores the blend factors)
      MTLRenderPipelineDescriptor *pd = [[MTLRenderPipelineDescriptor alloc] init];
      pd.vertexFunction = [lib newFunctionWithName:@"path_cov_vs"];
      pd.fragmentFunction = [lib newFunctionWithName:@"path_cov_fs"];
      if (pd.vertexFunction == nil || pd.fragmentFunction == nil) {
        set_err(err, cap, @"device: lithui.metal has no path_cov_vs / path_cov_fs");
        return NULL;
      }
      MTLRenderPipelineColorAttachmentDescriptor *ca = pd.colorAttachments[0];
      ca.pixelFormat = MTLPixelFormatR8Unorm;
      ca.blendingEnabled = YES;
      ca.sourceRGBBlendFactor = MTLBlendFactorOne;
      ca.destinationRGBBlendFactor = MTLBlendFactorOne;
      ca.rgbBlendOperation = MTLBlendOperationMax;
      ca.sourceAlphaBlendFactor = MTLBlendFactorOne;
      ca.destinationAlphaBlendFactor = MTLBlendFactorOne;
      ca.alphaBlendOperation = MTLBlendOperationMax;
      ca.writeMask = MTLColorWriteMaskRed;
      b.pathCov = [dev newRenderPipelineStateWithDescriptor:pd error:&e];
      if (b.pathCov == nil) {
        set_err(err, cap, [NSString stringWithFormat:@"device: pipeline path_cov: %@", e.localizedDescription]);
        return NULL;
      }
    }
    MTLSamplerDescriptor *sd = [[MTLSamplerDescriptor alloc] init];
    sd.minFilter = MTLSamplerMinMagFilterLinear;
    sd.magFilter = MTLSamplerMinMagFilterLinear;
    sd.mipFilter = MTLSamplerMipFilterNearest;
    sd.sAddressMode = MTLSamplerAddressModeClampToEdge;
    sd.tAddressMode = MTLSamplerAddressModeClampToEdge;
    sd.rAddressMode = MTLSamplerAddressModeClampToEdge;
    b.samplerEdge = [dev newSamplerStateWithDescriptor:sd];
    sd.sAddressMode = MTLSamplerAddressModeClampToBorderColor;
    sd.tAddressMode = MTLSamplerAddressModeClampToBorderColor;
    sd.rAddressMode = MTLSamplerAddressModeClampToBorderColor;
    sd.borderColor = MTLSamplerBorderColorTransparentBlack;
    b.samplerBorder = [dev newSamplerStateWithDescriptor:sd];
    b.width = w;
    b.height = h;
    b.main = make_target(dev, w, h);
    b.mono = make_texture(dev, MTLPixelFormatR8Unorm, mono, mono, 1, MTLStorageModeShared, MTLTextureUsageShaderRead);
    b.poly = make_texture(dev, MTLPixelFormatBGRA8Unorm, poly, poly, 1, MTLStorageModeShared, MTLTextureUsageShaderRead);
    b.pathSize = pow2_at_least(path == 0 ? 1 : path);
    b.pathAtlas = make_path_atlas(dev, b.pathSize);
    if (b.main == nil || b.mono == nil || b.poly == nil || b.pathAtlas == nil) {
      set_err(err, cap, @"device: could not create the targets / atlases");
      return NULL;
    }
    b.images = [NSMutableDictionary dictionary];
    b.patches = [NSMutableArray array];
    b.ring = @[[FrameLease new], [FrameLease new], [FrameLease new]];
    for (FrameLease *slot in b.ring) {
      slot.inst = [NSMutableArray array];
      for (int k = 0; k < LGM_KINDS; k++) {
        id<MTLBuffer> buffer = [dev newBufferWithLength:64*1024 options:MTLResourceStorageModeShared];
        if (!buffer) { set_err(err,cap,@"device: instance buffer"); return NULL; }
        [slot.inst addObject:buffer];
      }
    }
    return (__bridge_retained void *)b;
  }
}

void lgm_destroy(void *p) {
  if (p == NULL) return;
  @autoreleasepool {
    (void)CFBridgingRelease(p);
  }
}

void lgm_device_name(void *p, char *buf, size_t cap) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    set_err(buf, cap, b.device.name);
  }
}

int lgm_resize(void *p, uint32_t w, uint32_t h) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!admitted(b)) return -1;
    // Keep the old target until offscreen allocation succeeds. Windowed
    // draws use the drawable acquired and size-checked by lgm_render_to.
    id<MTLTexture> target = nil;
    if (b.presenter == b.offscreen) {
      target = make_target(b.device, w, h);
      if (!target || !admitted(b)) return -1;
    }
    b.main = target;
    b.width = w;
    b.height = h;
    b.readback = nil;
    return 0;
  }
}

// kind: 0 mono atlas (1 byte per texel), 1 color atlas (4 bytes, BGRA). The range was checked on the Rust side
int lgm_update_atlas(void *p, uint32_t kind, uint32_t x, uint32_t y, uint32_t w, uint32_t h, const uint8_t *bytes) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!admitted(b)) return -1;
    id<MTLTexture> t = kind == 0 ? b.mono : b.poly;
    if (t == nil || bytes == NULL || (uint64_t)x + w > t.width || (uint64_t)y + h > t.height) return -1;
    uint32_t bpp = kind == 0 ? 1 : 4;
    AtlasPatch *patch = [AtlasPatch new];
    patch.destination = t;
    patch.origin = MTLOriginMake(x,y,0);
    patch.source = make_texture(b.device,t.pixelFormat,w,h,1,MTLStorageModeShared,MTLTextureUsageShaderRead);
    if (!patch.source || !admitted(b)) return -1;
    [patch.source replaceRegion:MTLRegionMake2D(0,0,w,h) mipmapLevel:0 withBytes:bytes bytesPerRow:(NSUInteger)w * bpp];
    [b.patches addObject:patch];
    return 0;
  }
}

int lgm_upload_image(void *p, uint32_t img, const LgmLevel *levels, uint32_t n) {
  if (n == 0) return -1;
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!admitted(b)) return -1;
    id<MTLTexture> t = make_texture(b.device, MTLPixelFormatRGBA8Unorm, levels[0].w, levels[0].h, n, MTLStorageModeShared, MTLTextureUsageShaderRead);
    if (t == nil) return -1;
    // lapis_gpu::image: every level is half the one before, rounded down, as Metal has it. More of them would abort in the validation
    // of the descriptor.
    for (uint32_t i = 0; i < n; i++) {
      if (!admitted(b)) return -1;
      [t replaceRegion:MTLRegionMake2D(0, 0, levels[i].w, levels[i].h) mipmapLevel:i withBytes:levels[i].data bytesPerRow:(NSUInteger)levels[i].w * 4];
    }
    b.images[@(img)] = t;
    return 0;
  }
}

void lgm_release_image(void *p, uint32_t img) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    [b.images removeObjectForKey:@(img)];
  }
}

void *lgm_new_target(void *p,uint32_t w,uint32_t h) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!admitted(b)) return NULL;
    return (__bridge_retained void *)make_target(b.device,w,h);
  }
}

int lgm_pages(void *p, uint32_t kind, size_t count, const uint8_t *const *data) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!admitted(b)) return -1;
    id<MTLTexture> live = kind ? b.poly : b.mono;
    NSUInteger side = live.width;
    NSMutableArray *pages = [NSMutableArray arrayWithCapacity:count];
    for (size_t i=0; i<count; ++i) {
      id<MTLTexture> page = make_texture(b.device,live.pixelFormat,side,side,1,MTLStorageModeShared,MTLTextureUsageShaderRead);
      if (!page || !admitted(b)) return -1;
      [page replaceRegion:MTLRegionMake2D(0,0,side,side) mipmapLevel:0 withBytes:data[i] bytesPerRow:side*(kind?4:1)];
      [pages addObject:page];
    }
    if (kind) b.polyPages = pages; else b.monoPages = pages;
    return 0;
  }
}

static int encode_covers(LgmBackend *b, id<MTLCommandBuffer> cb, const LgmCovers *cov, char *err, size_t cap) {
  if (cov == NULL || cov->n == 0) return 0;
  if (cov->extent > b.pathSize) {
    uint32_t side = pow2_at_least(cov->extent);
    id<MTLTexture> t = make_path_atlas(b.device, side);
    if (t == nil) {
      set_err(err, cap, [NSString stringWithFormat:@"device: path atlas %u", side]);
      return -1;
    }
    b.pathAtlas = t;
    b.pathSize = side;
  }
  if (cov->verts_len > b.ring[b.cursor].pathVerts.length) {
    size_t sz = 64 * 1024;
    while (sz < cov->verts_len) sz *= 2;
    id<MTLBuffer> buf = [b.device newBufferWithLength:sz options:MTLResourceStorageModeShared];
    if (buf == nil) {
      set_err(err, cap, @"device: path vertex buffer");
      return -1;
    }
    b.ring[b.cursor].pathVerts = buf;
  }
  if (cov->verts_len > 0) memcpy(b.ring[b.cursor].pathVerts.contents, cov->verts, cov->verts_len);
  MTLRenderPassDescriptor *rp = [MTLRenderPassDescriptor renderPassDescriptor];
  rp.colorAttachments[0].texture = b.pathAtlas;
  rp.colorAttachments[0].loadAction = MTLLoadActionClear;
  rp.colorAttachments[0].storeAction = MTLStoreActionStore;
  rp.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
  id<MTLRenderCommandEncoder> enc = [cb renderCommandEncoderWithDescriptor:rp];
  double side = (double)b.pathSize;
  [enc setViewport:(MTLViewport){0, 0, side, side, 0, 1}];
  float vp[2] = {(float)b.pathSize, (float)b.pathSize};
  [enc setRenderPipelineState:b.pathCov];
  [enc setVertexBuffer:b.ring[b.cursor].pathVerts offset:0 atIndex:0];
  [enc setVertexBytes:vp length:sizeof vp atIndex:1];
  for (uint32_t i = 0; i < cov->n; i++) {
    const LgmCover *c = &cov->covers[i];
    if (c->count < 3 || c->w == 0 || c->h == 0 || (uint64_t)c->x + c->w > b.pathSize || (uint64_t)c->y + c->h > b.pathSize) continue;
    if (((uint64_t)c->first + c->count) * 48 > cov->verts_len) continue;
    [enc setScissorRect:(MTLScissorRect){c->x, c->y, c->w, c->h}];
    [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:c->first vertexCount:c->count];
  }
  [enc endEncoding];
  return 0;
}

static int encode(LgmBackend *b, id<MTLCommandBuffer> cb, NSMutableDictionary *__strong *external, id<MTLTexture> main, NSArray<id<MTLRenderPipelineState>> *mainPipes, const LgmPass *passes, uint32_t np,
                  const LgmBatch *batches, const uint8_t *const *inst, const size_t *inst_len, const LgmCovers *cov, char *err, size_t cap) {
  if (!admitted(b) || !cb) return -1;
  // Device creation can precede scene activation. Even zero-fill is a
  // replaceRegion operation and belongs to the first admitted frame.
  if (!b.initialized) {
    if (!zero_texture(b,b.mono,1) || !zero_texture(b,b.poly,4)) return -1;
    b.initialized = YES;
  }
  if (b.patches.count) {
    if (!admitted(b)) return -1;
    id<MTLBlitCommandEncoder> blit = [cb blitCommandEncoder];
    if (!blit) return -1;
    for (AtlasPatch *patch in b.patches) {
      [blit copyFromTexture:patch.source sourceSlice:0 sourceLevel:0 sourceOrigin:MTLOriginMake(0,0,0)
                 sourceSize:MTLSizeMake(patch.source.width,patch.source.height,1)
                  toTexture:patch.destination destinationSlice:0 destinationLevel:0 destinationOrigin:patch.origin];
    }
    [blit endEncoding];
  }
  if (encode_covers(b, cb, cov, err, cap) != 0) return -1;
  for (int k = 0; k < LGM_KINDS; k++) {
    size_t need = inst_len[k];
    id<MTLBuffer> buf = b.ring[b.cursor].inst[k];
    if (need > buf.length) {
      size_t sz = 64 * 1024;
      while (sz < need) sz *= 2;
      buf = [b.device newBufferWithLength:sz options:MTLResourceStorageModeShared];
      if (buf == nil) {
        set_err(err, cap, @"device: instance buffer");
        return -1;
      }
      b.ring[b.cursor].inst[k] = buf;
    }
    if (need > 0) memcpy(buf.contents, inst[k], need);
  }
  NSMutableDictionary<NSNumber *, id<MTLTexture>> *frameLayers = [NSMutableDictionary dictionary];
  for (uint32_t i = 0; i < np; i++) {
    const LgmPass *ps = &passes[i];
    if (!admitted(b)) return -1;
    BOOL isMain = ps->layer == UINT32_MAX;
    if (!isMain) frameLayers[@(ps->layer)] = (__bridge id<MTLTexture>)cov->targets[i];
    id<MTLTexture> target = isMain ? main : frameLayers[@(ps->layer)];
    NSArray<id<MTLRenderPipelineState>> *pipes = isMain ? mainPipes : b.pipelines;
    MTLRenderPassDescriptor *rp = [MTLRenderPassDescriptor renderPassDescriptor];
    rp.colorAttachments[0].texture = target;
    rp.colorAttachments[0].loadAction = MTLLoadActionClear;
    rp.colorAttachments[0].storeAction = MTLStoreActionStore;
    rp.colorAttachments[0].clearColor = MTLClearColorMake(ps->clear[0], ps->clear[1], ps->clear[2], ps->clear[3]);
    id<MTLRenderCommandEncoder> enc = [cb renderCommandEncoderWithDescriptor:rp];
    if (!enc) return -1;
    [enc setViewport:(MTLViewport){0, 0, (double)ps->w, (double)ps->h, 0, 1}];
    float vp[2] = {(float)ps->w, (float)ps->h};
    [enc setVertexBytes:vp length:sizeof vp atIndex:1];
    [enc setFragmentBytes:vp length:sizeof vp atIndex:1];
    // clipPath: layer compositing (composite_fs) reads the clip path coverage from the path mask atlas (texture(1), per-texel read)
    [enc setFragmentTexture:b.pathAtlas atIndex:1];
    int bound = -1;
    for (uint32_t j = 0; j < ps->batch_n; j++) {
      const LgmBatch *bt = &batches[ps->batch_off + j];
      id<MTLTexture> tex = nil;
      id<MTLSamplerState> smp = b.samplerEdge;
      int pipeline = (int)bt->kind;
      switch (bt->tex_kind) {
        case 6:
          if (!*external) *external = [NSMutableDictionary dictionary];
          if (!b.host || !b.host->bind(b.presenter, *external, bt->tex_id, enc)) continue;
          pipeline = LGM_KINDS;
          break;
        case 7:
          pipeline = LGM_KINDS + 1;
          break;
        case 1:
          if (bt->tex_id > b.monoPages.count) continue;
          tex = bt->tex_id ? b.monoPages[bt->tex_id-1] : b.mono;
          break;
        case 2:
          if (bt->tex_id > b.polyPages.count) continue;
          tex = bt->tex_id ? b.polyPages[bt->tex_id-1] : b.poly;
          break;
        case 3:
          tex = b.images[@(bt->tex_id)];
          if (tex == nil) continue; // no such image: not drawn (like the CPU reference)
          break;
        case 4:
          tex = frameLayers[@(bt->tex_id)];
          smp = b.samplerBorder;
          if (tex == nil) continue;
          break;
        case 5:
          tex = b.pathAtlas; // per-texel read, no sampler
          break;
        default:
          break;
      }
      if (pipeline != bound) {
        [enc setRenderPipelineState:pipes[pipeline]];
        [enc setVertexBuffer:b.ring[b.cursor].inst[bt->kind] offset:0 atIndex:0];
        [enc setFragmentBuffer:b.ring[b.cursor].inst[bt->kind] offset:0 atIndex:0];
        bound = pipeline;
      }
      if (tex != nil) {
        [enc setFragmentTexture:tex atIndex:0];
        [enc setFragmentSamplerState:smp atIndex:0];
      }
      [enc drawPrimitives:MTLPrimitiveTypeTriangleStrip vertexStart:0 vertexCount:4 instanceCount:bt->count baseInstance:bt->first];
    }
    [enc endEncoding];
  }
  return 0;
}

// inst[k] / inst_len[k]: instance bytes of primitive kind k (prim::Kind) for all passes of this frame. 0 success; -1 failure (reason in err)
int lgm_render(void *p, const LgmPass *passes, uint32_t np, const LgmBatch *batches, const uint8_t *const *inst, const size_t *inst_len, const LgmCovers *cov, char *err,
               size_t cap) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!admitted(b)) return 1;
    // Offscreen API guarantees deterministic progression. Backpressure is
    // applied only when reusing a busy slot. Windowed rendering drops instead.
    FrameLease *slot = b.ring[b.cursor];
    if (slot.fence && slot.fence.status < MTLCommandBufferStatusCompleted)
      [slot.fence waitUntilCompleted];
    if (slot.fence.status == MTLCommandBufferStatusError) {
      set_err(err,cap,[NSString stringWithFormat:@"device: command buffer: %@", slot.fence.error.localizedDescription]);
      slot.fence = nil;
      return -1;
    }
    if (!admitted(b)) return 1;
    if (b.main == nil) b.main = make_target(b.device, b.width, b.height);
    if (b.main == nil) {
      set_err(err, cap, @"device: main target");
      return -1;
    }
    id<MTLCommandBuffer> cb = [b.queue commandBuffer];
    NSMutableDictionary *external = nil;
    if (encode(b, cb, &external, b.main, b.pipelines, passes, np, batches, inst, inst_len, cov, err, cap) != 0) return -1;
    if (!submit(b,cb,nil,external)) return 1;
    [b.patches removeAllObjects];
    slot.fence = cb;
    b.cursor = (b.cursor + 1) % b.ring.count;
    return 0;
  }
}

// Draws into a window: layer is a CAMetalLayer (ownership not transferred). When the drawable size differs from the main target size, sets drawableSize first (after a screen or scale change),
// takes a drawable, draws the main pass straight into it and presents. With readback non-zero the same command buffer copies the drawable into a shared buffer and waits (lgm_read_drawable reads it);
// otherwise it does not wait (at most three frames in flight). Returns 0 drawn; 1 no drawable (the frame is not shown); -1 failure (err)
int lgm_render_to(void *p, void *layerp, int readback, const LgmPass *passes, uint32_t np, const LgmBatch *batches, const uint8_t *const *inst,
                  const size_t *inst_len, const LgmCovers *cov, char *err, size_t cap) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    CAMetalLayer *layer = (__bridge CAMetalLayer *)layerp;
    if (!b.host || !admitted(b) || b.presenter != b.host->surface(layer) || !lease(b)) return 1;
    uint64_t T0 = clock_gettime_nsec_np(CLOCK_MONOTONIC);
    b.main = nil; // the offscreen main target is no longer used (saves w×h×4 bytes in a window; lgm_render creates it again when needed)
    CGSize want = CGSizeMake(b.width, b.height);
    if (!CGSizeEqualToSize(layer.drawableSize, want)) layer.drawableSize = want;
    if (!admitted(b)) return 1;
#if defined(LITH_OS_TESTER)
    tester_drawable_begin();
#endif
    id<CAMetalDrawable> d = [layer nextDrawable];
#if defined(LITH_OS_TESTER)
    tester_drawable_end(d != nil);
#endif
    uint64_t T2 = clock_gettime_nsec_np(CLOCK_MONOTONIC);
    b.waitUs = (double)(T2 - T0) / 1000.0;
    if (d == nil || !admitted(b)) return 1;
    if (d.texture.width != b.width || d.texture.height != b.height) return 1;
    id<MTLCommandBuffer> cb = [b.queue commandBuffer];
    NSMutableDictionary *external = nil;
    if (encode(b, cb, &external, d.texture, b.pipelinesBGRA, passes, np, batches, inst, inst_len, cov, err, cap) != 0) return -1;
    NSUInteger row = (NSUInteger)b.width * 4, n = row * b.height;
    if (readback) {
      if (b.readback == nil || b.readback.length < n) b.readback = [b.device newBufferWithLength:n options:MTLResourceStorageModeShared];
      if (b.readback == nil) {
        set_err(err, cap, @"device: read-back buffer");
        return -1;
      }
      if (!admitted(b)) return 1;
      id<MTLBlitCommandEncoder> bl = [cb blitCommandEncoder];
      if (!bl) return -1;
      [bl copyFromTexture:d.texture
                       sourceSlice:0
                       sourceLevel:0
                      sourceOrigin:MTLOriginMake(0, 0, 0)
                        sourceSize:MTLSizeMake(b.width, b.height, 1)
                          toBuffer:b.readback
                 destinationOffset:0
            destinationBytesPerRow:row
          destinationBytesPerImage:n];
      [bl endEncoding];
    }
    // Only real on-screen draws reach this point. A private sample per drawable keeps
    // the edit marker attached to that frame even if callbacks arrive a frame late.
#if TARGET_OS_OSX
    const char *trace = getenv("LITH_UI_PRESENT_TRACE");
    if (trace && *trace) {
      id<MTLBuffer> pixel = nil;
      if (strcmp(trace, "pixel") == 0) {
        pixel = [b.device newBufferWithLength:256 options:MTLResourceStorageModeShared];
        if (!pixel) { set_err(err, cap, @"device: presentation sample"); return -1; }
        if (!admitted(b)) return 1;
        id<MTLBlitCommandEncoder> bl = [cb blitCommandEncoder];
        if (!bl) return -1;
        [bl copyFromTexture:d.texture sourceSlice:0 sourceLevel:0
               sourceOrigin:MTLOriginMake(b.width / 2, b.height / 2, 0)
                 sourceSize:MTLSizeMake(1, 1, 1) toBuffer:pixel destinationOffset:0
      destinationBytesPerRow:256 destinationBytesPerImage:256];
        [bl endEncoding];
      }
      [d addPresentedHandler:^(id<MTLDrawable> frame) {
        // presentedTime uses Core Animation seconds. Also report epoch ms for
        // comparison with the editor process, excluding callback delivery lag.
        double t = frame.presentedTime;
        double epoch = NSDate.date.timeIntervalSince1970 - CACurrentMediaTime() + t;
        int red = pixel ? ((const uint8_t *)pixel.contents)[2] : -1; // BGRA8
        fprintf(stderr, "LAPIS_PRESENT %.9f %.3f %d\n", t, epoch * 1000, red);
      }];
    }
#endif
    FrameLease *slot = b.ring[b.cursor];
    if (!submit(b,cb,d,external)) return 1;
    [b.patches removeAllObjects];
    slot.fence = cb;
    b.cursor = (b.cursor + 1) % b.ring.count;
    if (readback) {
      [cb waitUntilCompleted];
      if (cb.status == MTLCommandBufferStatusError) {
        set_err(err, cap, [NSString stringWithFormat:@"device: command buffer: %@", cb.error.localizedDescription]);
        return -1;
      }
    }
    return 0;
  }
}

// 0: after lgm_begin the surface changed generation (resize, occlusion, teardown), so this frame cannot be finished; the next one is drawn for the new surface
int lgm_current(void *p) { return admitted((__bridge LgmBackend *)p); }

// Time the last lgm_render_to spent waiting for the previous frame and for a drawable (microseconds)
double lgm_wait_us(void *p) {
  LgmBackend *b = (__bridge LgmBackend *)p;
  return b.waitUs;
}

// The drawable read back by the last lgm_render_to(readback = 1), converted to premultiplied RGBA8 (like lgm_read_back), row by row, tightly packed (out holds at least w×h×4 bytes)
int lgm_read_drawable(void *p, uint8_t *out) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    size_t n = (size_t)b.width * b.height;
    if (!admitted(b) || b.readback == nil || b.readback.length < n * 4) return -1;
    const uint32_t *src = (const uint32_t *)b.readback.contents;
    uint32_t *dst = (uint32_t *)out;
    for (size_t i = 0; i < n; i++) {
      uint32_t v = src[i];
      dst[i] = (v & 0xff00ff00u) | ((v & 0xffu) << 16) | ((v >> 16) & 0xffu);
    }
    return 0;
  }
}

// Reads the main target back: premultiplied RGBA8, row by row, tightly packed (out holds at least w×h×4 bytes)
int lgm_read_back(void *p, uint8_t *out) {
  @autoreleasepool {
    LgmBackend *b = (__bridge LgmBackend *)p;
    if (!admitted(b) || b.main == nil) return -1;
    NSUInteger row = (NSUInteger)b.width * 4;
    NSUInteger n = row * b.height;
    if (b.readback == nil || b.readback.length < n) b.readback = [b.device newBufferWithLength:n options:MTLResourceStorageModeShared];
    if (b.readback == nil) return -1;
    id<MTLCommandBuffer> cb = [b.queue commandBuffer];
    if (!admitted(b)) return -1;
    id<MTLBlitCommandEncoder> bl = [cb blitCommandEncoder];
    if (!bl) return -1;
    [bl copyFromTexture:b.main
                     sourceSlice:0
                     sourceLevel:0
                    sourceOrigin:MTLOriginMake(0, 0, 0)
                      sourceSize:MTLSizeMake(b.width, b.height, 1)
                        toBuffer:b.readback
               destinationOffset:0
          destinationBytesPerRow:row
        destinationBytesPerImage:n];
    [bl endEncoding];
    if (!submit(b,cb,nil,nil)) return -1;
    [cb waitUntilCompleted];
    FrameLease *source = b.ring[(b.cursor + b.ring.count - 1) % b.ring.count];
    if (!admitted(b) || cb.status == MTLCommandBufferStatusError ||
        source.fence.status == MTLCommandBufferStatusError) return -1;
    memcpy(out, b.readback.contents, n);
    return 0;
  }
}
