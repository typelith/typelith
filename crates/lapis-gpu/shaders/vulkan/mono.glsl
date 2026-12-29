// Mono sprites (glyphs, icons): R8 atlas coverage × color. Matches Kind::Mono in cpu.rs.

struct MonoSprite {
    vec4 bounds;
    vec4 tile;     // texel rect in the atlas
    vec4 color;
    ContentMask mask;
};

layout(std430, set = 0, binding = 0) readonly buffer Instances { MonoSprite sprites[]; };
layout(set = 1, binding = 0) uniform sampler2D atlas;

#ifdef VERTEX
layout(location = 0) flat out uint v_index;
void main() {
    MonoSprite m = sprites[gl_InstanceIndex];
    vec4 b = m.bounds;
    emit_rect(raster_rect(vec4(b.xy, b.xy + b.zw), 1.0, m.mask));
    v_index = gl_InstanceIndex;
}
#endif

#ifdef FRAGMENT
layout(location = 0) flat in uint v_index;
void main() {
    MonoSprite m = sprites[v_index];
    vec2 p = gl_FragCoord.xy;
    vec4 b = m.bounds;
    vec4 t = m.tile;
    // math::sprite_uv
    vec2 uv = t.xy + (p - b.xy) * (t.zw / b.zw);
    uv = clamp(uv, t.xy + 0.5, t.xy + t.zw - 0.5);
    float a = textureLod(atlas, uv / vec2(textureSize(atlas, 0)), 0.0).r;
    out_color = m.color * (a * rect_coverage(b, p) * mask_coverage(m.mask, p));
}
#endif
