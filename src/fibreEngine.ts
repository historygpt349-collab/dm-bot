import { Track, clamp01, smoothstep } from './keyframes.ts';

const STAGE_HEX = [0x0e / 255, 0x09 / 255, 0x04 / 255];
const HIGHLIGHT_HEX = [0xf7 / 255, 0xe6 / 255, 0xc4 / 255];
const GOLD_HEX = [0xe7 / 255, 0xbd / 255, 0x64 / 255];
const DEEP_HEX = [0xa5 / 255, 0x6e / 255, 0x36 / 255];

function sq3(c: readonly number[]): [number, number, number] {
  return [c[0] * c[0], c[1] * c[1], c[2] * c[2]];
}

const C_STAGE = sq3(STAGE_HEX);
const C_HIGHLIGHT = sq3(HIGHLIGHT_HEX);
const C_GOLD = sq3(GOLD_HEX);
const C_DEEP = sq3(DEEP_HEX);

// Deterministic PRNG so strands and wall beads remain stable across frames
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 16-point Catmull-Rom tube loop (enters low left, loops up, curls down, exits right)
const TUBE_POINTS: readonly [number, number, number][] = [
  [-2.35, -0.82, -0.55],
  [-1.75, -0.58, -0.25],
  [-1.12, -0.22, 0.15],
  [-0.55, 0.25, 0.42],
  [-0.12, 0.68, 0.52],
  [0.28, 0.85, 0.35],
  [0.54, 0.62, -0.05],
  [0.44, 0.16, -0.45],
  [0.02, -0.24, -0.58],
  [-0.36, -0.18, -0.25],
  [-0.34, 0.22, 0.25],
  [0.04, 0.46, 0.56],
  [0.58, 0.36, 0.48],
  [1.14, 0.04, 0.22],
  [1.72, -0.34, -0.12],
  [2.38, -0.62, -0.42],
];

// Story tracks over tau (3.2 .. 22.6)
const tracks = {
  camZ: new Track([
    [3.2, 0.0],
    [3.6, 0.5],
    [4.0, 2.4],
    [4.4, 3.2],
    [5.4, 3.5],
    [7.0, 3.5],
    [8.2, 2.1],
    [9.6, 0.25],
    [10.8, 0.0],
    [22.6, 0.0],
  ]),
  camYaw: new Track([
    [3.2, 0.0],
    [4.0, 0.12],
    [4.6, 0.18],
    [7.0, 0.18],
    [8.5, 0.06],
    [9.8, 0.0],
    [22.6, 0.0],
  ]),
  bokehFade: new Track([
    [3.2, 1.0],
    [3.3, 1.0],
    [4.6, 0.0],
    [22.6, 0.0],
  ]),
  heroOriginDrop: new Track([
    [3.2, 0.0],
    [4.6, 0.25],
    [7.0, 0.25],
    [9.2, 0.22],
    [11.6, 0.18],
  ]),
  heroWaveAmp: new Track([
    [3.2, 0.012],
    [4.6, 0.23],
    [7.0, 0.23],
    [8.4, 0.05],
    [11.6, 0.04],
  ]),
  heroCurl: new Track([
    [3.2, 0.0],
    [4.6, 0.35],
    [7.0, 0.35],
    [8.4, 0.08],
    [11.6, 0.05],
  ]),
  heroWallX: new Track([
    [3.2, 0.47],
    [3.6, 0.48],
    [4.6, 0.53],
    [7.0, 0.55],
    [11.6, 0.58],
  ]),
  heroWallBeads: new Track([
    [3.2, 0.18],
    [3.4, 1.0],
    [7.2, 1.0],
    [8.2, 0.0],
  ]),
  heroSpreadMul: new Track([
    [7.0, 1.0],
    [8.4, 0.38],
    [11.6, 0.34],
  ]),
  heroDensity: new Track([
    [7.0, 1.0],
    [8.4, 0.3],
    [11.6, 0.15],
  ]),
  heroAlpha: new Track([
    [7.0, 1.0],
    [8.4, 0.75],
    [9.2, 0.72],
    [11.6, 0.0],
  ]),
  heroShiftX: new Track([
    [9.2, 0.0],
    [11.6, 0.45],
  ]),
  lineReveal: new Track([
    [4.15, 0.0],
    [4.6, 1.0],
    [5.1, 1.0],
    [5.8, 0.0],
  ]),
  nodeGlow: new Track([
    [4.35, 0.0],
    [4.6, 1.0],
    [8.2, 0.85],
    [9.8, 0.45],
    [11.4, 0.0],
  ]),
  brushReveal: new Track([
    [4.6, 0.0],
    [4.7, 0.2],
    [4.85, 0.38],
    [5.0, 0.52],
    [5.2, 0.68],
    [5.5, 0.86],
    [5.9, 1.0],
    [11.5, 1.0],
    [12.4, 0.0],
  ]),
  brushAlpha: new Track([
    [4.6, 0.0],
    [4.75, 1.0],
    [9.8, 1.0],
    [11.5, 0.78],
    [12.4, 0.0],
  ]),
  brushWidth: new Track([
    [4.6, 2.8],
    [7.0, 2.8],
    [8.2, 1.9],
    [12.4, 1.9],
  ]),
  brushDof: new Track([
    [4.6, 0.16],
    [7.0, 0.14],
    [8.0, 0.06],
    [12.4, 0.06],
  ]),
  brushFocusOffset: new Track([
    [4.6, 2.8],
    [7.0, 2.8],
    [8.0, 0.0],
    [12.4, 0.0],
  ]),
  brushDroop: new Track([
    [4.6, 2.2],
    [7.0, 2.0],
    [7.6, 0.9],
    [8.2, 0.2],
    [9.2, 0.1],
    [12.4, 0.08],
  ]),
  brushSpread: new Track([
    [4.6, 1.0],
    [7.0, 1.1],
    [8.2, 1.8],
    [9.8, 2.2],
    [12.4, 2.2],
  ]),
  brushNodeX: new Track([
    [4.6, 0.605],
    [7.0, 0.6],
    [8.6, 0.92],
    [9.8, 1.08],
    [12.4, 1.08],
  ]),
  brushNodeY: new Track([
    [4.6, 0.5],
    [7.0, 0.5],
    [8.6, 0.28],
    [9.8, 0.18],
    [12.4, 0.18],
  ]),
  w2Active: new Track([
    [8.45, 0.0],
    [8.55, 1.0],
    [11.4, 1.0],
    [11.9, 0.0],
  ]),
  w2Sharp: new Track([
    [8.5, 0.0],
    [9.05, 1.0],
  ]),
  w2X: new Track([
    [8.5, 0.38],
    [9.1, 0.49],
    [9.25, 0.52],
    [9.8, 0.58],
    [10.5, 0.62],
    [11.5, 0.7],
  ]),
  w2Beads: new Track([
    [8.55, 0.0],
    [9.0, 1.0],
    [10.4, 1.0],
    [11.2, 0.0],
  ]),
  beamReveal: new Track([
    [9.0, 0.0],
    [9.3, 0.2],
    [9.6, 0.45],
    [10.0, 0.8],
    [10.4, 1.0],
    [18.6, 1.0],
  ]),
  beamAlpha: new Track([
    [9.0, 0.0],
    [9.25, 1.0],
    [18.2, 1.0],
    [18.6, 0.0],
  ]),
  beamAnchorX: new Track([
    [9.0, 0.52],
    [9.4, 0.58],
    [9.8, 0.62],
    [10.4, 0.66],
    [12.0, 0.5],
    [15.8, 0.5],
  ]),
  beamRoll: new Track([
    [9.0, 0.0],
    [12.0, -0.35],
    [12.4, -0.52],
    [12.8, -0.7],
    [13.1, -1.15],
    [13.4, -1.8],
    [13.7, -2.62],
    [14.0, -3.1],
    [14.5, -Math.PI],
    [18.6, -Math.PI],
  ]),
  beamToHourglass: new Track([
    [12.0, 0.0],
    [13.2, 0.35],
    [14.0, 0.88],
    [14.5, 1.0],
  ]),
  hourglassRadius: new Track([
    [12.4, 0.4],
    [13.4, 0.62],
    [14.0, 1.0],
    [14.5, 1.35],
    [15.7, 1.35],
    [16.4, 0.03],
  ]),
  hourglassTwist: new Track([
    [12.5, 0.6],
    [14.5, 2.75],
    [16.4, 2.75],
  ]),
  beamWidth: new Track([
    [9.0, 1.9],
    [13.2, 2.5],
    [14.5, 3.6 * 0.8],
    [16.2, 2.8],
    [18.6, 3.1],
  ]),
  beamFocusOffset: new Track([
    [9.0, 0.0],
    [13.1, 1.5],
    [13.4, 9.0],
    [13.8, 1.2],
    [14.4, 0.0],
  ]),
  beamDof: new Track([
    [9.0, 0.05],
    [13.3, 0.18],
    [14.3, 0.05],
    [16.0, 0.05],
    [18.4, 0.11],
  ]),
  tubeMorph: new Track([
    [16.0, 0.0],
    [16.5, 0.68],
    [17.0, 1.0],
  ]),
  tubeScale: new Track([
    [16.0, 0.7],
    [16.4, 0.82],
    [16.8, 0.98],
    [17.2, 1.08],
    [17.6, 1.22],
    [18.0, 1.5],
    [18.4, 1.9],
  ]),
  tubeZ: new Track([
    [16.0, 0.0],
    [16.5, 0.6],
    [16.9, 0.9],
    [17.3, 1.4],
    [17.8, 3.0],
    [18.4, 4.4],
  ]),
  tubeX: new Track([
    [16.0, 0.0],
    [18.4, 0.7],
  ]),
  tubeTiltX: new Track([
    [16.0, 0.0],
    [18.4, 0.9],
  ]),
  irisAlpha: new Track([
    [18.55, 0.0],
    [18.85, 1.0],
    [22.6, 1.0],
  ]),
  irisInner: new Track([
    [18.6, 0.03],
    [18.8, 0.04],
    [19.2, 0.09],
    [19.6, 0.16],
    [20.2, 0.32],
    [22.6, 0.34],
  ]),
  irisOuter: new Track([
    [18.6, 0.05],
    [18.8, 0.09],
    [19.2, 0.19],
    [19.6, 0.45],
    [20.2, 0.95],
    [22.6, 0.98],
  ]),
  irisTilt: new Track([
    [18.6, 0.8],
    [20.2, 0.5],
    [22.6, 0.5],
  ]),
  irisY: new Track([
    [18.6, 0.5],
    [20.2, 0.4],
    [22.6, 0.36],
  ]),
};

