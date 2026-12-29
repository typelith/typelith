// Shared part of the Vulkan backend shaders (handwritten GLSL 4.50, compiled to SPIR-V by build.rs with glslang).
// Each function corresponds line by line to the same-named function in src/math.rs: change one and the other must change too (tests/gpu.rs checks within a tolerance).
// Coordinates: target device pixels, y down; gl_FragCoord.xy is the pixel center (x + 0.5, y + 0.5). Color: premultiplied RGBA.

struct ContentMask {
    vec4 rect;    // x0 y0 x1 y1 (integral values)
    vec4 rrect;   // rounded clip: x y w h (w = 0: none)
    vec4 radii;   // top-left, top-right, bottom-right, bottom-left
};

layout(push_constant) uniform Push {
    vec2 viewport; // current target size
} pc;

// A corner radius may exceed half the width / height (rounded-t-full after CSS scaling and the like): the rect distance, and inside a corner's r × r square the maximum with that corner's circle.
// Same as rrect_sdf_corners in src/math.rs
float rrect_sdf_corners(vec2 p, vec4 b, vec4 r) {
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
    if (r.x > 0.0 && p.x < x0 + r.x && p.y < y0 + r.x) d = max(d, length(p - vec2(x0 + r.x, y0 + r.x)) - r.x);
    if (r.y > 0.0 && p.x > x1 - r.y && p.y < y0 + r.y) d = max(d, length(p - vec2(x1 - r.y, y0 + r.y)) - r.y);
    if (r.z > 0.0 && p.x > x1 - r.z && p.y > y1 - r.z) d = max(d, length(p - vec2(x1 - r.z, y1 - r.z)) - r.z);
    if (r.w > 0.0 && p.x < x0 + r.w && p.y > y1 - r.w) d = max(d, length(p - vec2(x0 + r.w, y1 - r.w)) - r.w);
    return d;
}

// When the four corners are equal or none exceeds half the width / height, pick the radius by quadrant (clamped to half width / height); otherwise rrect_sdf_corners. Same as rrect_sdf in src/math.rs
float rrect_sdf(vec2 p, vec4 b, vec4 r) {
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

float coverage(float sdf) {
    return clamp(0.5 - sdf, 0.0, 1.0);
}

float mask_coverage(ContentMask m, vec2 p) {
    return m.rrect.z > 0.0 ? coverage(rrect_sdf(p, m.rrect, m.radii)) : 1.0;
}

float rect_coverage(vec4 b, vec2 p) {
    return coverage(rrect_sdf(p, b, vec4(0.0)));
}

#ifdef VERTEX
// Whole-pixel rect to rasterize (like math::raster_rect + clamped to the target); emits the four corners by gl_VertexIndex (triangle strip)
vec4 raster_rect(vec4 box, float pad, ContentMask m) {
    vec4 r = vec4(max(floor(box.x - pad), m.rect.x), max(floor(box.y - pad), m.rect.y),
                  min(ceil(box.z + pad), m.rect.z), min(ceil(box.w + pad), m.rect.w));
    return vec4(max(r.xy, vec2(0.0)), min(r.zw, pc.viewport));
}

void emit_rect(vec4 r) {
    vec2 c = vec2(float(gl_VertexIndex & 1), float(gl_VertexIndex >> 1));
    vec2 p = (r.z > r.x && r.w > r.y) ? mix(r.xy, r.zw, c) : vec2(0.0);
    gl_Position = vec4(p / pc.viewport * 2.0 - 1.0, 0.0, 1.0);
}
#endif

#ifdef FRAGMENT
layout(location = 0) out vec4 out_color;
#endif
