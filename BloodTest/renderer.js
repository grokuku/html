const CAMERA_POSITION = { x: 4.4, y: 3.0, z: 6.0 };
const CAMERA_TARGET_Y = 1.35;
const CAMERA_OFFSET_Y = CAMERA_POSITION.y - CAMERA_TARGET_Y;
const CAMERA_DISTANCE = Math.hypot(CAMERA_POSITION.x, CAMERA_OFFSET_Y, CAMERA_POSITION.z);
const VIEW_Z = {
  x: CAMERA_POSITION.x / CAMERA_DISTANCE,
  y: CAMERA_OFFSET_Y / CAMERA_DISTANCE,
  z: CAMERA_POSITION.z / CAMERA_DISTANCE
};

const SHADER_PATHS = {
  common: './shaders/common.vert',
  mesh: './shaders/mesh.vert',
  liquidVertex: './shaders/liquid.vert',
  particlesVertex: './shaders/particles.vert',
  fullscreen: './shaders/fullscreen.vert',
  glassFragment: './shaders/glass.frag',
  bloodFragment: './shaders/blood.frag',
  particlesFragment: './shaders/particles.frag',
  backgroundFragment: './shaders/background.frag',
  postFragment: './shaders/post.frag'
};

async function loadShaders() {
  const entries = await Promise.all(Object.entries(SHADER_PATHS).map(async ([name, path]) => {
    const response = await fetch(new URL(path, import.meta.url));
    if (!response.ok) throw new Error(`Shader ${path}: HTTP ${response.status}`);
    return [name, await response.text()];
  }));
  return Object.fromEntries(entries);
}

function glsl(source) {
  return `#version 300 es\n${source}`;
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`GLSL compilation failed: ${log}`);
  }
  return shader;
}

function makeProgram(gl, vertexSource, fragmentSource) {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`WebGL program link failed: ${log}`);
  }
  return program;
}

function makeTarget(gl, width, height) {
  const framebuffer = gl.createFramebuffer();
  const texture = gl.createTexture();
  const depth = gl.createRenderbuffer();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error(`Incomplete framebuffer: 0x${status.toString(16)}`);
  }
  return { framebuffer, texture, depth, width, height };
}

function deleteTarget(gl, target) {
  if (!target) return;
  gl.deleteFramebuffer(target.framebuffer);
  gl.deleteTexture(target.texture);
  gl.deleteRenderbuffer(target.depth);
}

export class Renderer {
  static async create(canvas) {
    const shaders = await loadShaders();
    const renderer = new Renderer(canvas, shaders);
    renderer.initialize();
    return renderer;
  }

