// Shaders of the Metal backend (handwritten MSL; each backend has its own). Compiled at run time by MTLDevice newLibraryWithSource
// (no offline metal compiler needed; math mode is safe, no fast-math rewrites).
// Each function corresponds line by line to the same-named function in shaders/vulkan/*.glsl and src/math.rs: change one and the other must change too (tests/gpu.rs checks within a tolerance).
// Coordinates: target device pixels, y down; a fragment's [[position]] is the pixel center (x + 0.5, y + 0.5). Color: premultiplied RGBA.
// Bindings: buffer(0) = instance array of this kind, buffer(1) = current target size (float2); texture(0) / sampler(0) = the batch's texture.

#include <metal_stdlib>
using namespace metal;

struct ContentMask {
    float4 rect;    // x0 y0 x1 y1 (integral values)
    float4 rrect;   // rounded clip: x y w h (w = 0: none)
    float4 radii;   // top-left, top-right, bottom-right, bottom-left
};

// A corner radius may exceed half the width / height (rounded-t-full after CSS scaling and the like): the rect distance, and inside a corner's r × r square the maximum with that corner's circle.
// Same as rrect_sdf_corners in src/math.rs
static float rrect_sdf_corners(float2 p, float4 b, float4 r) {
    float x0 = b.x;
    float y0 = b.y;
    float x1 = b.x + b.z;
    float y1 = b.y + b.w;
    float hx = b.z * 0.5;
    float hy = b.w * 0.5;
    float bx = abs(p.x - (x0 + hx)) - hx;
    float by = abs(p.y - (y0 + hy)) - hy;
    float mx = max(bx, 0.0);
    float my = max(by, 0.0);
    float d = sqrt(mx * mx + my * my) + min(max(bx, by), 0.0);
    if (r.x > 0.0 && p.x < x0 + r.x && p.y < y0 + r.x) d = max(d, length(p - float2(x0 + r.x, y0 + r.x)) - r.x);
    if (r.y > 0.0 && p.x > x1 - r.y && p.y < y0 + r.y) d = max(d, length(p - float2(x1 - r.y, y0 + r.y)) - r.y);
    if (r.z > 0.0 && p.x > x1 - r.z && p.y > y1 - r.z) d = max(d, length(p - float2(x1 - r.z, y1 - r.z)) - r.z);
    if (r.w > 0.0 && p.x < x0 + r.w && p.y > y1 - r.w) d = max(d, length(p - float2(x0 + r.w, y1 - r.w)) - r.w);
    return d;
}

// When the four corners are equal or none exceeds half the width / height, pick the radius by quadrant (clamped to half width / height); otherwise rrect_sdf_corners. Same as rrect_sdf in src/math.rs
static float rrect_sdf(float2 p, float4 b, float4 r) {
    float hx = b.z * 0.5;
    float hy = b.w * 0.5;
    float half_ = min(hx, hy);
    bool uniform_ = r.y == r.x && r.z == r.x && r.w == r.x;
    if (!uniform_ && max(max(r.x, r.y), max(r.z, r.w)) > half_) return rrect_sdf_corners(p, b, r);
    float dx = p.x - (b.x + hx);
    float dy = p.y - (b.y + hy);
    float rad = dx < 0.0 ? (dy < 0.0 ? r.x : r.w) : (dy < 0.0 ? r.y : r.z);
    rad = min(rad, half_);
    float qx = abs(dx) - hx + rad;
    float qy = abs(dy) - hy + rad;
    float mx = max(qx, 0.0);
    float my = max(qy, 0.0);
    return sqrt(mx * mx + my * my) + min(max(qx, qy), 0.0) - rad;
}

static float coverage(float sdf) {
    return clamp(0.5 - sdf, 0.0, 1.0);
}

static float mask_coverage(ContentMask m, float2 p) {
    return m.rrect.z > 0.0 ? coverage(rrect_sdf(p, m.rrect, m.radii)) : 1.0;
}

