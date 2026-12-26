precision highp float;

in vec2 vUv;
uniform vec2 uResolution;
uniform float uTime;
out vec4 outColor;

float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
    vec2 p = vUv - vec2(0.5);
    p.x *= uResolution.x / max(uResolution.y, 1.0);
    float radial = exp(-dot(p, p) * 3.2);
    vec3 low = vec3(0.006, 0.010, 0.020);
    vec3 high = vec3(0.026, 0.038, 0.060);
    vec3 color = mix(low, high, vUv.y);
    color += vec3(0.075, 0.105, 0.145) * radial * 0.52;
    float floor_line = exp(-abs(vUv.y - 0.28) * 90.0);
    color += vec3(0.025, 0.035, 0.050) * floor_line;
    color += (hash(gl_FragCoord.xy + uTime) - 0.5) * 0.004;
    outColor = vec4(color, 1.0);
}