const INTRO_LEN_TRACK = new Track([
  [0.2, 0.0],
  [0.4, 0.26],
  [0.6, 0.43],
  [1.0, 0.72],
  [1.5, 0.9],
  [2.1, 1.0],
]);

// GLSL shared utilities
const COMMON_GLSL = /* glsl */ `
precision highp float;

uniform vec2 uRes;
uniform float uDpr;
uniform float uTime;
uniform float uCamZ;
uniform float uCamYaw;
uniform float uPortrait;
uniform vec3 uHighlight;
uniform vec3 uGold;
uniform vec3 uDeep;

float halfH() { return 6.0 * tan(radians(15.0)); }
float halfW() { return halfH() * (uRes.x / max(uRes.y, 1.0)); }

vec2 screenToWorld(vec2 s) {
  return vec2((s.x - 0.5) * 2.0 * halfW(), (0.5 - s.y) * 2.0 * halfH());
}

vec4 projectPoint(vec3 p) {
  // Camera at (0, 0, 6) shifted by dolly uCamZ, yawed around Y
  float dz = 6.0 - uCamZ;
  vec3 rel = p - vec3(0.0, 0.0, 6.0 - uCamZ);
  float cy = cos(uCamYaw);
  float sy = sin(uCamYaw);
  vec3 cam = vec3(
    rel.x * cy + rel.z * sy,
    rel.y,
    -rel.x * sy + rel.z * cy
  );
  // Restore camera z=6 space offset
  float w = max(0.08, -cam.z);
  float f = 1.0 / tan(radians(15.0));
  float aspect = uRes.x / max(uRes.y, 1.0);
  vec2 ndc = vec2((cam.x * f / aspect) / w, (cam.y * f) / w);
  return vec4(ndc, w, dz);
}

// 20-step arc-length fan integration
vec3 evalFan(
  float sNorm,
  vec4 p0,
  vec4 p1,
  vec2 originScreen,
  float totalLen,
  float spread,
  float droop,
  float waveAmp,
  float curlGain,
  float stemShare,
  float isBrushMode
) {
  vec2 org = screenToWorld(originScreen);
  float rA = p0.x;
  float rB = p0.y;
  float rC = p0.z;
  float rD = p0.w;

  // Target angle pointing left (-PI) with spread, 55% snapped to 7 loose layers
  float band = (rA < 0.55) ? (floor(rB * 7.0) / 6.0 - 0.5) * 2.0 : (rB * 2.0 - 1.0);
  float signHalf = (isBrushMode > 0.5) ? (rC < 0.5 ? 1.0 : -1.0) : sign(band + 0.0001);
  float thetaTarget = 3.14159265 + band * spread * 0.52;
  if (isBrushMode > 0.5) {
    thetaTarget = 3.14159265 + signHalf * (0.12 + rB * spread * 0.48);
  }

  float theta0 = 3.14159265;
  float s0 = 0.22 + rC * 0.35;
  float blendLate = rD;
  float freq = 1.6 + p1.x * 2.0;
  float phase = p1.y * 6.283185;
  float speed = 0.65 + p1.z * 0.85;
  float az = (p1.w - 0.5) * 1.4;
  float nearLens = (p1.w > 0.965) ? 1.0 : 0.0;

  vec2 pos = org;
  float z = az * (0.45 + nearLens * 2.6);
  float ds = totalLen / 20.0;
  float maxStep = sNorm * 20.0;

  for (int i = 0; i < 20; i++) {
    float fi = float(i);
    if (fi >= maxStep) break;
    float frac = min(1.0, maxStep - fi);
    float s = (fi + 0.5 * frac) / 20.0;

    float afterStem = smoothstep(max(0.0, stemShare - 0.04), stemShare + 0.08, s);
    float e1 = 1.0 - exp(-s / max(0.08, s0));
    float e2 = 1.0 - exp(-(s * s) / max(0.04, s0 * s0));
    float bend = mix(e1, e2, blendLate) * afterStem;

    float curl = p1.w * (1.0 - p0.z) * 0.55 * (rA - 0.5) * curlGain * s * afterStem;
    float waveFade = smoothstep(0.0, 0.35, s) * afterStem;
    float wave = sin(s * freq * 3.0 + phase - uTime * speed * 1.4) * waveAmp * waveFade;

    float heading = mix(theta0, thetaTarget, bend) + curl + wave;

    // Gravity droop pulling downward (-PI/2 = -1.5708), capped at -1.62 rad in world
    float targetDirX = cos(heading);
    float targetDirY = sin(heading) - droop * s * s * 0.48 * afterStem;
    float angle = atan(targetDirY, targetDirX);
    if (droop > 0.15 && targetDirY < 0.0) {
      angle = max(angle, -1.62);
    }

    float stepLen = ds * frac;
    pos.x += cos(angle) * stepLen;
    pos.y += sin(angle) * stepLen;
    z += sin(az) * stepLen * 0.28 * afterStem;
  }

  return vec3(pos, z);
}

vec3 catmullRom(vec3 p0, vec3 p1, vec3 p2, vec3 p3, float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return 0.5 * (
    (2.0 * p1) +
    (-p0 + p2) * t +
    (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2 +
    (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
  );
}
`;

