// Color sprites (images, color atlas): bilinear sampling of an explicit mip level × opacity; object-fit cropping and rounded corners are in the mask. Matches Kind::Poly in cpu.rs.

struct PolySprite {
    vec4 bounds;
    vec4 src;      // texel rect of mip level `level`
    vec4 params;   // opacity, level, 0, 0
    ContentMask mask;
};

layout(std430, set = 0, binding = 0) readonly buffer Instances { PolySprite sprites[]; };
layout(set = 1, binding = 0) uniform sampler2D tex;

#ifdef VERTEX
layout(location = 0) flat out uint v_index;
void main() {
    PolySprite s = sprites[gl_InstanceIndex];
    vec4 b = s.bounds;
    emit_rect(raster_rect(vec4(b.xy, b.xy + b.zw), 1.0, s.mask));
    v_index = gl_InstanceIndex;
}
#endif

#ifdef FRAGMENT
layout(location = 0) flat in uint v_index;
void main() {
    PolySprite s = sprites[v_index];
    vec2 p = gl_FragCoord.xy;
    vec4 b = s.bounds;
    vec4 t = s.src;
    int level = int(s.params.y);
    vec2 uv = t.xy + (p - b.xy) * (t.zw / b.zw);
    uv = clamp(uv, t.xy + 0.5, t.xy + t.zw - 0.5);
    vec4 c = textureLod(tex, uv / vec2(textureSize(tex, level)), float(level));
    out_color = c * (s.params.x * rect_coverage(b, p) * mask_coverage(s.mask, p));
}
#endif
