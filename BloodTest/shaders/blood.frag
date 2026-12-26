precision highp float;

in vec3 vWorld;
in vec3 vNormal;
in vec3 vView;
out vec4 outColor;

void main() {
    vec3 n = normalize(vNormal);
    if (!gl_FrontFacing) {
        n = -n;
    }
    vec3 v = normalize(vView);
    vec3 key = normalize(vec3(-3.0, 6.0, 4.0));
    vec3 fill = normalize(vec3(4.0, 1.0, -2.0));
    float diffuse = max(dot(n, key), 0.0);
    float fill_light = max(dot(n, fill), 0.0);
    float rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 2.2);
    float spec = pow(max(dot(reflect(-key, n), v), 0.0), 72.0);
    float fine = 0.5 + 0.5 * sin(vWorld.x * 38.0 + vWorld.z * 31.0 + vWorld.y * 17.0);
    vec3 deep = vec3(0.105, 0.002, 0.009);
    vec3 bright = vec3(0.58, 0.018, 0.032);
    vec3 color = mix(deep, bright, 0.22 + diffuse * 0.48 + fill_light * 0.10 + rim * 0.22);
    color += fine * 0.012 + spec * vec3(1.0, 0.32, 0.28);
    outColor = vec4(color, 1.0);
}
