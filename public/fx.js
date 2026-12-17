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

/**
 * @param {{ kind: 'hit'|'sunk'|'miss', cell: Element|null, board: Element|null, title: string, sub: string, tone: 'mine'|'theirs'|'watch', sound: boolean }} o
 */
export function shotEffect(o) {
  const root = fxLayer();
  const big = o.kind !== 'miss';

  // explosion or splash on the cell
  if (o.cell) {
    const r = o.cell.getBoundingClientRect();
    const fx = document.createElement('div');
    fx.className = `fx-burst ${o.kind}`;
    fx.style.left = `${r.left + r.width / 2}px`;
    fx.style.top = `${r.top + r.height / 2}px`;
    fx.style.setProperty('--s', `${r.width}px`);
    if (big) for (let i = 0; i < 10; i++) {
      const spark = document.createElement('i');
      spark.style.setProperty('--a', `${i * 36 + Math.random() * 20}deg`);
      spark.style.setProperty('--d', `${0.9 + Math.random() * 0.9}`);
      fx.append(spark);
    }
    root.append(fx);
    setTimeout(() => fx.remove(), 1400);
  }

  // banner over the board that was fired at
  const b = o.board?.getBoundingClientRect();
  const banner = document.createElement('div');
  banner.className = `fx-banner ${o.kind} ${o.tone}`;
  banner.innerHTML = `<b></b><span></span>`;
  banner.querySelector('b').textContent = o.title;
  banner.querySelector('span').textContent = o.sub;
  if (b && b.width) {
    banner.style.left = `${b.left + b.width / 2}px`;
    banner.style.top = `${b.top + b.height / 2}px`;
  }
  root.querySelectorAll('.fx-banner').forEach((x) => x.remove());
  root.append(banner);
  setTimeout(() => banner.remove(), o.kind === 'sunk' ? 2600 : big ? 2000 : 1300);

  // the board jolts on a hit
  if (big && o.board && !reduced()) {
    o.board.classList.remove('fx-shake');
    void o.board.offsetWidth;
    o.board.classList.add('fx-shake');
    setTimeout(() => o.board?.classList.remove('fx-shake'), 500);
  }
  if (big && navigator.vibrate && o.tone === 'theirs') navigator.vibrate(o.kind === 'sunk' ? [90, 60, 160] : 120);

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

function playSound(kind) {
  unlockAudio();
  const ctx = audio;
  if (!ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.value = 0.55;
  out.connect(ctx.destination);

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