static float rect_coverage(float4 b, float2 p) {
    return coverage(rrect_sdf(p, b, float4(0.0)));
}

// Whole-pixel rect to rasterize (like math::raster_rect + clamped to the target)
static float4 raster_rect(float4 box, float pad, ContentMask m, float2 vp) {
    float4 r = float4(max(floor(box.x - pad), m.rect.x), max(floor(box.y - pad), m.rect.y),
                      min(ceil(box.z + pad), m.rect.z), min(ceil(box.w + pad), m.rect.w));
    return float4(max(r.xy, float2(0.0)), min(r.zw, vp));
}

struct VOut {
    float4 pos [[position]];
    uint index [[flat]];
};

// Emits the four corners by vertex_id (triangle strip). Metal clip space has y up: pixel y = 0 is +1
static VOut emit_rect(float4 r, uint vid, uint iid, float2 vp) {
    float2 c = float2(float(vid & 1), float(vid >> 1));
    float2 p = (r.z > r.x && r.w > r.y) ? mix(r.xy, r.zw, c) : float2(0.0);
    VOut o;
    o.pos = float4(p.x / vp.x * 2.0 - 1.0, 1.0 - p.y / vp.y * 2.0, 0.0, 1.0);
    o.index = iid;
    return o;
}

static float2 tex_size(texture2d<float> t, uint level) {
    return float2(float(t.get_width(level)), float(t.get_height(level)));
}

// ───────── Rounded rect (background + border), matches quad.glsl / math::quad_color ─────────

struct Quad {
    float4 bounds;
    float4 radii;
    float4 background;
    float4 border_color;
    float4 border;       // top right bottom left
    ContentMask mask;
};

vertex VOut quad_vs(uint vid [[vertex_id]], uint iid [[instance_id]], const device Quad *quads [[buffer(0)]], constant float2 &vp [[buffer(1)]]) {
    Quad q = quads[iid];
    float4 b = q.bounds;
    return emit_rect(raster_rect(float4(b.xy, b.xy + b.zw), 1.0, q.mask, vp), vid, iid, vp);
}

static float quad_coverage(float2 p, float4 b, float4 r) {
    if ((b.z < 1.0 || b.w < 1.0) && r.x == 0.0 && r.y == 0.0 && r.z == 0.0 && r.w == 0.0) {
        float2 span = max(min(p + 0.5, b.xy + b.zw) - max(p - 0.5, b.xy), float2(0.0));
        return span.x * span.y;
    }
    return coverage(rrect_sdf(p, b, r));
}

fragment float4 quad_fs(VOut in [[stage_in]], const device Quad *quads [[buffer(0)]]) {
    Quad q = quads[in.index];
    float2 p = in.pos.xy;
    float outer = quad_coverage(p, q.bounds, q.radii);
    float4 e = q.border;
    float4 col = q.background;
    if (e.x > 0.0 || e.y > 0.0 || e.z > 0.0 || e.w > 0.0) {
        float4 ib = float4(q.bounds.x + e.w, q.bounds.y + e.x, q.bounds.z - e.w - e.y, q.bounds.w - e.x - e.z);
        float4 r = q.radii;
        float4 ir = float4(max(r.x - max(e.w, e.x), 0.0), max(r.y - max(e.y, e.x), 0.0),
                           max(r.z - max(e.y, e.z), 0.0), max(r.w - max(e.w, e.z), 0.0));
        float inner = (ib.z > 0.0 && ib.w > 0.0) ? quad_coverage(p, ib, ir) : 0.0;
        float band = 1.0 - inner;
        float4 bc = q.border_color;
        float keep = 1.0 - bc.a * band;
        col = bc * band + col * keep;
    }
    return col * (outer * mask_coverage(q.mask, p));
}

// ───────── Shadow (analytic Gaussian), matches shadow.glsl / math::shadow_alpha ─────────

