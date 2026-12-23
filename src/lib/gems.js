/**
 * The stones on the home page, drawn as shapes rather than kept as pictures.
 *
 * Each one is a single colour, set in CSS as `--gem`, with its facets laid over
 * it in white and black. So a stone can change colour with the theme, or belong
 * to a character later on, without being drawn again.
 */

const points = (list) => list.map(([x, y]) => `${x},${y}`).join(' ');

/** `light` runs from -1, in shadow, to 1, catching the light. */
const facet = ([shape, light, glint]) =>
  `<polygon points="${points(shape)}" fill="${light < 0 ? '#000' : '#fff'}"
    fill-opacity="${Math.abs(light)}"${glint ? ` class="gem-glint gem-glint--${glint}"` : ''}/>`;

const stone = ({ outline, facets }) => `
  <polygon class="gem-body" points="${points(outline)}"/>
  <g class="gem-facets">${facets.map(facet).join('')}</g>
  <polygon class="gem-ink" points="${points(outline)}"/>`;

/** The site's own icon, seen close enough to have facets. */
const brilliant = (() => {
  const [t0, t1, t2] = [
    [52, 10],
    [100, 10],
    [148, 10],
  ];
  const [g0, g1, mid, g2, g3] = [
    [8, 78],
    [60, 78],
    [100, 78],
    [140, 78],
    [192, 78],
  ];
  const tip = [100, 200];
  return {
    outline: [t0, t2, g3, tip, g0],
    facets: [
      [[t0, g0, g1], 0.2],
      [[t0, g1, t1], 0.42, 1],
      [[t1, g1, g2], 0.62],
      [[t1, g2, t2], 0.34],
      [[t2, g2, g3], 0.08, 2],
      [[g0, g1, tip], 0.12],
      [[g1, mid, tip], 0.32, 3],
      [[mid, g2, tip], -0.06],
      [[g2, g3, tip], -0.2],
    ],
  };
})();

/** A ring of facets around a flat table: the emerald cut and the hexagon. */
function tableCut(outer, scale, lights) {
  const cx = outer.reduce((sum, [x]) => sum + x, 0) / outer.length;
  const cy = outer.reduce((sum, [, y]) => sum + y, 0) / outer.length;
  const inner = outer.map(([x, y]) => [cx + (x - cx) * scale, cy + (y - cy) * scale]);
  const next = (i) => (i + 1) % outer.length;
  return {
    outline: outer,
    facets: [
      ...outer.map((corner, i) => [
        [corner, outer[next(i)], inner[next(i)], inner[i]],
        lights[i],
        i === 0 ? 2 : 0,
      ]),
      [inner, 0.3, 1],
    ],
  };
}

const emerald = tableCut(
  [
    [28, 5],
    [82, 5],
    [105, 28],
    [105, 112],
    [82, 135],
    [28, 135],
    [5, 112],
    [5, 28],
  ],
  0.58,
  [0.6, 0.35, 0.05, -0.12, -0.22, -0.08, 0.16, 0.42]
);

const hexagon = tableCut(
  [
    [60, 5],
    [110, 34],
    [110, 90],
    [60, 119],
    [10, 90],
    [10, 34],
  ],
  0.56,
  [0.36, 0.04, -0.2, -0.1, 0.14, 0.55]
);

const kite = (() => {
  const [top, right, tip, left, mid] = [
    [45, 5],
    [85, 45],
    [45, 115],
    [5, 45],
    [45, 45],
  ];
  return {
    outline: [top, right, tip, left],
    facets: [
      [[top, left, mid], 0.55, 1],
      [[top, mid, right], 0.26],
      [[left, mid, tip], 0.1],
      [[mid, right, tip], -0.18],
    ],
  };
})();

const place = (name, cut, x, y, scale, turn) => `
  <g transform="translate(${x} ${y}) rotate(${turn}) scale(${scale})">
    <g class="gem gem--${name}">${stone(cut)}</g>
  </g>`;

const sparkle = (x, y, size, n) => `
  <path class="gem-sparkle gem-sparkle--${n}" transform="translate(${x} ${y}) scale(${size})"
    d="M0-10C1.2-2.4 2.4-1.2 10 0 2.4 1.2 1.2 2.4 0 10-1.2 2.4-2.4 1.2-10 0-2.4-1.2-1.2-2.4 0-10Z"/>`;

export const gemCluster = () => `
  <svg class="gem-cluster" viewBox="0 0 520 450" aria-hidden="true" focusable="false">
    ${place('ruby', hexagon, 372, 28, 1.02, 14)}
    ${place('topaz', kite, 62, 52, 0.95, -20)}
    ${place('main', brilliant, 104, 52, 1.6, -4)}
    ${place('emerald', emerald, 34, 262, 1.05, -16)}
    ${place('sapphire', kite, 412, 262, 1.25, 16)}
    ${sparkle(196, 40, 1.5, 1)}
    ${sparkle(470, 206, 1.9, 2)}
    ${sparkle(36, 214, 1.4, 3)}
    ${sparkle(330, 412, 1.6, 4)}
  </svg>`;

/** One small stone, for sitting on the edge of a card. */
export const gemMark = () => `
  <svg class="gem-mark" viewBox="0 0 200 210" aria-hidden="true" focusable="false">
    <g class="gem">${stone(brilliant)}</g>
  </svg>`;