  constructor(canvas, shaders) {
    this.canvas = canvas;
    this.shaders = shaders;
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: true,
      depth: true,
      powerPreference: 'high-performance'
    });
    if (!this.gl) throw new Error('WebGL2 is not available in this browser.');
    this.width = 0;
    this.height = 0;
    this.pixelRatio = 1;
    this.targets = null;
    this.uniformCache = new Map();
    this.glassSourceIndices = null;
    this.glassCentroids = null;
    this.glassDepths = null;
    this.glassTriangleOrder = null;
    this.glassOrder = null;
    this.glassTriangleCount = 0;
    this.glassLastTiltX = null;
    this.glassLastTiltY = null;
  }

  initialize() {
    const gl = this.gl;
    const s = this.shaders;
    const meshVertex = glsl(`${s.common}\n${s.mesh}`);
    const liquidVertex = glsl(`${s.common}\n${s.liquidVertex}`);
    const particleVertex = glsl(`${s.common}\n${s.particlesVertex}`);
    const fullscreenVertex = glsl(s.fullscreen);
    this.programs = {
      background: makeProgram(gl, fullscreenVertex, glsl(s.backgroundFragment)),
      blood: makeProgram(gl, liquidVertex, glsl(s.bloodFragment)),
      glass: makeProgram(gl, meshVertex, glsl(s.glassFragment)),
      particles: makeProgram(gl, particleVertex, glsl(s.particlesFragment)),
      post: makeProgram(gl, fullscreenVertex, glsl(s.postFragment))
    };
    this.buffers = {
      glassVertex: gl.createBuffer(),
      glassIndex: gl.createBuffer(),
      liquidVertex: gl.createBuffer(),
      liquidIndex: gl.createBuffer(),
      particles: gl.createBuffer()
    };
    this.vaos = {
      glass: this.makeMeshVao(this.buffers.glassVertex, this.buffers.glassIndex),
      liquid: this.makeMeshVao(this.buffers.liquidVertex, this.buffers.liquidIndex),
      particles: this.makeParticleVao(this.buffers.particles)
    };
    this.glassIndexCount = 0;
    this.liquidIndexCount = 0;
    this.particleCount = 0;
    this.resize();
  }

  makeMeshVao(vertexBuffer, indexBuffer) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bindVertexArray(null);
    return vao;
  }

  makeParticleVao(vertexBuffer) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
    gl.bindVertexArray(null);
    return vao;
  }

  location(program, name) {
    const key = `${program === this.programs.background ? 'background' : program === this.programs.blood ? 'blood' : program === this.programs.glass ? 'glass' : program === this.programs.particles ? 'particles' : 'post'}:${name}`;
    if (!this.uniformCache.has(key)) {
      this.uniformCache.set(key, this.gl.getUniformLocation(program, name));
    }
    return this.uniformCache.get(key);
  }

  setCommon(program, state) {
    const gl = this.gl;
    const tilt = this.location(program, 'uTilt');
    const aspect = this.location(program, 'uAspect');
    const camera = this.location(program, 'uCamera');
    const time = this.location(program, 'uTime');
    const resolution = this.location(program, 'uResolution');
    if (tilt) gl.uniform2f(tilt, state.tiltX, state.tiltY);
    if (aspect) gl.uniform1f(aspect, this.width / this.height);
    if (camera) gl.uniform3f(camera, CAMERA_POSITION.x, CAMERA_POSITION.y, CAMERA_POSITION.z);
    if (time) gl.uniform1f(time, state.time);
    if (resolution) gl.uniform2f(resolution, this.width, this.height);
  }

  uploadGlass(vertices, indices) {
    const gl = this.gl;
    if (indices.length % 3 !== 0) {
      throw new Error('Glass indices must contain complete triangles.');
    }
    const vertexData = new Float32Array(vertices);
    const sourceIndices = new Uint32Array(indices);
    this.glassSourceIndices = sourceIndices;
    this.glassTriangleCount = sourceIndices.length / 3;
    this.glassCentroids = new Float32Array(this.glassTriangleCount * 3);
    this.glassDepths = new Float32Array(this.glassTriangleCount);
    this.glassTriangleOrder = new Uint32Array(this.glassTriangleCount);
    this.glassOrder = new Uint32Array(sourceIndices.length);
    for (let triangle = 0; triangle < this.glassTriangleCount; triangle += 1) {
      const sourceAt = triangle * 3;
      const a = sourceIndices[sourceAt] * 6;
      const b = sourceIndices[sourceAt + 1] * 6;
      const c = sourceIndices[sourceAt + 2] * 6;
      const centroid = triangle * 3;
      this.glassCentroids[centroid] = (vertexData[a] + vertexData[b] + vertexData[c]) / 3;
      this.glassCentroids[centroid + 1] = (vertexData[a + 1] + vertexData[b + 1] + vertexData[c + 1]) / 3;
      this.glassCentroids[centroid + 2] = (vertexData[a + 2] + vertexData[b + 2] + vertexData[c + 2]) / 3;
      this.glassTriangleOrder[triangle] = triangle;
    }
    this.glassLastTiltX = null;
    this.glassLastTiltY = null;
    gl.bindVertexArray(this.vaos.glass);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.glassVertex);
    gl.bufferData(gl.ARRAY_BUFFER, vertexData, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.glassIndex);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, sourceIndices, gl.STATIC_DRAW);
    this.glassIndexCount = sourceIndices.length;
    gl.bindVertexArray(null);
  }

  updateGlassOrder(state) {
    if (!this.glassCentroids || this.glassTriangleCount === 0) return;
    const tiltX = Number.isFinite(state.tiltX) ? state.tiltX : 0;
    const tiltY = Number.isFinite(state.tiltY) ? state.tiltY : 0;
    if (this.glassLastTiltX === tiltX && this.glassLastTiltY === tiltY) return;

    // Match the model rotation in common.vert, then sort far to near in view
    // space. Moving the eye along this axis does not change the ordering.
    const sinX = Math.sin(tiltX);
    const cosX = Math.cos(tiltX);
    const sinY = Math.sin(tiltY);
    const cosY = Math.cos(tiltY);
    const centroids = this.glassCentroids;
    const depths = this.glassDepths;
    for (let triangle = 0; triangle < this.glassTriangleCount; triangle += 1) {
      const at = triangle * 3;
      const x = centroids[at];
      const y = centroids[at + 1] + CAMERA_TARGET_Y;
      const z = centroids[at + 2];
      const rotatedY = cosX * y - sinX * z;
      const rotatedZ = sinX * y + cosX * z;
      const worldX = cosY * x - sinY * rotatedY;
      const worldY = sinY * x + cosY * rotatedY - CAMERA_TARGET_Y;
      depths[triangle] = VIEW_Z.x * worldX + VIEW_Z.y * worldY + VIEW_Z.z * rotatedZ;
    }

    const triangleOrder = this.glassTriangleOrder;
    triangleOrder.sort((a, b) => depths[a] - depths[b]);
    const source = this.glassSourceIndices;
    const output = this.glassOrder;
    for (let triangle = 0; triangle < this.glassTriangleCount; triangle += 1) {
      const sourceAt = triangleOrder[triangle] * 3;
      const outputAt = triangle * 3;
      output[outputAt] = source[sourceAt];
      output[outputAt + 1] = source[sourceAt + 1];
      output[outputAt + 2] = source[sourceAt + 2];
    }

    const gl = this.gl;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.glassIndex);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, output);
    this.glassLastTiltX = tiltX;
    this.glassLastTiltY = tiltY;
  }

  uploadLiquid(vertices, indices) {
    const gl = this.gl;
    gl.bindVertexArray(this.vaos.liquid);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.liquidVertex);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.liquidIndex);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    this.liquidIndexCount = indices.length;
    gl.bindVertexArray(null);
  }

  updateLiquid(vertices) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.liquidVertex);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
  }

  uploadParticles(vertices, count) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.particles);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
    this.particleCount = count;
  }

  updateParticles(vertices, count) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.particles);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices);
    this.particleCount = count;
  }

  resize() {
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor((this.canvas.clientWidth || 1) * ratio));
    const height = Math.max(1, Math.floor((this.canvas.clientHeight || 1) * ratio));
    if (width === this.width && height === this.height && this.targets) return;
    this.width = width;
    this.height = height;
    this.pixelRatio = ratio;
    this.canvas.width = width;
    this.canvas.height = height;
    const gl = this.gl;
    if (this.targets) {
      deleteTarget(gl, this.targets.scene);
      deleteTarget(gl, this.targets.glass);
    }
    this.targets = {
      scene: makeTarget(gl, width, height),
      glass: makeTarget(gl, width, height)
    };
  }

  drawFullscreen(program, state) {
    const gl = this.gl;
    gl.useProgram(program);
    this.setCommon(program, state);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  render(state) {
    const gl = this.gl;
    this.resize();
    const { scene, glass } = this.targets;

    // Opaque scene: procedural studio background, blood volume and droplets.
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clearColor(0.006, 0.010, 0.020, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST);
    this.drawFullscreen(this.programs.background, state);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.useProgram(this.programs.blood);
    this.setCommon(this.programs.blood, state);
    gl.bindVertexArray(this.vaos.liquid);
    gl.drawElements(gl.TRIANGLES, this.liquidIndexCount, gl.UNSIGNED_INT, 0);

    // Particles contribute depth to the scene copy so droplets in front of
    // rear glass surfaces remain visible through the front surface.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(true);
    gl.useProgram(this.programs.particles);
    this.setCommon(this.programs.particles, state);
    const pixelRatio = this.location(this.programs.particles, 'uPixelRatio');
    if (pixelRatio) gl.uniform1f(pixelRatio, this.pixelRatio);
    gl.bindVertexArray(this.vaos.particles);
    gl.drawArrays(gl.POINTS, 0, this.particleCount);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // Copy color and depth, then shade glass against that immutable texture.
    // The copied depth occludes rear glass behind liquid and droplets.
    gl.depthMask(true);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, glass.framebuffer);
    gl.blitFramebuffer(
      0, 0, this.width, this.height,
      0, 0, this.width, this.height,
      gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST
    );
    gl.bindFramebuffer(gl.FRAMEBUFFER, glass.framebuffer);
    gl.viewport(0, 0, this.width, this.height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.programs.glass);
    this.setCommon(this.programs.glass, state);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, scene.texture);
    const sceneUniform = this.location(this.programs.glass, 'uScene');
    if (sceneUniform) gl.uniform1i(sceneUniform, 0);
    this.updateGlassOrder(state);
    gl.bindVertexArray(this.vaos.glass);
    gl.drawElements(gl.TRIANGLES, this.glassIndexCount, gl.UNSIGNED_INT, 0);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    // Sober final pass: vignette, gentle gamma and very light grain.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.programs.post);
    this.setCommon(this.programs.post, state);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, glass.texture);
    const postUniform = this.location(this.programs.post, 'uScene');
    if (postUniform) gl.uniform1i(postUniform, 0);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}
