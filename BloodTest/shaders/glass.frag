precision highp float;

in vec3 vWorld;
in vec3 vNormal;
in vec3 vView;
uniform sampler2D uScene;
uniform vec2 uResolution;
uniform float uTime;
out vec4 outColor;

void main() {
    vec3 n = normalize(vNormal);
    if (!gl_FrontFacing) {
        n = -n;
    }
    vec3 v = normalize(vView);
    vec3 key = normalize(vec3(-3.0, 6.0, 4.0));
    vec3 rim_light = normalize(vec3(4.0, 2.0, -3.0));
    float facing = clamp(dot(n, v), 0.0, 1.0);
    float fresnel = pow(1.0 - facing, 3.0);
    float key_spec = pow(max(dot(reflect(-key, n), v), 0.0), 90.0);
    float rim_spec = pow(max(dot(reflect(-rim_light, n), v), 0.0), 48.0);
    vec2 uv = gl_FragCoord.xy / uResolution;
    vec2 refraction_offset = n.xy * 0.018 + n.z * 0.008;
    vec3 refracted = texture(uScene, clamp(uv + refraction_offset, vec2(0.001), vec2(0.999))).rgb;
    float bands = 0.5 + 0.5 * sin(vWorld.y * 5.0 + vWorld.x * 2.0 + uTime * 0.15);
    vec3 glass_tint = mix(vec3(0.56, 0.76, 0.84), vec3(0.92, 0.98, 1.0), bands);
    vec3 color = mix(refracted, glass_tint, 0.07 + fresnel * 0.12);
    color += vec3(0.82, 0.94, 1.0) * (key_spec * 1.35 + rim_spec * 0.55);
    float alpha = clamp(0.025 + fresnel * 0.30 + key_spec * 0.45 + rim_spec * 0.22, 0.02, 0.58);
    outColor = vec4(color, alpha);
}
