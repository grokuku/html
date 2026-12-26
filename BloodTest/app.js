import { Renderer } from './renderer.js';

const GRID_SIZE = 64;
const INPUT_FLOATS = 7;

function allocate(exports, count) {
  const pointer = exports.blood_alloc(count * 4, 16) >>> 0;
  if (pointer === 0) throw new Error(`Wasm allocation failed for ${count} floats.`);
  return { pointer, count };
}

function floats(exports, buffer) {
  return new Float32Array(exports.memory.buffer, buffer.pointer, buffer.count);
}

function uints(exports, buffer) {
  return new Uint32Array(exports.memory.buffer, buffer.pointer, buffer.count);
}

function normalizedPointer(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1,
    y: ((event.clientY - rect.top) / Math.max(rect.height, 1)) * 2 - 1,
    width: rect.width,
    height: rect.height
  };
}

function reportError(error) {
  console.error(error);
  const status = document.querySelector('#status');
  if (status) status.textContent = `ERREUR · ${error?.message || String(error)}`;
  globalThis.__bloodTestError = String(error?.stack || error);
  globalThis.__bloodTestReady = false;
}

async function start() {
  const canvas = document.querySelector('#scene');
  const status = document.querySelector('#status');
  if (!canvas || !status) throw new Error('The page is missing its canvas or status element.');

  const response = await fetch(new URL('./bloodtest.wasm', import.meta.url));
  if (!response.ok) throw new Error(`Wasm ${response.status}: ${response.statusText}`);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  const exports = instance.exports;
  if (typeof exports.__wasm_call_ctors === 'function') exports.__wasm_call_ctors();

  const n = GRID_SIZE;
  const buffers = {
    height: allocate(exports, n * n),
    velocity: allocate(exports, n * n),
    next: allocate(exports, n * n),
    input: allocate(exports, INPUT_FLOATS),
    glassVertices: allocate(exports, exports.glass_vertex_count() * 6),
    glassIndices: allocate(exports, exports.glass_index_count()),
    liquidVertices: allocate(exports, exports.liquid_vertex_count() * 6),
    liquidIndices: allocate(exports, exports.liquid_index_count()),
    particles: allocate(exports, exports.particle_count() * 4)
  };

  exports.sim_reset(
    buffers.height.pointer, buffers.height.count,
    buffers.velocity.pointer, buffers.velocity.count,
    buffers.next.pointer, buffers.next.count, n
  );
  exports.input_reset(buffers.input.pointer, buffers.input.count);
  exports.glass_vertices(
    buffers.glassVertices.pointer, buffers.glassVertices.count,
    buffers.glassIndices.pointer, buffers.glassIndices.count
  );
  exports.liquid_indices(buffers.liquidIndices.pointer, buffers.liquidIndices.count);
  exports.particles(buffers.particles.pointer, buffers.particles.count, 0.0);

  const renderer = await Renderer.create(canvas);
  renderer.uploadGlass(floats(exports, buffers.glassVertices), uints(exports, buffers.glassIndices));
  renderer.uploadLiquid(
    floats(exports, buffers.liquidVertices),
    uints(exports, buffers.liquidIndices)
  );
  // The first liquid upload also allocates the vertex buffer; fill it now.
  exports.liquid_vertices(
    buffers.height.pointer, buffers.height.count,
    buffers.liquidVertices.pointer, buffers.liquidVertices.count, n,
    0.0, 0.0
  );
  renderer.updateLiquid(floats(exports, buffers.liquidVertices));
  renderer.uploadParticles(floats(exports, buffers.particles), exports.particle_count());

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let previousTime = performance.now();
  let elapsed = 0;

  function sendPointer(event, isDown = false) {
    const point = normalizedPointer(event, canvas);
    const dx = isDown ? 0 : (event.clientX - lastX) / Math.max(point.width, 1) * 2;
    const dy = isDown ? 0 : (event.clientY - lastY) / Math.max(point.height, 1) * 2;
    exports.input_move(
      buffers.input.pointer, buffers.input.count,
      point.x, point.y, dx, dy, dragging ? 1 : 0
    );
    if (dragging && !isDown) {
      exports.input_stir(
        buffers.velocity.pointer, buffers.velocity.count, n,
        buffers.input.pointer, buffers.input.count, dx, dy
      );
    }
    lastX = event.clientX;
    lastY = event.clientY;
  }

  canvas.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    canvas.setPointerCapture(event.pointerId);
    sendPointer(event, true);
    status.textContent = 'GLISSER POUR INCLINER · RELÂCHER POUR STABILISER';
  });
  canvas.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    event.preventDefault();
    sendPointer(event);
  });
  function endPointer(event) {
    if (!dragging) return;
    dragging = false;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    exports.input_release(buffers.input.pointer, buffers.input.count);
    status.textContent = 'GLISSER POUR INCLINER · RELÂCHER POUR STABILISER';
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('lostpointercapture', endPointer);

  function frame(now) {
    try {
      const dt = Math.min(Math.max((now - previousTime) / 1000, 0.001), 0.033);
      previousTime = now;
      elapsed += dt;
      exports.input_update(buffers.input.pointer, buffers.input.count, dt);
      const input = floats(exports, buffers.input);
      exports.sim_step(
        buffers.height.pointer, buffers.height.count,
        buffers.velocity.pointer, buffers.velocity.count,
        buffers.next.pointer, buffers.next.count, n,
        dt, input[0], input[1]
      );
      exports.liquid_vertices(
        buffers.height.pointer, buffers.height.count,
        buffers.liquidVertices.pointer, buffers.liquidVertices.count, n,
        input[0], input[1]
      );
      exports.particles(buffers.particles.pointer, buffers.particles.count, elapsed);
      renderer.updateLiquid(floats(exports, buffers.liquidVertices));
      renderer.updateParticles(floats(exports, buffers.particles), exports.particle_count());
      renderer.render({ tiltX: input[0], tiltY: input[1], time: elapsed });
      globalThis.__bloodTestReady = true;
      requestAnimationFrame(frame);
    } catch (error) {
      reportError(error);
    }
  }

  status.textContent = 'GLISSER POUR INCLINER · RELÂCHER POUR STABILISER';
  requestAnimationFrame(frame);
}

start().catch(reportError);