struct Shadow {
    float4 bounds;
    float4 radii;
    float4 color;
    float4 params;       // sigma, 0, 0, 0
    float4 cutout;       // rounded rect subtracted (w = 0: none)
    float4 cutout_radii;
    ContentMask mask;
};

vertex VOut shadow_vs(uint vid [[vertex_id]], uint iid [[instance_id]], const device Shadow *shadows [[buffer(0)]], constant float2 &vp [[buffer(1)]]) {
    Shadow s = shadows[iid];
    float4 b = s.bounds;
    return emit_rect(raster_rect(float4(b.xy, b.xy + b.zw), 3.0 * s.params.x + 1.0, s.mask, vp), vid, iid, vp);
}

static float erf_approx(float x) {
    float s = sign(x);
    float a = abs(x);
    float r1 = 1.0 + (0.278393 + (0.230389 + (0.000972 + 0.078108 * a) * a) * a) * a;
    float r2 = r1 * r1;
    return s - s / (r2 * r2);
}

static float gaussian(float x, float sigma) {
    return exp(-(x * x) / (2.0 * sigma * sigma)) / (2.5066283 * sigma);
}

static float shadow_extent(float y, float hx, float hy, float top, float bottom) {
    bool upper = hy + y < top;
    float radius = upper ? top : bottom;
    float delta = min((upper ? hy + y : hy - y) - radius, 0.0);
    return hx - radius + sqrt(max(radius * radius - delta * delta, 0.0));
}

static float blur_along_x(float x, float y, float sigma, float4 r, float hx, float hy) {
    float left = shadow_extent(y, hx, hy, r.x, r.w);
    float right = shadow_extent(y, hx, hy, r.y, r.z);
    float k = 0.70710677 / sigma;
    float lo = 0.5 + 0.5 * erf_approx((x - right) * k);
    float hi = 0.5 + 0.5 * erf_approx((x + left) * k);
    return hi - lo;
}

fragment float4 shadow_fs(VOut in [[stage_in]], const device Shadow *shadows [[buffer(0)]]) {
    Shadow s = shadows[in.index];
    float2 p = in.pos.xy;
    float4 b = s.bounds;
    float sigma = s.params.x;
    float alpha;
    if (sigma < 0.05) {
        alpha = coverage(rrect_sdf(p, b, s.radii));
    } else {
        float hx = b.z * 0.5;
        float hy = b.w * 0.5;
        float x = p.x - (b.x + hx);
        float y = p.y - (b.y + hy);
        float4 r = s.radii;
        float low = y - hy;
        float high = y + hy;
        float start = clamp(-3.0 * sigma, low, high);
        float end = clamp(3.0 * sigma, low, high);
        float step = (end - start) / 4.0;
        float t = start + step * 0.5;
        alpha = 0.0;
        for (int i = 0; i < 4; i++) {
            alpha += blur_along_x(x, y - t, sigma, r, hx, hy) * gaussian(t, sigma) * step;
            t += step;
        }
    }
    if (s.cutout.z > 0.0) {
        alpha *= 1.0 - coverage(rrect_sdf(p, s.cutout, s.cutout_radii));
    }
    return s.color * (alpha * mask_coverage(s.mask, p));
}

// ───────── Mono sprites (glyphs, icons), matches mono.glsl ─────────

struct MonoSprite {
    float4 bounds;
    float4 tile;     // texel rect in the atlas
    float4 color;
    ContentMask mask;
};

vertex VOut mono_vs(uint vid [[vertex_id]], uint iid [[instance_id]], const device MonoSprite *sprites [[buffer(0)]], constant float2 &vp [[buffer(1)]]) {
    MonoSprite m = sprites[iid];
    float4 b = m.bounds;
    return emit_rect(raster_rect(float4(b.xy, b.xy + b.zw), 1.0, m.mask, vp), vid, iid, vp);
}

