import { useEffect, useRef } from 'react';
import type * as Three from 'three';

/**
 * "Liquid gold" 3D world behind the GOG home page (decorative, aria-hidden).
 *
 *  - A polished, reflective gold game controller floats beside the hero headline, with glowing buttons, two orbiting
 *    gold rings and a soft halo. It turns towards the pointer and spins away as the visitor scrolls.
 *  - Gold, black-chrome and clear-glass shapes float at different depths down the whole page; the camera travels down
 *    with the scroll, so near shapes pass quickly and far ones slowly (real 3D parallax, not CSS).
 *  - Gold dust drifts through every layer.
 *
 * One fixed full-screen canvas for the whole page (one WebGL context), placed above the hero video but below all text.
 * Performance: three.js is loaded lazily after first paint; lighter scene on phones / low-core devices; pixel ratio
 * capped; the loop pauses while the tab is hidden. Not started with "reduce motion" or without WebGL.
 * Also publishes the pointer position as --px / --py (−0.5..0.5) on <html> so CSS can tilt the headline in 3D.
 */

/** The GOG controller outline (SVG coordinates 0..1024) as a 3D shape, with holes for the d-pad and face buttons. */
export function controllerShape(THREE: typeof Three) {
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
  return { shape: s, stickL: p(430, 455), stickR: p(594, 455), S };
}