const STRAND_VS = /* glsl */ `#version 300 es
${COMMON_GLSL}

layout(location = 0) in float aSeg;
layout(location = 1) in float aSide;
layout(location = 2) in vec4 aSeed0;
layout(location = 3) in vec4 aSeed1;
layout(location = 4) in float aIdx;

uniform int uMode; // 0 = fan/brush, 1 = beam/hourglass/tube, 2 = single line, 3 = iris
uniform float uCount;
uniform float uReveal;
uniform float uAlpha;
uniform float uWidth;
uniform float uFocus;
uniform float uDof;
uniform vec2 uOrigin;
uniform float uLength;
uniform float uSpread;
uniform float uDroop;
uniform float uWaveAmp;
uniform float uCurlGain;
uniform float uStemShare;
uniform float uIsBrush;
uniform float uWallX;
uniform float uWallSharp;
uniform float uWallDim;
uniform float uShiftX;

// Mode 1 (beam / hourglass / tube)
uniform float uRoll;
uniform float uToHourglass;
uniform float uRadius;
uniform float uTwist;
uniform float uTubeMorph;
uniform float uTubeScale;
uniform vec3 uTubeOffset;
uniform float uTubeTiltX;
uniform vec3 uTubePts[16];

// Mode 3 (iris)
uniform float uIrisInner;
uniform float uIrisOuter;
uniform float uIrisTilt;
uniform float uIrisY;

out float vSide;
out float vS;
out float vBright;
out float vColorMix;
out float vAlpha;

vec3 sampleTube(float u) {
  float f = clamp(u, 0.0, 0.9999) * 15.0;
  int i = int(floor(f));
  float t = fract(f);
  int i0 = max(0, i - 1);
  int i1 = i;
  int i2 = min(15, i + 1);
  int i3 = min(15, i + 2);
  return catmullRom(uTubePts[i0], uTubePts[i1], uTubePts[i2], uTubePts[i3], t);
}

vec3 evalStrand(float s) {
  if (uMode == 0) {
    vec3 p = evalFan(s, aSeed0, aSeed1, uOrigin, uLength, uSpread, uDroop, uWaveAmp, uCurlGain, uStemShare, uIsBrush);
    p.x += uShiftX * halfW();
    return p;
  }
  if (uMode == 2) {
    vec2 org = screenToWorld(uOrigin);
    vec2 dst = screenToWorld(vec2(uWallX, uOrigin.y));
    float yWave = sin(s * 5.0 - uTime * 2.2) * 0.012 * sin(s * 3.14159);
    return vec3(mix(org.x, dst.x, s), mix(org.y, dst.y, s) + yWave, 0.2);
  }
  if (uMode == 3) {
    float ang = (aIdx / max(uCount, 1.0)) * 6.283185 + (aSeed0.x - 0.5) * 0.025;
    float rMul = 0.86 + aSeed0.y * 0.24;
    float r = mix(uIrisInner, uIrisOuter * rMul, s);
    float coneZ = -s * 0.28;
    vec3 p = vec3(cos(ang) * r, sin(ang) * r, coneZ);
    // Tilt forward
    float ct = cos(uIrisTilt);
    float st = sin(uIrisTilt);
    p = vec3(p.x, p.y * ct - p.z * st, p.y * st + p.z * ct);
    float sc = mix(1.0, 0.68, uPortrait);
    p.xy *= sc;
    vec2 center = screenToWorld(vec2(0.5, uIrisY));
    p.xy += center;
    return p;
  }

  // Mode 1: Beam -> Hourglass -> Flying Satin Tube
  float orderedIdx = floor(aSeed0.x * 72.0) / 72.0;
  float ang = mix(aSeed0.x, orderedIdx, uToHourglass) * 6.283185;
  float layerR = mix(0.75 + aSeed1.x * 0.45, 1.0, uToHourglass);

  // Beam horn shape starting from uOrigin (W2 wall)
  vec2 anchor = screenToWorld(uOrigin);
  float beamLen = uLength;
  float hornProfile = 0.04 + 0.36 * sin(s * 3.14159) + 0.05 * s;
  float beamWave = sin(s * 4.2 + aSeed1.y * 6.283185 - uTime * 1.4) * 0.06 * (1.0 - uToHourglass);
  vec3 pBeam = vec3(
    anchor.x - s * beamLen,
    anchor.y + sin(ang) * hornProfile * layerR + beamWave,
    cos(ang) * hornProfile * layerR
  );

  // Ruled hourglass between two rings offset by twist
  float halfLen = 1.45 * mix(1.0, 0.72, uPortrait);
  float angA = ang;
  float angB = ang + uTwist;
  vec3 ringA = vec3(cos(angA) * uRadius, sin(angA) * uRadius, -halfLen);
  vec3 ringB = vec3(cos(angB) * uRadius, sin(angB) * uRadius, halfLen);
  vec3 pHourglass = mix(ringA, ringB, s);

  // Roll around Z
  float cr = cos(uRoll);
  float sr = sin(uRoll);
  vec3 pJoined = mix(pBeam, pHourglass, uToHourglass);
  pJoined = vec3(
    pJoined.x * cr - pJoined.y * sr,
    pJoined.x * sr + pJoined.y * cr,
    pJoined.z
  );

  // Flying satin tube along 16-pt Catmull-Rom path
  if (uTubeMorph > 0.001) {
    vec3 c0 = sampleTube(s);
    vec3 c1 = sampleTube(min(1.0, s + 0.01));
    vec3 tanDir = normalize(c1 - c0 + vec3(1e-5, 0.0, 0.0));
    vec3 upRef = abs(tanDir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 nrm = normalize(cross(tanDir, upRef));
    vec3 bin = cross(tanDir, nrm);
    float ph = aSeed0.x * 6.283185 + s * 4.0;
    float tubeR = 0.048 * (0.65 + 0.35 * aSeed0.y);
    vec3 pTube = c0 + (nrm * cos(ph) + bin * sin(ph)) * tubeR;

    pTube *= uTubeScale * mix(1.0, 0.68, uPortrait);
    float ct = cos(uTubeTiltX);
    float st = sin(uTubeTiltX);
    pTube = vec3(pTube.x, pTube.y * ct - pTube.z * st, pTube.y * st + pTube.z * ct);
    pTube += uTubeOffset;
    pJoined = mix(pJoined, pTube, uTubeMorph);
  }

  return pJoined;
}

void main() {
  float idxNorm = aIdx / max(uCount, 1.0);
  if (idxNorm > uReveal && uMode == 0 && uIsBrush < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    return;
  }

  float lenScale = (uMode == 0) ? (0.72 + 0.35 * aSeed0.w) : 1.0;
  float maxS = clamp(uReveal * lenScale, 0.001, 1.0);
  float s = aSeg * maxS;

  vec3 p = evalStrand(s);
  vec3 pPrev = evalStrand(max(0.0, s - 0.012));
  vec3 pNext = evalStrand(min(maxS, s + 0.012));

  vec4 pr = projectPoint(p);
  vec4 prPrev = projectPoint(pPrev);
  vec4 prNext = projectPoint(pNext);

  vec2 dir = (prNext.xy - prPrev.xy) * vec2(uRes.x / max(uRes.y, 1.0), 1.0);
  float dLen = length(dir);
  vec2 tangent = dLen > 1e-5 ? dir / dLen : vec2(1.0, 0.0);
  vec2 normalPx = vec2(-tangent.y, tangent.x);

  float w = pr.z;
  float baseW = uWidth * uDpr * (6.0 / w) * (0.55 + 0.9 * aSeed1.x);
  float dofW = abs(w - uFocus) * uDof * uDpr;
  float finalW = baseW + dofW;
  float dofAtten = clamp(baseW / max(finalW, 0.5), 0.06, 1.0);

  vec2 offsetNdc = normalPx * (aSide * finalW) / uRes;
  gl_Position = vec4(pr.xy + offsetNdc, 0.0, 1.0);

  // Tip soft 6% fade
  float tipFade = 1.0 - smoothstep(0.94, 1.0, aSeg);
  float rootFade = (uMode == 3) ? smoothstep(0.0, 0.08, aSeg) : 1.0;

  // Particle wall dimming for fan modes
  float wallFade = 1.0;
  if (uMode == 0 && uWallDim > 0.001) {
    float sx = 0.5 + pr.x * 0.5;
    float ragged = uWallX + (aSeed1.z - 0.5) * 0.035;
    float softBand = mix(0.065, 0.012, uWallSharp);
    float leftSide = 1.0 - smoothstep(ragged - softBand, ragged + softBand, sx);
    wallFade = mix(1.0, 0.30, leftSide * uWallDim);
  }

  // Satin tube shading for Mode 1
  float satin = 1.0;
  if (uMode == 1 && uTubeMorph > 0.01) {
    float ph = aSeed0.x * 6.283185;
    float rim = cos(ph);
    float sFactor = mix(0.12, 1.5, rim * rim);
    satin = mix(1.0, sFactor, uTubeMorph);
  }

  float irisFalloff = (uMode == 3) ? mix(1.1, 0.7, aSeg) : 1.0;
  float bandBright = 0.45 + 0.85 * aSeed1.y;

  vSide = aSide;
  vS = aSeg;
  vBright = bandBright * satin * irisFalloff;
  vColorMix = (uMode == 3) ? aSeg : (0.15 + 0.85 * aSeg);
  vAlpha = uAlpha * dofAtten * tipFade * rootFade * wallFade;
}
`;

