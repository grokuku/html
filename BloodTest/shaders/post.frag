precision highp float;

in vec2 vUv;
uniform sampler2D uScene;
uniform vec2 uResolution;
uniform float uTime;
out vec4 outColor;

float hash(vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
    vec3 color = texture(uScene, vUv).rgb;
    vec2 q = (vUv - vec2(0.5)) * vec2(1.0, 0.82);
    float vignette = 1.0 - smoothstep(0.20, 0.72, length(q));
    color *= mix(0.72, 1.0, vignette);
    color = pow(max(color, vec3(0.0)), vec3(0.92));
    color += (hash(gl_FragCoord.xy + fract(uTime) * 100.0) - 0.5) * 0.006;
    outColor = vec4(color, 1.0);
}
