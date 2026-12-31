// hkWaterSim.ts — Pure TypeScript 2D Wave Equation ripple heightfield solver & adaptive FPS governor.
//
// Inspired by Evan Wallace / jeantimex threejs-water (2D wave PDE + finite-difference normals
// + Jacobian caustics), tailored for CesiumJS open-harbour ocean rendering with zero Three.js
// dependency and zero per-frame heap allocations. Pure TS so Node unit tests verify both wave
// propagation and automatic <45 FPS fallback deterministically.

export type WaterQualityMode = "high" | "procedural";
export type WaterQualityOverride = "auto" | WaterQualityMode;

/**
 * Tileable 2D wave-equation heightfield solver (`d2h/dt2 = c^2 * Laplacian(h)`) on a periodic N x N torus.
 * Packs `[height, dH/dx, dH/dy, causticConvergence]` into a reusable RGBA Uint8Array for zero-allocation
 * `Texture.copyFrom(...)` upload into the CesiumJS ocean shader.
 */
export class WaveEquationSim {
  readonly size: number;
  readonly rgba: Uint8Array;
  private prev: Float32Array;
  private curr: Float32Array;
  private next: Float32Array;
  private seed: number;
  private dropAccum: number;
  private rainAccum: number;
  private timeS: number;

  constructor(size = 64) {
    this.size = size;
    const total = size * size;
    this.prev = new Float32Array(total);
    this.curr = new Float32Array(total);
    this.next = new Float32Array(total);
    this.rgba = new Uint8Array(total * 4);
    this.seed = 0x9e3779b9;
    this.dropAccum = 0;
    this.rainAccum = 0;
    this.timeS = 0;

    // Seed neutral initial RGBA (flat height=128, zero slope=128,128, neutral caustic=128)
    for (let i = 0; i < total; i++) {
      const o = i * 4;
      this.rgba[o] = 128;
      this.rgba[o + 1] = 128;
      this.rgba[o + 2] = 128;
      this.rgba[o + 3] = 128;
    }

    // Pre-warm a gentle harbour chop field so frame 0 already has rich organic ripples
    for (let k = 0; k < 10; k++) {
      this.injectImpulse(this.rand() * size, this.rand() * size, 2.2 + this.rand() * 1.8, (this.rand() - 0.5) * 0.65);
      this.stepPde(0.985, 0.21);
    }
    this.packRgba();
  }

  private rand(): number {
    // Fast deterministic xorshift32 (zero Math.random GC / reproducible tests)
    let x = this.seed | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x;
    return ((x >>> 0) & 0x00ffffff) / 0x01000000;
  }

  /** Inject a smooth cosine-bell circular disturbance (raindrop or harbour chop impulse) with periodic wrap. */
  injectImpulse(cx: number, cy: number, radiusCells: number, strength: number): void {
    const n = this.size;
    const r = Math.max(1, Math.ceil(radiusCells));
    const r2 = radiusCells * radiusCells;
    const icx = Math.floor(cx);
    const icy = Math.floor(cy);

    for (let dy = -r; dy <= r; dy++) {
      const y = ((icy + dy) % n + n) % n;
      const row = y * n;
      for (let dx = -r; dx <= r; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        const x = ((icx + dx) % n + n) % n;
        const dist = Math.sqrt(d2) / radiusCells;
        const weight = 0.5 * (1.0 + Math.cos(dist * Math.PI));
        const idx = row + x;
        const nextVal = this.curr[idx]! + strength * weight;
        this.curr[idx] = nextVal > 1.5 ? 1.5 : nextVal < -1.5 ? -1.5 : nextVal;
      }
    }
  }

