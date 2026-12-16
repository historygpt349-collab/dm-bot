import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export class FxdmThreeCore {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private rootGroup: THREE.Group;
  private outerRing!: THREE.Mesh;
  private midRing!: THREE.Mesh;
  private shockRing!: THREE.Mesh;
  private shockMat!: THREE.MeshBasicMaterial;
  private cageMesh!: THREE.Mesh;
  private innerCore!: THREE.Mesh;
  private satellites: THREE.Mesh[] = [];
  private shards: THREE.Mesh[] = [];
  private dustPoints!: THREE.Points;
  private pmremTarget: THREE.WebGLRenderTarget | null = null;

  private dragYaw = 0;
  private dragPitch = 0;
  private hoverTiltX = 0;
  private hoverTiltY = 0;
  private isDragging = false;
  private lastPtrX = 0;
  private lastPtrY = 0;
  private pulseEnergy = 0;
  private rafId = 0;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  private disposableGeometries: THREE.BufferGeometry[] = [];
  private disposableMaterials: THREE.Material[] = [];

  constructor(container: HTMLElement) {
    this.container = container;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36, 1.6, 0.1, 40);
    this.camera.position.set(0, 0.12, 4.95);
    this.rootGroup = new THREE.Group();
    this.scene.add(this.rootGroup);

    try {
      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
      const gl = renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const gpuStr = dbg
        ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '')
        : '';
      const isSw = /swiftshader|llvmpipe|microsoft basic/i.test(gpuStr);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSw ? 1 : 2));
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.22;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.touchAction = 'none';
      container.appendChild(renderer.domElement);
      this.renderer = renderer;

      const pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      this.pmremTarget = pmrem.fromScene(roomEnv, 0.04);
      this.scene.environment = this.pmremTarget.texture;
      roomEnv.dispose();
      pmrem.dispose();
    } catch {
      return;
    }

    this.setupLights();
    this.buildCompositeCore();
    this.bindInteractions();
    this.updateSize();

    this.resizeObserver = new ResizeObserver(() => this.updateSize());
    this.resizeObserver.observe(container);

    const start = performance.now();
    const tick = (now: number) => {
      if (this.disposed) return;
      const t = (now - start) * 0.001;
      this.animate(t);
      this.renderer?.render(this.scene, this.camera);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private setupLights(): void {
    const keyLight = new THREE.DirectionalLight(0xfff1d6, 2.8);
    keyLight.position.set(3.2, 4.0, 3.8);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x88b4ff, 1.4);
    rimLight.position.set(-4.0, -1.8, -2.5);
    this.scene.add(rimLight);

    const coreGlow = new THREE.PointLight(0xe7bd64, 3.6, 10);
    coreGlow.position.set(0, 0, 1.3);
    this.scene.add(coreGlow);
  }

  private buildCompositeCore(): void {
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xe7bd64,
      metalness: 0.92,
      roughness: 0.18,
    });
    const highlightMat = new THREE.MeshStandardMaterial({
      color: 0xf7e6c4,
      metalness: 0.88,
      roughness: 0.14,
    });
    const bronzeMat = new THREE.MeshStandardMaterial({
      color: 0xa56e36,
      metalness: 0.85,
      roughness: 0.28,
    });
    const obsidianMat = new THREE.MeshPhysicalMaterial({
      color: 0x16110b,
      metalness: 0.35,
      roughness: 0.16,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
    });
    const wireGoldMat = new THREE.MeshBasicMaterial({
      color: 0xe7bd64,
      wireframe: true,
      transparent: true,
      opacity: 0.68,
    });
    const innerEmissiveMat = new THREE.MeshStandardMaterial({
      color: 0xf7e6c4,
      emissive: 0xe7bd64,
      emissiveIntensity: 2.0,
      roughness: 0.22,
      metalness: 0.3,
    });
    this.shockMat = new THREE.MeshBasicMaterial({
      color: 0xf7e6c4,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
    });

    this.disposableMaterials.push(
      goldMat,
      highlightMat,
      bronzeMat,
      obsidianMat,
      wireGoldMat,
      innerEmissiveMat,
      this.shockMat,
    );

    // 1. Outer precision gimbal ring
    const outerGeo = new THREE.TorusGeometry(1.42, 0.04, 18, 72);
    this.outerRing = new THREE.Mesh(outerGeo, goldMat);
    this.outerRing.rotation.set(0.55, 0.22, 0);
    this.rootGroup.add(this.outerRing);
    this.disposableGeometries.push(outerGeo);

    // 2. Inner tilted counter-ring
    const midGeo = new THREE.TorusGeometry(1.08, 0.028, 16, 64);
    this.midRing = new THREE.Mesh(midGeo, highlightMat);
    this.midRing.rotation.set(-0.7, 0.4, 0.3);
    this.rootGroup.add(this.midRing);
    this.disposableGeometries.push(midGeo);

    // 3. Expanding click shockwave torus
    const shockGeo = new THREE.TorusGeometry(0.9, 0.018, 12, 64);
    this.shockRing = new THREE.Mesh(shockGeo, this.shockMat);
    this.rootGroup.add(this.shockRing);
    this.disposableGeometries.push(shockGeo);

    // 4. Faceted Obsidian Crystal Core
    const coreGeo = new THREE.IcosahedronGeometry(0.68, 0);
    const coreMesh = new THREE.Mesh(coreGeo, obsidianMat);
    this.rootGroup.add(coreMesh);
    this.disposableGeometries.push(coreGeo);

    // 5. Gold Geodesic Wireframe Cage
    const cageGeo = new THREE.IcosahedronGeometry(0.77, 1);
    this.cageMesh = new THREE.Mesh(cageGeo, wireGoldMat);
    this.rootGroup.add(this.cageMesh);
    this.disposableGeometries.push(cageGeo);

    // 6. Inner Glowing Signal Octahedron
    const innerGeo = new THREE.OctahedronGeometry(0.36, 0);
    this.innerCore = new THREE.Mesh(innerGeo, innerEmissiveMat);
    this.rootGroup.add(this.innerCore);
    this.disposableGeometries.push(innerGeo);

    // 7. Six Orbital Satellite Nodes
    const satGeo = new THREE.SphereGeometry(0.072, 16, 16);
    this.disposableGeometries.push(satGeo);
    for (let i = 0; i < 6; i++) {
      const sat = new THREE.Mesh(satGeo, i % 2 === 0 ? highlightMat : goldMat);
      this.satellites.push(sat);
      this.rootGroup.add(sat);
    }

    // 8. Eight 3D Extruded Beveled Signal Shards orbiting the outer equatorial belt
    const shardGeo = new THREE.BoxGeometry(0.06, 0.24, 0.06);
    this.disposableGeometries.push(shardGeo);
    for (let i = 0; i < 8; i++) {
      const shard = new THREE.Mesh(shardGeo, i % 2 === 0 ? goldMat : bronzeMat);
      this.shards.push(shard);
      this.rootGroup.add(shard);
    }

    // 9. Ambient Gold Dust Halo
    const count = 110;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const r = 1.5 + Math.random() * 1.0;
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.72;
      positions[i * 3 + 2] = r * Math.cos(phi);
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0xf7e6c4,
      size: 0.038,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.rootGroup.add(this.dustPoints);
    this.disposableGeometries.push(dustGeo);
    this.disposableMaterials.push(dustMat);
  }

  private bindInteractions(): void {
    const onDown = (e: PointerEvent) => {
      this.isDragging = true;
      this.lastPtrX = e.clientX;
      this.lastPtrY = e.clientY;
      this.pulseEnergy = 1.0;
    };
    const onMove = (e: PointerEvent) => {
      const rect = this.container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (this.isDragging) {
        const dx = e.clientX - this.lastPtrX;
        const dy = e.clientY - this.lastPtrY;
        this.lastPtrX = e.clientX;
        this.lastPtrY = e.clientY;
        this.dragYaw += dx * 0.012;
        this.dragPitch = Math.max(-0.9, Math.min(0.9, this.dragPitch + dy * 0.01));
      } else {
        const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
        this.hoverTiltY = nx * 0.45;
        this.hoverTiltX = ny * 0.3;
      }
    };
    const onUp = () => {
      this.isDragging = false;
    };
    const onLeave = () => {
      this.isDragging = false;
      this.hoverTiltX = 0;
      this.hoverTiltY = 0;
    };

    this.container.addEventListener('pointerdown', onDown);
    this.container.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    this.container.addEventListener('pointerleave', onLeave);
  }

  private animate(t: number): void {
    this.pulseEnergy = Math.max(0, this.pulseEnergy * 0.935);
    const spinBoost = 1 + this.pulseEnergy * 2.2;

    const targetY = this.dragYaw + this.hoverTiltY;
    const targetX = this.dragPitch + this.hoverTiltX;
    this.rootGroup.rotation.y += (targetY - this.rootGroup.rotation.y) * 0.1;
    this.rootGroup.rotation.x += (targetX - this.rootGroup.rotation.x) * 0.1;

    this.outerRing.rotation.z = t * 0.35 * spinBoost;
    this.outerRing.rotation.x = 0.55 + Math.sin(t * 0.7) * 0.12;

    this.midRing.rotation.y = -t * 0.52 * spinBoost;
    this.midRing.rotation.z = 0.3 + Math.cos(t * 0.6) * 0.14;

    // Expanding shockwave ring on click/pulse
    const shockProgress = 1 - this.pulseEnergy;
    this.shockRing.scale.setScalar(0.75 + shockProgress * 1.4);
    this.shockMat.opacity = this.pulseEnergy * 0.85;

    this.cageMesh.rotation.y = t * 0.28;
    this.cageMesh.rotation.x = Math.sin(t * 0.4) * 0.2;

    const pulseScale = 1 + Math.sin(t * 2.6) * 0.06 + this.pulseEnergy * 0.2;
    this.innerCore.scale.setScalar(pulseScale);
    this.innerCore.rotation.y = -t * 0.85;

    for (let i = 0; i < this.satellites.length; i++) {
      const sat = this.satellites[i];
      const angle =
        t * (0.65 + (i % 2) * 0.25) + (i * Math.PI * 2) / this.satellites.length;
      const radius = i % 2 === 0 ? 1.42 : 1.08;
      const tilt = i % 2 === 0 ? 0.55 : -0.68;
      sat.position.set(
        Math.cos(angle) * radius,
        Math.sin(angle) * Math.sin(tilt) * radius,
        Math.sin(angle) * Math.cos(tilt) * radius,
      );
    }

    for (let i = 0; i < this.shards.length; i++) {
      const shard = this.shards[i];
      const a = -t * 0.42 + (i * Math.PI * 2) / this.shards.length;
      const r = 1.72 + Math.sin(t * 2 + i) * 0.07;
      shard.position.set(Math.cos(a) * r, Math.sin(t * 1.5 + i) * 0.28, Math.sin(a) * r);
      shard.lookAt(0, 0, 0);
      shard.rotateX(Math.PI / 2);
    }

    this.dustPoints.rotation.y = t * 0.1;
  }

  private updateSize(): void {
    if (!this.renderer) return;
    const w = Math.max(140, this.container.clientWidth);
    const h = Math.max(140, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    for (const g of this.disposableGeometries) g.dispose();
    for (const m of this.disposableMaterials) m.dispose();
    this.pmremTarget?.dispose();
    this.renderer?.dispose();
    if (this.renderer?.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