fragment float4 mono_fs(VOut in [[stage_in]], const device MonoSprite *sprites [[buffer(0)]], texture2d<float> atlas [[texture(0)]], sampler smp [[sampler(0)]]) {
    MonoSprite m = sprites[in.index];
    float2 p = in.pos.xy;
    float4 b = m.bounds;
    float4 t = m.tile;
    // math::sprite_uv
    float2 uv = t.xy + (p - b.xy) * (t.zw / b.zw);
    uv = clamp(uv, t.xy + 0.5, t.xy + t.zw - 0.5);
    float a = atlas.sample(smp, uv / tex_size(atlas, 0), level(0.0)).r;
    return m.color * (a * rect_coverage(b, p) * mask_coverage(m.mask, p));
}

// ───────── Color sprites (images, color atlas), matches poly.glsl ─────────

struct PolySprite {
    float4 bounds;
    float4 src;      // texel rect of mip level `level`
    float4 params;   // opacity, level, 0, 0
    ContentMask mask;
};

vertex VOut poly_vs(uint vid [[vertex_id]], uint iid [[instance_id]], const device PolySprite *sprites [[buffer(0)]], constant float2 &vp [[buffer(1)]]) {
    PolySprite s = sprites[iid];
    float4 b = s.bounds;
    return emit_rect(raster_rect(float4(b.xy, b.xy + b.zw), 1.0, s.mask, vp), vid, iid, vp);
}

fragment float4 poly_fs(VOut in [[stage_in]], const device PolySprite *sprites [[buffer(0)]], texture2d<float> tex [[texture(0)]], sampler smp [[sampler(0)]]) {
    PolySprite s = sprites[in.index];
    float2 p = in.pos.xy;
    float4 b = s.bounds;
    float4 t = s.src;
    uint lv = uint(int(s.params.y));
    float2 uv = t.xy + (p - b.xy) * (t.zw / b.zw);
    uv = clamp(uv, t.xy + 0.5, t.xy + t.zw - 0.5);
    float4 c = tex.sample(smp, uv / tex_size(tex, lv), level(float(lv)));
    return c * (s.params.x * rect_coverage(b, p) * mask_coverage(s.mask, p));
}

// CoreVideo planes are unorm (no implicit sRGB decode). The existing
// compositor expects premultiplied, encoded sRGB in its unorm attachments.
struct ExternalColor {
    float4 aperture;
    float4 range;
    float4 matrix;
    uint4 color;
};

static float3 external_rgb(float3 rgb, uint transfer, uint primaries) {
    if (transfer == 0 && primaries == 0) return rgb;
    rgb = max(rgb, 0.0f);
    if (transfer == 0)
        rgb = select(rgb / 12.92f, pow((rgb + .055f) / 1.055f, 2.4f), rgb > .04045f);
    if (transfer == 2)
        rgb = select(rgb / 4.5f, pow((rgb + .099f) / 1.099f, 1.f / .45f), rgb >= .081f);
    // Linear light to Rec.709 primaries, D65. Columns are source R,G,B.
    switch (primaries) {
        case 1: // Display P3
            rgb = float3x3(float3(1.22494,-.04206,-.01964), float3(-.22494,1.04206,-.07863),
                           float3(0,0,1.09827)) * rgb;
            break;
        case 2: // Rec.2020
            rgb = float3x3(float3(1.66049,-.12455,-.01815), float3(-.58764,1.13290,-.10058),
                           float3(-.07285,-.00835,1.11873)) * rgb;
            break;
        case 3: // SMPTE C
            rgb = float3x3(float3(.93954,.01777,-.00162), float3(.05018,.96579,-.00437),
                           float3(.01028,.01644,1.00599)) * rgb;
            break;
        case 4: // EBU 3213
            rgb = float3x3(float3(1.04404,0,0), float3(-.04404,1,.01179),
                           float3(0,0,.98821)) * rgb;
            break;
    }
    rgb = saturate(rgb);
    return select(rgb * 12.92f, 1.055f * pow(rgb, 1.f / 2.4f) - .055f, rgb > .0031308f);
}

