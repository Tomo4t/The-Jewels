import { prefersReducedMotion } from './dom.js';

// The five-pointed star from public/images/particle2.svg, on its 24 x 24 grid.
const STAR =
  'm17.56 21a1 1 0 0 1 -.46-.11l-5.1-2.67-5.1 2.67a1 1 0 0 1 -1.45-1.06l1-5.63-4.12-4a1 1 0 0 1 -.25-1 1 1 0 0 1 .81-.68l5.7-.83 2.51-5.13a1 1 0 0 1 1.8 0l2.54 5.12 5.7.83a1 1 0 0 1 .81.68 1 1 0 0 1 -.25 1l-4.12 4 1 5.63a1 1 0 0 1 -.4 1 1 1 0 0 1 -.62.18z';
// The site's own gem, on the same grid, and the facet that catches the light.
const GEM = 'M7 3H17L22 10 12 22 2 10Z';
const GEM_TABLE = 'M12 3 16.5 10H7.5Z';

const LIGHT = ['#ffffff', '#fff1b8', '#ffffff', '#f0dcff'];
const DARK = ['#ffffff', '#a9ecff', '#dcc2ff', '#ffe6a3'];

/**
 * Background sparkle: small gems and stars that drift and twinkle.
 *
 * The animation loop can be stopped, it pauses when the tab is hidden, the
 * canvas honours devicePixelRatio so it is not blurry, resize is debounced, and
 * the whole effect is skipped entirely for anyone who asked for reduced motion.
 *
 * `calm` is asked every frame. While it says yes, the shapes are plain faint
 * dots, which is what belongs behind something being read.
 */
export function initParticles({ count: most = 46, calm = () => false } = {}) {
  const canvas = document.getElementById('particle-canvas');
  if (!canvas) return () => {};

  if (prefersReducedMotion()) {
    canvas.hidden = true;
    return () => {};
  }

  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return () => {};

  let particles = [];
  let frame = null;
  let running = false;
  let resizeTimer = null;
  const star = new Path2D(STAR);
  const gem = new Path2D(GEM);
  const table = new Path2D(GEM_TABLE);

  const sizeCanvas = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const { innerWidth: w, innerHeight: h } = window;
    canvas.width = Math.floor(w * ratio);
    canvas.height = Math.floor(h * ratio);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  };

  const seed = () => {
    const { innerWidth: w, innerHeight: h } = window;
    // Fewer particles on small screens; a phone does not need all of them.
    const count = Math.round(most * Math.min(1, (w * h) / (1440 * 900)));
    particles = Array.from({ length: Math.max(14, count) }, (_, i) => ({
      x: Math.random() * w,
      y: Math.random() * h,
      kind: ['gem', 'star', 'dot'][i % 3],
      tint: i % LIGHT.length,
      size: 9 + Math.random() * 11,
      r: 1 + Math.random() * 2,
      turn: (Math.random() - 0.5) * 0.7,
      phase: Math.random() * Math.PI * 2,
      dx: (Math.random() - 0.5) * 0.4,
      dy: (Math.random() - 0.5) * 0.4,
    }));
  };

  const dot = (p) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
  };

  const shape = (p, glow) => {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.turn);
    ctx.scale(p.size / 24, p.size / 24);
    ctx.translate(-12, -12);
    if (p.kind === 'star') {
      ctx.fill(star);
    } else {
      ctx.globalAlpha = glow * 0.55;
      ctx.fill(gem);
      ctx.globalAlpha = glow;
      ctx.fill(table);
    }
    ctx.restore();
  };

  const tick = (now = 0) => {
    const { innerWidth: w, innerHeight: h } = window;
    const quiet = calm();
    const tints = document.documentElement.classList.contains('dark') ? DARK : LIGHT;
    ctx.clearRect(0, 0, w, h);

    for (const p of particles) {
      p.x += p.dx;
      p.y += p.dy;
      if (p.x < -20) p.x = w + 20;
      else if (p.x > w + 20) p.x = -20;
      if (p.y < -20) p.y = h + 20;
      else if (p.y > h + 20) p.y = -20;

      const glow = quiet ? 0.3 : 0.5 + 0.4 * Math.sin(now / 900 + p.phase);
      ctx.globalAlpha = glow;
      ctx.fillStyle = quiet ? '#ffffff' : tints[p.tint];
      if (quiet || p.kind === 'dot') dot(p);
      else shape(p, glow);
    }
    ctx.globalAlpha = 1;

    frame = requestAnimationFrame(tick);
  };

  const start = () => {
    if (running) return;
    running = true;
    frame = requestAnimationFrame(tick);
  };

  const stop = () => {
    running = false;
    if (frame) cancelAnimationFrame(frame);
    frame = null;
  };

  const onResize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      sizeCanvas();
      seed();
    }, 150);
  };

  const onVisibility = () => (document.hidden ? stop() : start());

  sizeCanvas();
  seed();
  start();

  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisibility);

  return () => {
    stop();
    window.clearTimeout(resizeTimer);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
