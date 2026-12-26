layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;

out vec3 vWorld;
out vec3 vNormal;
out vec3 vView;

void main() {
    vec3 world;
    vec3 normal;
    gl_Position = scene_transform(aPosition, aNormal, world, normal);
    vWorld = world;
    vNormal = normal;
    vView = normalize(scene_eye() - world);
}