/** Soft round sprite for glows and dust. */
export function glowTexture(THREE: typeof Three, inner: string, outer: string) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,248,225,1)');
  grad.addColorStop(0.22, inner);
  grad.addColorStop(1, outer);
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Deterministic pseudo-random (same layout on every visit). */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function GoldScene3D() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (document.documentElement.dataset.world) return; // the full 3D game world (GameWorld.tsx) is running instead
    let disposed = false;
    let cleanup = () => {};

    void Promise.all([
      import('three'),
      import('three/examples/jsm/environments/RoomEnvironment.js'),
      import('three/examples/jsm/objects/Reflector.js'),
    ]).then(([THREE, { RoomEnvironment }, { Reflector }]) => {
      if (disposed) return;
      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'high-performance' });
      } catch {
        return; // no WebGL: the page keeps its CSS look
      }
      const small = window.innerWidth < 768 || (navigator.hardwareConcurrency ?? 8) <= 4;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.25 : 1.6));
      renderer.setClearColor(0x000000, 0);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.05;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      el.appendChild(renderer.domElement);

      const disposables: Array<{ dispose(): void }> = [];
      const scene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      const envTex = pmrem.fromScene(room, 0.04).texture;
      scene.environment = envTex;
      disposables.push(envTex, pmrem);

      const FOV = 42;
      const CAM_Z = 9;
      const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 120);
      camera.position.set(0, 0, CAM_Z);
      /** World units per screen pixel on the z = 0 plane (objects there scroll exactly with the page). */
      let unitsPerPx = 0.01;
      let viewW = 10;
      let viewH = 6;

      /* ---------- lights (the environment map gives the reflections, these add warm highlights) ---------- */
      scene.add(new THREE.AmbientLight(0xfff1d0, 0.25));
      const key = new THREE.DirectionalLight(0xffe2a8, 2.2);
      key.position.set(-4, 6, 8);
      scene.add(key);
      const rim = new THREE.PointLight(0xffb238, 40, 30, 1.6);
      rim.position.set(5, 2, -3);
      scene.add(rim);
      const fill = new THREE.PointLight(0xff3b1f, 14, 22, 1.8); // a touch of the hero's red neon on the metal
      fill.position.set(-6, -2, 4);
      scene.add(fill);

      /* ---------- materials ---------- */
      const gold = new THREE.MeshPhysicalMaterial({ color: 0xf5b848, metalness: 1, roughness: 0.13, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.6 });
      const satinGold = new THREE.MeshPhysicalMaterial({ color: 0xe9a93a, metalness: 1, roughness: 0.38, envMapIntensity: 1.1 });
      const blackChrome = new THREE.MeshPhysicalMaterial({ color: 0x14100a, metalness: 0.9, roughness: 0.18, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.2 });
      const glass = new THREE.MeshPhysicalMaterial({
        color: 0xfff0cc, metalness: 0, roughness: 0.04, transmission: small ? 0 : 1, thickness: 0.9, ior: 1.5,
        transparent: small, opacity: small ? 0.35 : 1, envMapIntensity: 1.6, clearcoat: 1, iridescence: 0.35,
      });
      const glow = new THREE.MeshBasicMaterial({ color: 0xffd27a });
      const edgeMat = new THREE.LineBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending });
      disposables.push(gold, satinGold, blackChrome, glass, glow, edgeMat);

      /* ---------- hero controller ---------- */
      const { shape, stickL, stickR, S } = controllerShape(THREE);
      const bodyGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.34, bevelEnabled: true, bevelThickness: 0.09, bevelSize: 0.06, bevelSegments: small ? 3 : 6, curveSegments: small ? 16 : 32 });
      bodyGeo.center();
      const pad = new THREE.Group();
      pad.add(new THREE.Mesh(bodyGeo, gold));
      // glowing core seen through the d-pad and button holes
      // (two small planes inside the body, one behind the d-pad and one behind the face buttons)
      const coreGeo = new THREE.PlaneGeometry(0.42, 0.42);
      for (const [cx, cy] of [[351, 363], [694, 357]] as const) {
        const core = new THREE.Mesh(coreGeo, glow);
        core.position.set((cx - 512) * S, -(cy - 495) * S, 0);
        pad.add(core);
      }
      // thumbsticks: black chrome posts with gold caps
      const postGeo = new THREE.CylinderGeometry(0.16, 0.2, 0.3, 32);
      const capGeo = new THREE.CylinderGeometry(0.19, 0.17, 0.08, 40);
      for (const [x, y] of [stickL, stickR]) {
        const post = new THREE.Mesh(postGeo, blackChrome);
        post.rotation.x = Math.PI / 2;
        post.position.set(x, y, 0.32);
        const cap = new THREE.Mesh(capGeo, satinGold);
        cap.rotation.x = Math.PI / 2;
        cap.position.set(x, y, 0.48);
        pad.add(post, cap);
      }
      // a thin black-chrome face plate along the middle (touchpad)
      const touchGeo = new THREE.BoxGeometry(150 * S, 70 * S, 0.06);
      const touch = new THREE.Mesh(touchGeo, blackChrome);
      touch.position.set(0, (495 - 380) * S, 0.27);
      pad.add(touch);
      disposables.push(bodyGeo, coreGeo, postGeo, capGeo, touchGeo);

      const hero = new THREE.Group();
      hero.add(pad);
      // orbiting rings
      const ringGeoA = new THREE.TorusGeometry(2.25, 0.025, 16, 160);
      const ringGeoB = new THREE.TorusGeometry(2.6, 0.012, 12, 160);
      const ringA = new THREE.Mesh(ringGeoA, gold);
      const ringB = new THREE.Mesh(ringGeoB, satinGold);
      ringA.rotation.set(1.2, 0.25, 0);
      ringB.rotation.set(1.45, -0.4, 0.3);
      hero.add(ringA, ringB);
      // small gold "satellites" riding the rings
      const satGeo = new THREE.SphereGeometry(0.07, 24, 16);
      const sats = [0, 1, 2].map((i) => {
        const m = new THREE.Mesh(satGeo, glow);
        hero.add(m);
        return { m, ring: i === 1 ? ringB : ringA, r: i === 1 ? 2.6 : 2.25, phase: i * 2.1 };
      });
      // halo behind
      const haloTex = glowTexture(THREE, 'rgba(255,196,90,0.55)', 'rgba(255,160,40,0)');
      const haloMat = new THREE.SpriteMaterial({ map: haloTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.55 });
      const halo = new THREE.Sprite(haloMat);
      halo.scale.set(7.5, 7.5, 1);
      halo.position.z = -1.5;
      hero.add(halo);
      // The gold hero controller (and its rings) is no longer shown; it is built but not added to the scene.
      disposables.push(ringGeoA, ringGeoB, satGeo, haloTex, haloMat);

      /* ---------- hero cinema stage (wide screens): the hero video on a curved, gold-framed 3D screen, light beams
         from above and a mirror floor. The DOM video keeps playing (hidden) and feeds the texture. ---------- */
      const heroEl = document.querySelector<HTMLElement>('.gog-hero');
      const heroVideo = heroEl?.querySelector<HTMLVideoElement>('.gog-hero-media video') ?? null;
      const heroImgEl = heroEl?.querySelector<HTMLImageElement>('.gog-hero-media img') ?? null;
      const stage = new THREE.Group();
      const beams: Array<InstanceType<typeof THREE.Mesh>> = [];
      let screenMat: InstanceType<typeof THREE.MeshBasicMaterial> | null = null;
      const cinema = window.innerWidth >= 1024 && (navigator.hardwareConcurrency ?? 8) >= 2 && !!(heroVideo || heroImgEl);
      if (cinema) {
        let tex: Three.Texture;
        if (heroVideo) {
          tex = new THREE.VideoTexture(heroVideo);
          void heroVideo.play().catch(() => {});
        } else {
          tex = new THREE.Texture(heroImgEl!);
          if (heroImgEl!.complete) tex.needsUpdate = true;
          else heroImgEl!.addEventListener('load', () => (tex.needsUpdate = true), { once: true });
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        // seen from inside the cylinder the picture would be mirrored: flip it back
        tex.wrapS = THREE.RepeatWrapping;
        tex.repeat.x = -1;
        tex.offset.x = 1;
        const R = 13;
        const ARC = 1.22;
        const H = (R * ARC * 9) / 16;
        const scrGeo = new THREE.CylinderGeometry(R, R, H, 96, 1, true, Math.PI - ARC / 2, ARC);
        screenMat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, toneMapped: false, color: 0xdedede });
        const scr = new THREE.Mesh(scrGeo, screenMat);
        stage.add(scr);
        // gold frame: arcs along the top and bottom edges + two posts
        const arc = (y: number) => {
          const pts = Array.from({ length: 48 }, (_, k) => {
            const th = Math.PI - ARC / 2 + (ARC * k) / 47;
            return new THREE.Vector3(R * 0.995 * Math.sin(th), y, R * 0.995 * Math.cos(th));
          });
          return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 96, 0.07, 10, false);
        };
        const topG = arc(H / 2);
        const botG = arc(-H / 2);
        const postG = new THREE.CylinderGeometry(0.08, 0.08, H + 0.14, 12);
        stage.add(new THREE.Mesh(topG, gold), new THREE.Mesh(botG, gold));
        for (const th of [Math.PI - ARC / 2, Math.PI + ARC / 2]) {
          const post = new THREE.Mesh(postG, gold);
          post.position.set(R * 0.995 * Math.sin(th), 0, R * 0.995 * Math.cos(th));
          stage.add(post);
        }
        // glow spilling around the screen
        const spillTex = glowTexture(THREE, 'rgba(255,120,60,0.35)', 'rgba(255,80,40,0)');
        const spillMat = new THREE.SpriteMaterial({ map: spillTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.55 });
        const spill = new THREE.Sprite(spillMat);
        spill.scale.set(R * ARC * 1.7, H * 1.9, 1);
        spill.position.set(0, 0, -R - 0.5);
        stage.add(spill);
        // volumetric light beams from above
        const beamMat = new THREE.ShaderMaterial({
          transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
          uniforms: { uColor: { value: new THREE.Color(0xffc861) }, uTime: { value: 0 } },
          vertexShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
            void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
          fragmentShader: `varying vec2 vUv; varying vec3 vN; varying vec3 vV; uniform vec3 uColor; uniform float uTime;
            void main(){ float edge = pow(abs(dot(vN, vV)), 1.6); float along = pow(vUv.y, 1.8);
              float flick = 0.85 + 0.15 * sin(uTime * 2.0 + vUv.y * 6.0);
              gl_FragColor = vec4(uColor, edge * along * 0.32 * flick); }`,
        });
        const beamGeo = new THREE.CylinderGeometry(0.15, 2.6, 13, 40, 1, true);
        beamGeo.translate(0, -6.5, 0);
        for (const [x, z, rz] of [[-6, -8, 0.32], [0, -10, 0], [6, -8, -0.32]] as const) {
          const b = new THREE.Mesh(beamGeo, beamMat);
          b.position.set(x, H / 2 + 3.2, z);
          b.rotation.z = rz;
          b.userData = { rz, ph: x };
          stage.add(b);
          beams.push(b);
        }
        // mirror floor + a fade so the reflection melts into the page
        const floorY = -H / 2 - 0.9;
        const mirror = new Reflector(new THREE.PlaneGeometry(60, 40), {
          clipBias: 0.003, textureWidth: Math.round(window.innerWidth * 0.5), textureHeight: Math.round(window.innerHeight * 0.5), color: 0x8a7a5a,
        });
        mirror.rotation.x = -Math.PI / 2;
        mirror.position.set(0, floorY, -6);
        stage.add(mirror);
        const fadeMat = new THREE.ShaderMaterial({
          transparent: true, depthWrite: false,
          vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
          fragmentShader: `varying vec2 vUv; void main(){ vec2 c = vUv - vec2(0.5, 0.72); float d = length(c * vec2(1.0, 1.6));
            float a = smoothstep(0.12, 0.55, d); gl_FragColor = vec4(0.024, 0.02, 0.016, mix(0.35, 1.0, a)); }`,
        });
        const fade = new THREE.Mesh(new THREE.PlaneGeometry(60, 40), fadeMat);
        fade.rotation.x = -Math.PI / 2;
        fade.position.set(0, floorY + 0.01, -6);
        stage.add(fade);
        // gold grid lines on the floor
        const grid = new THREE.GridHelper(60, 40, 0xf6c453, 0xf6c453);
        const gm = grid.material as Three.LineBasicMaterial;
        gm.transparent = true;
        gm.opacity = 0.12;
        gm.blending = THREE.AdditiveBlending;
        grid.position.set(0, floorY + 0.02, -6);
        stage.add(grid);
        stage.position.set(0, 0, 3.5);
        scene.add(stage);
        heroEl?.classList.add('is-cinema');
        disposables.push(tex, scrGeo, screenMat, topG, botG, postG, spillTex, spillMat, beamMat, beamGeo, mirror.getRenderTarget(), mirror.geometry, fade.geometry, fadeMat, grid.geometry, gm);
      }

      /* ---------- floating shapes down the page ---------- */
      const geos = [
        new THREE.IcosahedronGeometry(0.55, 0),
        new THREE.OctahedronGeometry(0.55, 0),
        new THREE.TorusGeometry(0.42, 0.14, 24, 64),
        new THREE.TorusKnotGeometry(0.34, 0.11, small ? 80 : 140, 18),
        new THREE.DodecahedronGeometry(0.5, 0),
        new THREE.CapsuleGeometry(0.22, 0.6, 8, 24),
      ];
      disposables.push(...geos);
      const edgeGeos = geos.slice(0, 2).map((g) => new THREE.EdgesGeometry(g));
      disposables.push(...edgeGeos);
      const mats = [gold, glass, blackChrome, satinGold, glass, gold];
      const rand = rng(7);
      const FLOATERS = small ? 9 : 20;
      const floaters = Array.from({ length: FLOATERS }, (_, i) => {
        const gi = i % geos.length;
        const mesh = new THREE.Mesh(geos[gi]!, mats[(i * 5) % mats.length]!);
        const g = new THREE.Group();
        g.add(mesh);
        if (gi < 2 && i % 3 === 0) {
          const e = new THREE.LineSegments(edgeGeos[gi]!, edgeMat);
          e.scale.setScalar(1.25);
          g.add(e);
        }
        const z = -1 - rand() * 7; // depth: deeper ones drift past slower
        const side = i % 2 ? 1 : -1;
        const s = 0.55 + rand() * 0.9;
        g.scale.setScalar(s);
        g.userData = {
          // fraction of the page height where it lives, side of the screen, depth
          f: 0.2 + (i / FLOATERS) * 0.8 + rand() * 0.04,
          xf: side * (0.4 + rand() * 0.14),
          z,
          spin: new THREE.Vector3((rand() - 0.5) * 0.6, (rand() - 0.5) * 0.8, (rand() - 0.5) * 0.4),
          bob: rand() * Math.PI * 2,
        };
        scene.add(g);
        return g;
      });

      /* ---------- gold dust ---------- */
      const DUST = small ? 450 : 1400;
      const dPos = new Float32Array(DUST * 3);
      const dSeed = new Float32Array(DUST);
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute('position', new THREE.BufferAttribute(dPos, 3));
      const dustTex = glowTexture(THREE, 'rgba(255,214,130,0.9)', 'rgba(255,170,40,0)');
      const dustMat = new THREE.PointsMaterial({ size: small ? 0.09 : 0.075, map: dustTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.85 });
      const dust = new THREE.Points(dustGeo, dustMat);
      scene.add(dust);
      disposables.push(dustGeo, dustTex, dustMat);

      /* ---------- layout: page height → world ---------- */
      let pageH = 1; // world units
      const layout = () => {
        const w = window.innerWidth;
        const h = window.innerHeight;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        viewH = 2 * Math.tan((FOV * Math.PI) / 360) * CAM_Z;
        viewW = viewH * camera.aspect;
        unitsPerPx = viewH / h;
        pageH = Math.max(document.documentElement.scrollHeight, h) * unitsPerPx;
        // hero controller: right of the headline on wide screens, over the top video on phones
        const narrow = w < 768;
        const sc = narrow ? Math.min(0.55, viewW / 8.4) : Math.min(1, viewW / 11.5);
        hero.scale.setScalar(sc);
        hero.userData = { x: narrow ? viewW * 0.18 : viewW * (cinema ? 0.2 : 0.23), y: narrow ? viewH * 0.27 : viewH * (cinema ? -0.04 : 0.02) };
        if (cinema) stage.userData = { x: viewW * 0.08, y: viewH * 0.02 };
        const r = rng(11);
        for (let i = 0; i < DUST; i++) {
          dPos[i * 3] = (r() - 0.5) * viewW * 1.4;
          dPos[i * 3 + 1] = viewH * 0.6 - r() * (pageH + viewH);
          dPos[i * 3 + 2] = -8 + r() * 11;
          dSeed[i] = r() * 100;
        }
        dustGeo.attributes.position!.needsUpdate = true;
        dustGeo.computeBoundingSphere();
      };
      layout();
      window.addEventListener('resize', layout);
      const ro = new ResizeObserver(() => layout());
      ro.observe(document.body);

      /* ---------- pointer & scroll ---------- */
      const ptr = { x: 0, y: 0, sx: 0, sy: 0 };
      const rootStyle = document.documentElement.style;
      const onMove = (e: PointerEvent) => {
        ptr.x = e.clientX / window.innerWidth - 0.5;
        ptr.y = e.clientY / window.innerHeight - 0.5;
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      let scrollPx = window.scrollY;
      let smoothScroll = scrollPx;
      const onScroll = () => (scrollPx = window.scrollY);
      window.addEventListener('scroll', onScroll, { passive: true });

      const clock = new THREE.Clock();
      let ready = false;
      const tick = () => {
        const dt = Math.min(clock.getDelta(), 0.05);
        const t = clock.elapsedTime;
        ptr.sx += (ptr.x - ptr.sx) * 0.06;
        ptr.sy += (ptr.y - ptr.sy) * 0.06;
        rootStyle.setProperty('--px', ptr.sx.toFixed(3));
        rootStyle.setProperty('--py', ptr.sy.toFixed(3));
        smoothScroll += (scrollPx - smoothScroll) * 0.14;
        const camY = -smoothScroll * unitsPerPx;
        const intro = Math.min(1, t / 2.6);
        const dolly = (1 - Math.pow(1 - intro, 3)) ; // ease-out
        camera.position.set(ptr.sx * 0.9 + (1 - dolly) * -3, camY - ptr.sy * 0.5 + (1 - dolly) * 1.5, CAM_Z + (1 - dolly) * 9);
        camera.lookAt(ptr.sx * 0.3, camY, 0);

        // hero controller: idle float, turns to the pointer, spins and sinks back as the page scrolls
        const hu = hero.userData as { x: number; y: number };
        const away = Math.min(1, smoothScroll / window.innerHeight);
        hero.position.set(hu.x + away * 0.6, hu.y + Math.sin(t * 1.1) * 0.12 - away * 1.2, -away * 3);
        pad.rotation.set(-0.15 + ptr.sy * 0.6 + Math.sin(t * 0.7) * 0.06, -0.45 + ptr.sx * 0.9 + away * 2.4, 0.06 + Math.sin(t * 0.5) * 0.05);
        ringA.rotation.z += dt * 0.35;
        ringB.rotation.z -= dt * 0.22;
        for (const s of sats) {
          const a = t * 0.8 + s.phase;
          s.m.position.set(Math.cos(a) * s.r, Math.sin(a) * s.r, 0).applyEuler(s.ring.rotation);
        }
        haloMat.opacity = 0.45 + Math.sin(t * 1.6) * 0.1;
        hero.visible = away < 0.999;

        for (const g of floaters) {
          const u = g.userData as { f: number; xf: number; z: number; spin: Three.Vector3; bob: number };
          g.position.set(u.xf * viewW, -u.f * pageH + Math.sin(t * 0.6 + u.bob) * 0.25, u.z);
          g.rotation.x += u.spin.x * dt;
          g.rotation.y += u.spin.y * dt;
          g.rotation.z += u.spin.z * dt;
        }
        dust.rotation.y = Math.sin(t * 0.05) * 0.05;
        dust.position.y = Math.sin(t * 0.3) * 0.1;
        dustMat.opacity = 0.7 + Math.sin(t * 2.1) * 0.12;
        rim.intensity = 36 + Math.sin(t * 1.3) * 6;
        for (const b of beams) {
          const u = b.userData as { rz: number; ph: number };
          b.rotation.z = u.rz + Math.sin(t * 0.5 + u.ph) * 0.08;
        }
        if (beams[0]) ((beams[0].material as Three.ShaderMaterial).uniforms.uTime!.value = t);
        if (cinema) {
          // the stage flies back and up into the dark as the visitor scrolls past the hero
          const su = stage.userData as { x: number; y: number };
          const fly = Math.min(1, smoothScroll / (window.innerHeight * 0.85));
          const e = fly * fly;
          stage.position.set(su.x, su.y + e * viewH * 0.55, 3.5 - e * 26);
          stage.visible = fly < 0.999;
        }

        renderer.render(scene, camera);
        if (!ready) {
          ready = true;
          el.classList.add('is-on');
        }
      };
      const onVisibility = () => {
        if (document.hidden) renderer.setAnimationLoop(null);
        else {
          clock.getDelta();
          renderer.setAnimationLoop(tick);
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      renderer.setAnimationLoop(tick);

      cleanup = () => {
        renderer.setAnimationLoop(null);
        window.removeEventListener('resize', layout);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('scroll', onScroll);
        document.removeEventListener('visibilitychange', onVisibility);
        ro.disconnect();
        rootStyle.removeProperty('--px');
        rootStyle.removeProperty('--py');
        heroEl?.classList.remove('is-cinema');
        disposables.forEach((d) => d.dispose());
        renderer.dispose();
        renderer.domElement.remove();
      };
    });

    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  return <div ref={host} className="g3d" aria-hidden="true" />;
}