const STRAND_FS = /* glsl */ `#version 300 es
precision highp float;

in float vSide;
in float vS;
in float vBright;
in float vColorMix;
in float vAlpha;

uniform vec3 uHighlight;
uniform vec3 uGold;
uniform vec3 uDeep;

out vec4 fragColor;

void main() {
  if (vAlpha <= 0.002) discard;
  float x = vSide * 2.35;
  float body = exp(-x * x * 4.5);
  float core = exp(-x * x * 24.0);
  float profile = body * 0.42 + core * 1.15;

  vec3 outerCol = mix(uGold, uDeep, smoothstep(0.28, 1.0, vColorMix));
  vec3 col = mix(outerCol, uHighlight, clamp(core * 0.95 + (1.0 - vColorMix) * 0.42, 0.0, 1.0));

  float a = profile * vAlpha * vBright;
  fragColor = vec4(col * a, a);
}
`;

const BEAD_VS = /* glsl */ `#version 300 es
${COMMON_GLSL}

layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aSeed0;
layout(location = 2) in vec4 aSeed1;
layout(location = 3) in float aIdx;

uniform int uBeadMode; // 0 = wall beads, 1 = bokeh, 2 = node
uniform float uWallX;
uniform float uWallAlpha;
uniform vec2 uOrigin;
uniform float uLength;
uniform float uSpread;
uniform float uDroop;
uniform float uWaveAmp;
uniform float uCurlGain;
uniform float uStemShare;
uniform float uIsBrush;
uniform float uScrollFrac;

out vec2 vUv;
out float vAlpha;
out float vBright;
out float vSoft;

void main() {
  vUv = aCorner;
  if (uWallAlpha <= 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vAlpha = 0.0;
    return;
  }

  vec3 pos = vec3(0.0);
  float pxSize = 6.0;
  float bright = 1.0;
  float soft = 0.0;

  if (uBeadMode == 2) {
    // Glowing node where line meets wall
    vec2 w = screenToWorld(uOrigin);
    pos = vec3(w, 0.2);
    pxSize = mix(110.0, 74.0, uPortrait);
    bright = 1.35;
    soft = 1.0;
  } else if (uBeadMode == 1) {
    // 30 drifting gold bokeh discs
    float driftX = fract(aSeed0.x - uTime * (0.008 + aSeed0.z * 0.01) - uScrollFrac * 0.45);
    float floatY = aSeed0.y + sin(uTime * (0.4 + aSeed0.w * 0.5) + aSeed1.x * 6.28) * 0.035;
    vec2 w = screenToWorld(vec2(driftX, floatY));
    pos = vec3(w, -0.5 + aSeed1.y * 1.8);
    pxSize = (10.0 + aSeed1.z * aSeed1.z * 150.0) * mix(1.0, 0.65, uPortrait);
    bright = 0.42;
    soft = 1.0;
  } else {
    // Wall beads on fan strands
    float isWall = step(aSeed1.w, 0.62);
    float isBig = step(0.93, aSeed0.w) * isWall;
    float raggedWall = uWallX - 0.008 + (aSeed1.z - 0.5) * 0.035;

    float bestS = 0.45 + 0.35 * aSeed0.w;
    if (isWall > 0.5) {
      float bestDiff = 99.0;
      for (int i = 1; i <= 28; i++) {
        float fs = float(i) / 28.0;
        vec3 pTest = evalFan(fs, aSeed0, aSeed1, uOrigin, uLength, uSpread, uDroop, uWaveAmp, uCurlGain, uStemShare, uIsBrush);
        vec4 prTest = projectPoint(pTest);
        float sx = 0.5 + prTest.x * 0.5;
        float diff = abs(sx - raggedWall);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestS = fs;
        }
      }
    } else {
      bestS = fract(0.32 + aSeed1.y * 0.5 + uTime * 0.03 * (0.5 + aSeed1.x));
    }

    pos = evalFan(bestS, aSeed0, aSeed1, uOrigin, uLength, uSpread, uDroop, uWaveAmp, uCurlGain, uStemShare, uIsBrush);
    pos.x += (aSeed1.x - 0.5) * 0.025;

    vec4 pr = projectPoint(pos);
    float w = pr.z;
    float baseDot = min(13.0, (3.0 + aSeed0.y * aSeed0.y * 10.0) * (6.0 / w)) * mix(1.0, 0.72, uPortrait);
    pxSize = (isBig > 0.5) ? min(110.0, baseDot * 7.0) : baseDot;
    float twinkle = (isWall > 0.5) ? 1.0 : (0.35 + 0.65 * sin(uTime * 3.5 + aSeed1.z * 25.0));
    bright = (0.7 + aSeed1.y * 1.2) * twinkle * ((isBig > 0.5) ? 0.16 : 1.0);
    soft = isBig;
  }

  vec4 pr = projectPoint(pos);
  vec2 offset = aCorner * (pxSize * uDpr) / uRes;
  gl_Position = vec4(pr.xy + offset, 0.0, 1.0);
  vAlpha = uWallAlpha;
  vBright = bright;
  vSoft = soft;
}
`;

