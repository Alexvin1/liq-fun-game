/**
 * Margin Call — a crypto conference hall at night, TOKEN2049, drawn from the
 * same boxes the simulation collides with, so what you see is what stops you:
 * a column in the centre hung with two rings of LED screens, the main stage
 * on the north wall with its LED wall, side screens, lectern and sofas, rows
 * of the audience's chairs before it, exhibitors' booths in neon frames along
 * the south lane, laser-tag partitions building rooms, bunkers and corridors
 * (no glass anywhere), server racks, and registration in each side's lobby. Trenches draws the same boxes as a trading floor of
 * memes, on the same carpet threaded in our pink.
 *
 * TOKEN2049 is a real conference's name, used here on the owner's call for the
 * test site only; it is a trademark and a question for the lawyer before
 * anything public. Nothing of theirs is drawn but the name in our own type.
 *
 * Every texture is drawn on a canvas here: nothing is fetched, nothing is
 * anybody else's artwork. The tickers and the big chart move; everything
 * else is still, which is what keeps it cheap.
 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { BOXES, MC, TEAM_COLOUR, TEAM_NAME, type Box, type Mode } from './data.ts';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, g: c.getContext('2d')! };
}

function tex(c: HTMLCanvasElement, repeatX = 1, repeatY = 1) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeatX, repeatY);
  t.anisotropy = 8;
  return t;
}

/** A seeded generator, so the hall looks the same every match. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a * 16807) % 2147483647;
    return a / 2147483647;
  };
}

function panelTexture() {
  const { c, g } = canvas(512, 512);
  g.fillStyle = '#1d1416';
  g.fillRect(0, 0, 512, 512);
  const r = rng(3);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) {
    g.fillStyle = `hsl(345, 10%, ${10 + r() * 3}%)`;
    g.fillRect(i * 128 + 3, j * 256 + 3, 122, 250);
  }
  // Acoustic perforation.
  g.fillStyle = 'rgba(0,0,0,0.35)';
  for (let x = 8; x < 512; x += 10) for (let y = 8; y < 512; y += 10) g.fillRect(x, y, 2, 2);
  return tex(c, 1, 1);
}

const TICKS = [
  ['$PUMP', '0.004412', '+3.21%'], ['LIQ', 'minted', '+12,400'], ['BTC', '118,240', '+0.84%'], ['ETH', '4,312', '-1.12%'],
  ['SOL', '241.6', '+2.03%'], ['HYPE', '61.22', '-0.41%'], ['LONGS', 'liquidated', '-4.2M'], ['SHORTS', 'squeezed', '+6.8M'],
  ['FUNDING', '0.0100%', '8h'], ['OPEN INTEREST', '$1.88B', '+5.6%'], ['FEAR & GREED', '74', 'GREED'], ['$PUMP', 'mark', '0.004409'],
];

/** In the trenches the board shows memecoins. Illustrative figures, not prices. */
const MEME_TICKS = [
  ['$PEPE', 'trenches', '+12.4%'], ['$DOGE', 'much wow', '+3.1%'], ['$BONK', 'bonked', '-8.2%'], ['$WIF', 'hat stays on', '+21.0%'],
  ['$POPCAT', 'pop', '+6.9%'], ['$BRETT', 'based', '-4.4%'], ['$MOG', 'mogged', '+42.0%'], ['$WOJAK', 'it is over', '-33.3%'],
  ['$CHAD', 'yes', '+100%'], ['$LIQ', 'minted', '+12,400'], ['$PUMP', '0.004412', '+3.21%'], ['JEETS', 'liquidated', '-9.9M'],
];

