import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type * as Three from 'three';
import { can3D, getViewMode, setViewMode } from '../../lib/view-mode.js';
import { adaptiveResolution } from './adaptive.js';
import { controllerShape, glowTexture } from './GoldScene3D.js';

/**
 * FULL 3D GAME WORLD for the home page.
 *
 * Scrolling no longer moves a flat page: it flies a camera through one continuous 3D arena (three.js WebGL + real DOM
 * panels placed in the same 3D space with CSS3DRenderer):
 *   1. Lobby — a game main menu (the hero headline + menu) beside a giant holo-screen playing the hero video and the
 *      floating gold controller;
 *   2. Station pods — one 3D gaming pod per station (platform, desk, chair, monitor playing that game's clip) with a
 *      floating tag (name, console, price, Book button); the camera visits them one by one;
 *   3. Holo-panels — the page's own sections (games, pricing, facilities, offers, FAQ …) float in the world as glass
 *      HUD panels. Each is read face-on at 1:1 pixel scale (crisp, fully clickable), then the camera swoops through a
 *      gold gate to the next one;
 *   4. Finale — a spinning gold portal with the "Book your slot" call to action, then the normal footer.
 * Plus a game-style loading screen and a checkpoint HUD (click to jump, or switch to the classic page).
 *
 * The server still renders the normal page (SEO, no-JS, "reduce motion", no WebGL, or a visitor who picks "Classic
 * view"): the world only starts in the browser, moves those section nodes into the 3D space, and puts every node back
 * where it was before React unmounts the page.
 */

export type WorldStation = { id: string; name: string; console: string; price: string; video: string | null; poster: string | null };
type Checkpoint = { label: string; at: number };

const FOV = 50;
const D = 10; // reading distance (world units) at which 1 CSS px = 1 screen px

/** The world runs only when the visitor chose the 3D view (classic is the default). `?view=3d` also opens it. */
function eligible(): boolean {
  if (typeof window === 'undefined' || !can3D()) return false;
  const q = new URLSearchParams(window.location.search).get('view');
  if (q === 'classic') return false;
  return q === '3d' || getViewMode() === '3d';
}