fragment float4 external_fs(VOut in [[stage_in]], const device PolySprite *sprites [[buffer(0)]],
                            constant ExternalColor &frame [[buffer(2)]],
                            texture2d<float> plane [[texture(0)]], texture2d<float> cbcr [[texture(2)]]) {
    constexpr sampler edge(coord::normalized, address::clamp_to_edge, filter::linear);
    PolySprite s = sprites[in.index];
    float2 p = in.pos.xy;
    float2 uv = s.src.xy + saturate((p - s.bounds.xy) / s.bounds.zw) * s.src.zw;
    // Camera previews fill the sprite. Only the frame lease knows the actual
    // aperture, which can change after the compositor records the bounds.
    if (frame.color.w & 2u) {
        float2 size = (frame.color.z & 1u) ? frame.aperture.wz : frame.aperture.zw;
        float2 scale = s.bounds.zw / size;
        uv = 0.5f + (uv - 0.5f) * (scale / max(scale.x, scale.y));
    }
    switch (frame.color.z) {
        case 1: uv = float2(uv.y, 1 - uv.x); break;
        case 2: uv = 1 - uv; break;
        case 3: uv = float2(1 - uv.y, uv.x); break;
    }
    float4 a = frame.aperture;
    float2 xy = a.xy + clamp(uv * a.zw, .5f, a.zw - .5f);
    float2 size = tex_size(plane, 0);
    float4 c = plane.sample(edge, xy / size, level(0.f));
    if (frame.range.x > 0) {
        float2 chroma = cbcr.sample(edge, (xy + frame.matrix.zw) / size, level(0.f)).rg;
        float y = c.r * frame.range.x + frame.range.z;
        float2 delta = chroma * frame.range.y + frame.range.w;
        float kr = frame.matrix.x, kb = frame.matrix.y;
        float r = y + 2 * (1 - kr) * delta.y;
        float b = y + 2 * (1 - kb) * delta.x;
        c = float4(r, (y - kr * r - kb * b) / (1 - kr - kb), b, 1);
    } else if (!(frame.color.w & 1u) && c.a > 0) {
        c.rgb /= c.a;
    }
    c.rgb = saturate(external_rgb(c.rgb, frame.color.x, frame.color.y)) * c.a;
    return c * (s.params.x * rect_coverage(s.bounds, p) * mask_coverage(s.mask, p));
}

// ───────── Layer compositing, matches composite.glsl ─────────

struct Composite {
    float4 fwd;      // a b c d: layer → parent target
    float4 fwd_t;    // translation or parent pivot, layer width and height
    float4 inv;      // inverse transform
    float4 inv_t;    // translation or local pivot, opacity, pivoted
    ContentMask mask;
    float4 clip;     // clipPath: a layer-sized region of the path mask atlas (x y w h; w = 0 none)
};

vertex VOut composite_vs(uint vid [[vertex_id]], uint iid [[instance_id]], const device Composite *comps [[buffer(0)]], constant float2 &vp [[buffer(1)]]) {
    Composite c = comps[iid];
    float4 box = float4(1e30, 1e30, -1e30, -1e30);
    for (int k = 0; k < 4; k++) {
        float lx = (k & 1) == 0 ? 0.0 : c.fwd_t.z;
        float ly = k < 2 ? 0.0 : c.fwd_t.w;
        lx -= c.inv_t.x * c.inv_t.w;
        ly -= c.inv_t.y * c.inv_t.w;
        float x = c.fwd.x * lx + c.fwd.z * ly + c.fwd_t.x;
        float y = c.fwd.y * lx + c.fwd.w * ly + c.fwd_t.y;
        box = float4(min(box.x, x), min(box.y, y), max(box.z, x), max(box.w, y));
    }
    return emit_rect(raster_rect(box, 1.0, c.mask, vp), vid, iid, vp);
}