const BEAD_FS = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;
in float vAlpha;
in float vBright;
in float vSoft;

uniform vec3 uHighlight;
uniform vec3 uGold;

out vec4 fragColor;

void main() {
  if (vAlpha <= 0.002) discard;
  float r = length(vUv);
  if (r > 1.0) discard;
  float sharpDisc = exp(-r * r * 5.2);
  float softDisc = pow(max(0.0, 1.0 - r * r), 2.4);
  float profile = mix(sharpDisc, softDisc, vSoft);
  vec3 col = mix(uGold, uHighlight, clamp(1.0 - r, 0.0, 1.0));
  float a = profile * vAlpha * vBright;
  fragColor = vec4(col * a, a);
}
`;

const QUAD_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const BLUR_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;
out vec4 fragColor;

void main() {
  // 9-tap separable Gaussian
  float w0 = 0.227027;
  float w1 = 0.1945946;
  float w2 = 0.1216216;
  float w3 = 0.054054;
  float w4 = 0.016216;

  vec3 sum = texture(uTex, vUv).rgb * w0;
  sum += texture(uTex, vUv + uStep * 1.0).rgb * w1;
  sum += texture(uTex, vUv - uStep * 1.0).rgb * w1;
  sum += texture(uTex, vUv + uStep * 2.0).rgb * w2;
  sum += texture(uTex, vUv - uStep * 2.0).rgb * w2;
  sum += texture(uTex, vUv + uStep * 3.0).rgb * w3;
  sum += texture(uTex, vUv - uStep * 3.0).rgb * w3;
  sum += texture(uTex, vUv + uStep * 4.0).rgb * w4;
  sum += texture(uTex, vUv - uStep * 4.0).rgb * w4;
  fragColor = vec4(sum, 1.0);
}
`;

const COMPOSITE_FS = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uSharp;
uniform sampler2D uBlurQ;
uniform sampler2D uBlurE;
uniform vec3 uStage;
out vec4 fragColor;

