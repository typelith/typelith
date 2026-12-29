// Path coverage (the mask pass): the vertex buffer is lapis_path::mesh::CoverVertex (48 bytes: pos, d[3], kind, seg[4], hair, pad),
// coordinates are texels of the path mask atlas (translated by scene generation), and the push constant viewport is the atlas size. Target R8_UNORM, VK_BLEND_OP_MAX.
// Same formulas as lapis_path::mesh::coverage: interior clamp(0.5 + min(d0, d1, d2), 0, 1); outer edge band clamp(0.5 − distance to the segment, 0, 1); then times hair.

#ifdef VERTEX
layout(location = 0) in vec2 a_pos;
layout(location = 1) in vec3 a_d;
layout(location = 2) in float a_kind;
layout(location = 3) in vec4 a_seg;
layout(location = 4) in float a_hair;
// d is an affine function of position: linear interpolation without perspective correction is exact
layout(location = 0) noperspective out vec3 v_d;
layout(location = 1) flat out float v_kind;
layout(location = 2) flat out vec4 v_seg;
layout(location = 3) flat out float v_hair;
void main() {
    gl_Position = vec4(a_pos / pc.viewport * 2.0 - 1.0, 0.0, 1.0);
    v_d = a_d;
    v_kind = a_kind;
    v_seg = a_seg;
    v_hair = a_hair;
}
#endif

#ifdef FRAGMENT
layout(location = 0) noperspective in vec3 v_d;
layout(location = 1) flat in float v_kind;
layout(location = 2) flat in vec4 v_seg;
layout(location = 3) flat in float v_hair;

// Point-to-segment distance (same as lapis_path::mesh::seg_distance)
float seg_distance(vec4 s, vec2 p) {
    vec2 e = s.zw - s.xy;
    vec2 w = p - s.xy;
    float ll = e.x * e.x + e.y * e.y;
    float h = ll > 0.0 ? clamp((w.x * e.x + w.y * e.y) / ll, 0.0, 1.0) : 0.0;
    vec2 d = w - e * h;
    return sqrt(d.x * d.x + d.y * d.y);
}

void main() {
    float c = v_kind == 0.0 ? 0.5 + min(min(v_d.x, v_d.y), v_d.z) : 0.5 - seg_distance(v_seg, gl_FragCoord.xy);
    out_color = vec4(clamp(c, 0.0, 1.0) * v_hair, 0.0, 0.0, 0.0);
}
#endif
