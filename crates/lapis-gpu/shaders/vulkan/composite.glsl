// Layer compositing: draws an offscreen layer into the parent target through a 2×3 transform (rotation, scale, layer opacity). Pixel centers are inverse-transformed into the layer and sampled bilinearly; outside is transparent
// (sampler CLAMP_TO_BORDER + transparent black). The vertex stage emits the axis-aligned bounds of the transformed corners; pixels outside the layer sample 0 and are unchanged by blending.
// Matches Kind::Composite in cpu.rs.

struct Composite {
    vec4 fwd;      // a b c d: layer → parent target
    vec4 fwd_t;    // translation or parent pivot, layer width and height
    vec4 inv;      // inverse transform
    vec4 inv_t;    // translation or local pivot, opacity, pivoted
    ContentMask mask;
    vec4 clip;     // clipPath: a layer-sized region of the path mask atlas (x y w h; w = 0 none)
};

layout(std430, set = 0, binding = 0) readonly buffer Instances { Composite comps[]; };
layout(set = 1, binding = 0) uniform sampler2D layer_tex;
// clipPath: the path mask atlas (bound at set 2 at the start of each pass, texelFetch per texel)
layout(set = 2, binding = 0) uniform sampler2D clip_atlas;

#ifdef VERTEX
layout(location = 0) flat out uint v_index;
void main() {
    Composite c = comps[gl_InstanceIndex];
    vec4 box = vec4(1e30, 1e30, -1e30, -1e30);
    for (int k = 0; k < 4; k++) {
        float lx = (k & 1) == 0 ? 0.0 : c.fwd_t.z;
        float ly = k < 2 ? 0.0 : c.fwd_t.w;
        lx -= c.inv_t.x * c.inv_t.w;
        ly -= c.inv_t.y * c.inv_t.w;
        float x = c.fwd.x * lx + c.fwd.z * ly + c.fwd_t.x;
        float y = c.fwd.y * lx + c.fwd.w * ly + c.fwd_t.y;
        box = vec4(min(box.x, x), min(box.y, y), max(box.z, x), max(box.w, y));
    }
    emit_rect(raster_rect(box, 1.0, c.mask));
    v_index = gl_InstanceIndex;
}
#endif

#ifdef FRAGMENT
layout(location = 0) flat in uint v_index;
void main() {
    Composite c = comps[v_index];
    vec2 p = gl_FragCoord.xy;
    vec2 delta = p - c.fwd_t.xy * c.inv_t.w;
    float u = c.inv.x * delta.x + c.inv.z * delta.y + c.inv_t.x;
    float v = c.inv.y * delta.x + c.inv.w * delta.y + c.inv_t.y;
    vec4 s = textureLod(layer_tex, vec2(u, v) / c.fwd_t.zw, 0.0);
    float k = c.inv_t.z * mask_coverage(c.mask, p);
    // Multiply by the clip path coverage at floor(layer coordinate), 0 outside the layer (like cpu.rs)
    if (c.clip.z > 0.0) {
        vec2 t = floor(vec2(u, v));
        k *= (t.x < 0.0 || t.y < 0.0 || t.x >= c.clip.z || t.y >= c.clip.w) ? 0.0 : texelFetch(clip_atlas, ivec2(c.clip.xy + t), 0).r;
    }
    out_color = s * k;
}
#endif