fragment float4 composite_fs(VOut in [[stage_in]], const device Composite *comps [[buffer(0)]], texture2d<float> layer_tex [[texture(0)]], sampler smp [[sampler(0)]],
                             texture2d<float> clip_atlas [[texture(1)]]) {
    Composite c = comps[in.index];
    float2 p = in.pos.xy;
    float2 delta = p - c.fwd_t.xy * c.inv_t.w;
    float u = c.inv.x * delta.x + c.inv.z * delta.y + c.inv_t.x;
    float v = c.inv.y * delta.x + c.inv.w * delta.y + c.inv_t.y;
    float4 s = layer_tex.sample(smp, float2(u, v) / c.fwd_t.zw, level(0.0));
    float k = c.inv_t.z * mask_coverage(c.mask, p);
    // clipPath: multiply by the clip path coverage at floor(layer coordinate), 0 outside the layer (like cpu.rs)
    if (c.clip.z > 0.0) {
        float2 t = floor(float2(u, v));
        k *= (t.x < 0.0 || t.y < 0.0 || t.x >= c.clip.z || t.y >= c.clip.w) ? 0.0 : clip_atlas.read(uint2(c.clip.xy + t)).r;
    }
    return s * k;
}

// ───────── Paths: coverage of the mask pass, matches path_cov.glsl / lapis_path::mesh::coverage ─────────
// The vertex buffer is lapis_path::mesh::CoverVertex (48 bytes, all float; seg is not a float4 so that 16-byte alignment does not move it to offset 32).
// The target is the path mask atlas (R8Unorm) with MTLBlendOperationMax; coordinates are atlas texels (translated by scene generation); buffer(1) is the atlas size

struct PathVertex {
    float x;
    float y;
    float d0;
    float d1;
    float d2;
    float kind;   // 0 interior triangle, 1 outer edge band
    float sx;     // edge band: the two end points of the boundary edge
    float sy;
    float ex;
    float ey;
    float hair;
    float pad;
};

struct CovOut {
    float4 pos [[position]];
    float3 d [[center_no_perspective]];   // signed distances to the lines of the three edges: affine, so linear interpolation is exact
    float kind [[flat]];
    float4 seg [[flat]];
    float hair [[flat]];
};

vertex CovOut path_cov_vs(uint vid [[vertex_id]], const device PathVertex *verts [[buffer(0)]], constant float2 &vp [[buffer(1)]]) {
    PathVertex v = verts[vid];
    CovOut o;
    o.pos = float4(v.x / vp.x * 2.0 - 1.0, 1.0 - v.y / vp.y * 2.0, 0.0, 1.0);
    o.d = float3(v.d0, v.d1, v.d2);
    o.kind = v.kind;
    o.seg = float4(v.sx, v.sy, v.ex, v.ey);
    o.hair = v.hair;
    return o;
}

// Point-to-segment distance (same as lapis_path::mesh::seg_distance)
static float seg_distance(float4 s, float2 p) {
    float2 e = s.zw - s.xy;
    float2 w = p - s.xy;
    float ll = e.x * e.x + e.y * e.y;
    float h = ll > 0.0 ? clamp((w.x * e.x + w.y * e.y) / ll, 0.0, 1.0) : 0.0;
    float2 d = w - e * h;
    return sqrt(d.x * d.x + d.y * d.y);
}

fragment float4 path_cov_fs(CovOut in [[stage_in]]) {
    float c = in.kind == 0.0 ? 0.5 + min(min(in.d.x, in.d.y), in.d.z) : 0.5 - seg_distance(in.seg, in.pos.xy);
    return float4(clamp(c, 0.0, 1.0) * in.hair, 0.0, 0.0, 0.0);
}

// ───────── Path sprites: a region of the mask atlas × color, matches path_sprite.glsl ─────────
// Per-texel sampling (read, no sampler, no bilinear). Paint: solid or gradient, same formulas as lapis_path::paint and math::path_paint

