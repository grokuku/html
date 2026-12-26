layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;

out vec3 vWorld;
out vec3 vNormal;
out vec3 vView;

void main() {
    // Blood already emits world-space liquid positions and normals. Applying
    // scene_transform here would rotate the horizontal equilibrium plane with
    // the glass a second time.
    vec3 world = aPosition;
    vec3 normal = normalize(aNormal);
    gl_Position = world_to_clip(world);
    vWorld = world;
    vNormal = normal;
    vView = normalize(scene_eye() - world);
}