void main() {
  vec3 sharp = texture(uSharp, vUv).rgb;
  vec3 bq = texture(uBlurQ, vUv).rgb;
  vec3 be = texture(uBlurE, vUv).rgb;

  vec3 hdr = sharp * 1.14 + bq * 0.15 + be * 0.17;
  // Tone curve over warm near-black stage
  vec3 mapped = 1.0 - exp(-hdr * 1.05);
  vec3 linearCol = uStage + mapped * (1.0 - uStage);
  vec3 srgb = pow(max(linearCol, vec3(0.0)), vec3(1.0 / 2.2));
  fragColor = vec4(srgb, 1.0);
}
`;

interface FboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh) || 'Shader compile error';
    gl.deleteShader(sh);
    throw new Error(info);
  }
  return sh;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string,
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const prog = gl.createProgram()!;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) || 'Program link error';
    gl.deleteProgram(prog);
    throw new Error(info);
  }
  return prog;
}

function createSeedBuffer(
  gl: WebGL2RenderingContext,
  count: number,
  seedBase: number,
): { b0: WebGLBuffer; b1: WebGLBuffer; bIdx: WebGLBuffer } {
  const rand = mulberry32(seedBase);
  const d0 = new Float32Array(count * 4);
  const d1 = new Float32Array(count * 4);
  const idx = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    d0[i * 4 + 0] = rand();
    d0[i * 4 + 1] = rand();
    d0[i * 4 + 2] = rand();
    d0[i * 4 + 3] = rand();
    d1[i * 4 + 0] = rand();
    d1[i * 4 + 1] = rand();
    d1[i * 4 + 2] = rand();
    d1[i * 4 + 3] = rand();
    idx[i] = i;
  }
  const b0 = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, b0);
  gl.bufferData(gl.ARRAY_BUFFER, d0, gl.STATIC_DRAW);

  const b1 = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, b1);
  gl.bufferData(gl.ARRAY_BUFFER, d1, gl.STATIC_DRAW);

  const bIdx = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, bIdx);
  gl.bufferData(gl.ARRAY_BUFFER, idx, gl.STATIC_DRAW);

  return { b0, b1, bIdx };
}

export class FibreEngine {
  readonly supported: boolean;
  readonly isSoftwareGl: boolean;
  private gl: WebGL2RenderingContext | null = null;
  private canvas: HTMLCanvasElement;

  private strandProg!: WebGLProgram;
  private beadProg!: WebGLProgram;
  private blurProg!: WebGLProgram;
  private compProg!: WebGLProgram;

  private quadVao!: WebGLVertexArrayObject;
  private heroVao!: WebGLVertexArrayObject;
  private brushVao!: WebGLVertexArrayObject;
  private beamVao!: WebGLVertexArrayObject;
  private lineVao!: WebGLVertexArrayObject;
  private irisVao!: WebGLVertexArrayObject;
  private wall1Vao!: WebGLVertexArrayObject;
  private wall2Vao!: WebGLVertexArrayObject;
  private bokehVao!: WebGLVertexArrayObject;
  private nodeVao!: WebGLVertexArrayObject;

  private fboMain: FboTarget | null = null;
  private fboQ0: FboTarget | null = null;
  private fboQ1: FboTarget | null = null;
  private fboE0: FboTarget | null = null;
  private fboE1: FboTarget | null = null;

  private useFloat = false;
  private dpr = 1;
  private width = 1;
  private height = 1;

  private strandVertCount = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      powerPreference: 'high-performance',
    });

    if (!gl) {
      this.supported = false;
      this.isSoftwareGl = false;
      return;
    }

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererStr = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    this.isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(
      rendererStr,
    );

    const floatExt = gl.getExtension('EXT_color_buffer_float');
    this.useFloat = Boolean(floatExt);
    gl.getExtension('OES_texture_float_linear');

    this.gl = gl;
    this.supported = true;

    this.strandProg = createProgram(gl, STRAND_VS, STRAND_FS);
    this.beadProg = createProgram(gl, BEAD_VS, BEAD_FS);
    this.blurProg = createProgram(gl, QUAD_VS, BLUR_FS);
    this.compProg = createProgram(gl, QUAD_VS, COMPOSITE_FS);

    this.initGeometry(gl);
    this.resize(window.innerWidth, window.innerHeight);
  }

  private initGeometry(gl: WebGL2RenderingContext) {
    // Fullscreen quad
    this.quadVao = gl.createVertexArray()!;
    gl.bindVertexArray(this.quadVao);
    const qBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, qBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // 96-segment triangle strip
    const SEGS = 96;
    const segData = new Float32Array((SEGS + 1) * 2);
    const sideData = new Float32Array((SEGS + 1) * 2);
    for (let i = 0; i <= SEGS; i++) {
      const s = i / SEGS;
      segData[i * 2] = s;
      segData[i * 2 + 1] = s;
      sideData[i * 2] = -1;
      sideData[i * 2 + 1] = 1;
    }
    this.strandVertCount = (SEGS + 1) * 2;
    const segBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, segBuf);
    gl.bufferData(gl.ARRAY_BUFFER, segData, gl.STATIC_DRAW);

    const sideBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, sideBuf);
    gl.bufferData(gl.ARRAY_BUFFER, sideData, gl.STATIC_DRAW);

    const makeStrandVao = (count: number, seed: number) => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);

      gl.bindBuffer(gl.ARRAY_BUFFER, segBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, sideBuf);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 0, 0);

      const seeds = createSeedBuffer(gl, count, seed);
      gl.bindBuffer(gl.ARRAY_BUFFER, seeds.b0);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(2, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, seeds.b1);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(3, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, seeds.bIdx);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(4, 1);

      return vao;
    };

    this.heroVao = makeStrandVao(300, 101);
    this.brushVao = makeStrandVao(460, 202);
    this.beamVao = makeStrandVao(250, 303);
    this.lineVao = makeStrandVao(1, 404);
    this.irisVao = makeStrandVao(720, 505);

    // Bead quad
    const cornerBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const makeBeadVao = (count: number, seed: number) => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);

      gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      const seeds = createSeedBuffer(gl, count, seed);
      gl.bindBuffer(gl.ARRAY_BUFFER, seeds.b0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(1, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, seeds.b1);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(2, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, seeds.bIdx);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(3, 1);

      return vao;
    };

    this.wall1Vao = makeBeadVao(300, 101);
    this.wall2Vao = makeBeadVao(240, 202);
    this.bokehVao = makeBeadVao(30, 606);
    this.nodeVao = makeBeadVao(1, 707);

    // Upload static tube control points to strand program
    gl.useProgram(this.strandProg);
    const flatPts = new Float32Array(TUBE_POINTS.length * 3);
    TUBE_POINTS.forEach((p, idx) => {
      flatPts[idx * 3 + 0] = p[0];
      flatPts[idx * 3 + 1] = p[1];
      flatPts[idx * 3 + 2] = p[2];
    });
    const ptLoc = gl.getUniformLocation(this.strandProg, 'uTubePts');
    if (ptLoc) gl.uniform3fv(ptLoc, flatPts);
  }

  private makeFbo(w: number, h: number): FboTarget {
    const gl = this.gl!;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const internalFormat = this.useFloat ? gl.RGBA16F : gl.RGBA8;
    const type = this.useFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      tex,
      0,
    );
    return { fbo, tex, w, h };
  }

  private destroyFbo(t: FboTarget | null) {
    if (!t || !this.gl) return;
    this.gl.deleteFramebuffer(t.fbo);
    this.gl.deleteTexture(t.tex);
  }

  resize(viewW: number, viewH: number) {
    if (!this.gl) return;
    this.dpr = this.isSoftwareGl ? 1.0 : Math.min(window.devicePixelRatio || 1, 2.0);
    this.width = Math.max(1, Math.round(viewW * this.dpr));
    this.height = Math.max(1, Math.round(viewH * this.dpr));

    this.canvas.width = this.width;
    this.canvas.height = this.height;

    this.destroyFbo(this.fboMain);
    this.destroyFbo(this.fboQ0);
    this.destroyFbo(this.fboQ1);
    this.destroyFbo(this.fboE0);
    this.destroyFbo(this.fboE1);

    const qw = Math.max(1, Math.floor(this.width / 4));
    const qh = Math.max(1, Math.floor(this.height / 4));
    const ew = Math.max(1, Math.floor(this.width / 8));
    const eh = Math.max(1, Math.floor(this.height / 8));

    this.fboMain = this.makeFbo(this.width, this.height);
    this.fboQ0 = this.makeFbo(qw, qh);
    this.fboQ1 = this.makeFbo(qw, qh);
    this.fboE0 = this.makeFbo(ew, eh);
    this.fboE1 = this.makeFbo(ew, eh);
  }

  private setCommonUniforms(
    prog: WebGLProgram,
    timeSec: number,
    camZ: number,
    camYaw: number,
    portrait: number,
  ) {
    const gl = this.gl!;
    gl.uniform2f(gl.getUniformLocation(prog, 'uRes'), this.width, this.height);
    gl.uniform1f(gl.getUniformLocation(prog, 'uDpr'), this.dpr);
    gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), timeSec);
    gl.uniform1f(gl.getUniformLocation(prog, 'uCamZ'), camZ);
    gl.uniform1f(gl.getUniformLocation(prog, 'uCamYaw'), camYaw);
    gl.uniform1f(gl.getUniformLocation(prog, 'uPortrait'), portrait);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uHighlight'), C_HIGHLIGHT);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uGold'), C_GOLD);
    gl.uniform3fv(gl.getUniformLocation(prog, 'uDeep'), C_DEEP);
  }

  render(tau: number, introSec: number, elapsedSec: number, reducedMotion: boolean) {
    const gl = this.gl;
    if (!gl || !this.fboMain) return;

    const portrait =
      window.innerWidth <= 820 || window.innerWidth < window.innerHeight ? 1.0 : 0.0;
    const halfH = 6.0 * Math.tan((15 * Math.PI) / 180);
    const halfW = halfH * (this.width / Math.max(1, this.height));

    const effIntro = reducedMotion ? 10.0 : introSec;
    const camZ = tracks.camZ.eval(tau);
    const camYaw = tracks.camYaw.eval(tau);
    const focusBase = 6.0 - camZ * 0.9;
    const scrollFrac = clamp01((tau - 3.2) / (22.6 - 3.2));

    // 1. Render additive HDR fibres + beads into main FBO
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboMain.fbo);
    gl.viewport(0, 0, this.fboMain.w, this.fboMain.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    // --- Hero Fan ---
    const heroAlpha = tracks.heroAlpha.eval(tau) * smoothstep(0.15, 0.45, effIntro);
    const heroIntroLen = INTRO_LEN_TRACK.eval(effIntro);
    const heroIntroCount = 0.3 + 0.7 * smoothstep(0.3, 2.0, effIntro);
    const heroWallDim = smoothstep(1.9, 3.0, effIntro) * (1.0 - smoothstep(9.2, 11.4, tau));
    const heroOriginY = (portrait > 0.5 ? 0.36 : 0.55) + tracks.heroOriginDrop.eval(tau);
    const heroLen = 2.1 * halfW * (portrait > 0.5 ? 1.5 : 1.0);
    const heroSpread =
      2.05 * (portrait > 0.5 ? 0.85 : 1.0) * tracks.heroSpreadMul.eval(tau);
    const heroDroop = 0.14;
    const heroWave = tracks.heroWaveAmp.eval(tau);
    const heroCurl = tracks.heroCurl.eval(tau);
    const heroWallX = tracks.heroWallX.eval(tau);
    const heroCount = Math.round(300 * tracks.heroDensity.eval(tau));

    if (heroAlpha > 0.004 && heroCount > 0) {
      gl.useProgram(this.strandProg);
      this.setCommonUniforms(this.strandProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.strandProg, 'uMode'), 0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uCount'), 300);
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uReveal'),
        heroIntroLen * heroIntroCount,
      );
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uAlpha'), heroAlpha * 0.56);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWidth'), 1.65);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uFocus'), focusBase);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uDof'), 0.06);
      gl.uniform2f(gl.getUniformLocation(this.strandProg, 'uOrigin'), 1.0, heroOriginY);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uLength'), heroLen);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uSpread'), heroSpread);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uDroop'), heroDroop);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWaveAmp'), heroWave);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uCurlGain'), heroCurl);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uStemShare'), 0.0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uIsBrush'), 0.0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWallX'), heroWallX);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWallSharp'), 1.0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWallDim'), heroWallDim);
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uShiftX'),
        tracks.heroShiftX.eval(tau),
      );
      gl.bindVertexArray(this.heroVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.strandVertCount, heroCount);
    }

    // --- Hero Wall W1 Beads ---
    const w1BeadAlpha =
      smoothstep(1.9, 3.0, effIntro) * tracks.heroWallBeads.eval(tau) * heroAlpha;
    if (w1BeadAlpha > 0.004) {
      gl.useProgram(this.beadProg);
      this.setCommonUniforms(this.beadProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.beadProg, 'uBeadMode'), 0);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWallX'), heroWallX);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWallAlpha'), w1BeadAlpha * 0.95);
      gl.uniform2f(gl.getUniformLocation(this.beadProg, 'uOrigin'), 1.0, heroOriginY);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uLength'), heroLen);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uSpread'), heroSpread);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uDroop'), heroDroop);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWaveAmp'), heroWave);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uCurlGain'), heroCurl);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uStemShare'), 0.0);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uIsBrush'), 0.0);
      gl.bindVertexArray(this.wall1Vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 300);
    }

    // --- Bokeh ---
    const bokehAlpha =
      smoothstep(0.9, 1.8, effIntro) * tracks.bokehFade.eval(tau);
    if (bokehAlpha > 0.004) {
      gl.useProgram(this.beadProg);
      this.setCommonUniforms(this.beadProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.beadProg, 'uBeadMode'), 1);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWallAlpha'), bokehAlpha);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uScrollFrac'), scrollFrac);
      gl.bindVertexArray(this.bokehVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 30);
    }

    // --- Beat 2: Incoming Line & Glowing Node ---
    const lineRev = tracks.lineReveal.eval(tau);
    if (lineRev > 0.004) {
      gl.useProgram(this.strandProg);
      this.setCommonUniforms(this.strandProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.strandProg, 'uMode'), 2);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uCount'), 1);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uReveal'), lineRev);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uAlpha'), 1.35);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWidth'), 2.6);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uFocus'), focusBase);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uDof'), 0.12);
      gl.uniform2f(gl.getUniformLocation(this.strandProg, 'uOrigin'), 1.0, 0.5);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWallX'), 0.545 + 0.06);
      gl.bindVertexArray(this.lineVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.strandVertCount, 1);
    }

    const nodeX = tracks.brushNodeX.eval(tau);
    const nodeY = tracks.brushNodeY.eval(tau);
    const nodeGlow = tracks.nodeGlow.eval(tau);
    if (nodeGlow > 0.004) {
      gl.useProgram(this.beadProg);
      this.setCommonUniforms(this.beadProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.beadProg, 'uBeadMode'), 2);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWallAlpha'), nodeGlow);
      gl.uniform2f(gl.getUniformLocation(this.beadProg, 'uOrigin'), nodeX, nodeY);
      gl.bindVertexArray(this.nodeVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
    }

    // --- Beat 3 & 5: Node Brush -> Main Fan -> Second Wall W2 ---
    const brushAlpha = tracks.brushAlpha.eval(tau);
    const brushRev = tracks.brushReveal.eval(tau);
    const brushSpread = tracks.brushSpread.eval(tau) * (portrait > 0.5 ? 0.85 : 1.0);
    const brushLen = 1.3 * halfW * (portrait > 0.5 ? 1.45 : 1.0);
    const brushDroop = tracks.brushDroop.eval(tau);
    const w2Active = tracks.w2Active.eval(tau);
    const w2Sharp = tracks.w2Sharp.eval(tau);
    const w2X = tracks.w2X.eval(tau);

    if (brushAlpha > 0.004 && brushRev > 0.004) {
      gl.useProgram(this.strandProg);
      this.setCommonUniforms(this.strandProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.strandProg, 'uMode'), 0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uCount'), 460);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uReveal'), brushRev);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uAlpha'), brushAlpha * 0.48);
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uWidth'),
        tracks.brushWidth.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uFocus'),
        6.0 + tracks.brushFocusOffset.eval(tau),
      );
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uDof'), tracks.brushDof.eval(tau));
      gl.uniform2f(gl.getUniformLocation(this.strandProg, 'uOrigin'), nodeX, nodeY);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uLength'), brushLen);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uSpread'), brushSpread);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uDroop'), brushDroop);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWaveAmp'), 0.14);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uCurlGain'), 0.25);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uStemShare'), 0.14);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uIsBrush'), 1.0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWallX'), w2X);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWallSharp'), w2Sharp);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWallDim'), w2Active);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uShiftX'), 0.0);
      gl.bindVertexArray(this.brushVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.strandVertCount, 460);
    }

    // --- Second Wall W2 Beads ---
    const w2Beads = tracks.w2Beads.eval(tau) * brushAlpha;
    if (w2Beads > 0.004) {
      gl.useProgram(this.beadProg);
      this.setCommonUniforms(this.beadProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.beadProg, 'uBeadMode'), 0);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWallX'), w2X);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWallAlpha'), w2Beads * 0.95);
      gl.uniform2f(gl.getUniformLocation(this.beadProg, 'uOrigin'), nodeX, nodeY);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uLength'), brushLen);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uSpread'), brushSpread);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uDroop'), brushDroop);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uWaveAmp'), 0.14);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uCurlGain'), 0.25);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uStemShare'), 0.14);
      gl.uniform1f(gl.getUniformLocation(this.beadProg, 'uIsBrush'), 1.0);
      gl.bindVertexArray(this.wall2Vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 240);
    }

    // --- Beats 6..10: Beam -> Twist -> Hourglass -> Collapse -> Flying Tube ---
    const beamAlpha = tracks.beamAlpha.eval(tau);
    const beamRev = tracks.beamReveal.eval(tau);
    if (beamAlpha > 0.004 && beamRev > 0.004) {
      gl.useProgram(this.strandProg);
      this.setCommonUniforms(this.strandProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.strandProg, 'uMode'), 1);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uCount'), 250);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uReveal'), beamRev);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uAlpha'), beamAlpha * 0.56);
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uWidth'),
        tracks.beamWidth.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uFocus'),
        6.0 + tracks.beamFocusOffset.eval(tau),
      );
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uDof'), tracks.beamDof.eval(tau));
      gl.uniform2f(
        gl.getUniformLocation(this.strandProg, 'uOrigin'),
        tracks.beamAnchorX.eval(tau),
        0.5,
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uLength'),
        1.55 * halfW * (portrait > 0.5 ? 0.75 : 1.0),
      );
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uRoll'), tracks.beamRoll.eval(tau));
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uToHourglass'),
        tracks.beamToHourglass.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uRadius'),
        tracks.hourglassRadius.eval(tau) * (portrait > 0.5 ? 0.68 : 1.0),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uTwist'),
        tracks.hourglassTwist.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uTubeMorph'),
        tracks.tubeMorph.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uTubeScale'),
        tracks.tubeScale.eval(tau),
      );
      gl.uniform3f(
        gl.getUniformLocation(this.strandProg, 'uTubeOffset'),
        -tracks.tubeX.eval(tau),
        -tracks.tubeX.eval(tau) * 0.35,
        tracks.tubeZ.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uTubeTiltX'),
        tracks.tubeTiltX.eval(tau),
      );
      gl.bindVertexArray(this.beamVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.strandVertCount, 250);
    }

    // --- Beat 11: Radial Iris (720 fibres) ---
    const irisAlpha = tracks.irisAlpha.eval(tau);
    if (irisAlpha > 0.004) {
      gl.useProgram(this.strandProg);
      this.setCommonUniforms(this.strandProg, elapsedSec, camZ, camYaw, portrait);
      gl.uniform1i(gl.getUniformLocation(this.strandProg, 'uMode'), 3);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uCount'), 720);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uReveal'), 1.0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uAlpha'), irisAlpha * 0.55);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uWidth'), 1.9);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uFocus'), 6.0);
      gl.uniform1f(gl.getUniformLocation(this.strandProg, 'uDof'), 0.14);
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uIrisInner'),
        tracks.irisInner.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uIrisOuter'),
        tracks.irisOuter.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uIrisTilt'),
        tracks.irisTilt.eval(tau),
      );
      gl.uniform1f(
        gl.getUniformLocation(this.strandProg, 'uIrisY'),
        portrait > 0.5 ? 0.24 : tracks.irisY.eval(tau),
      );
      gl.bindVertexArray(this.irisVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, this.strandVertCount, 720);
    }

    gl.disable(gl.BLEND);

    // 2. Separable 9-tap Gaussian bloom at 1/4 and 1/8 resolution
    if (this.fboQ0 && this.fboQ1 && this.fboE0 && this.fboE1) {
      gl.useProgram(this.blurProg);
      gl.bindVertexArray(this.quadVao);
      const stepLoc = gl.getUniformLocation(this.blurProg, 'uStep');
      const texLoc = gl.getUniformLocation(this.blurProg, 'uTex');
      gl.uniform1i(texLoc, 0);

      // Quarter-res pass 1 (H) & pass 2 (V)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboQ0.fbo);
      gl.viewport(0, 0, this.fboQ0.w, this.fboQ0.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboMain.tex);
      gl.uniform2f(stepLoc, 1.0 / this.fboQ0.w, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboQ1.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.fboQ0.tex);
      gl.uniform2f(stepLoc, 0, 1.0 / this.fboQ1.h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // Eighth-res pass 1 (H) & pass 2 (V)
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboE0.fbo);
      gl.viewport(0, 0, this.fboE0.w, this.fboE0.h);
      gl.bindTexture(gl.TEXTURE_2D, this.fboQ1.tex);
      gl.uniform2f(stepLoc, 1.1 / this.fboE0.w, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fboE1.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.fboE0.tex);
      gl.uniform2f(stepLoc, 0, 1.1 / this.fboE1.h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      // 3. Final composite to default framebuffer
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.width, this.height);
      gl.useProgram(this.compProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.fboMain.tex);
      gl.uniform1i(gl.getUniformLocation(this.compProg, 'uSharp'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.fboQ1.tex);
      gl.uniform1i(gl.getUniformLocation(this.compProg, 'uBlurQ'), 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.fboE1.tex);
      gl.uniform1i(gl.getUniformLocation(this.compProg, 'uBlurE'), 2);

      gl.uniform3fv(gl.getUniformLocation(this.compProg, 'uStage'), C_STAGE);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  dispose() {
    if (!this.gl) return;
    this.destroyFbo(this.fboMain);
    this.destroyFbo(this.fboQ0);
    this.destroyFbo(this.fboQ1);
    this.destroyFbo(this.fboE0);
    this.destroyFbo(this.fboE1);
    this.gl.deleteProgram(this.strandProg);
    this.gl.deleteProgram(this.beadProg);
    this.gl.deleteProgram(this.blurProg);
    this.gl.deleteProgram(this.compProg);
  }
}
