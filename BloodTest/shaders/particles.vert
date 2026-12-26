layout(location = 0) in vec3 aPosition;
layout(location = 1) in float aSize;

uniform float uPixelRatio;
out float vAlpha;

void main() {
    vec3 world;
    vec3 normal;
    gl_Position = scene_transform(aPosition, vec3(0.0, 1.0, 0.0), world, normal);
    gl_PointSize = clamp(aSize * uPixelRatio * (1800.0 / max(1.0, gl_Position.w)), 1.0, 22.0);
    vAlpha = clamp(aSize * 22.0, 0.0, 0.8);
}