export function GameWorld({ children, stations, eyebrow, ctaTitle, menu }: {
  children: ReactNode;
  stations: WorldStation[];
  eyebrow?: string;
  ctaTitle: string;
  menu: Array<{ label: string; href: string }>;
}) {
  const [on, setOn] = useState(false);
  const [ready, setReady] = useState(false);
  const [load, setLoad] = useState(0);
  const [cps, setCps] = useState<Checkpoint[]>([]);
  const [active, setActive] = useState(0);
  const [spacer, setSpacer] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const srcRef = useRef<HTMLDivElement>(null);
  const progRef = useRef<HTMLSpanElement>(null);
  const restoreRef = useRef<() => void>(() => {});

  // Decide before any child effect runs (GoldScene3D / ExperienceStory read data-world).
  useLayoutEffect(() => {
    if (!eligible()) return;
    document.documentElement.dataset.world = '1';
    setOn(true);
    return () => {
      // put every moved node back before React removes the page
      restoreRef.current();
      delete document.documentElement.dataset.world;
    };
  }, []);

  useEffect(() => {
    if (!on) return;
    const stageEl = stageRef.current;
    const srcEl = srcRef.current;
    if (!stageEl || !srcEl) return;
    let disposed = false;
    let cleanup = () => {};

    /* ---------- move the page's DOM into world panels (restored on cleanup) ---------- */
    const moves: Array<{ node: Node; parent: Node; next: Node | null }> = [];
    const moveInto = (node: Element, into: Element) => {
      moves.push({ node, parent: node.parentNode!, next: node.nextSibling });
      into.appendChild(node);
    };
    const restore = () => {
      for (const m of moves.reverse()) {
        try {
          m.parent.insertBefore(m.node, m.next && m.next.parentNode === m.parent ? m.next : null);
        } catch {
          /* parent gone */
        }
      }
      moves.length = 0;
    };
    restoreRef.current = restore;

    const main = document.querySelector<HTMLElement>('main.gog');
    const lobby = srcEl.querySelector<HTMLElement>('[data-gw="lobby"]')!;
    const finale = srcEl.querySelector<HTMLElement>('[data-gw="finale"]')!;
    const tags = Array.from(srcEl.querySelectorAll<HTMLElement>('[data-gw-tag]'));
    const heroCopy = main?.querySelector('.gog-hero-copy');
    if (heroCopy) moveInto(heroCopy, lobby.querySelector('[data-gw-slot="hero"]')!);
    const heroVideoSrc = main?.querySelector<HTMLVideoElement>('.gog-hero-media video')?.currentSrc || main?.querySelector<HTMLVideoElement>('.gog-hero-media video')?.getAttribute('src') || null;
    const heroImgSrc = main?.querySelector<HTMLImageElement>('.gog-hero-media img')?.currentSrc ?? null;

    // the page's own sections become holo-panels (setups → 3D pods, arena/ribbons/hero are replaced by the world)
    const skip = new Set(['setups']);
    const sections = Array.from(main?.querySelectorAll<HTMLElement>(':scope > section') ?? []).filter(
      (s) => !s.classList.contains('gog-hero') && !s.classList.contains('ar3') && !skip.has(s.id),
    );
    const panels: Array<{ el: HTMLElement; label: string }> = [];
    sections.forEach((sec, i) => {
      const label = (sec.querySelector('h2')?.textContent ?? sec.getAttribute('aria-label') ?? 'Section').replace(/\s+/g, ' ').trim();
      const wrap = document.createElement('div');
      wrap.className = 'gw-panel gw-holo';
      wrap.innerHTML = `<span class="gw-corner tl"></span><span class="gw-corner tr"></span><span class="gw-corner bl"></span><span class="gw-corner br"></span><div class="gw-bar"><span class="gw-bar-id">// ${String(i + 3).padStart(2, '0')}</span><span class="gw-bar-label"></span><span class="gw-bar-live">LIVE</span></div><div class="gw-body"></div><span class="gw-scan" aria-hidden="true"></span>`;
      wrap.querySelector('.gw-bar-label')!.textContent = label;
      wrap.querySelector('.gw-bar')!.setAttribute('aria-hidden', 'true');
      sec.classList.add('is-visible');
      moveInto(sec, wrap.querySelector('.gw-body')!);
      panels.push({ el: wrap, label });
    });

    void Promise.all([
      import('three'),
      import('three/examples/jsm/environments/RoomEnvironment.js'),
      import('three/examples/jsm/renderers/CSS3DRenderer.js'),
    ]).then(([THREE, { RoomEnvironment }, { CSS3DRenderer, CSS3DObject }]) => {
      if (disposed) return;
      let gl: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        gl = new THREE.WebGLRenderer({ antialias: window.devicePixelRatio < 1.5, powerPreference: 'high-performance' });
      } catch {
        restore();
        delete document.documentElement.dataset.world;
        setOn(false);
        return;
      }
      const small = window.innerWidth < 768;
      const dpr = Math.min(window.devicePixelRatio, small ? 1.25 : 1.35);
      const res = adaptiveResolution(gl, { max: dpr, min: Math.min(dpr, 0.6) });
      gl.toneMapping = THREE.ACESFilmicToneMapping;
      gl.outputColorSpace = THREE.SRGBColorSpace;
      gl.setClearColor(0x04050a, 1);
      gl.domElement.className = 'gw-gl';
      gl.domElement.setAttribute('aria-hidden', 'true');
      stageEl.appendChild(gl.domElement);
      const css = new CSS3DRenderer();
      css.domElement.className = 'gw-css';
      stageEl.appendChild(css.domElement);

      const disposables: Array<{ dispose(): void }> = [];
      const scene = new THREE.Scene();
      const cssScene = new THREE.Scene();
      scene.fog = new THREE.FogExp2(0x04050a, 0.016);
      const pmrem = new THREE.PMREMGenerator(gl);
      const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = env;
      disposables.push(env, pmrem);
      const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
      const manager = new THREE.LoadingManager();
      let loadedFrac = 0;
      manager.onProgress = (_u, l, t) => (loadedFrac = t ? l / t : 1);
      const texLoader = new THREE.TextureLoader(manager);

      /* ---------- materials ---------- */
      const gold = new THREE.MeshPhysicalMaterial({ color: 0xf5b848, metalness: 1, roughness: 0.16, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.5 });
      const chrome = new THREE.MeshPhysicalMaterial({ color: 0x15171d, metalness: 0.9, roughness: 0.22, clearcoat: 1, envMapIntensity: 1.2 });
      const leather = new THREE.MeshPhysicalMaterial({ color: 0x121014, metalness: 0.1, roughness: 0.55, sheen: 1, sheenColor: new THREE.Color(0x553311) });
      const glowGold = new THREE.MeshBasicMaterial({ color: 0xffc04d });
      const glowCyan = new THREE.MeshBasicMaterial({ color: 0x38e1ff });
      disposables.push(gold, chrome, leather, glowGold, glowCyan);
      scene.add(new THREE.HemisphereLight(0x8fb8ff, 0x1a1206, 0.6));
      const key = new THREE.DirectionalLight(0xffe2a8, 1.6);
      key.position.set(-6, 10, 8);
      scene.add(key);

      /* ---------- sky dome + stars ---------- */
      const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `varying vec3 vP; void main(){ float h = vP.y;
          vec3 top = vec3(0.01,0.015,0.04); vec3 hor = vec3(0.10,0.06,0.03); vec3 cyan = vec3(0.0,0.12,0.16);
          vec3 c = mix(hor, top, smoothstep(-0.05, 0.45, h)); c += cyan * exp(-abs(h) * 9.0) * 0.6;
          gl_FragColor = vec4(c, 1.0); }`,
      });
      const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), skyMat);
      scene.add(sky);
      const STARS = small ? 400 : 800;
      const sp = new Float32Array(STARS * 3);
      for (let i = 0; i < STARS; i++) {
        const th = Math.random() * Math.PI * 2;
        const ph = Math.acos(Math.random() * 0.9);
        sp[i * 3] = 260 * Math.sin(ph) * Math.cos(th);
        sp[i * 3 + 1] = 260 * Math.cos(ph);
        sp[i * 3 + 2] = 260 * Math.sin(ph) * Math.sin(th);
      }
      const starGeo = new THREE.BufferGeometry();
      starGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
      const starTex = glowTexture(THREE, 'rgba(200,230,255,0.9)', 'rgba(120,200,255,0)');
      const starMat = new THREE.PointsMaterial({ size: 1.4, map: starTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      const stars = new THREE.Points(starGeo, starMat);
      scene.add(stars);
      disposables.push(sky.geometry, skyMat, starGeo, starTex, starMat);

      /* ---------- infinite holo floor ---------- */
      const FLOOR = -5;
      const floorMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false,
        uniforms: { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 } },
        vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: `varying vec3 vW; uniform vec3 uCam; uniform float uTime;
          float grid(vec2 p, float s, float w){ vec2 g = abs(fract(p / s - 0.5) - 0.5) * s; vec2 d = fwidth(p); vec2 l = 1.0 - smoothstep(vec2(0.0), d * w, g); return max(l.x, l.y); }
          void main(){
            float minor = grid(vW.xz, 2.0, 1.2);
            float major = grid(vW.xz, 10.0, 1.8);
            float dist = length(vW.xz - uCam.xz);
            float fade = exp(-dist * 0.028);
            float pulse = 0.5 + 0.5 * sin(dist * 0.35 - uTime * 2.2);
            vec3 col = vec3(0.13, 0.75, 0.95) * minor * 0.35 + vec3(1.0, 0.75, 0.3) * major * (0.55 + 0.45 * pulse);
            float a = (minor * 0.35 + major * 0.9) * fade;
            gl_FragColor = vec4(col, a);
          }`,
      });
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = FLOOR;
      scene.add(floor);
      const floorBase = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), new THREE.MeshBasicMaterial({ color: 0x05060b }));
      floorBase.rotation.x = -Math.PI / 2;
      floorBase.position.y = FLOOR - 0.02;
      scene.add(floorBase);
      disposables.push(floor.geometry, floorMat, floorBase.geometry, floorBase.material as Three.Material);

      /* ---------- shared pieces ---------- */
      const haloTex = glowTexture(THREE, 'rgba(255,196,90,0.55)', 'rgba(255,160,40,0)');
      const cyanTex = glowTexture(THREE, 'rgba(80,220,255,0.55)', 'rgba(40,180,255,0)');
      disposables.push(haloTex, cyanTex);
      const sprite = (tex: Three.Texture, size: number, opacity = 0.7) => {
        const m = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity });
        disposables.push(m);
        const s = new THREE.Sprite(m);
        s.scale.set(size, size, 1);
        return s;
      };
      const spinners: Array<{ o: Three.Object3D; axis: 'x' | 'y' | 'z'; speed: number }> = [];
      const videos: Array<{ v: HTMLVideoElement; at: Three.Vector3; tex: Three.VideoTexture; mat: Three.MeshBasicMaterial; started: boolean }> = [];
      const makeVideo = (src: string, at: Three.Vector3, mat: Three.MeshBasicMaterial) => {
        const v = document.createElement('video');
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        v.crossOrigin = 'anonymous';
        v.preload = 'none';
        v.dataset.src = src;
        const tex = new THREE.VideoTexture(v);
        tex.colorSpace = THREE.SRGBColorSpace;
        disposables.push(tex);
        videos.push({ v, at, tex, mat, started: false });
      };
      const posterMat = (url: string | null, color = 0xffffff) => {
        const m = new THREE.MeshBasicMaterial({ color, toneMapped: false });
        if (url) {
          const t = texLoader.load(url);
          t.colorSpace = THREE.SRGBColorSpace;
          m.map = t;
          disposables.push(t);
        }
        disposables.push(m);
        return m;
      };

      /* ---------- lobby: holo-screen with the hero video + gold controller ---------- */
      const lobbyGroup = new THREE.Group();
      scene.add(lobbyGroup);
      const R = 16;
      const ARC = 1.0;
      const SH = (R * ARC * 9) / 16;
      const screenGeo = new THREE.CylinderGeometry(R, R, SH, 80, 1, true, Math.PI - ARC / 2, ARC);
      const heroPoster = main?.querySelector<HTMLVideoElement>('.gog-hero-media video')?.poster || heroImgSrc;
      const screenMat = posterMat(heroPoster ?? null, 0xd8d8d8);
      if (screenMat.map) {
        screenMat.map.wrapS = THREE.RepeatWrapping;
        screenMat.map.repeat.x = -1;
        screenMat.map.offset.x = 1;
      }
      screenMat.side = THREE.BackSide;
      const screen = new THREE.Mesh(screenGeo, screenMat);
      lobbyGroup.add(screen);
      disposables.push(screenGeo);
      const arcTube = (y: number) => {
        const pts = Array.from({ length: 40 }, (_, k) => {
          const th = Math.PI - ARC / 2 + (ARC * k) / 39;
          return new THREE.Vector3(R * 0.995 * Math.sin(th), y, R * 0.995 * Math.cos(th));
        });
        const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 0.09, 10, false);
        disposables.push(g);
        return new THREE.Mesh(g, gold);
      };
      lobbyGroup.add(arcTube(SH / 2), arcTube(-SH / 2));
      const spill = sprite(haloTex, R * 1.8, 0.4);
      spill.position.set(0, 0, -R - 1);
      lobbyGroup.add(spill);
      if (heroVideoSrc) makeVideo(heroVideoSrc, new THREE.Vector3(0, 0, -8), screenMat);

      const { shape, stickL, stickR } = controllerShape(THREE);
      const padGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.34, bevelEnabled: true, bevelThickness: 0.09, bevelSize: 0.06, bevelSegments: 5, curveSegments: 28 });
      padGeo.center();
      const capGeo = new THREE.CylinderGeometry(0.19, 0.17, 0.1, 32);
      disposables.push(padGeo, capGeo);
      const pad = new THREE.Group();
      pad.add(new THREE.Mesh(padGeo, gold));
      for (const [x, y] of [stickL, stickR]) {
        const c = new THREE.Mesh(capGeo, chrome);
        c.rotation.x = Math.PI / 2;
        c.position.set(x, y, 0.32);
        pad.add(c);
      }
      const padWrap = new THREE.Group();
      padWrap.add(pad);
      const ringGeo = new THREE.TorusGeometry(2.3, 0.03, 12, 140);
      disposables.push(ringGeo);
      const r1 = new THREE.Mesh(ringGeo, gold);
      const r2 = new THREE.Mesh(ringGeo, glowCyan);
      r1.rotation.set(1.2, 0.3, 0);
      r2.rotation.set(1.5, -0.5, 0.2);
      r2.scale.setScalar(1.15);
      padWrap.add(r1, r2, sprite(haloTex, 7, 0.45));
      spinners.push({ o: r1, axis: 'z', speed: 0.4 }, { o: r2, axis: 'z', speed: -0.25 });
      // The gold controller (and its rings) is no longer shown in the lobby; it is built but not added to the scene.

      /* ---------- station pods ---------- */
      const boxG = (w: number, h: number, d: number) => {
        const g = new THREE.BoxGeometry(w, h, d);
        disposables.push(g);
        return g;
      };
      const platG = new THREE.CylinderGeometry(2.6, 2.8, 0.35, 56);
      const ringG = new THREE.TorusGeometry(2.7, 0.05, 10, 96);
      const poleG = new THREE.CylinderGeometry(0.07, 0.07, 0.8, 12);
      const discG = new THREE.CylinderGeometry(0.5, 0.55, 0.08, 24);
      disposables.push(platG, ringG, poleG, discG);
      const pods: Array<{ g: Three.Group; ring: Three.Mesh }> = stations.map((st) => {
        const g = new THREE.Group();
        const plat = new THREE.Mesh(platG, chrome);
        plat.position.y = FLOOR + 0.18;
        const ring = new THREE.Mesh(ringG, glowGold);
        ring.rotation.x = Math.PI / 2;
        ring.position.y = FLOOR + 0.37;
        const glow = sprite(haloTex, 7, 0.35);
        glow.position.y = FLOOR + 0.6;
        const base = FLOOR + 0.35;
        const desk = new THREE.Mesh(boxG(3.4, 0.12, 1.2), chrome);
        desk.position.set(0, base + 1.25, -0.5);
        const legL = new THREE.Mesh(boxG(0.1, 1.25, 1.0), chrome);
        legL.position.set(-1.55, base + 0.62, -0.5);
        const legR = legL.clone();
        legR.position.x = 1.55;
        const mon = new THREE.Mesh(boxG(3.2, 1.85, 0.1), chrome);
        mon.position.set(0, base + 2.55, -0.85);
        const scrMat = posterMat(st.poster, 0xe6e6e6);
        const scr = new THREE.Mesh(new THREE.PlaneGeometry(3.04, 1.71), scrMat);
        disposables.push(scr.geometry);
        scr.position.set(0, base + 2.55, -0.79);
        const monGlow = sprite(cyanTex, 5, 0.35);
        monGlow.position.set(0, base + 2.55, -1.1);
        const stand = new THREE.Mesh(boxG(0.18, 0.45, 0.12), chrome);
        stand.position.set(0, base + 1.5, -0.9);
        // gaming chair (seat, back with gold piping, arms, pole and base)
        const chair = new THREE.Group();
        const seat = new THREE.Mesh(boxG(1.0, 0.2, 0.95), leather);
        seat.position.set(0, base + 1.0, 0.9);
        const back = new THREE.Mesh(boxG(1.0, 1.55, 0.18), leather);
        back.position.set(0, base + 1.85, 1.38);
        back.rotation.x = 0.14;
        const pipe = new THREE.Mesh(boxG(1.04, 0.05, 0.2), glowGold);
        pipe.position.set(0, base + 2.55, 1.47);
        pipe.rotation.x = 0.14;
        const stripe = new THREE.Mesh(boxG(0.08, 1.4, 0.2), glowGold);
        stripe.position.set(0, base + 1.85, 1.39);
        stripe.rotation.x = 0.14;
        const armL = new THREE.Mesh(boxG(0.1, 0.3, 0.7), chrome);
        armL.position.set(-0.55, base + 1.22, 0.95);
        const armR = armL.clone();
        armR.position.x = 0.55;
        const pole = new THREE.Mesh(poleG, chrome);
        pole.position.set(0, base + 0.5, 0.95);
        const disc = new THREE.Mesh(discG, chrome);
        disc.position.set(0, base + 0.08, 0.95);
        chair.add(seat, back, pipe, stripe, armL, armR, pole, disc);
        g.add(plat, ring, glow, desk, legL, legR, mon, scr, monGlow, stand, chair);
        scene.add(g);
        if (st.video) makeVideo(st.video, new THREE.Vector3(), scrMat);
        return { g, ring };
      });

      /* ---------- gates, pillars, finale portal ---------- */
      const gateG = new THREE.TorusGeometry(5.6, 0.16, 16, 120);
      const gateInnerG = new THREE.TorusGeometry(5.1, 0.03, 8, 120);
      const gateArcG = new THREE.TorusGeometry(6.2, 0.06, 8, 60, Math.PI * 0.6);
      disposables.push(gateG, gateInnerG, gateArcG);
      const makeGate = () => {
        const g = new THREE.Group();
        g.add(new THREE.Mesh(gateG, gold));
        g.add(new THREE.Mesh(gateInnerG, glowCyan));
        const a1 = new THREE.Mesh(gateArcG, glowGold);
        const a2 = new THREE.Mesh(gateArcG, glowGold);
        a2.rotation.z = Math.PI;
        const arcs = new THREE.Group();
        arcs.add(a1, a2);
        g.add(arcs);
        spinners.push({ o: arcs, axis: 'z', speed: 0.6 });
        scene.add(g);
        return g;
      };
      const pillarG = new THREE.BoxGeometry(0.22, 26, 0.22);
      disposables.push(pillarG);
      const pillars: Three.Mesh[] = [];
      const portal = new THREE.Group();
      const portalRing = new THREE.Mesh(new THREE.TorusGeometry(8, 0.35, 24, 160), gold);
      const vortexMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 } },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `varying vec2 vUv; uniform float uTime;
          void main(){ vec2 c = vUv - 0.5; float r = length(c) * 2.0; if (r > 1.0) discard; float a = atan(c.y, c.x);
            float sw = sin(a * 6.0 + r * 14.0 - uTime * 3.0) * 0.5 + 0.5;
            vec3 col = mix(vec3(1.0, 0.72, 0.25), vec3(0.2, 0.85, 1.0), sw * r);
            float alpha = (0.15 + 0.55 * sw) * smoothstep(1.0, 0.6, r) * (0.35 + r);
            gl_FragColor = vec4(col, alpha * 0.6); }`,
      });
      const vortex = new THREE.Mesh(new THREE.CircleGeometry(7.8, 96), vortexMat);
      portal.add(portalRing, vortex, sprite(haloTex, 30, 0.5));
      scene.add(portal);
      disposables.push(portalRing.geometry, vortex.geometry, vortexMat);

      /* ---------- particles along the route ---------- */
      const DUST = small ? 400 : 900;
      const dp = new Float32Array(DUST * 3);
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute('position', new THREE.BufferAttribute(dp, 3));
      const dustMat = new THREE.PointsMaterial({ size: 0.12, map: haloTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.8 });
      scene.add(new THREE.Points(dustGeo, dustMat));
      disposables.push(dustGeo, dustMat);

      /* ---------- CSS3D objects ---------- */
      const cssLobby = new CSS3DObject(lobby);
      const cssFinale = new CSS3DObject(finale);
      const cssPanels = panels.map((p) => new CSS3DObject(p.el));
      const cssTags = tags.map((t) => new CSS3DObject(t));
      const allCss = [cssLobby, ...cssTags, ...cssPanels, cssFinale];
      allCss.forEach((o) => {
        o.element.removeAttribute('hidden');
        cssScene.add(o);
      });

      /* ---------- route (camera keyframes) ---------- */
      type Key = { pos: Three.Vector3; tgt: Three.Vector3; hold: number; label?: string; obj?: InstanceType<typeof CSS3DObject> };
      type Tr = { len: number; kind: 'linear' | 'curve'; ctrl?: Three.Vector3; gate?: Three.Group };
      let keys: Key[] = [];
      let cpAt: number[] = [];
      let trs: Tr[] = [];
      let total = 0;
      const gates: Three.Group[] = [];
      let sScale = 0.01;
      let visH = 1;
      let visW = 1;

      const layout = () => {
        const w = window.innerWidth;
        const h = window.innerHeight;
        gl.setSize(w, h, false);
        css.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        visH = 2 * D * Math.tan((FOV * Math.PI) / 360);
        visW = visH * camera.aspect;
        sScale = visH / h; // 1 CSS px = 1 screen px at distance D
        const narrow = w < 768;
        const headerPx = 76;
        const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
        keys = [];
        trs = [];

        // 1) lobby: panel on the left (centred on phones), holo-screen + controller on the right
        allCss.forEach((o) => o.scale.setScalar(sScale));
        const lobbyW = lobby.offsetWidth * sScale;
        const lobbyH = lobby.offsetHeight * sScale;
        const lobbyX = narrow ? 0 : -visW / 2 + lobbyW / 2 + visW * 0.05;
        const lobbyY = narrow ? -visH / 2 + lobbyH / 2 + 0.4 : Math.min(-(headerPx * sScale) / 2, visH / 2 - headerPx * sScale - 0.25 - lobbyH / 2);
        cssLobby.position.set(lobbyX, lobbyY, 0);
        cssLobby.rotation.set(0, 0, 0);
        lobbyGroup.position.set(narrow ? 0 : visW * 0.2, narrow ? 2.4 : 0.4, -4);
        lobbyGroup.scale.setScalar(narrow ? 0.55 : 0.85);
        padWrap.position.set(narrow ? 1.6 : visW * 0.22, narrow ? visH * 0.3 : -0.4, narrow ? 2 : 2.5);
        padWrap.scale.setScalar(narrow ? 0.55 : 1.05);
        keys.push({ pos: V(0, 0, D), tgt: V(0, 0, 0), hold: h * 0.35, label: 'Lobby' });

        // 2) station pods down a corridor, visited one by one
        let z = -34;
        pods.forEach((p, i) => {
          const side = i % 2 ? -1 : 1;
          const px = side * (narrow ? 3.2 : 5.5);
          const pz = z - i * 13;
          p.g.position.set(px, 0, pz);
          p.g.rotation.y = side > 0 ? -0.75 : 0.75; // monitor turned towards the approaching camera
          const tag = cssTags[i]!;
          tag.position.set(px + side * (narrow ? 0.2 : 3.4), FLOOR + (narrow ? 7.2 : 6.2), pz - 1.2);
          tag.rotation.set(0, side > 0 ? -0.5 : 0.5, 0);
          tag.scale.setScalar(sScale * (narrow ? 0.75 : 0.8));
          const look = V(px * (narrow ? 0.6 : 0.9), -0.2, pz);
          const cam = V(px * 0.15, 0.6, pz + (narrow ? 12 : 10.5));
          keys.push({ pos: cam, tgt: look, hold: h * 0.3, label: i === 0 ? 'Stations' : undefined, obj: tag });
          const vid = videos.find((v) => v.mat === (p.g.children[7] as Three.Mesh).material);
          if (vid) vid.at.set(px, 0, pz);
        });
        z = z - Math.max(0, pods.length - 1) * 13 - 30;

        // 3) holo-panels, alternating sides, each read face-on at 1:1
        cssPanels.forEach((o, i) => {
          const side = i % 2 ? -1 : 1;
          const ry = side * -0.32;
          const n = V(Math.sin(ry), 0, Math.cos(ry));
          const c = V(side * 9, 0, z - i * 40);
          o.position.copy(c);
          o.rotation.set(0, ry, 0);
          const H = panels[i]!.el.offsetHeight * sScale;
          const topY = H / 2 - visH / 2 + headerPx * sScale + 0.3;
          const botY = -H / 2 + visH / 2 - 0.4;
          const label = panels[i]!.label;
          if (topY <= botY + 0.01) {
            const y = (topY + botY) / 2 > 0 ? 0 : (topY + botY) / 2;
            keys.push({ pos: c.clone().addScaledVector(n, D).setY(y), tgt: c.clone().setY(y), hold: h * 0.45, label, obj: o });
          } else {
            keys.push({ pos: c.clone().addScaledVector(n, D).setY(topY), tgt: c.clone().setY(topY), hold: h * 0.15, label, obj: o });
            keys.push({ pos: c.clone().addScaledVector(n, D).setY(botY), tgt: c.clone().setY(botY), hold: h * 0.2, obj: o });
          }
        });
        z = z - Math.max(0, cssPanels.length - 1) * 40 - 46;

        // 4) finale portal + call to action
        portal.position.set(0, 0, z - 1);
        cssFinale.position.set(0, 0, z);
        cssFinale.rotation.set(0, 0, 0);
        keys.push({ pos: V(0, 0, z + D * 1.25), tgt: V(0, 0, z), hold: h * 0.5, label: 'Book', obj: cssFinale });

        // transitions: same-panel pans are linear 1:1 scrolls; everything else swoops through a gate
        gates.forEach((g) => scene.remove(g));
        let gi = 0;
        for (let i = 0; i < keys.length - 1; i++) {
          const a = keys[i]!;
          const b = keys[i + 1]!;
          if (a.obj && a.obj === b.obj) {
            trs.push({ len: Math.abs(a.pos.y - b.pos.y) / sScale, kind: 'linear' });
            continue;
          }
          const dist = a.pos.distanceTo(b.pos);
          const mid = a.pos.clone().lerp(b.pos, 0.5);
          const dir = b.pos.clone().sub(a.pos).normalize();
          const lat = V(-dir.z, 0, dir.x).multiplyScalar((i % 2 ? 1 : -1) * Math.min(6, dist * 0.12));
          const ctrl = mid.clone().add(lat).add(V(0, Math.min(5, dist * 0.08), 0));
          let gate: Three.Group | undefined;
          if (dist > 22 && i > 0) { // (no gate in front of the lobby screen)
            gate = gates[gi] ?? makeGate();
            gates[gi++] = gate;
            scene.add(gate);
            // gate at the curve midpoint, facing along the route
            const p = a.pos.clone().multiplyScalar(0.25).add(ctrl.clone().multiplyScalar(0.5)).add(b.pos.clone().multiplyScalar(0.25));
            const tan = ctrl.clone().sub(a.pos).multiplyScalar(0.5).add(b.pos.clone().sub(ctrl).multiplyScalar(0.5)).normalize();
            gate.position.copy(p);
            gate.lookAt(p.clone().add(tan));
          }
          trs.push({ len: Math.max(h * 0.9, Math.min(h * 2.2, dist * 0.045 * h)), kind: 'curve', ctrl, gate });
        }
        for (const g of gates.slice(gi)) scene.remove(g);

        // pillars along the route
        pillars.forEach((p) => scene.remove(p));
        pillars.length = 0;
        const zEnd = z - 20;
        for (let pz = 6, k = 0; pz > zEnd; pz -= 16, k++) {
          for (const sx of [-1, 1]) {
            const m = new THREE.Mesh(pillarG, k % 2 ? glowCyan : glowGold);
            m.position.set(sx * (narrow ? 13 : 19), FLOOR + 13, pz);
            scene.add(m);
            pillars.push(m);
          }
        }
        // dust spread along the route
        for (let i = 0; i < DUST; i++) {
          dp[i * 3] = (Math.random() - 0.5) * 50;
          dp[i * 3 + 1] = FLOOR + Math.random() * 16;
          dp[i * 3 + 2] = 10 + Math.random() * (zEnd - 10);
        }
        dustGeo.attributes.position!.needsUpdate = true;
        dustGeo.computeBoundingSphere();

        // checkpoints for the HUD
        total = 0;
        const cp: Checkpoint[] = [];
        keys.forEach((k, i) => {
          if (k.label) cp.push({ label: k.label, at: total });
          total += k.hold + (trs[i]?.len ?? 0);
        });
        setCps(cp);
        cpAt = cp.map((c) => c.at);
        setSpacer(Math.round(total + h));
      };

      /* ---------- camera at scroll position s ---------- */
      const tmpA = new THREE.Vector3();
      const ease = (t: number) => t * t * (3 - 2 * t);
      const camAt = (s: number, pos: Three.Vector3, tgt: Three.Vector3) => {
        let acc = 0;
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i]!;
          if (s <= acc + k.hold || i === keys.length - 1) {
            pos.copy(k.pos);
            tgt.copy(k.tgt);
            return i;
          }
          acc += k.hold;
          const tr = trs[i]!;
          if (s <= acc + tr.len) {
            const b = keys[i + 1]!;
            const t = (s - acc) / Math.max(1, tr.len);
            if (tr.kind === 'linear') {
              pos.copy(k.pos).lerp(b.pos, t);
              tgt.copy(k.tgt).lerp(b.tgt, t);
            } else {
              const e = ease(t);
              const c = tr.ctrl!;
              pos.copy(k.pos).multiplyScalar((1 - e) * (1 - e)).add(tmpA.copy(c).multiplyScalar(2 * (1 - e) * e)).addScaledVector(b.pos, e * e);
              tgt.copy(k.tgt).lerp(b.tgt, ease(Math.min(1, t * 1.25)));
            }
            return t < 0.5 ? i : i + 1;
          }
          acc += tr.len;
        }
        return keys.length - 1;
      };

      /* ---------- loop ---------- */
      layout();
      const ro = new ResizeObserver(() => layout());
      allCss.forEach((o) => ro.observe(o.element));
      window.addEventListener('resize', layout);
      let scrollPx = window.scrollY;
      let smooth = scrollPx;
      const onScroll = () => (scrollPx = window.scrollY);
      window.addEventListener('scroll', onScroll, { passive: true });
      const ptr = { x: 0, y: 0, sx: 0, sy: 0 };
      const onMove = (e: PointerEvent) => {
        ptr.x = e.clientX / window.innerWidth - 0.5;
        ptr.y = e.clientY / window.innerHeight - 0.5;
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      // keyboard: focusing something inside a panel flies the camera to it
      const onFocus = (e: FocusEvent) => {
        const o = allCss.find((c) => c.element.contains(e.target as Node));
        if (!o) return;
        let acc = 0;
        for (let i = 0; i < keys.length; i++) {
          if (keys[i]!.obj === o) {
            window.scrollTo({ top: acc, behavior: 'auto' });
            return;
          }
          acc += keys[i]!.hold + (trs[i]?.len ?? 0);
        }
      };
      stageEl.addEventListener('focusin', onFocus);

      const pos = new THREE.Vector3();
      const tgt = new THREE.Vector3();
      const toObj = new THREE.Vector3();
      const fwd = new THREE.Vector3();
      const clock = new THREE.Clock();
      let lastActive = -1;
      let lastActiveObj: unknown = undefined;
      let introT = 0;
      let started = false;
      let idleSkip = 0;
      const lastCam = new THREE.Matrix4();
      let cssDirty = true;
      let lastW = 0;
      const tick = () => {
        // when nothing moves (no scroll, no pointer, intro done) render at 30 fps instead of 60
        const moving = !started || introT < 1 || Math.abs(scrollPx - smooth) > 0.5 || Math.abs(ptr.x - ptr.sx) + Math.abs(ptr.y - ptr.sy) > 0.003;
        if (!moving && (idleSkip++ & 1)) return;
        const dt = Math.min(clock.getDelta(), 0.05);
        const t = clock.elapsedTime;
        res.tick(dt);
        if (!started) {
          setLoad(Math.round(Math.min(loadedFrac, Math.min(1, t / 0.6)) * 100));
          if ((loadedFrac >= 1 || t > 4) && t > 0.6) {
            started = true;
            setReady(true);
          }
        } else introT = Math.min(1, introT + dt / 2.4);
        smooth += (scrollPx - smooth) * Math.min(1, dt * 7);
        const idx = camAt(Math.min(smooth, total), pos, tgt);
        ptr.sx += (ptr.x - ptr.sx) * 0.05;
        ptr.sy += (ptr.y - ptr.sy) * 0.05;
        // intro: drop in from high above the arena
        const ie = 1 - Math.pow(1 - introT, 3);
        camera.position.set(pos.x + ptr.sx * 0.5 * (1 - Math.min(1, smooth / 400) * 0.6), pos.y - ptr.sy * 0.3 + (1 - ie) * 14, pos.z + (1 - ie) * 22);
        camera.lookAt(tgt.x, tgt.y + (1 - ie) * 4, tgt.z);

        // CSS objects: hide behind the camera / far away, fade by distance, mark the one being read
        camera.getWorldDirection(fwd);
        for (const o of allCss) {
          toObj.copy(o.position).sub(camera.position);
          const dist = toObj.length();
          const ahead = toObj.dot(fwd);
          o.visible = ahead > 1.5 && dist < 95;
          if (o.visible) {
            const op = Math.round(Math.max(0, Math.min(1, 1.25 - (dist - 14) / 50)) * 50) / 50;
            if (o.userData.op !== op) {
              o.userData.op = op;
              o.element.style.opacity = String(op);
            }
          }
        }
        const k = keys[idx];
        const activeObj = k?.obj ?? null;
        if (activeObj !== lastActiveObj) {
          lastActiveObj = activeObj;
          allCss.forEach((o) => o.element.classList.toggle('is-active', o === activeObj));
          window.dispatchEvent(new Event('gw-active')); // videos / carousel in panels wake up or pause
        }
        let cpIdx = 0;
        cpAt.forEach((a, i) => {
          if (smooth + window.innerHeight * 0.5 >= a) cpIdx = i;
        });
        if (cpIdx !== lastActive) {
          lastActive = cpIdx;
          setActive(cpIdx);
        }
        if (progRef.current) progRef.current.style.transform = `scaleX(${total ? Math.min(1, smooth / total) : 0})`;

        // world animation
        floor.position.x = Math.round(camera.position.x / 10) * 10;
        floor.position.z = Math.round(camera.position.z / 10) * 10;
        floorMat.uniforms.uCam!.value.copy(camera.position);
        floorMat.uniforms.uTime!.value = t;
        vortexMat.uniforms.uTime!.value = t;
        sky.position.copy(camera.position);
        stars.position.copy(camera.position);
        for (const s of spinners) s.o.rotation[s.axis] += s.speed * dt;
        pad.rotation.set(-0.12 + ptr.sy * 0.5 + Math.sin(t * 0.7) * 0.06, -0.5 + ptr.sx * 0.9 + t * 0.15, Math.sin(t * 0.5) * 0.05);
        padWrap.position.y += Math.sin(t * 1.2) * 0.002;
        pods.forEach((p, i) => ((p.ring.material as Three.MeshBasicMaterial).color.setHSL(0.11, 1, 0.55 + 0.12 * Math.sin(t * 2 + i))));
        portalRing.rotation.z = t * 0.2;
        // videos: play only near the camera
        for (const v of videos) {
          const near = v.at.distanceTo(camera.position) < 38;
          if (near && !v.started) {
            v.started = true;
            v.v.src = v.v.dataset.src!;
            v.v.addEventListener('playing', () => {
              if (v.mat.map && v.mat.map !== v.tex) v.mat.map.dispose();
              v.mat.map = v.tex;
              if (v.mat.side === THREE.BackSide) {
                v.tex.wrapS = THREE.RepeatWrapping;
                v.tex.repeat.x = -1;
                v.tex.offset.x = 1;
              }
              v.mat.needsUpdate = true;
            }, { once: true });
          }
          if (v.started) {
            if (near && v.v.paused) void v.v.play().catch(() => {});
            else if (!near && !v.v.paused) v.v.pause();
          }
        }
        // past the finale: fade the world away to reveal the footer
        const over = scrollPx - total;
        stageEl.style.opacity = over > 0 ? String(Math.max(0, 1 - over / (window.innerHeight * 0.6))) : '1';
        stageEl.style.visibility = over > window.innerHeight * 0.6 ? 'hidden' : 'visible';
        document.documentElement.classList.toggle('gw-past', over > window.innerHeight * 0.25);

        gl.render(scene, camera);
        camera.updateMatrixWorld();
        if (window.innerWidth !== lastW) {
          lastW = window.innerWidth;
          cssDirty = true;
        }
        if (cssDirty || !lastCam.equals(camera.matrixWorld)) {
          css.render(cssScene, camera); // the 3D panels only need re-placing when the camera moved
          lastCam.copy(camera.matrixWorld);
          cssDirty = false;
        }
      };
      const onVis = () => {
        if (document.hidden) gl.setAnimationLoop(null);
        else {
          clock.getDelta();
          gl.setAnimationLoop(tick);
        }
      };
      document.addEventListener('visibilitychange', onVis);
      gl.setAnimationLoop(tick);

      cleanup = () => {
        gl.setAnimationLoop(null);
        ro.disconnect();
        window.removeEventListener('resize', layout);
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('pointermove', onMove);
        document.removeEventListener('visibilitychange', onVis);
        stageEl.removeEventListener('focusin', onFocus);
        for (const v of videos) {
          v.v.pause();
          v.v.removeAttribute('src');
          v.v.load();
        }
        // hand the CSS3D elements back to their hidden source container before the renderer's DOM goes away
        allCss.forEach((o) => {
          o.element.style.cssText = '';
          srcEl.appendChild(o.element);
        });
        document.documentElement.classList.remove('gw-past');
        disposables.forEach((d) => d.dispose());
        gl.dispose();
        gl.domElement.remove();
        css.domElement.remove();
      };
    });

    return () => {
      disposed = true;
      cleanup();
      restore();
    };
  }, [on]);

  const jump = (at: number) => window.scrollTo({ top: at + 2, behavior: 'smooth' });
  const classic = () => setViewMode('classic');

  return (
    <>
      {children}
      {/* Source markup for world-only panels (hidden on the classic page). */}
      <div ref={srcRef} className="gw-src" hidden>
        <div data-gw="lobby" className="gw-panel gw-lobby" hidden>
          <span className="gw-corner tl" /><span className="gw-corner tr" /><span className="gw-corner bl" /><span className="gw-corner br" />
          <div className="gw-bar" aria-hidden="true"><span className="gw-bar-id">// 01</span><span className="gw-bar-label">Main menu</span><span className="gw-bar-live">ONLINE</span></div>
          <div data-gw-slot="hero" />
          <nav className="gw-menu" aria-label="Game menu">
            <a href="/book" className="gw-menu-item is-primary"><span className="gw-menu-key">A</span>Book a session<span className="gw-menu-arrow">▶</span></a>
            {menu.map((m, i) => (
              <a key={m.href} href={m.href} className="gw-menu-item"><span className="gw-menu-key">{['B', 'X', 'Y', 'L', 'R'][i] ?? '•'}</span>{m.label}<span className="gw-menu-arrow">▶</span></a>
            ))}
          </nav>
          <p className="gw-scrollhint" aria-hidden="true"><span className="gw-mouse" />Scroll to enter the arena</p>
        </div>
        {stations.map((s, i) => (
          <div key={s.id} data-gw-tag={i} className="gw-tag" hidden>
            <span className="gw-tag-no">POD {String(i + 1).padStart(2, '0')}</span>
            <p className="gw-tag-name">{s.name}</p>
            <p className="gw-tag-meta">{s.console}</p>
            <p className="gw-tag-price"><strong>{s.price}</strong> / hour</p>
            <a href={`/book?setup=${encodeURIComponent(s.id)}#bk-date`} className="gw-tag-btn">Book this pod ▶</a>
            <span className="gw-tag-stem" aria-hidden="true" />
          </div>
        ))}
        <div data-gw="finale" className="gw-panel gw-finale" hidden>
          <p className="gw-finale-kicker">{eyebrow ?? 'Your seat is waiting'}</p>
          <p className="gw-finale-title">{ctaTitle}</p>
          <a href="/book" className="gw-finale-btn">Book your slot <span aria-hidden="true">▶</span></a>
          <p className="gw-finale-note">Scroll on for contact &amp; location</p>
        </div>
      </div>
      {on && <div className="gw-spacer" style={{ height: spacer || '600vh' }} aria-hidden="true" />}
      {on && <div ref={stageRef} className="gw-stage" />}
      {on && (
        <div className="gw-hud">
          <ol className="gw-cps" aria-label="Checkpoints">
            {cps.map((c, i) => (
              <li key={`${c.label}-${i}`} className={i === active ? 'is-on' : i < active ? 'is-done' : ''}>
                <button type="button" data-at={Math.round(c.at)} onClick={() => jump(c.at)}><span className="gw-cp-dot" aria-hidden="true" />{c.label}</button>
              </li>
            ))}
          </ol>
          <div className="gw-xp" aria-hidden="true"><span ref={progRef} /></div>
          <button type="button" className="gw-classic" onClick={classic}>Classic view</button>
        </div>
      )}
      {on && (
        <div className={`gw-loader${ready ? ' is-done' : ''}`} aria-hidden={ready}>
          <p className="gw-loader-t">Loading arena</p>
          <div className="gw-loader-bar"><span style={{ width: `${load}%` }} /></div>
          <p className="gw-loader-p">{load}%</p>
          <p className="gw-loader-tip">Tip: scroll to fly · click a checkpoint to jump</p>
        </div>
      )}
    </>
  );
}
