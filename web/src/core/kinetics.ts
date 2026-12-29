// kinetics.ts — Two-Tier Honest 60fps Kinetic Engine for HK City Monitor 2.0.
//
// Tier 1 (Measured GPS): Dead-reckoning for real GPS telemetry (ADS-B aircraft & AIS vessels).
//   Projects forward along (speed, bearing, vertical rate) for at most MAX_EXTRAPOLATE_S (60s).
//   Past 60s, motion FREEZES cleanly and marks `frozen: true` — we never hallucinate movement
//   when an upstream feed goes silent.
//
// Tier 2 (Estimated [推算]): Polyline-snapped gliding for transit & harbour ferries whose
//   operators publish schedules/ETAs rather than live GPS. Clearly tagged `estimated: true`.

const EARTH_R_M = 6_371_000;
const KNOT_TO_MPS = 0.514444;
const FT_TO_M = 0.3048;
const FPM_TO_MPS = FT_TO_M / 60;
const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

/** Hard epistemic ceiling: stop dead-reckoning GPS fixes older than 60 seconds. */
export const MAX_EXTRAPOLATE_S = 60;

export interface GpsTrack {
  id: string;
  lat: number;
  lon: number;
  /** Barometric altitude in feet (null for surface vessels or ground aircraft). */
  altFt: number | null;
  /** Ground speed in knots. */
  speedKt: number;
  /** Heading/track in degrees clockwise from North. */
  bearingDeg: number;
  /** Vertical climb/descent rate in ft/min. */
  verticalFpm?: number;
  /** Observed timestamp in epoch ms. */
  observedMs: number;
  onGround?: boolean;
}

export interface KineticPosition {
  lat: number;
  lon: number;
  altM: number;
  bearingDeg: number;
  /** True when the track has exceeded MAX_EXTRAPOLATE_S and motion is paused. */
  frozen: boolean;
  /** Seconds elapsed since the publisher's observation timestamp. */
  ageS: number;
}

/** Move a WGS84 point forward by `distM` metres along `bearingDeg` (clockwise from North). */
export function destinationPoint(lat: number, lon: number, bearingDeg: number, distM: number): [number, number] {
  if (!Number.isFinite(distM) || distM === 0) return [lat, lon];
  const δ = distM / EARTH_R_M;
  const θ = bearingDeg * DEG;
  const φ1 = lat * DEG;
  const λ1 = lon * DEG;
  const sinφ1 = Math.sin(φ1);
  const cosφ1 = Math.cos(φ1);
  const sinδ = Math.sin(δ);
  const cosδ = Math.cos(δ);

  const sinφ2 = sinφ1 * cosδ + cosφ1 * sinδ * Math.cos(θ);
  const φ2 = Math.asin(Math.max(-1, Math.min(1, sinφ2)));
  const y = Math.sin(θ) * sinδ * cosφ1;
  const x = cosδ - sinφ1 * Math.sin(φ2);
  const λ2 = λ1 + Math.atan2(y, x);
  return [φ2 * RAD, λ2 * RAD];
}

/** Project a Tier-1 GPS track to `nowMs`, freezing strictly past `MAX_EXTRAPOLATE_S`. */
export function deadReckonGps(track: GpsTrack, nowMs: number): KineticPosition {
  const rawAgeS = Math.max(0, (nowMs - track.observedMs) / 1000);
  const frozen = rawAgeS > MAX_EXTRAPOLATE_S;
  const dtS = track.onGround ? 0 : Math.min(rawAgeS, MAX_EXTRAPOLATE_S);
  const distM = Math.max(0, track.speedKt) * KNOT_TO_MPS * dtS;
  const [lat, lon] = destinationPoint(track.lat, track.lon, track.bearingDeg, distM);
  const baseAltM = track.altFt !== null && !track.onGround ? Math.max(0, track.altFt * FT_TO_M) : 0;
  const climbM = !track.onGround && Number.isFinite(track.verticalFpm) ? (track.verticalFpm ?? 0) * FPM_TO_MPS * dtS : 0;
  return {
    lat,
    lon,
    altM: Math.max(0, baseAltM + climbM),
    bearingDeg: ((track.bearingDeg % 360) + 360) % 360,
    frozen,
    ageS: rawAgeS,
  };
}

/** Great-circle bearing from point A to point B (degrees clockwise from North). */
export function segmentBearingDeg(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = bLat - aLat;
  const dLon = (bLon - aLon) * Math.cos((((aLat + bLat) / 2) * Math.PI) / 180);
  if (dLat === 0 && dLon === 0) return 0;
  return ((Math.atan2(dLon, dLat) * RAD) % 360 + 360) % 360;
}

/** Approximate planar distance in metres at Hong Kong latitudes (accurate <0.1% locally). */
function segmentLengthM(a: [number, number], b: [number, number]): number {
  const midLat = ((a[1] + b[1]) / 2) * DEG;
  const dx = (b[0] - a[0]) * 111_320 * Math.cos(midLat);
  const dy = (b[1] - a[1]) * 110_950;
  return Math.hypot(dx, dy);
}

/** Sample a position and clockwise-from-North heading along a `[lon, lat][]` polyline at `t ∈ [0, 1]`. */
export function samplePolyline(
  coords: readonly [number, number][],
  tRaw: number,
): { lon: number; lat: number; bearingDeg: number } {
  if (coords.length === 0) return { lon: 114.17, lat: 22.3, bearingDeg: 0 };
  if (coords.length === 1) return { lon: coords[0]![0], lat: coords[0]![1], bearingDeg: 0 };
  const t = Math.max(0, Math.min(1, tRaw));
  const segLens: number[] = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const l = segmentLengthM(coords[i]!, coords[i + 1]!);
    segLens.push(l);
    total += l;
  }
  if (total === 0) return { lon: coords[0]![0], lat: coords[0]![1], bearingDeg: 0 };
  let target = t * total;
  for (let i = 0; i < segLens.length; i++) {
    const l = segLens[i]!;
    const a = coords[i]!;
    const b = coords[i + 1]!;
    if (target <= l || i === segLens.length - 1) {
      const k = l > 0 ? Math.max(0, Math.min(1, target / l)) : 0;
      return {
        lon: a[0] + (b[0] - a[0]) * k,
        lat: a[1] + (b[1] - a[1]) * k,
        bearingDeg: segmentBearingDeg(a[1], a[0], b[1], b[0]),
      };
    }
    target -= l;
  }
  const last = coords[coords.length - 1]!;
  return { lon: last[0], lat: last[1], bearingDeg: 0 };
}
