// Rounded rect: background + border (corner radii, side widths); rings also come here (transparent background, border only). Matches math::quad_color.

struct Quad {
    vec4 bounds;
    vec4 radii;
    vec4 background;
    vec4 border_color;
    vec4 border;       // top right bottom left
    ContentMask mask;
};

layout(std430, set = 0, binding = 0) readonly buffer Instances { Quad quads[]; };

#ifdef VERTEX
layout(location = 0) flat out uint v_index;
void main() {
    Quad q = quads[gl_InstanceIndex];
    vec4 b = q.bounds;
    emit_rect(raster_rect(vec4(b.xy, b.xy + b.zw), 1.0, q.mask));
    v_index = gl_InstanceIndex;
}
#endif

#ifdef FRAGMENT
layout(location = 0) flat in uint v_index;
float quad_coverage(vec2 p, vec4 b, vec4 r) {
    if ((b.z < 1.0 || b.w < 1.0) && r.x == 0.0 && r.y == 0.0 && r.z == 0.0 && r.w == 0.0) {
        vec2 span = max(min(p + 0.5, b.xy + b.zw) - max(p - 0.5, b.xy), vec2(0.0));
        return span.x * span.y;
    }
    return coverage(rrect_sdf(p, b, r));
}

void main() {
    Quad q = quads[v_index];
    vec2 p = gl_FragCoord.xy;
    float outer = quad_coverage(p, q.bounds, q.radii);
    vec4 e = q.border;
    vec4 col = q.background;
    if (e.x > 0.0 || e.y > 0.0 || e.z > 0.0 || e.w > 0.0) {
        vec4 ib = vec4(q.bounds.x + e.w, q.bounds.y + e.x, q.bounds.z - e.w - e.y, q.bounds.w - e.x - e.z);
        vec4 r = q.radii;
        vec4 ir = vec4(max(r.x - max(e.w, e.x), 0.0), max(r.y - max(e.y, e.x), 0.0),
                       max(r.z - max(e.y, e.z), 0.0), max(r.w - max(e.w, e.z), 0.0));
        float inner = (ib.z > 0.0 && ib.w > 0.0) ? quad_coverage(p, ib, ir) : 0.0;
        float band = 1.0 - inner;
        vec4 bc = q.border_color;
        float keep = 1.0 - bc.a * band;
        col = bc * band + col * keep;
    }
    out_color = col * (outer * mask_coverage(q.mask, p));
}
#endif
