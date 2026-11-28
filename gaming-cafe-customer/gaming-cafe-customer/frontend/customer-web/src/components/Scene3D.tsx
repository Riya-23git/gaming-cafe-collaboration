import { useEffect, useRef } from 'react';
import type * as Three from 'three';

/**
 * Live 3D backdrop, "Cyber Neon Night" (synthwave), decorative and aria-hidden:
 *  - a striped neon sun sinking into the horizon (shader, stripes scroll down);
 *  - 3D wireframe mountains on both sides of a neon grid road that rushes towards the viewer;
 *  - twinkling stars, light streaks flying past, and a few floating neon game controllers (the logo outline in 3D);
 *  - the camera follows the pointer a little.
 *
 * Performance rules:
 *  - three.js is loaded lazily in the browser only (dynamic import), after first paint;
 *  - lighter scene on phones / low-core devices, device-pixel-ratio capped;
 *  - rendering pauses while the tab is hidden;
 *  - not started for "reduce motion" or without WebGL (the CSS sky backdrop stays).
 * Calls `onReady` after the first frame (BackgroundFX then fades the layer in and hides the CSS embers).
 */

const CYAN = 0x00f0ff;
const MAGENTA = 0xff2bd6;
const NAVY = 0x0a0e27;

/** The logo's controller outline (SVG coordinates 0..1024), reused as a 3D shape. */
function controllerShape(THREE: typeof Three) {
  const S = 1 / 230;
  const p = (x: number, y: number): [number, number] => [(x - 512) * S, -(y - 495) * S];
  const s = new THREE.Shape();
  s.moveTo(...p(335, 300));
  s.bezierCurveTo(...p(300, 300), ...p(268, 318), ...p(252, 355));
  s.lineTo(...p(190, 560));
  s.bezierCurveTo(...p(172, 625), ...p(200, 690), ...p(255, 690));
  s.bezierCurveTo(...p(295, 690), ...p(315, 668), ...p(338, 630));
  s.lineTo(...p(372, 575));
  s.lineTo(...p(652, 575));
  s.lineTo(...p(686, 630));
  s.bezierCurveTo(...p(709, 668), ...p(729, 690), ...p(769, 690));
  s.bezierCurveTo(...p(824, 690), ...p(852, 625), ...p(834, 560));
  s.lineTo(...p(772, 355));
  s.bezierCurveTo(...p(756, 318), ...p(724, 300), ...p(689, 300));
  s.bezierCurveTo(...p(655, 300), ...p(633, 318), ...p(612, 334));
  s.lineTo(...p(412, 334));
  s.bezierCurveTo(...p(391, 318), ...p(369, 300), ...p(335, 300));
  const dpad = new THREE.Path();
  const d: Array<[number, number]> = [[316, 352], [340, 352], [340, 328], [362, 328], [362, 352], [386, 352], [386, 374], [362, 374], [362, 398], [340, 398], [340, 374], [316, 374]];
  dpad.moveTo(...p(...d[0]!));
  for (const pt of d.slice(1)) dpad.lineTo(...p(...pt));
  dpad.closePath();
  s.holes.push(dpad);
  for (const [cx, cy] of [[694, 330], [694, 384], [667, 357], [721, 357]] as const) {
    const h = new THREE.Path();
    const [x, y] = p(cx, cy);
    h.absarc(x, y, 12 * S, 0, Math.PI * 2, true);
    s.holes.push(h);
  }
  return s;
}

/** Soft round sprite for glowing points. */
function glowTexture(THREE: typeof Three, inner: string, outer: string) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Deterministic hilly height for the mountain ridges (sum of sines; 0 at the road, rising outwards). */
function ridgeHeight(x: number, z: number, side: number) {
  const out = Math.max(0, Math.abs(x) - 5.5); // flat valley along the road
  const base = Math.min(1, out / 9) ** 1.4;
  const n = Math.sin(x * 0.55 + side * 1.7) * Math.cos(z * 0.33) + 0.6 * Math.sin(x * 1.3 + z * 0.7) + 0.35 * Math.sin(z * 1.9 - x * 0.8);
  return base * (2.6 + n * 1.5);
}