  /** Advance one isotropic 9-point periodic wave-equation step (`prev`, `curr` -> `next`). */
  private stepPde(damping: number, c2: number): void {
    const n = this.size;
    const mask = n - 1;
    const isPow2 = (n & mask) === 0;
    const prev = this.prev;
    const curr = this.curr;
    const next = this.next;

    for (let y = 0; y < n; y++) {
      const ym = isPow2 ? (y - 1) & mask : (y - 1 + n) % n;
      const yp = isPow2 ? (y + 1) & mask : (y + 1) % n;
      const row = y * n;
      const rowM = ym * n;
      const rowP = yp * n;

      for (let x = 0; x < n; x++) {
        const xm = isPow2 ? (x - 1) & mask : (x - 1 + n) % n;
        const xp = isPow2 ? (x + 1) & mask : (x + 1) % n;

        const c = curr[row + x]!;
        // 9-point isotropic Laplacian gives circular expanding wave fronts (not diamond-shaped)
        const ortho = curr[row + xm]! + curr[row + xp]! + curr[rowM + x]! + curr[rowP + x]!;
        const diag = curr[rowM + xm]! + curr[rowM + xp]! + curr[rowP + xm]! + curr[rowP + xp]!;
        const lap = ortho * 0.2 + diag * 0.05 - c;

        let h = (2.0 * c - prev[row + x]! + c2 * lap) * damping;
        if (h > 1.4) h = 1.4;
        else if (h < -1.4) h = -1.4;
        next[row + x] = h;
      }
    }

    // Rotate buffers without allocating
    this.prev = curr;
    this.curr = next;
    this.next = prev;
  }

  /** Pack height, finite-difference tangent slopes, and shallow caustic convergence into `this.rgba`. */
  private packRgba(): void {
    const n = this.size;
    const mask = n - 1;
    const isPow2 = (n & mask) === 0;
    const curr = this.curr;
    const rgba = this.rgba;

    for (let y = 0; y < n; y++) {
      const ym = isPow2 ? (y - 1) & mask : (y - 1 + n) % n;
      const yp = isPow2 ? (y + 1) & mask : (y + 1) % n;
      const row = y * n;
      const rowM = ym * n;
      const rowP = yp * n;

      for (let x = 0; x < n; x++) {
        const xm = isPow2 ? (x - 1) & mask : (x - 1 + n) % n;
        const xp = isPow2 ? (x + 1) & mask : (x + 1) % n;

        const c = curr[row + x]!;
        const l = curr[row + xm]!;
        const r = curr[row + xp]!;
        const u = curr[rowM + x]!;
        const d = curr[rowP + x]!;

        const dhdx = (r - l) * 0.5;
        const dhdy = (d - u) * 0.5;
        // Negative Laplacian = concave focusing lens -> bright underwater caustics
        const conv = -(l + r + u + d - 4.0 * c);

        const o = (row + x) * 4;
        rgba[o] = clampByte(128 + c * 110);
        rgba[o + 1] = clampByte(128 + dhdx * 240);
        rgba[o + 2] = clampByte(128 + dhdy * 240);
        rgba[o + 3] = clampByte(128 + conv * 210);
      }
    }
  }

  /**
   * Advance the wave-equation simulation by `dtSec` (clamped for stability),
   * injecting wind chop + raindrop impulses proportional to `rainIntensity`.
   */
  step(dtSec: number, windStrength = 1.0, rainIntensity = 0): Uint8Array {
    const dt = Math.min(0.05, Math.max(0.004, dtSec));
    this.timeS += dt;
    const n = this.size;

    // Ambient harbour micro-chop impulses (keeps the wave field organically alive)
    const chopRate = 4.5 + windStrength * 5.0;
    this.dropAccum += dt * chopRate;
    while (this.dropAccum >= 1.0) {
      this.dropAccum -= 1.0;
      const sign = this.rand() > 0.5 ? 1 : -1;
      const amp = (0.14 + 0.14 * windStrength) * (0.65 + 0.7 * this.rand()) * sign;
      this.injectImpulse(this.rand() * n, this.rand() * n, 2.6 + this.rand() * 2.2, amp);
    }

    // Raindrop circular splash impulses linked directly to hkRain intensity
    if (rainIntensity > 0.01) {
      const rainRate = 10.0 + rainIntensity * 46.0;
      this.rainAccum += dt * rainRate;
      const maxDrops = 6;
      let count = 0;
      while (this.rainAccum >= 1.0 && count < maxDrops) {
        this.rainAccum -= 1.0;
        count++;
        const amp = -(0.28 + 0.42 * rainIntensity) * (0.6 + 0.7 * this.rand());
        this.injectImpulse(this.rand() * n, this.rand() * n, 1.45 + this.rand() * 1.05, amp);
      }
      if (this.rainAccum > 4) this.rainAccum = 0;
    } else {
      this.rainAccum = 0;
    }

    // Gentle damping + sub-CFL wave speed for rock-solid unconditional numerical stability
    const damping = rainIntensity > 0.1 ? 0.978 : 0.986;
    const c2 = 0.24;
    this.stepPde(damping, c2);
    this.packRgba();
    return this.rgba;
  }

