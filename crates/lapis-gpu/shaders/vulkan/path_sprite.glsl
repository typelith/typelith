// Path sprites: a region of the path mask atlas (R8, drawn by this frame's mask pass) × paint. Matches Kind::Path in cpu.rs and math::path_paint.
// Per-texel sampling (texelFetch, no filtering, no bilinear). Paint: solid or gradient; the gradient color ramps sit at the start of the same instance buffer,
// read by word offset through a second uint view (Words, same binding).

struct PathSprite {
    vec4 bounds;
    vec4 tile;     // texel rect in the path mask atlas
    vec4 color;    // solid color (premultiplied); for gradients a is the opacity
    ContentMask mask;
    vec4 paint;    // kind (0 solid, 1 linear, 2 radial), spread (0 pad, 1 reflect, 2 repeat), word offset of the color ramp, radial radius
    vec4 inv;      // device pixels → gradient space: a b c d
    vec4 inv_t;    // tx ty
    vec4 geom;     // linear x1 y1 x2 y2; radial fx fy cx cy
};

layout(std430, set = 0, binding = 0) readonly buffer Instances { PathSprite sprites[]; };
layout(std430, set = 0, binding = 0) readonly buffer Words { uint words[]; };
layout(set = 1, binding = 0) uniform sampler2D atlas;

#ifdef VERTEX
layout(location = 0) flat out uint v_index;
void main() {
    PathSprite m = sprites[gl_InstanceIndex];
    vec4 b = m.bounds;
    emit_rect(raster_rect(vec4(b.xy, b.xy + b.zw), 0.0, m.mask));
    v_index = gl_InstanceIndex;
}
#endif

#ifdef FRAGMENT
layout(location = 0) flat in uint v_index;

// lapis_path::paint::spread
float spread_t(float t, float mode) {
    if (isnan(t)) t = 0.0;
    if (mode == 1.0) {
        float u = t - 2.0 * floor(t * 0.5);
        return u > 1.0 ? 2.0 - u : u;
    }
    if (mode == 2.0) return t - floor(t);
    return clamp(t, 0.0, 1.0);
}

// lapis_path::paint::radial_t
float radial_t(vec4 g, float r, float x, float y) {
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

// math::path_paint
vec4 path_paint(PathSprite m, vec2 p) {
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
    vec4 c0 = unpackUnorm4x8(words[base + uint(i0)]);
    vec4 c1 = unpackUnorm4x8(words[base + uint(min(i0 + 1.0, 255.0))]);
    return (c0 + (c1 - c0) * f) * m.color.a;
}

void main() {
    PathSprite m = sprites[v_index];
    vec2 p = gl_FragCoord.xy;
    vec4 b = m.bounds;
    vec4 t = m.tile;
    // math::texel_of
    vec2 uv = t.xy + (p - b.xy) * (t.zw / b.zw);
    uv = clamp(uv, t.xy + 0.5, t.xy + t.zw - 0.5);
    float a = texelFetch(atlas, ivec2(floor(uv)), 0).r;
    out_color = path_paint(m, p) * (a * rect_coverage(b, p) * mask_coverage(m.mask, p));
}
#endif