export function Scene3D({ onReady }: { onReady?: () => void }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let disposed = false;
    let cleanup = () => {};

    void import('three').then((THREE) => {
      if (disposed) return;
      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
      } catch {
        return; // no WebGL: keep the CSS backdrop
      }
      const small = window.innerWidth < 768 || (navigator.hardwareConcurrency ?? 8) <= 4;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1 : 1.5));
      renderer.setClearColor(0x000000, 0);
      el.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
      camera.position.set(0, 0.9, 6);
      const disposables: Array<{ dispose(): void }> = [];
      const FLOOR_Y = -2.2;

      /* ---------- striped synthwave sun ---------- */
      const sunMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uTime: { value: 0 } },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `
          varying vec2 vUv; uniform float uTime;
          void main(){
            vec2 c = vUv - 0.5; float r = length(c);
            if (r > 0.5) discard;
            vec3 top = vec3(1.0, 0.83, 0.10), bottom = vec3(1.0, 0.17, 0.84);
            vec3 col = mix(bottom, top, smoothstep(0.0, 1.0, vUv.y));
            // horizontal gaps in the lower half, thicker towards the bottom, scrolling down
            float y = vUv.y;
            float band = fract(y * 9.0 + uTime * 0.25);
            float gap = (1.0 - smoothstep(0.0, 0.55, y)) * 0.55;
            if (y < 0.55 && band < gap) discard;
            float edge = smoothstep(0.5, 0.47, r);
            gl_FragColor = vec4(col, edge);
          }`,
      });
      const sun = new THREE.Mesh(new THREE.PlaneGeometry(30, 30), sunMat);
      sun.position.set(0, 6.2, -90);
      scene.add(sun);
      const haloTex = glowTexture(THREE, 'rgba(255,90,200,0.55)', 'rgba(255,43,214,0)');
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.75 }));
      halo.scale.set(70, 70, 1);
      halo.position.set(0, 6.2, -92);
      scene.add(halo);
      disposables.push(sun.geometry, sunMat, haloTex, halo.material);

      /* ---------- dark ground (hides the sun below the horizon) + neon grid ---------- */
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 200), new THREE.MeshBasicMaterial({ color: NAVY }));
      ground.rotation.x = -Math.PI / 2;
      ground.position.set(0, FLOOR_Y - 0.02, -60);
      scene.add(ground);
      disposables.push(ground.geometry, ground.material as Three.Material);

      const gridMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(CYAN) } },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `
          varying vec2 vUv; uniform float uTime; uniform vec3 uColor;
          float line(float v, float w){ float d = abs(fract(v) - 0.5); return smoothstep(w, 0.0, 0.5 - d); }
          void main(){
            vec2 g = vec2(vUv.x * 50.0, vUv.y * 70.0 + uTime * 2.4);
            float l = max(line(g.x, 0.05), line(g.y, 0.05));
            float glow = max(line(g.x, 0.22), line(g.y, 0.22)) * 0.4;
            float near = smoothstep(0.0, 0.7, vUv.y);
            gl_FragColor = vec4(uColor, (l + glow) * near * 0.85);
          }`,
      });
      const grid = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), gridMat);
      grid.rotation.x = -Math.PI / 2;
      grid.position.set(0, FLOOR_Y, -44);
      scene.add(grid);
      disposables.push(grid.geometry, gridMat);

      /* ---------- wireframe mountains on both sides of the road ---------- */
      const ridgeLine = new THREE.LineBasicMaterial({ color: MAGENTA, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending });
      const ridgeFill = new THREE.MeshBasicMaterial({ color: NAVY, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
      disposables.push(ridgeLine, ridgeFill);
      for (const side of [-1, 1]) {
        const geo = new THREE.PlaneGeometry(36, 70, small ? 18 : 30, small ? 30 : 50);
        geo.rotateX(-Math.PI / 2);
        const pos = geo.attributes.position!;
        for (let i = 0; i < pos.count; i++) {
          const lx = pos.getX(i);
          const x = side * (18 + lx); // world x: from the road edge outwards
          const z = pos.getZ(i);
          pos.setY(i, ridgeHeight(x, z, side));
        }
        geo.computeVertexNormals();
        const fill = new THREE.Mesh(geo, ridgeFill);
        const wire = new THREE.LineSegments(new THREE.WireframeGeometry(geo), ridgeLine);
        for (const m of [fill, wire]) {
          m.position.set(side * 18, FLOOR_Y, -55);
          scene.add(m);
        }
        disposables.push(geo, wire.geometry);
      }

      /* ---------- stars ---------- */
      const STARS = small ? 260 : 700;
      const sPos = new Float32Array(STARS * 3);
      for (let i = 0; i < STARS; i++) {
        sPos[i * 3] = (Math.random() - 0.5) * 260;
        sPos[i * 3 + 1] = 8 + Math.random() * 70;
        sPos[i * 3 + 2] = -95 - Math.random() * 40;
      }
      const sGeo = new THREE.BufferGeometry();
      sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
      const starTex = glowTexture(THREE, 'rgba(200,250,255,0.9)', 'rgba(0,240,255,0)');
      const sMat = new THREE.PointsMaterial({ size: 0.9, map: starTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      scene.add(new THREE.Points(sGeo, sMat));
      disposables.push(sGeo, starTex, sMat);

      /* ---------- light streaks flying past ---------- */
      const COUNT = small ? 220 : 650;
      const pos = new Float32Array(COUNT * 3);
      const speed = new Float32Array(COUNT);
      for (let i = 0; i < COUNT; i++) {
        pos[i * 3] = (Math.random() - 0.5) * 34;
        pos[i * 3 + 1] = FLOOR_Y + 0.2 + Math.random() * 9;
        pos[i * 3 + 2] = -Math.random() * 60 + 4;
        speed[i] = 0.6 + Math.random() * 1.4;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const sparkTex = glowTexture(THREE, 'rgba(140,250,255,0.9)', 'rgba(255,43,214,0)');
      const pMat = new THREE.PointsMaterial({ size: 0.13, map: sparkTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      scene.add(new THREE.Points(pGeo, pMat));
      disposables.push(pGeo, sparkTex, pMat);

      /* ---------- floating neon controllers ---------- */
      const shape = controllerShape(THREE);
      const body = new THREE.ExtrudeGeometry(shape, { depth: 0.35, bevelEnabled: false, curveSegments: 18 });
      body.center();
      const edges = new THREE.EdgesGeometry(body, 20);
      const lineMat = new THREE.LineBasicMaterial({ color: CYAN, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending });
      const haloMat = new THREE.LineBasicMaterial({ color: MAGENTA, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending });
      const fillMat = new THREE.MeshBasicMaterial({ color: CYAN, transparent: true, opacity: 0.06, depthWrite: false, side: THREE.DoubleSide });
      disposables.push(body, edges, lineMat, haloMat, fillMat);
      const spots = small ? [[-2.4, 2.4, -4], [2.6, 3.0, -7]] : [[-5.2, 2.6, -5], [5.4, 3.0, -7], [-3.4, 4.6, -12], [3.8, 5.0, -15]];
      const pads = spots.map(([x, y, z], i) => {
        const g = new THREE.Group();
        g.add(new THREE.LineSegments(edges, lineMat));
        const h = new THREE.LineSegments(edges, haloMat);
        h.scale.setScalar(1.04);
        g.add(h);
        g.add(new THREE.Mesh(body, fillMat));
        g.position.set(x!, y!, z!);
        g.rotation.set(0.25 * (i % 2 ? 1 : -1), i * 0.9, 0.1 * i);
        g.userData = { baseY: y, phase: i * 1.3, spin: 0.15 + (i % 3) * 0.06 };
        scene.add(g);
        return g;
      });

      /* ---------- sizing, pointer, loop ---------- */
      const resize = () => {
        const w = window.innerWidth;
        const h = window.innerHeight;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      resize();
      window.addEventListener('resize', resize);
      const target = { x: 0, y: 0 };
      const onMove = (e: PointerEvent) => {
        target.x = (e.clientX / window.innerWidth - 0.5) * 1.4;
        target.y = (e.clientY / window.innerHeight - 0.5) * 0.6;
      };
      window.addEventListener('pointermove', onMove, { passive: true });

      const clock = new THREE.Clock();
      let ready = false;
      const tick = () => {
        const dt = Math.min(clock.getDelta(), 0.05);
        const t = clock.elapsedTime;
        gridMat.uniforms.uTime!.value = t;
        sunMat.uniforms.uTime!.value = t;
        sMat.opacity = 0.75 + Math.sin(t * 1.7) * 0.2; // twinkle
        for (let i = 0; i < COUNT; i++) {
          pos[i * 3 + 2]! += speed[i]! * dt * 6; // streak towards the camera
          if (pos[i * 3 + 2]! > 6) {
            pos[i * 3 + 2] = -56;
            pos[i * 3] = (Math.random() - 0.5) * 34;
          }
        }
        pGeo.attributes.position!.needsUpdate = true;
        for (const g of pads) {
          const u = g.userData as { baseY: number; phase: number; spin: number };
          g.rotation.y += u.spin * dt;
          g.rotation.x = Math.sin(t * 0.4 + u.phase) * 0.25;
          g.position.y = u.baseY + Math.sin(t * 0.8 + u.phase) * 0.3;
        }
        lineMat.opacity = 0.8 + Math.sin(t * 2.2) * 0.15; // neon flicker
        camera.position.x += (target.x - camera.position.x) * 0.04;
        camera.position.y += (0.9 - target.y - camera.position.y) * 0.04;
        camera.lookAt(0, 0.6, -20);
        renderer.render(scene, camera);
        if (!ready) {
          ready = true;
          onReady?.();
        }
      };
      const onVisibility = () => {
        if (document.hidden) {
          renderer.setAnimationLoop(null);
        } else {
          clock.getDelta();
          renderer.setAnimationLoop(tick);
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      renderer.setAnimationLoop(tick);

      cleanup = () => {
        renderer.setAnimationLoop(null);
        window.removeEventListener('resize', resize);
        window.removeEventListener('pointermove', onMove);
        document.removeEventListener('visibilitychange', onVisibility);
        disposables.forEach((d) => d.dispose());
        renderer.dispose();
        renderer.domElement.remove();
      };
    });

    return () => {
      disposed = true;
      cleanup();
    };
  }, [onReady]);

  return <div ref={host} className="fx-3d" />;
}