  /** Compute RMS energy of the active heightfield (useful for diagnostics & unit tests). */
  getEnergy(): number {
    let sum = 0;
    const arr = this.curr;
    for (let i = 0; i < arr.length; i++) {
      const v = arr[i]!;
      sum += v * v;
    }
    return Math.sqrt(sum / arr.length);
  }
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
}

export interface WaterGovernorOptions {
  /** FPS threshold below which the water downgrades from `high` to `procedural` fallback. Default 45. */
  fallbackThresholdFps?: number;
  /** FPS threshold above which the water may recover back to `high` (hysteresis). Default 54. */
  recoverThresholdFps?: number;
  /** Frames ignored after startup while initial 3D tiles stream in. Default 45. */
  warmupFrames?: number;
  /** Sustained low-FPS duration (ms) before triggering fallback. Default 1200 ms. */
  lowSustainedMs?: number;
  /** Sustained high-FPS duration (ms) before recovering to high quality. Default 3000 ms. */
  recoverSustainedMs?: number;
}

/**
 * Automatic FPS watchdog for the 3D ocean water shader.
 * Stays in `"high"` mode while GPU frame rate holds >= 45 FPS, and automatically falls back
 * to pure procedural normal waves (`"procedural"`) if sustained FPS drops below 45.
 */
export class WaterQualityGovernor {
  private readonly fallbackThresholdFps: number;
  private readonly recoverThresholdFps: number;
  private readonly warmupFrames: number;
  private readonly lowSustainedMs: number;
  private readonly recoverSustainedMs: number;

  private mode: WaterQualityMode = "high";
  private override: WaterQualityOverride = "auto";
  private frameCount = 0;
  private emaFrameMs = 16.67;
  private lowAccumMs = 0;
  private highAccumMs = 0;
  private lastTimestampMs: number | null = null;

  constructor(opts: WaterGovernorOptions = {}) {
    this.fallbackThresholdFps = opts.fallbackThresholdFps ?? 45;
    this.recoverThresholdFps = opts.recoverThresholdFps ?? 54;
    this.warmupFrames = opts.warmupFrames ?? 45;
    this.lowSustainedMs = opts.lowSustainedMs ?? 1200;
    this.recoverSustainedMs = opts.recoverSustainedMs ?? 3000;
  }

  /** Record a rendered frame timestamp (ms) and return the active quality mode. */
  recordFrame(nowMs: number): WaterQualityMode {
    if (this.lastTimestampMs === null) {
      this.lastTimestampMs = nowMs;
      return this.getMode();
    }

    const dtMs = nowMs - this.lastTimestampMs;
    this.lastTimestampMs = nowMs;

    // Ignore tab-hidden pauses (> 500 ms) or duplicate timestamps
    if (dtMs <= 0.5 || dtMs > 500) {
      return this.getMode();
    }

    this.frameCount++;
    // Smooth exponential moving average (alpha ~0.12 -> responsive yet immune to single GC spikes)
    this.emaFrameMs = this.emaFrameMs * 0.88 + dtMs * 0.12;

    if (this.override !== "auto") {
      return this.override;
    }

    if (this.frameCount <= this.warmupFrames) {
      return this.mode;
    }

    const fps = 1000 / Math.max(1, this.emaFrameMs);
    if (this.mode === "high") {
      if (fps < this.fallbackThresholdFps) {
        this.lowAccumMs += dtMs;
        if (this.lowAccumMs >= this.lowSustainedMs) {
          this.mode = "procedural";
          this.lowAccumMs = 0;
          this.highAccumMs = 0;
        }
      } else {
        this.lowAccumMs = Math.max(0, this.lowAccumMs - dtMs * 0.5);
      }
    } else {
      if (fps >= this.recoverThresholdFps) {
        this.highAccumMs += dtMs;
        if (this.highAccumMs >= this.recoverSustainedMs) {
          this.mode = "high";
          this.highAccumMs = 0;
          this.lowAccumMs = 0;
        }
      } else {
        this.highAccumMs = Math.max(0, this.highAccumMs - dtMs * 0.5);
      }
    }

    return this.mode;
  }

  getMode(): WaterQualityMode {
    return this.override === "auto" ? this.mode : this.override;
  }

  getFpsEstimate(): number {
    return Math.round((1000 / Math.max(1, this.emaFrameMs)) * 10) / 10;
  }

  setOverride(next: WaterQualityOverride): void {
    this.override = next;
  }

  getOverride(): WaterQualityOverride {
    return this.override;
  }
}
