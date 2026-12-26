precision highp float;

in float vAlpha;
out vec4 outColor;

void main() {
    vec2 p = gl_PointCoord - vec2(0.5);
    float d = length(p);
    if (d > 0.5) {
        discard;
    }
    float alpha = (1.0 - smoothstep(0.12, 0.5, d)) * vAlpha;
    outColor = vec4(vec3(0.82, 0.035, 0.055), alpha);
}
