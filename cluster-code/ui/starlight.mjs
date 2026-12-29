// Standalone star field. Palette tokens are resolved once per update, not per frame.
const TAU = Math.PI * 2;
const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const css = rgb => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const rgb = hex => hex.slice(1).match(/../g).map(v => parseInt(v, 16));
function hsl(h, s, l) {
  s /= 100; l /= 100;
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map(n => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  });
}
const luminance = values => values.map(v => v / 255).map(v =>
  v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
).reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0);
export function contrast(a, b) {
  const x = luminance(rgb(a)), y = luminance(rgb(b));
  return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
}
function safeMix(base, ink, amount, against, minimum = 4.5) {
  let color = mix(base, ink, amount);
  while (amount > 0 && contrast(css(color), css(against)) < minimum) {
    amount = Math.max(0, amount - .025);
    color = mix(base, ink, amount);
  }
  return color;
}
export function normalizeAppearance(value, defaults, fallback) {
  const params = Array.isArray(value?.params) ? value.params : [];
  return {
    color: /^#[0-9a-f]{6}$/i.test(value?.color) ? value.color : fallback,
    star: value?.star === true,
    params: defaults.map((d, i) => Number.isFinite(params[i]) ?
      clamp(params[i], i === 3 ? 1 : 0, [360, 100, 100, 12, 100][i]) : d)
  };
}
export function palette(pref) {
  const [h, l, s, step, g] = pref.params;
  const star = pref.star;
  const base = rgb(pref.color);
  const black = [0, 0, 0], white = [255, 255, 255];
  const light = contrast(css(base), css(black)) >= contrast(css(base), css(white));
  const ink = light ? black : white;
  const unit = star ? step / 100 : .06;
  // All surfaces are absolute sRGB colors. Bound every text-bearing role by contrast.
  const surface = n => safeMix(base, ink, n, ink);
  const panel = surface(unit), raised = surface(unit * 2.3);
  const hover = surface(unit * 1.45), pressed = surface(unit * 3);
  const opposite = light ? white : black;
  const colored = hsl(h, Math.max(28, s), light ? 22 : 80);
  const accent = star ? safeMix(ink, colored, .72, raised) : ink;
  const nebula = star ? safeMix(base, hsl((h + 18) % 360, s * .9, clamp(l + (light ? 35 : 16),0,100)), .32, ink) : base;
  const cloud = star ? safeMix(base, hsl((h + 328) % 360, s * .7, clamp(l + (light ? 42 : 8),0,100)), .22, ink) : base;
  const muted = safeMix(ink, raised, .23, raised);
  const glowRGB = hsl(h, Math.max(40, s), light ? 36 : 70);
  const values = {
    bg: css(base), text: css(ink), panel: css(panel), raised: css(raised),
    hover: css(hover), pressed: css(pressed), line: css(mix(base, ink, .22)),
    muted: css(muted), accent: css(accent), 'accent-rgb': accent.join(','),
    'surface-hi': css(surface(unit * 1.55)), 'surface-lo': css(surface(unit * .55)),
    'inset-hi': css(surface(unit * 2.5)), 'inset-lo': css(surface(unit * 1.7)),
    'sky-a': css(nebula), 'sky-b': css(cloud), 'sky-edge': css(mix(base, opposite, .10)),
    'sky-ink': css(safeMix(ink, colored, .32, raised)),
    'sky-highlight': css(accent),
    glow: 'rgba(' + glowRGB.join(',') + ',' + g / 100 * .44 + ')'
  };
  return { light, values, sky: { ink: values['sky-ink'], highlight: values['sky-highlight'], strength: g / 100 } };
}

// Normalized coordinates keep the same stars anchored as the sidebar changes width.
// Each particle has its own radius, phase, frequency and brightness.
export function makeStars(count, random = Math.random) {
  return Array.from({ length: count }, () => ({
    x: random(), y: random(), radius: .35 + random() ** 2 * 1.35,
    phase: random() * TAU, speed: .35 + random() * 1.1,
    depth: random(), flare: random() > .95
  }));
}
export function particleCount(w, h) {
  return clamp(Math.round(w * h / 4200), 24, 180);
}
export function createStarField() {
  let canvas, ctx, observer, frame = null, w = 0, h = 0, ratio = 1;
  let enabled = false, colors, last = -Infinity, points = makeStars(180);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  function cancel() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    last = -Infinity;
  }
  function resize() {
    if (!canvas) return false;
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (!width || !height) return false;
    if (width !== w || height !== h || dpr !== ratio) {
      w = width; h = height; ratio = dpr;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    return true;
  }
  function draw(time) {
    ctx.clearRect(0, 0, w, h);
    const count = particleCount(w, h);
    for (let i = 0; i < count; i++) {
      const p = points[i], x = p.x * w, y = p.y * h;
      const pulse = .48 + .52 * (.5 + .5 * Math.sin(p.phase + time * .001 * p.speed));
      const alpha = (.10 + .58 * pulse) * (.48 + .52 * p.depth) * (.30 + .70 * colors.strength);
      ctx.fillStyle = p.flare ? colors.highlight : colors.ink;
      ctx.globalAlpha = alpha;
      ctx.beginPath(); ctx.arc(x, y, p.radius, 0, TAU); ctx.fill();
      if (p.flare) {
        const span = 2 + p.radius * 2.6;
        ctx.globalAlpha = alpha * .45;
        ctx.fillRect(x - span, y - .3, span * 2, .6);
        ctx.fillRect(x - .3, y - span, .6, span * 2);
        ctx.globalAlpha = alpha * .20;
        ctx.beginPath(); ctx.arc(x, y, p.radius * 2.4, 0, TAU); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
  function tick(time) {
    frame = null;
    if (!canvas?.isConnected || !enabled || document.hidden || motion.matches) return;
    if (time - last >= 32) { draw(time); last = time; }
    frame = requestAnimationFrame(tick);
  }
  function sync() {
    if (!canvas || !ctx || !enabled || document.hidden || !canvas.isConnected) {
      cancel(); return;
    }
    if (!resize()) { cancel(); return; }
    if (motion.matches || colors.strength === 0) { cancel(); draw(0); }
    else if (frame === null) { draw(performance.now()); frame = requestAnimationFrame(tick); }
    else draw(performance.now());
  }
  function update(target, active, nextColors) {
    if (target !== canvas) {
      cancel();
      observer?.disconnect();
      canvas = target; ctx = null; observer = null; w = h = 0;
      if (canvas && active) {
        ctx = canvas.getContext('2d');
        if (ctx && typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(sync); observer.observe(canvas);
        }
      }
    }
    enabled = active; colors = nextColors;
    if (canvas && active && !ctx) {
      ctx = canvas.getContext('2d');
      if (ctx && typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(sync); observer.observe(canvas);
      }
    }
    if (canvas) canvas.hidden = !active;
    if (!active) { cancel(); observer?.disconnect(); observer = null; ctx = null; }
    sync();
  }
  window.addEventListener('resize', sync);
  document.addEventListener('visibilitychange', sync);
  motion.addEventListener?.('change', sync);
  return { update };
}
