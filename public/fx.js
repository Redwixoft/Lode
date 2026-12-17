// Shot effects: an explosion (or splash) on the cell, a big banner over the board, and a sound.
// Drawn in a fixed layer outside the stage, so board redraws never cut an effect short.

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let layer = null;
let audio = null;

function fxLayer() {
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'fx-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.append(layer);
  }
  return layer;
}

/** An explosion ('hit' | 'sunk') or a splash ('miss') centred on a cell. */
export function burst(cell, kind) {
  if (!cell) return;
  const r = cell.getBoundingClientRect();
  const fx = document.createElement('div');
  fx.className = `fx-burst ${kind}`;
  fx.style.left = `${r.left + r.width / 2}px`;
  fx.style.top = `${r.top + r.height / 2}px`;
  fx.style.setProperty('--s', `${r.width}px`);
  if (kind !== 'miss') for (let i = 0; i < 10; i++) {
    const spark = document.createElement('i');
    spark.style.setProperty('--a', `${i * 36 + Math.random() * 20}deg`);
    spark.style.setProperty('--d', `${0.9 + Math.random() * 0.9}`);
    fx.append(spark);
  }
  fxLayer().append(fx);
  setTimeout(() => fx.remove(), 1400);
}

/** The big message over the board that was fired at. kind: hit | sunk | miss | info | decoy. */
export function banner({ board, title, sub, kind, tone, ms }) {
  const root = fxLayer();
  const b = board?.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = `fx-banner ${kind} ${tone}`;
  el.innerHTML = '<b></b><span></span>';
  el.querySelector('b').textContent = title;
  el.querySelector('span').textContent = sub;
  if (b && b.width) {
    el.style.left = `${b.left + b.width / 2}px`;
    el.style.top = `${b.top + b.height / 2}px`;
  }
  root.querySelectorAll('.fx-banner').forEach((x) => x.remove());
  root.append(el);
  setTimeout(() => el.remove(), ms || (kind === 'sunk' ? 2600 : kind === 'miss' ? 1300 : 2000));
}

/** The board jolts; your phone buzzes when your own ship is struck. */
export function shake(board, { buzz = false, strong = false } = {}) {
  if (board && !reduced()) {
    board.classList.remove('fx-shake');
    void board.offsetWidth;
    board.classList.add('fx-shake');
    setTimeout(() => board?.classList.remove('fx-shake'), 500);
  }
  if (buzz && navigator.vibrate) navigator.vibrate(strong ? [90, 60, 160] : 120);
}

/** A torpedo's wake running through `cells` (elements, in order); calls `done` when it arrives. */
export function torpedoRun(cells, done) {
  const list = cells.filter(Boolean);
  if (!list.length || reduced()) { done?.(); return; }
  const a = list[0].getBoundingClientRect();
  const z = list[list.length - 1].getBoundingClientRect();
  const leftward = z.left < a.left;
  const el = document.createElement('div');
  el.className = `fx-torpedo${leftward ? ' leftward' : ''}`;
  const x0 = leftward ? a.right : a.left;
  const x1 = z.left + z.width / 2;
  el.style.top = `${a.top + a.height / 2}px`;
  el.style.left = `${Math.min(x0, x1)}px`;
  el.style.width = `${Math.abs(x1 - x0)}px`;
  el.style.setProperty('--h', `${a.height}px`);
  const ms = 180 + list.length * 70;
  el.style.setProperty('--t', `${ms}ms`);
  fxLayer().append(el);
  setTimeout(() => { done?.(); }, ms);
  setTimeout(() => el.remove(), ms + 700);
}

