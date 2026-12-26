precision highp float;

uniform vec2 uTilt;
uniform float uAspect;
uniform vec3 uCamera;

mat4 rotate_x(float a) {
    float c = cos(a);
    float s = sin(a);
    return mat4(
        vec4(1.0, 0.0, 0.0, 0.0),
        vec4(0.0, c, s, 0.0),
        vec4(0.0, -s, c, 0.0),
        vec4(0.0, 0.0, 0.0, 1.0)
    );
}

mat4 rotate_z(float a) {
    float c = cos(a);
    float s = sin(a);
    return mat4(
        vec4(c, s, 0.0, 0.0),
        vec4(-s, c, 0.0, 0.0),
        vec4(0.0, 0.0, 1.0, 0.0),
        vec4(0.0, 0.0, 0.0, 1.0)
    );
}

mat4 translation(vec3 p) {
    return mat4(
        vec4(1.0, 0.0, 0.0, 0.0),
        vec4(0.0, 1.0, 0.0, 0.0),
        vec4(0.0, 0.0, 1.0, 0.0),
        vec4(p, 1.0)
    );
}

mat4 perspective(float fovy, float aspect, float near_plane, float far_plane) {
    float f = 1.0 / tan(fovy * 0.5);
    float nf = 1.0 / (near_plane - far_plane);
    return mat4(
        vec4(f / aspect, 0.0, 0.0, 0.0),
        vec4(0.0, f, 0.0, 0.0),
        vec4(0.0, 0.0, (far_plane + near_plane) * nf, -1.0),
        vec4(0.0, 0.0, 2.0 * far_plane * near_plane * nf, 0.0)
    );
}

mat4 look_at(vec3 eye, vec3 center, vec3 up) {
    vec3 z = normalize(eye - center);
    vec3 x = normalize(cross(up, z));
    vec3 y = cross(z, x);
    return mat4(
        vec4(x.x, y.x, z.x, 0.0),
        vec4(x.y, y.y, z.y, 0.0),
        vec4(x.z, y.z, z.z, 0.0),
        vec4(-dot(x, eye), -dot(y, eye), -dot(z, eye), 1.0)
    );
}

vec3 scene_eye() {
    vec3 target = vec3(0.0, 1.35, 0.0);
    float aspect = max(uAspect, 0.0001);
    // Preserve horizontal framing on narrow screens without changing the FOV
    // or stretching the scene along either axis.
    float distance_scale = max(1.0, 0.8 / aspect);
    return target + (uCamera - target) * distance_scale;
}

vec4 world_to_clip(vec3 world) {
    vec3 eye = scene_eye();
    mat4 view = look_at(eye, vec3(0.0, 1.35, 0.0), vec3(0.0, 1.0, 0.0));
    mat4 projection = perspective(radians(38.0), uAspect, 0.1, 100.0);
    return projection * view * vec4(world, 1.0);
}

vec4 scene_transform(vec3 p, vec3 n, out vec3 world, out vec3 normal) {
    mat4 model = translation(vec3(0.0, -1.35, 0.0))
        * rotate_z(uTilt.y) * rotate_x(uTilt.x)
        * translation(vec3(0.0, 1.35, 0.0));
    world = (model * vec4(p, 1.0)).xyz;
    normal = normalize(mat3(model) * n);
    return world_to_clip(world);
}