function tickerTexture(seed: number, ticks = TICKS) {
  const { c, g } = canvas(4096, 96);
  g.fillStyle = '#050304';
  g.fillRect(0, 0, 4096, 96);
  g.font = '700 52px Menlo, monospace';
  g.textBaseline = 'middle';
  const r = rng(seed);
  let x = 20;
  while (x < 4096) {
    const [a, b, d] = ticks[Math.floor(r() * ticks.length)];
    g.fillStyle = '#f4ece6'; g.fillText(a, x, 50); x += g.measureText(a).width + 18;
    g.fillStyle = '#b9a9ad'; g.fillText(b, x, 50); x += g.measureText(b).width + 18;
    const up = !d.startsWith('-');
    g.fillStyle = up ? '#7df0ce' : '#ff6f86';
    g.fillText((up ? '▲ ' : '▼ ') + d, x, 50); x += g.measureText('▲ ' + d).width + 26;
    g.fillStyle = '#ff6f86'; g.fillText('•', x, 50); x += 50;
  }
  // LED grid over the text.
  g.fillStyle = 'rgba(0,0,0,0.35)';
  for (let y = 0; y < 96; y += 4) g.fillRect(0, y, 4096, 1);
  for (let xx = 0; xx < 4096; xx += 4) g.fillRect(xx, 0, 1, 96);
  const t = tex(c);
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** A candlestick chart that grows a candle every so often. */
function chartScreen(w: number, h: number, colourUp = '#7df0ce', colourDown = '#ff6f86', title = '$PUMP · 1s') {
  const { c, g } = canvas(w, h);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  const candles: { o: number; c: number; h: number; l: number }[] = [];
  let p = 100;
  const r = rng(Math.floor(w * 7 + h));
  const add = () => {
    const o = p, cl = p * (1 + (r() - 0.48) * 0.02);
    candles.push({ o, c: cl, h: Math.max(o, cl) * (1 + r() * 0.006), l: Math.min(o, cl) * (1 - r() * 0.006) });
    p = cl;
    if (candles.length > 48) candles.shift();
  };
  for (let i = 0; i < 48; i++) add();
  const draw = () => {
    g.fillStyle = '#07040a';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(255,111,134,0.08)';
    g.lineWidth = 1;
    for (let y = 0; y < h; y += h / 8) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    for (let x = 0; x < w; x += w / 12) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    const hi = Math.max(...candles.map((k) => k.h)), lo = Math.min(...candles.map((k) => k.l));
    const top = h * 0.18, bot = h * 0.94;
    const y = (v: number) => bot - ((v - lo) / (hi - lo || 1)) * (bot - top);
    const cw = w / candles.length;
    candles.forEach((k, i) => {
      const up = k.c >= k.o;
      g.strokeStyle = g.fillStyle = up ? colourUp : colourDown;
      const x = i * cw + cw / 2;
      g.lineWidth = Math.max(1, cw * 0.12);
      g.beginPath(); g.moveTo(x, y(k.h)); g.lineTo(x, y(k.l)); g.stroke();
      const y0 = y(Math.max(k.o, k.c)), y1 = y(Math.min(k.o, k.c));
      g.fillRect(x - cw * 0.32, y0, cw * 0.64, Math.max(2, y1 - y0));
    });
    const last = candles[candles.length - 1];
    g.setLineDash([8, 6]);
    g.strokeStyle = '#ffd6de';
    g.beginPath(); g.moveTo(0, y(last.c)); g.lineTo(w, y(last.c)); g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#f4ece6';
    g.font = `700 ${Math.round(h * 0.09)}px Menlo, monospace`;
    g.fillText(title, w * 0.03, h * 0.12);
    const ch = (last.c / candles[0].o - 1) * 100;
    g.fillStyle = ch >= 0 ? colourUp : colourDown;
    g.fillText(`${ch >= 0 ? '+' : ''}${ch.toFixed(2)}%`, w * 0.72, h * 0.12);
    t.needsUpdate = true;
  };
  draw();
  return { texture: t, tick: () => { add(); draw(); } };
}

function textTexture(text: string, colour: string, w = 1024, h = 256, font = 700) {
  const { c, g } = canvas(w, h);
  g.clearRect(0, 0, w, h);
  g.font = `${font} ${Math.round(h * 0.62)}px Menlo, monospace`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = colour;
  g.shadowBlur = h * 0.12;
  g.fillStyle = colour;
  g.fillText(text, w / 2, h / 2);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

function rackTexture() {
  const { c, g } = canvas(128, 256);
  g.fillStyle = '#121216';
  g.fillRect(0, 0, 128, 256);
  const r = rng(9);
  for (let y = 6; y < 256; y += 16) {
    g.fillStyle = '#1c1c22';
    g.fillRect(6, y, 116, 12);
    for (let k = 0; k < 6; k++) {
      g.fillStyle = r() < 0.3 ? '#ff6f86' : r() < 0.6 ? '#7df0ce' : '#2a2a30';
      g.fillRect(12 + k * 8, y + 4, 4, 4);
    }
  }
  return tex(c);
}

/** The conference's own name, in our type. */
const CON = 'TOKEN2049';
/** Exhibitors on the booths — made up, every one, so nobody real is on a stand. */
const BOOTHS = [
  'liq.fun', '$PUMP', 'FLASH PERPS', 'ORACLE LABS', 'BRIDGE DAO', 'RESTAKE.XYZ', 'GM WALLET', 'ZK RELAY',
  'MEME FUND', 'WAGMI VC', 'DEGEN DAO', 'L2 SUMMIT', 'AIRDROP HQ', 'EXIT LIQ', 'LONG DESK', 'SHORT DESK',
];

/**
 * Dark exhibition carpet: a fine weave and a faint pattern of squares. The
 * conference's is threaded violet; Trenches' is the same carpet threaded in
 * our brand pink, the pattern in it and loose fibres through the weave.
 */
function carpetTexture(thread: [number, number, number] = [180, 140, 255], fibres = 0) {
  const { c, g } = canvas(512, 512);
  g.fillStyle = '#16131a';
  g.fillRect(0, 0, 512, 512);
  const r = rng(17);
  const img = g.getImageData(0, 0, 512, 512);
  for (let i = 0; i < img.data.length; i += 4) {
    const d = (r() - 0.5) * 16;
    img.data[i] += d; img.data[i + 1] += d; img.data[i + 2] += d * 1.2;
  }
  g.putImageData(img, 0, 0);
  const [tr, tg, tb] = thread;
  for (let i = 0; i < fibres; i++) {
    g.fillStyle = `rgba(${tr},${tg},${tb},${0.1 + r() * 0.14})`;
    if (r() < 0.5) g.fillRect(r() * 512, r() * 512, 2 + r() * 5, 1);
    else g.fillRect(r() * 512, r() * 512, 1, 2 + r() * 5);
  }
  g.strokeStyle = `rgba(${tr},${tg},${tb},${fibres ? 0.09 : 0.06})`;
  g.lineWidth = 3;
  for (let k = 0; k < 512; k += 128) { g.strokeRect(k + 16, 16, 96, 480); }
  return tex(c, (2 * MC.HALL_X) / 6, (2 * MC.HALL_Z) / 6);
}

/** A booth's front panel: its name, and a stripe in the side's colour. */
function fasciaTexture(name: string, colour: string) {
  const { c, g } = canvas(1024, 192);
  g.fillStyle = '#0d0b10';
  g.fillRect(0, 0, 1024, 192);
  g.fillStyle = colour;
  g.fillRect(0, 168, 1024, 24);
  g.font = '700 84px Menlo, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = '#f4ece6';
  g.fillText(name, 512, 84);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** The conference's name down a pillar's wrap, or across a banner. */
/** A name down a pillar's wrap, or across a banner: the conference's, or `text`. */
function bannerTexture(vertical: boolean, sub = '', text = CON) {
  const w = vertical ? 256 : 1024, h = vertical ? 1024 : 384;
  const { c, g } = canvas(w, h);
  const grad = g.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#0a0810'); grad.addColorStop(1, '#1a1024');
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  g.save();
  if (vertical) { g.translate(w / 2, h / 2); g.rotate(-Math.PI / 2); g.translate(-h / 2, -w / 2); }
  const W = vertical ? h : w, Hh = vertical ? w : h;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `800 ${Math.round(Hh * (sub ? 0.36 : 0.46))}px Menlo, monospace`;
  // Pink, not white, like the stage's wall: nothing pale in the hall for a white robot to stand against.
  g.shadowColor = '#ff6f86';
  g.shadowBlur = Hh * 0.05;
  g.fillStyle = '#ff8fa1';
  g.fillText(text, W / 2, Hh * (sub ? 0.4 : 0.5));
  g.shadowBlur = 0;
  const line = g.createLinearGradient(W * 0.15, 0, W * 0.85, 0);
  line.addColorStop(0, '#7df0ce'); line.addColorStop(1, '#ff6f86');
  g.fillStyle = line;
  g.fillRect(W * 0.15, Hh * (sub ? 0.64 : 0.8), W * 0.7, Hh * 0.035);
  if (sub) {
    g.font = `700 ${Math.round(Hh * 0.12)}px Menlo, monospace`;
    g.fillStyle = '#b9a9ad';
    g.fillText(sub, W / 2, Hh * 0.82);
  }
  g.restore();
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/**
 * The LED band round the central column, as the hall's own hang: the
 * conference's name and the match, white on black, a dot grid over it. Wraps
 * round the ring and scrolls.
 */
function ringTexture(lines: string[]) {
  const { c, g } = canvas(4096, 256);
  g.fillStyle = '#04030a';
  g.fillRect(0, 0, 4096, 256);
  g.textBaseline = 'middle';
  let x = 40;
  let i = 0;
  while (x < 4096 - 200) {
    const text = lines[i++ % lines.length];
    const mint = i % 3 === 1, pink = i % 3 === 2;
    g.font = '800 150px Menlo, monospace';
    g.shadowColor = mint ? '#7df0ce' : pink ? '#ff6f86' : '#b9b4ff';
    g.shadowBlur = 24;
    g.fillStyle = mint ? '#bffbe9' : pink ? '#ffd2da' : '#ffffff';
    g.fillText(text, x, 132);
    x += g.measureText(text).width + 60;
    g.shadowBlur = 0;
    g.fillStyle = '#5a4cff';
    g.fillRect(x, 108, 48, 48);
    x += 120;
  }
  g.fillStyle = 'rgba(0,0,0,0.4)';
  for (let y = 0; y < 256; y += 5) g.fillRect(0, y, 4096, 1.5);
  for (let xx = 0; xx < 4096; xx += 5) g.fillRect(xx, 0, 1.5, 256);
  const t = tex(c);
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/**
 * The main stage's LED wall: TOKEN2049 alone, in the colours of our own title
 * screen — the warm near-black, the name in the brand's pink with its glow, a
 * line from mint to pink under it, and a faint grid floor running to a horizon.
 */
function stageWallTexture(sub: string) {
  const { c, g } = canvas(2048, 640);
  g.fillStyle = '#1a0b0a';
  g.fillRect(0, 0, 2048, 640);
  // The title screen's floor: lines to a vanishing point, fading up to the horizon.
  g.save();
  g.globalAlpha = 0.5;
  g.strokeStyle = '#ff6f86';
  g.lineWidth = 2;
  const hy = 430;
  for (let k = -12; k <= 12; k++) { g.beginPath(); g.moveTo(1024, hy); g.lineTo(1024 + k * 190, 640); g.stroke(); }
  for (let k = 1; k <= 7; k++) { const y = hy + (640 - hy) * (k / 7) ** 2; g.beginPath(); g.moveTo(0, y); g.lineTo(2048, y); g.stroke(); }
  g.restore();
  const fade = g.createLinearGradient(0, hy - 10, 0, hy + 120);
  fade.addColorStop(0, '#1a0b0a'); fade.addColorStop(1, 'rgba(26,11,10,0)');
  g.fillStyle = fade;
  g.fillRect(0, hy - 10, 2048, 130);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '800 210px Menlo, monospace';
  g.shadowColor = '#ff6f86';
  g.shadowBlur = 48;
  g.fillStyle = '#ff8fa1';
  g.fillText(CON, 1024, 220);
  g.shadowBlur = 0;
  const line = g.createLinearGradient(560, 0, 1488, 0);
  line.addColorStop(0, '#7df0ce'); line.addColorStop(1, '#ff6f86');
  g.fillStyle = line;
  g.fillRect(560, 330, 928, 8);
  g.font = '700 62px Menlo, monospace';
  g.fillStyle = '#7df0ce';
  g.shadowColor = '#7df0ce';
  g.shadowBlur = 16;
  g.fillText(sub, 1024, 392);
  const t = tex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Fluted acrylic, lit from behind, as the open booths are clad: soft vertical ribs of light and shade. */
function fluteTexture() {
  const { c, g } = canvas(256, 64);
  for (let x = 0; x < 256; x++) {
    const k = 0.5 + 0.5 * Math.cos(((x % 16) / 16) * Math.PI * 2);
    const v = Math.round(70 + k * 150);
    g.fillStyle = `rgb(${v},${v},${v + 8})`;
    g.fillRect(x, 0, 1, 64);
  }
  return tex(c, 1, 1);
}

export type World = { update(t: number): void; dispose(): void };

export function buildWorld(scene: THREE.Scene, mode: Mode = 'tdm'): World {
  const ffa = mode === 'ffa';
  // Margin Call is the conference; Trenches is a trading floor of memes on the same carpet.
  const con = !ffa;
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => { disposables.push(x); return x; };
  const X = MC.HALL_X, Z = MC.HALL_Z, H = MC.WALL_H;

  // Floor and ceiling.
  // Both lie on the conference's carpet; Trenches' is threaded in the brand's pink.
  const floorMat = keep(new THREE.MeshStandardMaterial({
    map: keep(con ? carpetTexture() : carpetTexture([255, 111, 134], 2600)),
    roughness: 0.95, metalness: 0, color: '#ffffff', envMapIntensity: 0.2,
  }));
  const floor = new THREE.Mesh(keep(new THREE.PlaneGeometry(2 * X, 2 * Z)), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const ceilMat = keep(new THREE.MeshStandardMaterial({ color: '#0d090b', roughness: 0.9 }));
  const ceil = new THREE.Mesh(keep(new THREE.PlaneGeometry(2 * X + 4, 2 * Z + 4)), ceilMat);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.y = H;
  scene.add(ceil);
  // Light strips in the ceiling, and the beams between them.
  const stripMat = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe9ee').multiplyScalar(1.35) }));
  const beamMat = keep(new THREE.MeshStandardMaterial({ color: '#1a1214', roughness: 0.8 }));
  const stripGeo = keep(new THREE.BoxGeometry(0.25, 0.06, 2 * Z - 6));
  const beamGeo = keep(new THREE.BoxGeometry(0.6, 0.5, 2 * Z + 2));
  const strips: [THREE.BufferGeometry, THREE.Material, number, number][] = [];
  for (let x = -X + 6; x <= X - 6; x += 8) {
    strips.push([stripGeo, stripMat, x, H - 0.05], [beamGeo, beamMat, x + 4, H - 0.25]);
  }

  // Materials for every kind of box.
  const panel = keep(panelTexture());
  const wallMat = keep(new THREE.MeshStandardMaterial({ map: panel, roughness: 0.85, metalness: 0.05 }));
  const deskTop = keep(new THREE.MeshStandardMaterial({ color: '#2a1d1a', roughness: 0.35, metalness: 0.1 }));
  const deskBody = keep(new THREE.MeshStandardMaterial({ color: '#191416', roughness: 0.7 }));
  const pillarMat = keep(new THREE.MeshStandardMaterial({ color: '#3a3236', roughness: 0.6, metalness: 0.1 }));
  const rackMat = keep(new THREE.MeshStandardMaterial({ map: keep(rackTexture()), roughness: 0.5, metalness: 0.4, emissiveMap: null }));
  const glassMat = keep(new THREE.MeshStandardMaterial({
    color: '#a8c8ff', transparent: true, opacity: 0.12, roughness: 0.05, metalness: 0.6, depthWrite: false, side: THREE.DoubleSide,
  }));
  const frameMat = keep(new THREE.MeshStandardMaterial({ color: '#0e0c0f', roughness: 0.4, metalness: 0.7 }));
  // Nothing in the hall is white or pale: the robots are, and must not melt into it (asked for).
  const counterMat = keep(new THREE.MeshStandardMaterial({ color: '#3a2f52', roughness: 0.3, metalness: 0.1 }));
  const neonPink = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff6f86').multiplyScalar(2.4) }));
  // Mint is the brighter of the two to the eye; it is driven lower so the sides glow alike.
  const neonMint = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color('#7df0ce').multiplyScalar(1.15) }));
  const monitorBody = keep(new THREE.MeshStandardMaterial({ color: '#0c0c10', roughness: 0.35, metalness: 0.5 }));
  const unit = keep(new THREE.BoxGeometry(1, 1, 1));
  // The conference: booths, pillar wraps and registration.
  const boothTop = keep(new THREE.MeshStandardMaterial({ color: '#3a2f52', roughness: 0.3, metalness: 0.05 }));
  const boothBody = keep(new THREE.MeshStandardMaterial({ color: '#141118', roughness: 0.6 }));
  // The pillars wear our name.
  const wrapMat = keep(new THREE.MeshBasicMaterial({ map: keep(bannerTexture(true, '', 'liq.fun')), color: new THREE.Color(1.15, 1.15, 1.15) }));
  const fasciaGeo = keep(new THREE.PlaneGeometry(1, 1));
  const fascia = (name: string, colour: string) =>
    keep(new THREE.MeshBasicMaterial({ map: keep(fasciaTexture(name, colour)), color: new THREE.Color(1.2, 1.2, 1.2) }));
  const regMat = fascia('REGISTRATION', '#b48cff');
  const infoMat = fascia('INFO', '#b48cff');
  const lecternMat = fascia(CON, '#b48cff');
  const stageMat = keep(new THREE.MeshPhysicalMaterial({ color: '#08070c', roughness: 0.2, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.1 }));
  const stageFrontMat = keep(new THREE.MeshBasicMaterial({ map: keep(textTexture(CON, '#ffffff', 2048, 256)), transparent: true, depthWrite: false }));
  const chairMat = keep(new THREE.MeshStandardMaterial({ color: '#5a2fa8', roughness: 0.45 }));
  const columnMat = keep(new THREE.MeshStandardMaterial({ color: '#232845', roughness: 0.5, metalness: 0.2 }));
  const navyMat = keep(new THREE.MeshStandardMaterial({ color: '#4a3a8f', roughness: 0.4 }));
  const neonViolet = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color('#8f7bff').multiplyScalar(2.2) }));
  const trimMat = keep(new THREE.MeshStandardMaterial({ color: '#0b0a0e', roughness: 0.35, metalness: 0.6 }));
  const steelMat = keep(new THREE.MeshStandardMaterial({ color: '#9aa0a8', roughness: 0.3, metalness: 0.9 }));
  const leatherMat = keep(new THREE.MeshPhysicalMaterial({ color: '#1e1c24', roughness: 0.42, clearcoat: 0.4, clearcoatRoughness: 0.5 }));
  const cushionMat = keep(new THREE.MeshStandardMaterial({ color: '#4a4558', roughness: 0.8 }));
  const plinthMat = keep(new THREE.MeshStandardMaterial({ color: '#2b2438', roughness: 0.5 }));
  const lensMat = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff1d6').multiplyScalar(1.8) }));
  const flute = keep(fluteTexture());
  const fluteMat = (colour: string) => keep(new THREE.MeshStandardMaterial({
    map: flute, color: '#ffffff', emissive: colour, emissiveMap: flute, emissiveIntensity: 0.55, roughness: 0.25, metalness: 0.05,
  }));
  const fluteMint = fluteMat('#7df0ce'), flutePink = fluteMat('#ff6f86');
  fluteMint.emissiveIntensity = 0.32;
  const partMat = keep(new THREE.MeshStandardMaterial({ color: '#17121b', roughness: 0.7, metalness: 0.15 }));
  // The amphitheatre's seats as an order book's bars — kept from the chart test room (31 Oct 2026, the one part the owner
  // liked): dark, matte, a line of light along the top edge and down the face, bids in mint on the LONGS side and asks
  // in pink on the other; all pink in Trenches.
  const barMat = keep(new THREE.MeshStandardMaterial({ color: '#0e0a0d', roughness: 0.75, metalness: 0.2 }));
  const sideNeon = (x: number) => (x < -0.5 && !ffa ? neonMint : neonPink);
  const discGeo = keep(new THREE.CircleGeometry(0.11, 24));
  let booth = 0;
  /** A flat panel on a box's face, by its centre, size and the way it faces. */
  const facePanel = (m: THREE.Material, x: number, y: number, z: number, w: number, h: number, rotY: number) => {
    turn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    batch(fasciaGeo, m, false, new THREE.Matrix4().compose(at.set(x, y, z), turn, size.set(w, h, 1)));
  };

  const screens = [0, 1, 2, 3].map((i) => chartScreen(256, 160, '#7df0ce', '#ff6f86', ['$PUMP', 'LIQ', 'BTC', 'OI'][i]));
  screens.forEach((s) => keep(s.texture));
  const screenMats = screens.map((s) => keep(new THREE.MeshBasicMaterial({ map: s.texture, color: new THREE.Color(1.4, 1.4, 1.4) })));

  /*
   * Every still box goes into one instanced mesh per material, so the hall is a
   * few dozen draw calls rather than a thousand.
   */
  const batches = new Map<string, { geo: THREE.BufferGeometry; mat: THREE.Material; shadow: boolean; list: THREE.Matrix4[] }>();
  const at = new THREE.Vector3(), size = new THREE.Vector3(), turn = new THREE.Quaternion(), none = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0);
  const batch = (geo: THREE.BufferGeometry, m: THREE.Material, shadow: boolean, mx: THREE.Matrix4) => {
    const k = `${geo.uuid}:${m.uuid}:${shadow}`;
    let b = batches.get(k);
    if (!b) { b = { geo, mat: m, shadow, list: [] }; batches.set(k, b); }
    b.list.push(mx);
  };
  const place = (m: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number, shadow = true, rotY = 0) => {
    batch(unit, m, shadow, new THREE.Matrix4().compose(at.set(x, y, z), rotY ? turn.setFromAxisAngle(UP, rotY) : none, size.set(w, h, d)));
  };
  /*
   * Rounded boxes, one geometry a size (shared by every box of that size), so
   * the furniture has bevelled edges that catch the light instead of a box's
   * hard ones — and still batch.
   */
  const rgeos = new Map<string, THREE.BufferGeometry>();
  const rbox = (w: number, h: number, d: number, r: number) => {
    const k = `${w.toFixed(3)}:${h.toFixed(3)}:${d.toFixed(3)}:${r.toFixed(3)}`;
    let g = rgeos.get(k);
    if (!g) { g = keep(new RoundedBoxGeometry(w, h, d, 2, Math.max(0.001, Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001)))); rgeos.set(k, g); }
    return g;
  };
  const placeR = (m: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number, r = 0.03, shadow = true, rotY = 0) => {
    turn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
    batch(rbox(w, h, d, r), m, shadow, new THREE.Matrix4().compose(at.set(x, y, z), turn, size.set(1, 1, 1)));
  };
  const screenGeo = keep(new THREE.PlaneGeometry(0.72, 0.4));

  const r = rng(21);
  const rooms: Box[] = [];
  for (const b of BOXES) drawBox(b);
  for (const [g, m, x, y] of strips) batch(g, m, false, new THREE.Matrix4().makeTranslation(x, y, 0));
  for (const b of batches.values()) {
    const im = new THREE.InstancedMesh(b.geo, b.mat, b.list.length);
    b.list.forEach((mx, i) => im.setMatrixAt(i, mx));
    im.castShadow = b.shadow;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    scene.add(im);
    disposables.push(im);
  }

  function drawBox(b: Box) {
    const cy = b.y + b.h / 2;
    // A turned box: its own axes in the hall, and a point at (lx, lz) in its frame.
    const R = b.rot ?? 0, rc = Math.cos(R), rs = Math.sin(R);
    const wx = (lx: number, lz: number) => b.x + lx * rc + lz * rs, wz = (lx: number, lz: number) => b.z - lx * rs + lz * rc;
    switch (b.kind) {
      case 'wall': {
        place(wallMat, b.x, cy, b.z, b.w, b.h, b.d, false);
        // A skirting board and a cornice, both proud of the wall, and dark
        // pilasters with a seam of light every six metres along it.
        place(trimMat, b.x, 0.12, b.z, b.w + 0.08, 0.24, b.d + 0.08, false);
        place(trimMat, b.x, b.h - 0.15, b.z, b.w + 0.1, 0.3, b.d + 0.1, false);
        const along = b.w > b.d, len = along ? b.w : b.d;
        for (let k = -len / 2 + 3; k < len / 2 - 1; k += 6) {
          const px = b.x + (along ? k : 0), pz = b.z + (along ? 0 : k);
          place(trimMat, px, cy, pz, along ? 0.36 : b.w + 0.14, b.h - 0.6, along ? b.d + 0.14 : 0.36, false);
          place(neonViolet, px, cy, pz, along ? 0.04 : b.w + 0.16, b.h - 1.6, along ? b.d + 0.16 : 0.04, false);
        }
        // A neon line along the bottom of every wall, in the colour of its side.
        const colour = b.x < -1 ? neonMint : b.x > 1 ? neonPink : null;
        if (b.h > 3 && colour && Math.abs(b.x) < X) {
          place(colour, b.x, 0.26, b.z, b.w + 0.1, 0.03, b.d + 0.1, false);
        }
        break;
      }
      case 'desk': {
        if (con) {
          // An exhibitor's booth: a white top, a dark body, its name on both faces.
          const name = fascia(BOOTHS[booth % BOOTHS.length], b.x < 0 ? TEAM_COLOUR[0] : TEAM_COLOUR[1]);
          booth++;
          place(boothTop, b.x, b.h - 0.03, b.z, b.w + 0.1, 0.06, b.d + 0.1);
          place(boothBody, b.x, (b.h - 0.06) / 2, b.z, b.w, b.h - 0.06, b.d);
          for (const f of [1, -1]) facePanel(name, b.x, b.h * 0.5, b.z + f * (b.d / 2 + 0.006), b.w * 0.94, b.h * 0.6, f > 0 ? 0 : Math.PI);
          // A screen and two laptops on the counter.
          for (const k of [-1.5, 1.5]) {
            place(monitorBody, b.x + k, b.h + 0.012, b.z, 0.34, 0.012, 0.24, false);
            place(monitorBody, b.x + k, b.h + 0.12, b.z - 0.11, 0.34, 0.22, 0.012, false);
          }
          place(monitorBody, b.x, b.h + 0.04, b.z, 0.25, 0.04, 0.18, false);
          place(monitorBody, b.x, b.h + 0.18, b.z, 0.05, 0.24, 0.05, false);
          place(monitorBody, b.x, b.h + 0.36, b.z, 0.78, 0.46, 0.04);
          for (const f of [1, -1]) {
            turn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), f > 0 ? 0 : Math.PI);
            batch(screenGeo, screenMats[Math.floor(r() * screenMats.length)], false,
              new THREE.Matrix4().compose(at.set(b.x, b.h + 0.36, b.z + f * 0.024), turn, size.set(1, 1, 1)));
          }
          break;
        }
        place(deskTop, b.x, b.h - 0.03, b.z, b.w + 0.1, 0.06, b.d + 0.1);
        place(deskBody, b.x, (b.h - 0.06) / 2, b.z, b.w - 0.1, b.h - 0.06, b.d - 0.3);
        place(b.x < 0 ? neonMint : neonPink, b.x, b.h - 0.07, b.z + (b.d / 2 + 0.051) * (b.z < 0 ? 1 : -1), b.w, 0.02, 0.01, false);
        // Monitors along the desk, facing both ways.
        for (let k = -2; k <= 2; k++) {
          const face = k % 2 === 0 ? 1 : -1;
          const mx = b.x + k * 0.95, mz = b.z + face * 0.15;
          place(monitorBody, mx, b.h + 0.04, mz, 0.25, 0.04, 0.18, false);
          place(monitorBody, mx, b.h + 0.18, mz, 0.05, 0.24, 0.05, false);
          place(monitorBody, mx, b.h + 0.36, mz - face * 0.04, 0.78, 0.46, 0.04);
          turn.setFromAxisAngle(new THREE.Vector3(0, 1, 0), face > 0 ? Math.PI : 0);
          batch(screenGeo, screenMats[Math.floor(r() * screenMats.length)], false,
            new THREE.Matrix4().compose(at.set(mx, b.h + 0.36, mz - face * 0.064), turn, size.set(1, 1, 1)));
        }
        break;
      }
      case 'pillar': {
        if (b.w >= 2) {
          // The column in the centre: deep navy with rounded corners on a plinth, a
          // band of violet, a ring of light at its foot, and the two rings of screens above (built below).
          placeR(columnMat, b.x, cy, b.z, b.w, b.h, b.d, 0.12);
          placeR(plinthMat, b.x, 0.2, b.z, b.w + 0.3, 0.4, b.d + 0.3, 0.06);
          placeR(navyMat, b.x, 3.1, b.z, b.w + 0.05, 0.26, b.d + 0.05, 0.1, false);
          place(neonViolet, b.x, 0.42, b.z, b.w + 0.06, 0.03, b.d + 0.06, false);
          break;
        }
        placeR(pillarMat, b.x, cy, b.z, b.w, b.h, b.d, 0.06);
        // A plinth and a capital.
        placeR(trimMat, b.x, 0.18, b.z, b.w + 0.2, 0.36, b.d + 0.2, 0.04);
        placeR(trimMat, b.x, b.h - 0.2, b.z, b.w + 0.2, 0.4, b.d + 0.2, 0.04, false);
        if (con) {
          // Wrapped in our name, liq.fun, all four faces.
          for (let f = 0; f < 4; f++) {
            const a = (f * Math.PI) / 2;
            const ox = Math.sin(a) * (b.w / 2 + 0.006), oz = Math.cos(a) * (b.d / 2 + 0.006);
            facePanel(wrapMat, b.x + ox, 3.35, b.z + oz, b.w * 0.96, 4.6, a);
          }
        }
        break;
      }
      case 'crate': {
        // A rack of servers in a frame, in both modes.
        place(rackMat, b.x, cy, b.z, b.w, b.h, b.d);
        place(frameMat, b.x, b.h + 0.02, b.z, b.w + 0.04, 0.04, b.d + 0.04);
        break;
      }
      case 'glass': {
        const o = new THREE.Mesh(unit, glassMat);
        o.position.set(b.x, cy, b.z);
        o.scale.set(b.w, b.h, b.d);
        o.renderOrder = 2;
        scene.add(o);
        // Mullions every two metres, and a frame top and bottom.
        const along = b.w > b.d;
        const len = along ? b.w : b.d;
        for (let s = -len / 2; s <= len / 2 + 0.01; s += len / Math.max(1, Math.round(len / 2))) {
          place(frameMat, b.x + (along ? s : 0), cy, b.z + (along ? 0 : s), along ? 0.06 : 0.14, b.h, along ? 0.14 : 0.06, false);
        }
        place(frameMat, b.x, b.h - 0.04, b.z, along ? b.w : 0.16, 0.08, along ? 0.16 : b.d, false);
        place(frameMat, b.x, 0.05, b.z, along ? b.w : 0.16, 0.1, along ? 0.16 : b.d, false);
        if (con && along) rooms.push(b);
        break;
      }
      case 'screen': {
        place(frameMat, b.x, cy, b.z, b.w, b.h, b.d);
        break;
      }
      case 'counter': {
        // A violet top slab overhanging a recessed dark body, a kick plate, and a laptop on it.
        placeR(counterMat, b.x, b.y + b.h - 0.04, b.z, b.w + 0.08, 0.08, b.d + 0.08, 0.03);
        placeR(boothBody, b.x, b.y + (b.h - 0.08) / 2, b.z, b.w - 0.06, b.h - 0.08, b.d - 0.06, 0.03);
        placeR(counterMat, b.x, b.y + 0.06, b.z, b.w, 0.12, b.d, 0.02, false);
        {
          const alongX = b.w >= b.d;
          const lx = b.x + (alongX ? b.w * 0.25 : 0), lz = b.z + (alongX ? 0 : b.d * 0.25);
          placeR(monitorBody, lx, b.y + b.h + 0.01, lz, 0.34, 0.016, 0.24, 0.006, false, alongX ? 0 : Math.PI / 2);
          placeR(steelMat, lx + (alongX ? 0 : -0.11), b.y + b.h + 0.12, lz + (alongX ? -0.11 : 0), alongX ? 0.34 : 0.014, 0.22, alongX ? 0.014 : 0.34, 0.006, false);
        }
        if (con) {
          // Registration in the lobbies, information by the column, a booth's name on its counter, a lectern on the stage.
          const label = Math.abs(b.x) > 30 ? regMat : b.y > 0 ? lecternMat : Math.abs(b.x) < 6 ? infoMat
            : fascia(BOOTHS[booth++ % BOOTHS.length], b.x < 0 ? TEAM_COLOUR[0] : TEAM_COLOUR[1]);
          const alongX = b.w >= b.d;
          for (const f of [1, -1]) {
            if (alongX) facePanel(label, b.x, b.y + b.h * 0.55, b.z + f * (b.d / 2 + 0.006), b.w * 0.94, b.h * 0.5, f > 0 ? 0 : Math.PI);
            else facePanel(label, b.x + f * (b.w / 2 + 0.006), b.y + b.h * 0.55, b.z, b.d * 0.94, b.h * 0.5, f > 0 ? Math.PI / 2 : -Math.PI / 2);
          }
        }
        place(neonPink, b.x, b.y + 0.15, b.z, b.w + 0.02, 0.03, b.d + 0.02, false);
        break;
      }
      case 'tier': {
        // A tier of the amphitheatre: a glossy black riser like the stage, a line of violet light along its
        // nosing on the stage side.
        placeR(stageMat, b.x, cy, b.z, b.w, b.h, b.d, 0.01, true, R);
        place(neonViolet, wx(0, b.d / 2 + 0.006), b.h - 0.015, wz(0, b.d / 2 + 0.006), b.w - 0.02, 0.02, 0.012, false, R);
        break;
      }
      case 'stage': {
        // A glossy black platform with a rounded nosing, its edge a line of violet
        // light, our name along its front, a step up at each end, floor monitors
        // facing the speakers, and a truss tower at each wing with a column of lights.
        placeR(stageMat, b.x, cy, b.z, b.w, b.h, b.d, 0.05);
        place(neonViolet, b.x, b.h - 0.02, b.z - b.d / 2 - 0.01, b.w - 0.1, 0.03, 0.04, false);
        place(neonViolet, b.x, 0.03, b.z - b.d / 2 - 0.01, b.w - 0.1, 0.03, 0.04, false);
        facePanel(stageFrontMat, b.x, b.h / 2, b.z - b.d / 2 - 0.012, Math.min(b.w * 0.5, 9), b.h * 0.8, Math.PI);
        for (const e of [-1, 1]) {
          placeR(stageMat, b.x + e * (b.w / 2 - 1.4), b.h * 0.25, b.z - b.d / 2 - 0.35, 2.2, b.h * 0.5, 0.7, 0.03);
          // Floor monitors: wedges by the front edge, facing back at the sofas.
          const mon = new THREE.Matrix4().compose(at.set(b.x + e * 3.2, b.h + 0.13, b.z - b.d / 2 + 0.6), turn.setFromEuler(new THREE.Euler(-0.5, 0, 0)), size.set(1, 1, 1));
          batch(rbox(0.7, 0.26, 0.4, 0.04), trimMat, true, mon);
          // A truss tower at each wing.
          const tx = b.x + e * (b.w / 2 - 0.4), tz = b.z + b.d / 2 - 0.6;
          for (const [ox, oz] of [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]) place(steelMat, tx + ox, b.h + 2.8, tz + oz, 0.05, 5.6, 0.05, false);
          for (let y = b.h + 0.3; y < b.h + 5.6; y += 0.6) place(steelMat, tx, y, tz, 0.45, 0.04, 0.45, false);
          for (let y = b.h + 1.6; y < b.h + 5.4; y += 1.1) {
            placeR(trimMat, tx, y, tz - 0.32, 0.26, 0.26, 0.2, 0.04, false);
            place(lensMat, tx, y, tz - 0.43, 0.16, 0.16, 0.02, false);
          }
        }
        break;
      }
      case 'seats': {
        if (b.y > 0 && b.z < 17.4) {
          // On a tier of the amphitheatre: a bar of an order book where a chair stood, turned to face the stage.
          // Dark, with a lit edge along its top and a line down the face toward the stage: lit whole, the lamps turned
          // them pastel, and a lit top was a slab of light.
          const rot = b.rot ?? Math.atan2(-b.x, 17 - b.z), neon = sideNeon(b.x), sn = Math.sin(rot), cs = Math.cos(rot);
          const len = 0.3 + r() * 0.3;
          placeR(barMat, b.x, b.y + len / 2, b.z, 0.56, len, 0.44, 0.03, true, rot);
          place(neon, b.x + 0.225 * sn, b.y + len + 0.005, b.z + 0.225 * cs, 0.58, 0.02, 0.02, false, rot);
          place(neon, b.x + 0.226 * sn, b.y + len / 2, b.z + 0.226 * cs, 0.04, len - 0.06, 0.012, false, rot);
          break;
        }
        if (b.y > 0) {
          // On the stage: a speakers' sofa in black leather, facing the hall (south).
          const zf = b.z;
          placeR(leatherMat, b.x, b.y + 0.2, zf, b.w, 0.3, b.d, 0.08);
          placeR(leatherMat, b.x, b.y + 0.55, zf + b.d / 2 - 0.1, b.w, 0.6, 0.22, 0.09);
          for (const e of [-1, 1]) placeR(leatherMat, b.x + e * (b.w / 2 - 0.09), b.y + 0.42, zf, 0.2, 0.42, b.d, 0.08);
          const n = Math.max(1, Math.round((b.w - 0.4) / 0.75));
          for (let k = 0; k < n; k++) {
            const x = b.x - (b.w - 0.4) / 2 + (k + 0.5) * ((b.w - 0.4) / n);
            placeR(cushionMat, x, b.y + 0.41, zf - 0.06, (b.w - 0.4) / n - 0.04, 0.12, b.d - 0.3, 0.05);
            placeR(cushionMat, x, b.y + 0.66, zf + b.d / 2 - 0.24, (b.w - 0.4) / n - 0.06, 0.4, 0.12, 0.05);
          }
          // A low table in front of it.
          placeR(counterMat, b.x, b.y + 0.36, zf - b.d / 2 - 0.55, b.w * 0.45, 0.04, 0.5, 0.02);
          place(steelMat, b.x, b.y + 0.17, zf - b.d / 2 - 0.55, 0.06, 0.34, 0.06, false);
          break;
        }
        // A row of violet conference chairs on steel legs, facing the stage (north).
        const n = Math.max(1, Math.round(b.w / 0.62));
        for (let k = 0; k < n; k++) {
          const x = b.x - b.w / 2 + (k + 0.5) * (b.w / n);
          placeR(chairMat, x, b.y + 0.46, b.z + 0.02, 0.5, 0.07, 0.48, 0.03);
          placeR(chairMat, x, b.y + 0.7, b.z - 0.23, 0.48, 0.42, 0.05, 0.025, true);
          for (const [ox, oz] of [[-0.21, -0.19], [0.21, -0.19], [-0.21, 0.21], [0.21, 0.21]]) place(steelMat, x + ox, b.y + 0.21, b.z + oz, 0.025, 0.42, 0.025, false);
          place(steelMat, x, b.y + 0.4, b.z - 0.23, 0.5, 0.025, 0.025, false);
        }
        break;
      }
      case 'partition': {
        // A laser-tag partition: a dark panel with rounded edges, a neon cap
        // and a neon line low along it in its side's colour, and round target
        // lights on both faces every couple of metres.
        const mint = b.x < 0, neon = mint ? neonMint : neonPink;
        const alongX = b.w >= b.d, len = alongX ? b.w : b.d;
        placeR(partMat, b.x, cy, b.z, b.w, b.h, b.d, 0.06, true, R);
        // From its own base: the wall behind the amphitheatre stands on the top tier.
        place(neon, b.x, b.y + b.h + 0.012, b.z, alongX ? b.w - 0.08 : b.w + 0.02, 0.025, alongX ? b.d + 0.02 : b.d - 0.08, false, R);
        place(neon, b.x, b.y + 0.32, b.z, alongX ? b.w - 0.12 : b.w + 0.02, 0.02, alongX ? b.d + 0.02 : b.d - 0.12, false, R);
        if (b.h > 2) {
          const n = Math.max(1, Math.floor(len / 2));
          for (let k = 0; k < n; k++) {
            const o = -len / 2 + (k + 0.5) * (len / n);
            for (const f of [1, -1]) {
              const half = (alongX ? b.d : b.w) / 2 + 0.006, lx = alongX ? o : f * half, lz = alongX ? f * half : o;
              turn.setFromAxisAngle(UP, R + (alongX ? (f > 0 ? 0 : Math.PI) : (f > 0 ? Math.PI / 2 : -Math.PI / 2)));
              batch(discGeo, neon, false, new THREE.Matrix4().compose(at.set(wx(lx, lz), b.y + 1.55, wz(lx, lz)), turn, size.set(1, 1, 1)));
            }
          }
        }
        break;
      }
      case 'booth': {
        // An exhibitor's wall, built as the hall's open booths are: a black frame
        // with rounded posts, clad in fluted acrylic lit in its side's colour,
        // a neon edge round the top, the exhibitor's name and a screen inside.
        const mint = b.x < 0;
        const neon = mint ? neonMint : neonPink;
        const alongX = b.w > b.d;
        placeR(trimMat, b.x, cy, b.z, b.w, b.h, b.d, 0.05);
        if (alongX) {
          placeR(mint ? fluteMint : flutePink, b.x, cy - 0.15, b.z + b.d / 2 + 0.01, b.w - 0.3, b.h - 0.6, 0.03, 0.01);
          for (const e of [-1, 1]) placeR(trimMat, b.x + e * (b.w / 2), cy, b.z, 0.16, b.h + 0.08, b.d + 0.08, 0.06);
          place(neon, b.x, b.h + 0.02, b.z, b.w + 0.1, 0.05, b.d + 0.1, false);
          facePanel(fascia(BOOTHS[booth++ % BOOTHS.length], mint ? TEAM_COLOUR[0] : TEAM_COLOUR[1]), b.x, b.h * 0.8, b.z + b.d / 2 + 0.03, b.w * 0.7, 0.75, 0);
          facePanel(screenMats[Math.floor(r() * screenMats.length)], b.x, b.h * 0.42, b.z + b.d / 2 + 0.03, 2.2, 1.3, 0);
          // The booth's floor: a pale raised platform inside the frame, under a step.
          placeR(plinthMat, b.x, 0.03, b.z + 1.75, b.w - 0.1, 0.06, 3.3, 0.02, false);
        } else {
          for (const f of [-1, 1]) placeR(mint ? fluteMint : flutePink, b.x + f * (b.w / 2 + 0.01), cy - 0.15, b.z, 0.03, b.h - 0.6, b.d - 0.3, 0.01);
          placeR(trimMat, b.x, cy, b.z + b.d / 2, b.w + 0.08, b.h + 0.08, 0.16, 0.06);
          place(neon, b.x, b.h + 0.02, b.z, b.w + 0.1, 0.05, b.d + 0.1, false);
          place(neon, b.x, cy, b.z + b.d / 2 + 0.09, b.w + 0.02, b.h, 0.03, false);
        }
        break;
      }
    }
  }

  // The main stage's LED wall: the live chart taking turns with the
  // conference's slide, four seconds in every twelve (Trenches keeps the chart).
  const big = chartScreen(1024, 512, '#7df0ce', '#ff6f86', '$PUMP · LIVE');
  keep(big.texture);
  const bigMat = keep(new THREE.MeshBasicMaterial({ map: big.texture, color: new THREE.Color(1.3, 1.3, 1.3) }));
  const slideMat = con ? keep(new THREE.MeshBasicMaterial({ map: keep(stageWallTexture('LONGS vs SHORTS')), color: new THREE.Color(1.2, 1.2, 1.2) })) : null;
  const stage: THREE.Mesh[] = [];
  const wall = BOXES.find((b) => b.kind === 'screen');
  if (wall) {
    const p = new THREE.Mesh(keep(new THREE.PlaneGeometry(wall.w - 0.3, wall.h - 0.5)), slideMat ?? bigMat);
    p.position.set(wall.x, wall.y + wall.h / 2 + 0.1, wall.z - wall.d / 2 - 0.01);
    p.rotation.y = Math.PI;
    scene.add(p);
    stage.push(p);
    // The side screens either side of it, on the stage's wings.
    for (const sx of [-1, 1]) {
      const q = new THREE.Mesh(keep(new THREE.PlaneGeometry(4.2, 2.4)), slideMat ?? screenMats[sx > 0 ? 1 : 0]);
      q.position.set(sx * (wall.w / 2 + 3.2), 4.4, wall.z - 0.2);
      q.rotation.y = Math.PI;
      scene.add(q);
    }
  }

  // The centre: two rings of LED screens hung round the column under a truss —
  // the lower one smaller, the upper wider — reading the conference and the
  // match all the way round, both faces, scrolling. Overhead, out of the fight.
  const column = BOXES.find((b) => b.kind === 'pillar' && b.w >= 2);
  const rings: THREE.Texture[] = [];
  if (column) {
    const trussMat = keep(new THREE.MeshStandardMaterial({ color: '#2a2c33', roughness: 0.5, metalness: 0.8 }));
    for (const [y, rad, h, seed] of [[4.15, 3.2, 1.15, 0], [5.55, 4.1, 1.3, 1]] as const) {
      const t = keep(ringTexture(con ? [CON, 'LONGS vs SHORTS', 'liq.fun', 'DON\'T GET LIQUIDATED'] : ['IN THE TRENCHES', '$LIQ', 'liq.fun', 'GM']));
      t.repeat.set(seed ? 2 : 1.5, 1);
      t.userData.speed = seed ? -0.01 : 0.014;
      rings.push(t);
      const m = keep(new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide, color: new THREE.Color(1.35, 1.35, 1.35) }));
      const band = new THREE.Mesh(keep(new THREE.CylinderGeometry(rad, rad, h, 72, 1, true)), m);
      band.position.set(column.x, y, column.z);
      scene.add(band);
      // A black rim top and bottom, and the truss ring above it.
      for (const e of [-1, 1]) {
        const rim = new THREE.Mesh(keep(new THREE.TorusGeometry(rad, 0.05, 6, 72)), frameMat);
        rim.rotation.x = Math.PI / 2;
        rim.position.set(column.x, y + e * (h / 2), column.z);
        scene.add(rim);
      }
      const truss = new THREE.Mesh(keep(new THREE.TorusGeometry(rad * 0.98, 0.09, 6, 48)), trussMat);
      truss.rotation.x = Math.PI / 2;
      truss.position.set(column.x, y + h / 2 + 0.25, column.z);
      scene.add(truss);
      // Hung from the ceiling on four cables.
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2 + Math.PI / 4 + seed * 0.3;
        const cable = new THREE.Mesh(keep(new THREE.CylinderGeometry(0.015, 0.015, H - (y + h / 2), 4)), trussMat);
        cable.position.set(column.x + Math.cos(a) * rad, (H + y + h / 2) / 2, column.z + Math.sin(a) * rad);
        scene.add(cable);
      }
    }
  }

  if (con) {
    // A ring of violet light on the floor under the hanging screens.
    if (column) {
      const fr = new THREE.Mesh(keep(new THREE.RingGeometry(3.05, 3.2, 72)), neonViolet);
      fr.rotation.x = -Math.PI / 2;
      fr.position.set(column.x, 0.012, column.z);
      scene.add(fr);
    }
    // A violet runner down the aisle between the seats to the stage.
    const stageBox = BOXES.find((b) => b.kind === 'stage');
    if (stageBox) {
      const runner = new THREE.Mesh(keep(new THREE.PlaneGeometry(1.6, stageBox.z - stageBox.d / 2 - 6.5)),
        keep(new THREE.MeshStandardMaterial({ color: '#3b2a8a', roughness: 0.95 })));
      runner.rotation.x = -Math.PI / 2;
      runner.position.set(stageBox.x, 0.008, (stageBox.z - stageBox.d / 2 + 6.5) / 2);
      scene.add(runner);
      // Beams from the rig onto the stage: soft cones of light in the haze.
      const beamMat = keep(new THREE.MeshBasicMaterial({ color: '#6f5cff', transparent: true, opacity: 0.032, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      const cone = keep(new THREE.ConeGeometry(1.5, H - 0.6, 24, 1, true));
      for (const bx of [-7, -2.5, 2.5, 7]) {
        const m = new THREE.Mesh(cone, beamMat);
        m.position.set(stageBox.x + bx, stageBox.h + (H - 0.6) / 2 - 0.2, stageBox.z - 1.2);
        m.rotation.z = bx * 0.012;
        scene.add(m);
        const head = new THREE.Mesh(unit, trimMat);
        head.scale.set(0.35, 0.3, 0.35);
        head.position.set(stageBox.x + bx, H - 0.45, stageBox.z - 1.2);
        scene.add(head);
      }
    }
    // A name on every lounge's glass, read from the aisle.
    const names = ['VIP LOUNGE'];
    rooms.sort((a, b) => a.z - b.z || a.x - b.x).forEach((b, i) => {
      const m = keep(new THREE.MeshBasicMaterial({
        map: keep(textTexture(names[i % names.length], '#f4ece6', 1024, 128)), transparent: true, depthWrite: false,
      }));
      const p = new THREE.Mesh(keep(new THREE.PlaneGeometry(Math.min(b.w * 0.8, 5), 0.62)), m);
      p.position.set(b.x, 2.7, b.z + (b.z > 0 ? -0.08 : 0.08));
      p.rotation.y = b.z > 0 ? Math.PI : 0;
      p.renderOrder = 3;
      scene.add(p);
    });
    // No banners overhead: the TOKEN2049 signs hung over the aisle were taken down (asked for).
  }

  // Tickers along both long walls, and over each lift lobby.
  const tickers: THREE.Texture[] = [];
  const ticker = (x: number, z: number, len: number, rotY: number, seed: number, speed: number) => {
    const t = keep(tickerTexture(seed, ffa ? MEME_TICKS : TICKS));
    t.repeat.set(len / 40, 1);
    tickers.push(t);
    t.userData.speed = speed;
    const m = keep(new THREE.MeshBasicMaterial({ map: t, color: new THREE.Color(1.6, 1.6, 1.6) }));
    const p = new THREE.Mesh(keep(new THREE.PlaneGeometry(len, 0.7)), m);
    p.position.set(x, 5.6, z);
    p.rotation.y = rotY;
    scene.add(p);
  };
  ticker(0, -Z + 0.02, 2 * X - 2, 0, 1, 0.012);
  ticker(0, Z - 0.02, 2 * X - 2, Math.PI, 2, 0.012);
  ticker(-X + 0.02, 0, 2 * Z - 2, Math.PI / 2, 3, 0.02);
  ticker(X - 0.02, 0, 2 * Z - 2, -Math.PI / 2, 4, 0.02);

  // Each side's name over its lobby, and the game's on the floor.
  for (const team of [0, 1] as const) {
    const s = team === 0 ? -1 : 1;
    const label = ffa ? 'TRENCHES' : TEAM_NAME[team];
    const t = keep(textTexture(label, TEAM_COLOUR[team]));
    const m = keep(new THREE.MeshBasicMaterial({ map: t, transparent: true, color: new THREE.Color(1.6, 1.6, 1.6), depthWrite: false }));
    const sign = new THREE.Mesh(keep(new THREE.PlaneGeometry(9, 2.25)), m);
    sign.position.set(s * 29.45, 4.6, 0);
    sign.rotation.y = -s * Math.PI / 2;
    scene.add(sign);
    const back = keep(textTexture(ffa ? '$LIQ' : TEAM_NAME[team], TEAM_COLOUR[team]));
    const bm = keep(new THREE.MeshBasicMaterial({ map: back, transparent: true, color: new THREE.Color(1.4, 1.4, 1.4), depthWrite: false }));
    const p = new THREE.Mesh(keep(new THREE.PlaneGeometry(16, 4)), bm);
    p.position.set(s * (X - 0.03), 3, 0);
    p.rotation.y = -s * Math.PI / 2;
    scene.add(p);
  }
  const mc = keep(textTexture(ffa ? 'IN THE TRENCHES' : CON, '#f4ece6', 2048, 256));
  const mcMat = keep(new THREE.MeshBasicMaterial({ map: mc, transparent: true, color: new THREE.Color(1.2, 1.2, 1.2), depthWrite: false }));
  for (const side of [-1, 1]) {
    const p = new THREE.Mesh(keep(new THREE.PlaneGeometry(14, 1.75)), mcMat);
    p.position.set(0, 4.3, side * (Z - 0.03));
    p.rotation.y = side > 0 ? Math.PI : 0;
    scene.add(p);
  }

  // Light: a cool sky through the roof, one shadow-casting key light, and each side's colour.
  scene.add(new THREE.HemisphereLight('#d8c8ff', '#2a1412', 0.95));
  const key = new THREE.DirectionalLight('#ffe8e0', 1.3);
  key.position.set(14, 40, 18);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const sc = key.shadow.camera;
  sc.left = -X - 4; sc.right = X + 4; sc.top = Z + 14; sc.bottom = -Z - 14; sc.near = 5; sc.far = 90;
  key.shadow.bias = -0.0005;
  key.shadow.normalBias = 0.03;
  scene.add(key);
  scene.add(key.target);
  for (const [x, colour] of [[-34, '#7df0ce'], [34, '#ff6f86']] as const) {
    const l = new THREE.PointLight(colour, 40, 34, 1.6);
    l.position.set(x, 4.5, 0);
    scene.add(l);
  }
  for (const [x, colour] of [[0, '#b48cff'], [-18, '#7df0ce'], [18, '#ff6f86']] as const) {
    const l = new THREE.PointLight(colour, 28, 26, 1.6);
    l.position.set(x, 5.5, 0);
    scene.add(l);
  }
  // The stage washed in violet and blue from the rig, the south lane in the booths' own light.
  for (const [x, y, z, colour, power] of [[-6, 5.8, 15.5, '#6c55ff', 34], [6, 5.8, 15.5, '#3f6bff', 34], [0, 5.2, 15.5, '#fff0e6', 16], [-16, 3.4, -13, '#7df0ce', 18], [16, 3.4, -13, '#ff6f86', 18]] as const) {
    const l = new THREE.PointLight(colour, power, 22, 1.6);
    l.position.set(x, y, z);
    scene.add(l);
  }

  scene.fog = new THREE.Fog('#0a0608', 40, 120);
  scene.background = new THREE.Color('#0a0608');

  let nextCandle = 0;
  return {
    update(t: number) {
      for (const tk of tickers) tk.offset.x = (t * tk.userData.speed) % 1;
      for (const rt of rings) rt.offset.x = (t * rt.userData.speed) % 1;
      // The main stage shows the slide for four seconds in every twelve.
      // At the conference the wall shows only its slide; Trenches keeps the chart.
      if (slideMat) for (const p of stage) p.material = slideMat;
      if (t > nextCandle) {
        nextCandle = t + 1.2;
        big.tick();
        screens[Math.floor(t) % screens.length].tick();
      }
    },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}