/** The lookout's sweep down one column (elements top to bottom). */
export function sweep(cells) {
  const list = cells.filter(Boolean);
  if (!list.length) return;
  const a = list[0].getBoundingClientRect();
  const z = list[list.length - 1].getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'fx-sweep';
  Object.assign(el.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${z.bottom - a.top}px` });
  fxLayer().append(el);
  setTimeout(() => el.remove(), 1600);
}

/**
 * One shot: burst on the cell, banner, shake, sound.
 * @param {{ kind: 'hit'|'sunk'|'miss', cell: Element|null, board: Element|null, title: string, sub: string, tone: 'mine'|'theirs'|'watch', sound: boolean }} o
 */
export function shotEffect(o) {
  const big = o.kind !== 'miss';
  burst(o.cell, o.kind);
  banner(o);
  if (big) shake(o.board, { buzz: o.tone === 'theirs', strong: o.kind === 'sunk' });
  if (o.sound) playSound(o.kind);
}

// ---- sound: synthesised, no files
export function unlockAudio() {
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* no audio */ }
}

function noise(ctx, seconds) {
  const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  return src;
}

/** kind: hit | sunk | miss | bomb | torpedo | ping */
export function playSound(kind) {
  unlockAudio();
  const ctx = audio;
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.value = 0.55;
  out.connect(ctx.destination);

  if (kind === 'ping') {
    // the lookout: two soft sonar pings
    for (const [at, f] of [[0, 1180], [0.32, 1180]]) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(f, t + at);
      o.frequency.exponentialRampToValueAtTime(f * 0.94, t + at + 0.6);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t + at); g.gain.exponentialRampToValueAtTime(0.35, t + at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.7);
      o.connect(g).connect(out); o.start(t + at); o.stop(t + at + 0.72);
    }
    return;
  }

  if (kind === 'torpedo') {
    // a low run through the water: band-passed rumble rising in pitch
    const n = noise(ctx, 0.9);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.5;
    bp.frequency.setValueAtTime(180, t); bp.frequency.exponentialRampToValueAtTime(700, t + 0.8);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.7, t + 0.15); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.9);
    n.connect(bp).connect(g).connect(out); n.start(t); n.stop(t + 0.9);
    return;
  }

  if (kind === 'miss') {
    // Splash: no boom at all. A shell hitting water is a bright hiss of spray,
    // a hollow "plop" whose pitch rises (a bubble closing), then a few falling droplets.
    const spray = noise(ctx, 0.7);
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.7;
    bp.frequency.setValueAtTime(5200, t); bp.frequency.exponentialRampToValueAtTime(2200, t + 0.6);
    const sg = ctx.createGain();
    sg.gain.setValueAtTime(0.0001, t); sg.gain.exponentialRampToValueAtTime(0.45, t + 0.02);
    sg.gain.exponentialRampToValueAtTime(0.12, t + 0.18); sg.gain.exponentialRampToValueAtTime(0.0001, t + 0.65);
    spray.connect(hp).connect(bp).connect(sg).connect(out);
    spray.start(t); spray.stop(t + 0.7);

    const plop = (at, f0, f1, dur, vol) => {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(f1, at + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(vol, at + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(g).connect(out);
      o.start(at); o.stop(at + dur + 0.02);
    };
    plop(t + 0.01, 260, 820, 0.11, 0.5); // the shell going in
    for (let i = 0; i < 4; i++) {        // droplets falling back
      const at = t + 0.22 + i * 0.07 + Math.random() * 0.05;
      const f = 900 + Math.random() * 900;
      plop(at, f, f * 1.8, 0.05, 0.12 + Math.random() * 0.08);
    }
    return;
  }

  if (kind === 'bomb') kind = 'sunk'; // the bomb always goes off with the full blast
  const long = kind === 'sunk' ? 1.6 : 0.9;
  // blast: low-passed noise with a fast attack and long tail
  const n = noise(ctx, long);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(3200, t); lp.frequency.exponentialRampToValueAtTime(160, t + long);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(1, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + long);
  n.connect(lp).connect(g).connect(out);
  n.start(t); n.stop(t + long);
  // thump: a falling sine under the blast
  const o = ctx.createOscillator(); o.type = 'sine';
  o.frequency.setValueAtTime(kind === 'sunk' ? 110 : 150, t); o.frequency.exponentialRampToValueAtTime(36, t + 0.5);
  const og = ctx.createGain(); og.gain.setValueAtTime(0.9, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
  o.connect(og).connect(out);
  o.start(t); o.stop(t + 0.65);
  if (kind === 'sunk') {
    // a second, deeper blast as the ship goes down
    const n2 = noise(ctx, 1.2);
    const lp2 = ctx.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.setValueAtTime(900, t + 0.35); lp2.frequency.exponentialRampToValueAtTime(90, t + 1.5);
    const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.0001, t + 0.35); g2.gain.exponentialRampToValueAtTime(0.8, t + 0.4); g2.gain.exponentialRampToValueAtTime(0.0001, t + 1.55);
    n2.connect(lp2).connect(g2).connect(out);
    n2.start(t + 0.35); n2.stop(t + 1.6);
  }
}
