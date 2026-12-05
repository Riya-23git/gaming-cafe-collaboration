import { useEffect, useRef } from 'react';
import type * as Three from 'three';
import { adaptiveResolution } from './adaptive.js';
import { glowTexture } from './GoldScene3D.js';

/**
 * 3D backdrop for every page except the home world (decorative, aria-hidden): the same game world as the home page,
 * seen from a corridor — holo grid floor, starry sky, light pillars, gold gates spaced along the route and floating
 * gold / glass shapes. Scrolling flies the camera forward through the gates; the pointer steers a little; a page
 * change (the "warp" event from pages/+onPageTransitionStart.ts) boosts the speed for a moment.
 * Each page gets its own layout of shapes (seeded by the path), so pages feel like different rooms.
 * Lazy three.js, capped pixel ratio, paused while hidden; skipped for "reduce motion" or without WebGL.
 */
function rng(seed: number) {
  let s = seed % 2147483647 || 7;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function InnerWorld3D({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const pathRef = useRef(path);
  pathRef.current = path;

  useEffect(() => {
    const el = host.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let disposed = false;
    let cleanup = () => {};

    void Promise.all([import('three'), import('three/examples/jsm/environments/RoomEnvironment.js')]).then(([THREE, { RoomEnvironment }]) => {
      if (disposed) return;
      let gl: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        gl = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'low-power' });
      } catch {
        return;
      }
      const small = window.innerWidth < 768 || (navigator.hardwareConcurrency ?? 8) <= 2;
      // it sits behind a dimming layer, so a lower render resolution is invisible but much cheaper
      const res = adaptiveResolution(gl, { max: Math.min(window.devicePixelRatio, 1) * (small ? 0.6 : 0.75), min: 0.4, target: 1 / 28 });
      gl.toneMapping = THREE.ACESFilmicToneMapping;
      gl.outputColorSpace = THREE.SRGBColorSpace;
      gl.setClearColor(0x04050a, 1);
      el.appendChild(gl.domElement);

      const disposables: Array<{ dispose(): void }> = [];
      const scene = new THREE.Scene();
      scene.fog = new THREE.FogExp2(0x04050a, 0.022);
      const pmrem = new THREE.PMREMGenerator(gl);
      const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = env;
      disposables.push(env, pmrem);
      const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 400);
      scene.add(new THREE.HemisphereLight(0x8fb8ff, 0x1a1206, 0.7));
      const key = new THREE.DirectionalLight(0xffe2a8, 1.4);
      key.position.set(-6, 10, 8);
      scene.add(key);

      const gold = new THREE.MeshPhysicalMaterial({ color: 0xf5b848, metalness: 1, roughness: 0.18, clearcoat: 1, envMapIntensity: 1.4 });
      const glass = new THREE.MeshPhysicalMaterial({ color: 0xcff6ff, metalness: 0.2, roughness: 0.08, transparent: true, opacity: 0.38, iridescence: 0.4, depthWrite: false }); // no transmission pass
      const chrome = new THREE.MeshPhysicalMaterial({ color: 0x15171d, metalness: 0.9, roughness: 0.2, clearcoat: 1 });
      const glowGold = new THREE.MeshBasicMaterial({ color: 0xffc04d });
      const glowCyan = new THREE.MeshBasicMaterial({ color: 0x38e1ff });
      disposables.push(gold, glass, chrome, glowGold, glowCyan);

      // sky + stars
      const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `varying vec3 vP; void main(){ float h = vP.y; vec3 top = vec3(0.01,0.015,0.04); vec3 hor = vec3(0.09,0.055,0.025); vec3 cyan = vec3(0.0,0.11,0.15);
          vec3 c = mix(hor, top, smoothstep(-0.05, 0.45, h)); c += cyan * exp(-abs(h) * 9.0) * 0.6; gl_FragColor = vec4(c, 1.0); }`,
      });
      const sky = new THREE.Mesh(new THREE.SphereGeometry(300, 32, 16), skyMat);
      scene.add(sky);
      const STARS = small ? 300 : 700;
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
      const starMat = new THREE.PointsMaterial({ size: 1.3, map: starTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
      const stars = new THREE.Points(starGeo, starMat);
      scene.add(stars);
      disposables.push(sky.geometry, skyMat, starGeo, starTex, starMat);

      // infinite holo floor
      const FLOOR = -4.5;
      const floorMat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false,
        uniforms: { uCam: { value: new THREE.Vector3() }, uTime: { value: 0 } },
        vertexShader: `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: `varying vec3 vW; uniform vec3 uCam; uniform float uTime;
          float grid(vec2 p, float s, float w){ vec2 g = abs(fract(p / s - 0.5) - 0.5) * s; vec2 d = fwidth(p); vec2 l = 1.0 - smoothstep(vec2(0.0), d * w, g); return max(l.x, l.y); }
          void main(){ float minor = grid(vW.xz, 2.0, 1.2); float major = grid(vW.xz, 10.0, 1.8);
            float dist = length(vW.xz - uCam.xz); float fade = exp(-dist * 0.03);
            float pulse = 0.5 + 0.5 * sin(dist * 0.35 - uTime * 2.2);
            vec3 col = vec3(0.13, 0.75, 0.95) * minor * 0.35 + vec3(1.0, 0.75, 0.3) * major * (0.55 + 0.45 * pulse);
            gl_FragColor = vec4(col, (minor * 0.35 + major * 0.9) * fade); }`,
      });
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = FLOOR;
      scene.add(floor);
      disposables.push(floor.geometry, floorMat);

      // corridor: gates, pillars, floating shapes (re-seeded per page)
      const SPACING = 26;
      const COUNT = 9;
      const gateG = new THREE.TorusGeometry(6.2, 0.14, 14, 110);
      const gateInG = new THREE.TorusGeometry(5.7, 0.03, 8, 110);
      const arcG = new THREE.TorusGeometry(6.8, 0.05, 8, 50, Math.PI * 0.55);
      const pillarG = new THREE.BoxGeometry(0.2, 24, 0.2);
      const shapeGs = [new THREE.IcosahedronGeometry(0.7, 0), new THREE.OctahedronGeometry(0.7, 0), new THREE.TorusKnotGeometry(0.45, 0.14, 110, 16), new THREE.TorusGeometry(0.55, 0.18, 20, 50), new THREE.DodecahedronGeometry(0.65, 0)];
      disposables.push(gateG, gateInG, arcG, pillarG, ...shapeGs);
      const segs: Array<{ g: Three.Group; arcs: Three.Group; shapes: Three.Mesh[] }> = [];
      for (let i = 0; i < COUNT; i++) {
        const g = new THREE.Group();
        const gate = new THREE.Group();
        gate.add(new THREE.Mesh(gateG, gold), new THREE.Mesh(gateInG, glowCyan));
        const arcs = new THREE.Group();
        const a2 = new THREE.Mesh(arcG, glowGold);
        a2.rotation.z = Math.PI;
        arcs.add(new THREE.Mesh(arcG, glowGold), a2);
        gate.add(arcs);
        gate.position.y = 1.2;
        g.add(gate);
        for (const sx of [-1, 1]) {
          const p = new THREE.Mesh(pillarG, i % 2 ? glowCyan : glowGold);
          p.position.set(sx * 15, FLOOR + 12, 0);
          g.add(p);
        }
        const shapes: Three.Mesh[] = [];
        for (let k = 0; k < 2; k++) {
          const m = new THREE.Mesh(shapeGs[(i + k) % shapeGs.length]!, [gold, glass, chrome][(i + k * 2) % 3]!);
          g.add(m);
          shapes.push(m);
        }
        scene.add(g);
        segs.push({ g, arcs, shapes });
      }
      const seed = (p: string) => [...p].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
      let placedFor = '';
      const place = () => {
        const r = rng(seed(pathRef.current));
        placedFor = pathRef.current;
        segs.forEach((s, i) => {
          s.g.userData = { base: -i * SPACING };
          s.g.rotation.z = (r() - 0.5) * 0.5;
          s.shapes.forEach((m, k) => {
            const side = k === 0 ? -1 : 1;
            m.position.set(side * (5 + r() * 5), FLOOR + 3 + r() * 6, (r() - 0.5) * SPACING * 0.6);
            m.scale.setScalar(0.8 + r() * 1.1);
            m.userData = { spin: new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(1.2), bob: r() * 6 };
          });
        });
      };
      place();

      // gold dust
      const DUST = small ? 250 : 600;
      const dp = new Float32Array(DUST * 3);
      for (let i = 0; i < DUST; i++) {
        dp[i * 3] = (Math.random() - 0.5) * 40;
        dp[i * 3 + 1] = FLOOR + Math.random() * 14;
        dp[i * 3 + 2] = -Math.random() * SPACING * COUNT * 2;
      }
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute('position', new THREE.BufferAttribute(dp, 3));
      const dustTex = glowTexture(THREE, 'rgba(255,214,130,0.9)', 'rgba(255,170,40,0)');
      const dustMat = new THREE.PointsMaterial({ size: 0.1, map: dustTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.8 });
      const dust = new THREE.Points(dustGeo, dustMat);
      scene.add(dust);
      disposables.push(dustGeo, dustTex, dustMat);

      const resize = () => {
        gl.setSize(window.innerWidth, window.innerHeight, false);
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
      };
      resize();
      window.addEventListener('resize', resize);
      const ptr = { x: 0, y: 0, sx: 0, sy: 0 };
      const onMove = (e: PointerEvent) => {
        ptr.x = e.clientX / window.innerWidth - 0.5;
        ptr.y = e.clientY / window.innerHeight - 0.5;
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      let boost = 0;
      const onWarp = () => (boost = 1);
      window.addEventListener('gcs-warp', onWarp);

      const clock = new THREE.Clock();
      let travel = 0; // distance flown (world units)
      let smoothScroll = window.scrollY;
      let ready = false;
      const loopLen = SPACING * COUNT;
      let frame = 0;
      const tick = () => {
        if (frame++ & 1) return; // a background: 30 fps is plenty
        const dt = Math.min(clock.getDelta(), 0.1);
        res.tick(dt);
        const t = clock.elapsedTime;
        if (placedFor !== pathRef.current) place();
        smoothScroll += (window.scrollY - smoothScroll) * Math.min(1, dt * 6);
        boost = Math.max(0, boost - dt * 0.9);
        travel += dt * (1.2 + boost * 60); // drift forward; warp = rush
        const z = -(travel + smoothScroll * 0.03);
        ptr.sx += (ptr.x - ptr.sx) * 0.04;
        ptr.sy += (ptr.y - ptr.sy) * 0.04;
        camera.position.set(ptr.sx * 2.2, 0.6 - ptr.sy * 1.2, z);
        camera.lookAt(ptr.sx * 4, 0.6 - ptr.sy * 2, z - 20);
        camera.rotation.z = -ptr.sx * 0.06;
        // recycle segments ahead of the camera
        for (const s of segs) {
          const base = (s.g.userData as { base: number }).base;
          let wz = base + Math.round((z - base) / loopLen) * loopLen;
          while (wz > z + 8) wz -= loopLen;
          while (wz < z - loopLen + 8) wz += loopLen;
          s.g.position.z = wz;
          s.arcs.rotation.z += dt * 0.6;
          for (const m of s.shapes) {
            const u = m.userData as { spin: Three.Vector3; bob: number };
            m.rotation.x += u.spin.x * dt;
            m.rotation.y += u.spin.y * dt;
            m.position.y += Math.sin(t + u.bob) * 0.004;
          }
        }
        dust.position.z = Math.ceil(z / loopLen) * loopLen;
        floor.position.x = Math.round(camera.position.x / 10) * 10;
        floor.position.z = Math.round(z / 10) * 10;
        floorMat.uniforms.uCam!.value.copy(camera.position);
        floorMat.uniforms.uTime!.value = t;
        sky.position.copy(camera.position);
        stars.position.copy(camera.position);
        camera.fov = 55 + boost * 25;
        camera.updateProjectionMatrix();
        gl.render(scene, camera);
        if (!ready) {
          ready = true;
          el.classList.add('is-on');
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
        window.removeEventListener('resize', resize);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('gcs-warp', onWarp);
        document.removeEventListener('visibilitychange', onVis);
        disposables.forEach((d) => d.dispose());
        gl.dispose();
        gl.domElement.remove();
      };
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  return <div ref={host} className="iw3d" aria-hidden="true" />;
}
