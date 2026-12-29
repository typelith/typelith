// Shadow: analytic Gaussian blur of a rounded rect (GPUI shadow_fragment: erf integral in x, 4 midpoint samples in y). Matches math::shadow_alpha.

struct Shadow {
    vec4 bounds;
    vec4 radii;
    vec4 color;
    vec4 params;       // sigma, 0, 0, 0
    vec4 cutout;       // rounded rect subtracted (w = 0: none)
    vec4 cutout_radii;
    ContentMask mask;
};

layout(std430, set = 0, binding = 0) readonly buffer Instances { Shadow shadows[]; };

#ifdef VERTEX
layout(location = 0) flat out uint v_index;
void main() {
    Shadow s = shadows[gl_InstanceIndex];
    vec4 b = s.bounds;
    emit_rect(raster_rect(vec4(b.xy, b.xy + b.zw), 3.0 * s.params.x + 1.0, s.mask));
    v_index = gl_InstanceIndex;
}
#endif

#ifdef FRAGMENT
layout(location = 0) flat in uint v_index;

float erf_approx(float x) {
    float s = sign(x);
    float a = abs(x);
    float r1 = 1.0 + (0.278393 + (0.230389 + (0.000972 + 0.078108 * a) * a) * a) * a;
    float r2 = r1 * r1;
    return s - s / (r2 * r2);
}

float gaussian(float x, float sigma) {
    return exp(-(x * x) / (2.0 * sigma * sigma)) / (2.5066283 * sigma);
}

float shadow_extent(float y, float hx, float hy, float top, float bottom) {
    bool upper = hy + y < top;
    float radius = upper ? top : bottom;
    float delta = min((upper ? hy + y : hy - y) - radius, 0.0);
    return hx - radius + sqrt(max(radius * radius - delta * delta, 0.0));
}

float blur_along_x(float x, float y, float sigma, vec4 r, float hx, float hy) {
    float left = shadow_extent(y, hx, hy, r.x, r.w);
    float right = shadow_extent(y, hx, hy, r.y, r.z);
    float k = 0.70710677 / sigma;
    float lo = 0.5 + 0.5 * erf_approx((x - right) * k);
    float hi = 0.5 + 0.5 * erf_approx((x + left) * k);
    return hi - lo;
}

void main() {
    Shadow s = shadows[v_index];
    vec2 p = gl_FragCoord.xy;
    vec4 b = s.bounds;
    float sigma = s.params.x;
    float alpha;
    if (sigma < 0.05) {
        alpha = coverage(rrect_sdf(p, b, s.radii));
    } else {
        float hx = b.z * 0.5;
        float hy = b.w * 0.5;
        float x = p.x - (b.x + hx);
        float y = p.y - (b.y + hy);
        vec4 r = s.radii;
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
    out_color = s.color * (alpha * mask_coverage(s.mask, p));
}
#endif