struct PathSprite {
    float4 bounds;
    float4 tile;     // texel rect in the path mask atlas
    float4 color;    // solid color (premultiplied); for gradients a is the opacity
    ContentMask mask;
    float4 paint;    // kind (0 solid, 1 linear, 2 radial), spread (0 pad, 1 reflect, 2 repeat), word offset of the color ramp, radial radius
    float4 inv;      // device pixels → gradient space: a b c d
    float4 inv_t;    // tx ty
    float4 geom;     // linear x1 y1 x2 y2; radial fx fy cx cy
};

// lapis_path::paint::spread
static float spread_t(float t, float mode) {
    if (isnan(t)) t = 0.0;
    if (mode == 1.0) {
        float u = t - 2.0 * floor(t * 0.5);
        return u > 1.0 ? 2.0 - u : u;
    }
    if (mode == 2.0) return t - floor(t);
    return clamp(t, 0.0, 1.0);
}

// lapis_path::paint::radial_t (focal radius 0, take the larger root)
static float radial_t(float4 g, float r, float x, float y) {
    if (!(r > 0.0)) return 1.0;
    float qx = x - g.x;
    float qy = y - g.y;
    float dx = g.z - g.x;
    float dy = g.w - g.y;
    float a = dx * dx + dy * dy - r * r;
    float b = qx * dx + qy * dy;
    float qq = qx * qx + qy * qy;
    if (a == 0.0) return b != 0.0 ? qq / (2.0 * b) : 0.0;
    float disc = sqrt(max(b * b - a * qq, 0.0));
    return (b - disc) / a;
}

// math::path_paint: the color ramp sits at the start of the instance buffer (words is the same buffer viewed as uint), i = t·255, linear interpolation between two texels
static float4 path_paint(PathSprite m, const device uint *words, float2 p) {
    if (m.paint.x == 0.0) return m.color;
    float gx = m.inv.x * p.x + m.inv.z * p.y + m.inv_t.x;
    float gy = m.inv.y * p.x + m.inv.w * p.y + m.inv_t.y;
    float t;
    if (m.paint.x == 2.0) {
        t = radial_t(m.geom, m.paint.w, gx, gy);
    } else {
        float dx = m.geom.z - m.geom.x;
        float dy = m.geom.w - m.geom.y;
        float ll = dx * dx + dy * dy;
        t = ll > 0.0 ? ((gx - m.geom.x) * dx + (gy - m.geom.y) * dy) / ll : 1.0;
    }
    t = spread_t(t, m.paint.y);
    float i = clamp(t, 0.0, 1.0) * 255.0;
    float i0 = floor(i);
    float f = i - i0;
    uint base = uint(m.paint.z);
    float4 c0 = unpack_unorm4x8_to_float(words[base + uint(i0)]);
    float4 c1 = unpack_unorm4x8_to_float(words[base + uint(min(i0 + 1.0, 255.0))]);
    return (c0 + (c1 - c0) * f) * m.color.a;
}

vertex VOut path_sprite_vs(uint vid [[vertex_id]], uint iid [[instance_id]], const device PathSprite *sprites [[buffer(0)]], constant float2 &vp [[buffer(1)]]) {
    PathSprite m = sprites[iid];
    float4 b = m.bounds;
    return emit_rect(raster_rect(float4(b.xy, b.xy + b.zw), 0.0, m.mask, vp), vid, iid, vp);
}

fragment float4 path_sprite_fs(VOut in [[stage_in]], const device PathSprite *sprites [[buffer(0)]], texture2d<float> atlas [[texture(0)]]) {
    PathSprite m = sprites[in.index];
    float2 p = in.pos.xy;
    float4 b = m.bounds;
    float4 t = m.tile;
    // math::texel_of
    float2 uv = t.xy + (p - b.xy) * (t.zw / b.zw);
    uv = clamp(uv, t.xy + 0.5, t.xy + t.zw - 0.5);
    float a = atlas.read(uint2(floor(uv))).r;
    return path_paint(m, (const device uint *)sprites, p) * (a * rect_coverage(b, p) * mask_coverage(m.mask, p));
}
