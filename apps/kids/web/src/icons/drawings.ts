/**
 * Hand-authored MVP icon drawings (design §7.1/§7.2): inner SVG markup for a 64×64 viewBox.
 *
 * Conventions (checked by icons.test.ts):
 *   - the wrapper <svg> sets stroke="currentColor", stroke-width 3, round caps/joins and fill="none";
 *   - every filled shape carries class="f" and its own fill colour (CSS dims or removes fills per state);
 *   - no script, event handlers, links, images, foreignObject, style attributes or text;
 *   - objects, not people (except the grown-up, which the design asks for); no letters inside icons; lines a little uneven on purpose.
 * Drawn by hand without a renderer at hand: an illustrator should review them (docs/KIDS_APP_PLAN.md §4).
 */

/** Palette (design §6.1). */
const GOLD = '#FFC83D';
const SUN = '#FFB648';
const BLUE = '#4FA8D8';
const SKY = '#8FD3E8';
const PALE = '#DDF4FB';
const GREEN = '#4FB286';
const DKGREEN = '#3A9A72';
const PURPLE = '#9B8CE8';
const LILAC = '#C9C0F5';
const PINK = '#F2789F';
const RED = '#E4572E';
const FLAME = '#FF8A3D';
const PAPER = '#FFF6E0';
const WHITE = '#FFFFFF';
const BROWN = '#C98A00';
const WOOD = '#B07A4A';
const GREY = '#C9C6D6';

const f = (fill: string): string => `class="f" fill="${fill}"`;
const flame = (x: number, y: number, fill = FLAME): string =>
  `<path ${f(fill)} stroke-width="2" d="M${x} ${y}c-3 4-3 7 0 8.5 3-1.5 3-4.5 0-8.5z"/>`;
const star = (cx: number, cy: number, r: number, fill = GOLD, sw = 2.5): string => {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.45;
    pts.push(`${(cx + rr * Math.cos(a)).toFixed(1)} ${(cy + rr * Math.sin(a)).toFixed(1)}`);
  }
  return `<path ${f(fill)} stroke-width="${sw}" d="M${pts.join('L')}z"/>`;
};
const sparkle = (x: number, y: number, fill = GOLD): string =>
  `<path ${f(fill)} stroke-width="2" d="M${x} ${y - 5}l1.2 3.6 3.6 1.4-3.6 1.3L${x} ${y + 5}l-1.2-3.7-3.6-1.3 3.6-1.4z"/>`;
const cloud = (fill: string): string =>
  `<path ${f(fill)} d="M17 47c-7 .5-10-4.5-9-9 1-4.5 5-6.5 9-5.5 1-7.5 7-12 14-11.5 6 .5 10.5 4.5 11.5 10 5-1.5 10 1 11 6 1 5.5-3 10-8.5 10z"/>`;
const book = (fill: string, x = 0, y = 0): string =>
  `<g transform="translate(${x} ${y})"><path ${f(fill)} d="M14 12l30-1.5c1.5 13 1.5 27 .5 40.5L15 52c-1.5-13-2-27-1-40z"/><path d="M19 12v39.5" stroke-width="2.5"/></g>`;
const openBook = (cover: string): string =>
  `<path ${f(cover)} d="M6 22l1 31 25 2 25-2 1-31"/>` +
  `<path ${f(PAPER)} d="M32 21c-6-5-15-5.5-22-2.5l.5 30c6-3 15-2.5 21.5 2.5z"/>` +
  `<path ${f(PAPER)} d="M32 21c6-5 15-5.5 22-2.5l-.5 30c-6-3-15-2.5-21.5 2.5z"/>`;
const lines = (stroke = '#B9A98A'): string =>
  `<path stroke="${stroke}" stroke-width="2.5" d="M15 27c4-1.5 8-1.5 12 .5M15 34c4-1.5 8-1.5 12 .5M37 27.5c4-2 8-2 12-.5M37 34.5c4-2 8-2 12-.5"/>`;
const sun = (cx: number, cy: number, r: number): string =>
  `<circle ${f(GOLD)} cx="${cx}" cy="${cy}" r="${r}"/>` +
  `<path stroke-width="2.5" d="M${cx} ${cy - r - 4}v-3M${cx + r + 4} ${cy}h3M${cx - r - 4} ${cy}h-3M${cx + r * 0.75 + 3} ${cy - r * 0.75 - 3}l2-2M${cx - r * 0.75 - 3} ${cy - r * 0.75 - 3}l-2-2"/>`;
const heart = (x: number, y: number, fill = PINK, s = 1): string =>
  `<path ${f(fill)} stroke-width="2.5" d="M${x} ${y + 9 * s}c-${6 * s}-${4.5 * s}-${8 * s}-${8 * s}-${5 * s}-${11 * s} ${2 * s}-${1.5 * s} ${4 * s}-${0.5 * s} ${5 * s} ${1.5 * s} ${1 * s}-${2 * s} ${3 * s}-${3 * s} ${5 * s}-${1.5 * s} ${3 * s} ${3 * s} ${1 * s} ${6.5 * s}-${5 * s} ${11 * s}z"/>`;
const arrowHead = (d: string): string => `<path d="${d}"/>`;

export const DRAWINGS = {
  // ───────────── Sections ─────────────
  sunrise:
    `<path ${f(SUN)} d="M14 44c0-10 8-18.5 18-18.5S50 34 50 44z"/>` +
    `<path stroke-width="2.5" d="M32 12v6M15 19l4 4.5M49 19.5l-4 4M7 33l5.5 2M57 33l-5.5 2"/>` +
    `<path d="M6 44.5l52-.5"/><path stroke-width="2.5" d="M14 51l36-.5M22 57l20-.3"/>`,
  siddur:
    book(BLUE) +
    `<path ${f(GOLD)} stroke-width="2" d="M31 22l2 4.5 5 .5-3.8 3.2 1.2 4.8-4.4-2.6-4.3 2.6 1.1-4.8L24 27l5-.5z"/>`,
  bedtime:
    `<path ${f('#FFD166')} d="M43 7c-8 2-12 10-9 17 3 6.5 11 9 17.5 5-8 .5-13.5-5.5-13-12.5.5-4 2-7.5 4.5-9.5z"/>` +
    `<path ${f('#FFD166')} stroke-width="2" d="M16 12l1.2 3.3 3.3 1.2-3.3 1.2L16 21l-1.2-3.3-3.3-1.2 3.3-1.2z"/>` +
    `<path d="M7 34l.5 23"/><path d="M57 44l-.5 13"/>` +
    `<path ${f(PURPLE)} d="M7.5 45l49.5-.5-.5 8-49 .5z"/>` +
    `<path ${f(WHITE)} d="M11 44c-1-6 11-6.5 11.5-.5z"/>` +
    `<path ${f(LILAC)} d="M26 44.5c2-5 28-5 30.5-.5"/>`,
  pesukim:
    `<path ${f(PALE)} d="M10 14c14-3 31-3 45 .5 2 9 2 18-.5 26-8 1.5-17 1.5-25 1L17 53l2-11.5c-4-.5-7-1-9.5-2-2-8-2-17 .5-25.5z"/>` +
    [0, 1, 2, 3].flatMap((r) => [0, 1, 2].map((c) => `<circle ${f(BLUE)} stroke-width="0" cx="${21 + c * 11}" cy="${20 + r * 5.5 - (r > 1 ? 0 : 0)}" r="2"/>`)).join(''),
  'calendar-week':
    `<path ${f(WHITE)} d="M9 15l46-1 1 41-46.5.5z"/><path ${f(PINK)} d="M9 15l46-1 .3 10-46 .5z"/>` +
    `<path d="M20 9v10M44 9v10"/>` +
    [0, 1, 2, 3, 4, 5, 6].map((i) => `<circle ${f(i === 3 ? GOLD : GREY)} stroke-width="2" cx="${15 + (i % 4) * 11.5}" cy="${i < 4 ? 34 : 46}" r="3.2"/>`).join(''),
  challah:
    `<path ${f('#E9A84F')} d="M8 42c-1-9 6-15 13-14 3-6 9-8 14-5 6-3 13-1 16 5 8 0 12 6 9.5 13-3 6-11 9-26 9S9 48 8 42z"/>` +
    `<path stroke-width="2.5" d="M21 28c2 6 1 12-2 17M35 23c2 7 2 15-1 21M49 28c-1 6-3 11-6 15"/>` +
    `<circle ${f(WHITE)} stroke-width="0" cx="27" cy="36" r="1.2"/><circle ${f(WHITE)} stroke-width="0" cx="42" cy="34" r="1.2"/>`,
  'new-moon':
    `<path ${f(PALE)} d="M38 8c-10 3-15 14-11 24 3.5 9 14 14 24 10-11 1-20-7-20-18 0-6 3-12 7-16z"/>` +
    sparkle(14, 16) + sparkle(50, 18) + sparkle(17, 44) + star(46, 52, 6),
  shul:
    `<path ${f(PAPER)} d="M11 29l42-.5.5 27-43 .5z"/><path ${f(BLUE)} d="M7 30l25-19 25 18.5z"/>` +
    `<path ${f(GOLD)} d="M26 56.5V43c0-4 3-7 6-7s6 3 6 7v13.5"/>` +
    `<circle ${f(SKY)} cx="18" cy="39" r="4"/><circle ${f(SKY)} cx="46" cy="39" r="4"/>` +
    `<path stroke-width="2.5" d="M32 2v6M29 5h6"/>`,
  'shabbos-table':
    `<path d="M6 50l52-.5M12 50l-2 9M52 50l2 9"/>` +
    `<path ${f(SKY)} d="M14 24l12-.3c0 9-2 13-6 13.5-4-.5-6-4.5-6-13.2z"/><path d="M20 37v8M15 45.5l10-.3"/>` +
    `<path ${f('#E9A84F')} d="M30 46c-1-6 4-10 9-9 2-4 8-4 10-.5 5-.5 8 4 7 9.5z"/>` +
    `<path stroke-width="2.5" d="M39 37.5c1 3 1 6-.5 8.5M48 37c0 3-1 6-2.5 8.5"/>`,
  menorah:
    `<g stroke="${BROWN}" stroke-width="3.5"><path d="M8 27c0 24 48 24 48 0"/><path d="M16 27c0 15 32 15 32 0"/><path d="M24 27c0 7 16 7 16 0"/><path d="M32 21v34"/><path d="M21 56.5l22-.5"/></g>` +
    [8, 16, 24, 40, 48, 56].map((x) => flame(x, 13)).join('') +
    `<path ${f(GOLD)} stroke-width="2" d="M32 6c-3.5 4.5-3.5 8 0 9.5 3.5-1.5 3.5-5 0-9.5z"/>`,
  megaphone:
    `<path ${f(RED)} d="M10 26l26-12 1 34-26.5-10.5z"/><path ${f(GOLD)} d="M36.5 14c4 2 6 10 6 17s-2 15-5.5 17"/>` +
    `<path ${f(PAPER)} d="M14 38l3 13 6-1-2.5-10"/>` +
    `<path stroke-width="2.5" d="M49 22l6-4M51 31.5h7M49 41l6 4"/>`,
  'medal-scroll':
    `<path ${f(PAPER)} d="M12 10c22-1.5 30-1 38 0 0 13 .5 26 0 38-8 1-16 1-38 0 1-12 1-25 0-38z"/>` +
    `<path stroke="#B9A98A" stroke-width="2.5" d="M18 18h24M18 25h20M18 32h14"/>` +
    `<path ${f(RED)} stroke-width="2.5" d="M39 44l-3 15 6-3.5 4 5 2-15"/>` + `<circle ${f(GOLD)} cx="44" cy="40" r="9"/>` + star(44, 40, 5, '#FFE58A', 1.5),
  'section-generic':
    `<path ${f(WHITE)} d="M14 8l26-.5 11 11 .5 38-37.5.5z"/><path ${f(GREY)} d="M40 7.5v11.5l11.5-.3"/>` + star(31, 37, 11),
  report:
    `<path ${f(WOOD)} d="M12 11l40-.5 1 46-41.5.5z"/><path ${f(WHITE)} d="M17 17l30-.3.5 34.5L17 51.5z"/>` +
    `<path ${f(GREY)} d="M24 7l16-.3.5 8-16.5.3z"/>` + star(32, 34, 10),

  // ───────────── Common items ─────────────
  'sunrise-heart':
    `<path ${f(SUN)} d="M12 48c0-11 9-20 20-20s20 9 20 20z"/><path d="M6 48.5l52-.5"/>` +
    `<path stroke-width="2.5" d="M32 14v6M14 22l4 4M50 22l-4 4"/>` + heart(32, 33, PINK, 0.9),
  'washing-cup':
    `<path ${f(SKY)} d="M20 23c-1 11 1 21 4 28l17-.5c3-7 4.5-17 3.5-27.5z"/>` +
    `<path ${f(PALE)} d="M19.5 23c5-4.5 20-4.5 25 0-5 3.5-20 3.5-25 0z"/>` +
    `<path d="M20 28c-10-1.5-10.5 13 1 12"/><path d="M44.5 28c10-1.5 10.5 13-1 12"/>` +
    `<path d="M26 32c-.5 5 .5 10 2 14" stroke="${WHITE}" stroke-width="2.5"/>` +
    `<path ${f(BLUE)} stroke-width="2" d="M53 46c-3 4-3 7 0 8 3-1 3-4 0-8z"/>` +
    `<path ${f(BLUE)} stroke-width="2" d="M11 48c-2.5 3.5-2.5 6 0 7 2.5-1 2.5-3.5 0-7z"/>`,
  shirt:
    `<path d="M32 6c3 0 4 2 3 4l-3 3"/><path d="M10 22c7-6 15-9 22-9s15 3 22 9.5"/>` +
    `<path ${f(SKY)} d="M22 16l-12 9 5 7 6-3 .5 27h21l.5-27 6 3 5-7-12-9c-2 4-6 6-10 6s-8-2-10-6z"/>` +
    `<path stroke-width="2.5" d="M32 23v30"/><circle ${f(WHITE)} stroke-width="2" cx="32" cy="31" r="1.5"/><circle ${f(WHITE)} stroke-width="2" cx="32" cy="40" r="1.5"/>`,
  tzitzis:
    `<path ${f(WHITE)} d="M8 8l44-1 1 26-45 .5z"/><path stroke="${BLUE}" stroke-width="3" d="M9 15l43-.5M9 21l43-.4"/>` +
    `<path d="M14 33c0 8-1 14 1 22M19 33c0 8 1 14-1 21M44 33c0 8-1 14 1 22M49 33c0 8 1 14-1 21"/>` +
    `<circle ${f(WHITE)} stroke-width="2.5" cx="16.5" cy="38" r="2.5"/><circle ${f(WHITE)} stroke-width="2.5" cx="46.5" cy="38" r="2.5"/>`,
  sefer:
    openBook(RED) + lines() + `<path ${f(GOLD)} stroke-width="2.5" d="M44 16l.5 13 3-2.5 3 2.5-.5-13"/>`,
  harp:
    `<path ${f(GOLD)} d="M14 56c-1-17 0-33 4-47 9 5 15 13 20 23 5 9 11 14 18 16l-1 8z"/>` +
    `<path ${f(PAPER)} d="M20 19c6 5 11 12 15 20 4 7 8 10 13 12l-.5 1.5L21 52c-1-11-1.5-22-1-33z"/>` +
    `<path stroke-width="2" d="M26 24v28M32 31.5V52M38 40v12M44 46v6"/>`,
  pushka:
    `<circle ${f(GOLD)} cx="33" cy="13" r="7.5"/><path stroke-width="2.5" d="M33 10v6"/>` +
    `<path ${f(GREEN)} d="M16 30l33-1 1 26-35 1z"/><path ${f(DKGREEN)} d="M13 25l39-2 .5 7-39.5 1.5z"/>` +
    `<path d="M26 27l13-.5"/>` +
    `<path ${f(WHITE)} stroke-width="2.5" d="M32.5 49c-6-4.5-8-8-5-11 2-1.5 4-.5 5 1.5 1-2 3-3 5-1.5 3 3 1 6.5-5 11z"/>`,
  'siddur-sun': book(BLUE, -4, 4) + sun(48, 15, 6),
  'pencil-notebook':
    `<path ${f(WHITE)} d="M10 10l32-1 1 46-32.5.5z"/><path stroke="${BLUE}" stroke-width="2" d="M16 20h21M16 28h21M16 36h21M16 44h15"/>` +
    `<path ${f(GOLD)} d="M50 12l7 3-15 36-6.5 4-.5-7.5z"/><path stroke-width="2.5" d="M43.5 47l6 2.5"/>`,
  shema:
    book(PURPLE, 0, 4) + sparkle(30, 26, GOLD) + sparkle(40, 36, GOLD) + sparkle(28, 44, GOLD),
  'two-seforim':
    `<path ${f(BLUE)} d="M8 14l22-1 1 44-22.5.5z"/><path stroke-width="2.5" d="M12.5 14v43"/>` +
    `<path ${f(GREEN)} d="M34 30l20-.5.5 27.5-20.5.5z"/><path stroke-width="2.5" d="M38 30v27.5"/>` +
    `<path ${f(GOLD)} stroke-width="2" d="M19 26h7M44 40h6"/>`,
  'play-screen':
    `<path ${f(PALE)} d="M7 12l50-1 1 33-51 .5z"/><path d="M24 54l16-.3M32 45v9"/>` +
    `<path ${f(RED)} d="M26 20l14 8-14 8.5z"/>`,
  candles:
    `<path ${f(WHITE)} d="M17 25l9-.3.5 26-9.5.3z"/><path ${f(WHITE)} d="M38 25l9-.3.5 26-9.5.3z"/>` +
    `<path ${f(GOLD)} d="M11 51l19-.5.5 6H11.5zM33 51l19-.5.5 6H33.5z"/>` +
    `<path stroke-width="2" d="M21.7 25v-4M42.7 25v-4"/>` + flame(21.7, 9) + flame(42.7, 9),
  'torah-scroll':
    `<path ${f(PAPER)} d="M18 14l28-.5.5 36-28.5.5z"/><path stroke="#B9A98A" stroke-width="2.5" d="M23 22h18M23 29h18M23 36h18M23 43h12"/>` +
    `<path ${f(WOOD)} d="M10 12c0-3 8-3 8 0v38c0 3-8 3-8 0z"/><path ${f(WOOD)} d="M46 12c0-3 8-3 8 0v38c0 3-8 3-8 0z"/>` +
    `<path stroke-width="3" d="M14 9V4M14 54v6M50 9V4M50 54v6"/>`,
  'music-notes':
    `<path d="M22 45V15l28-6v30"/><path stroke-width="2.5" d="M22 22l28-6"/>` +
    `<ellipse ${f(PURPLE)} cx="16" cy="46" rx="7" ry="5.5"/><ellipse ${f(PURPLE)} cx="44" cy="40" rx="7" ry="5.5"/>`,
  clock:
    `<circle ${f(WHITE)} cx="32" cy="34" r="22"/><path d="M32 20v14l9 6"/>` +
    `<path stroke-width="2.5" d="M32 15v2M51 34h-2M32 53v-2M13 34h2"/>` +
    `<path ${f(RED)} d="M10 15c2-5 7-8 12-7.5zM54 15c-2-5-7-8-12-7.5z"/>`,
  coins:
    `<ellipse ${f(GOLD)} cx="24" cy="44" rx="15" ry="7"/><path ${f(GOLD)} d="M9 38v6c0 4 7 7 15 7s15-3 15-7v-6"/>` +
    `<ellipse ${f(GOLD)} cx="24" cy="38" rx="15" ry="7"/>` +
    `<ellipse ${f('#FFE58A')} cx="42" cy="22" rx="13" ry="13"/><circle stroke-width="2.5" cx="42" cy="22" r="7.5"/>`,
  dreidel:
    `<path stroke-width="3.5" d="M32 4v10"/><path ${f(BLUE)} d="M18 14l27-.5.5 22L32 58 18.5 36z"/>` +
    `<path ${f(SKY)} d="M31 14.5l14-.5.5 22L32 58z"/>`,
  'apple-bubble':
    `<path ${f(RED)} d="M22 26c-9-3-15 4-14 13 1 9 7 17 13 17 3 0 4-1.5 6-1.5s3 1.5 6 1.5c6 0 12-8 13-17 1-9-5-16-14-13-2 .5-3 1-5 1s-3-.5-5-1z"/>` +
    `<path d="M27 26c0-4 1-7 3-9"/><path ${f(GREEN)} stroke-width="2.5" d="M30 18c3-5 8-6 11-4-2 4-7 6-11 4z"/>` +
    `<path ${f(WHITE)} stroke-width="2.5" d="M42 6c7-1 15 1 15 6.5S51 19 47 18l-4 4 .5-4.5C39 16 38 13 38 11c0-3 1.5-4.5 4-5z"/>`,
  broom:
    `<path stroke="${WOOD}" stroke-width="4" d="M46 6L31 34"/>` +
    `<path ${f(GOLD)} d="M27 31l10 5.5c-1 9-5 17-12 22L9 50c6-4 12-11 18-19z"/>` +
    `<path stroke-width="2" d="M16 52l11-15M21 55l10-16"/>`,

  // ───────────── Campaign fallbacks ─────────────
  checklist:
    `<path ${f(WHITE)} d="M12 8l38-.5 1 49-39 .5z"/>` +
    `<path stroke="${GREEN}" stroke-width="3" d="M17 19l3 3 6-7M17 33l3 3 6-7"/><path stroke-width="2.5" d="M31 19h13M31 33h13M31 47h13"/>` +
    `<path ${f(PAPER)} stroke-width="2.5" d="M17 43l8-.2.2 8L17 51z"/>`,
  'three-seforim':
    `<path ${f(RED)} d="M7 16l13-.5.5 41L7 57z"/><path ${f(BLUE)} d="M22 10l13-.5.5 47.5H22z"/>` +
    `<path ${f(GREEN)} d="M38 20l12-3.5 9 38.5-12 3z"/>` +
    `<path stroke="${GOLD}" stroke-width="2.5" d="M10 24h7M25 18h7M41 27l6-1.5"/>`,
  'heart-link':
    heart(22, 22, PINK, 1.4) + heart(42, 22, RED, 1.4) + `<path stroke-width="2.5" d="M29 50c2 2 4 2 6 0"/>`,
  'calendar-star':
    `<path ${f(WHITE)} d="M9 15l46-1 1 41-46.5.5z"/><path ${f(RED)} d="M9 15l46-1 .3 10-46 .5z"/><path d="M20 9v10M44 9v10"/>` + star(32, 40, 11),
  apple:
    `<path ${f(RED)} d="M22 20c-10-3-17 5-16 15 1 11 8 21 15 21 4 0 5-2 8-2s4 2 8 2c7 0 14-10 15-21 1-10-6-18-16-15-2.5.7-4 1.3-7 1.3s-4.5-.6-7-1.3z"/>` +
    `<path d="M28 20c0-5 1.5-9 4-11"/><path ${f(GREEN)} stroke-width="2.5" d="M32 12c4-6 10-7 14-5-2.5 5-9 7.5-14 5z"/>` +
    `<path stroke="${WHITE}" stroke-width="2.5" d="M15 32c0-4 2-6.5 4.5-7.5"/>`,
  footsteps:
    `<path ${f(SUN)} d="M14 34c-4-6-3-15 2-17 5-1.5 8 6 7 13-.5 4-2 6-4.5 6-2 0-3.5-.5-4.5-2z"/><path ${f(SUN)} d="M16 40c2-1.5 6-1 7 1 1 3 0 6-3 6.5-3 .5-5.5-4-4-7.5z"/>` +
    `<path ${f(SUN)} d="M48 22c4-6 3-15-2-17-5-1.5-8 6-7 13 .5 4 2 6 4.5 6 2 0 3.5-.5 4.5-2z"/><path ${f(SUN)} d="M46 28c-2-1.5-6-1-7 1-1 3 0 6 3 6.5 3 .5 5.5-4 4-7.5z"/>` +
    `<path ${f(SUN)} d="M38 52c-3-4-2-10 1.5-11 3.5-1 5.5 4 5 8.5-.3 2.7-1.5 4-3 4-1.4 0-2.6-.5-3.5-1.5z"/>`,
  'mission-generic': `<circle ${f(PALE)} cx="32" cy="32" r="24"/>` + star(32, 33, 15),

  // ───────────── Actions and states ─────────────
  tick: `<path stroke-width="6" d="M13 33l12 12 26-27"/>`,
  'take-back': `<path stroke-width="4" d="M20 22h20c9 0 15 6 15 14s-6 14-15 14H24"/>` + arrowHead('M28 12L17 22.5 28 33'),
  'cloud-ok': cloud(WHITE) + `<path stroke="${DKGREEN}" stroke-width="4" d="M23 36l6 6 12-12"/>`,
  'cloud-sending': cloud(WHITE) + `<path stroke="${BLUE}" stroke-width="3.5" d="M32 44V28M25 34l7-7 7 7"/>`,
  'cloud-waiting': cloud(WHITE) + [24, 32, 40].map((x) => `<circle ${f(SUN)} stroke-width="0" cx="${x}" cy="37" r="2.8"/>`).join(''),
  'cloud-off': cloud(GREY) + `<path stroke-width="4" d="M10 12l44 42"/>`,
  'cloud-problem': cloud(WHITE) + `<path stroke="${FLAME}" stroke-width="5" d="M32 26v9"/><circle ${f(FLAME)} stroke-width="0" cx="32" cy="42" r="3.2"/>`,
  'try-again':
    `<path stroke-width="4" d="M50 30c-1-10-9-18-19-18-11 0-19 9-19 20s8 20 19 20c6 0 11-2.5 14.5-6.5"/>` + arrowHead('M52 18l-1.5 12.5-12-3.5') +
    `<path stroke="${FLAME}" stroke-width="4.5" d="M31 23v11"/><circle ${f(FLAME)} stroke-width="0" cx="31" cy="42" r="3"/>`,
  'lock-small':
    `<path d="M21 28v-7c0-7 5-11 11-11s11 4 11 11v7"/><path ${f(GREY)} d="M14 28l36-.5.5 27-36.5.5z"/><path stroke-width="3.5" d="M32 38v7"/>`,
  'star-must': star(32, 33, 24, GOLD, 3),
  'star-big': star(32, 34, 27, GOLD, 3) + `<path stroke="${WHITE}" stroke-width="3" d="M25 24l3-3"/>`,
  medal:
    `<path ${f(BLUE)} d="M18 4l9 .5 7 21-8 2z"/><path ${f(RED)} d="M46 4l-9 .5-7 21 8 2z"/>` +
    `<circle ${f(GOLD)} cx="32" cy="41" r="17"/>` + star(32, 41, 9, '#FFE58A', 2),
  'rank-chevrons': `<path stroke="${GOLD}" stroke-width="7" d="M12 30l20-14 20 14M12 48l20-14 20 14"/>`,
  plus: `<path stroke-width="6" d="M32 12v40M12 32h40"/>`,
  minus: `<path stroke-width="6" d="M12 32h40"/>`,
  backspace: `<path ${f(WHITE)} d="M22 14l34-.5.5 37-34.5.5L6 32z"/><path stroke-width="4" d="M30 24l14 16M44 24L30 40"/>`,
  ok: `<circle ${f(GREEN)} cx="32" cy="32" r="25"/><path stroke="${WHITE}" stroke-width="6" d="M19 33l9 9 17-18"/>`,
  prev: `<path stroke-width="6" d="M40 10L18 32l22 22"/>`,
  next: `<path stroke-width="6" d="M24 10l22 22-22 22"/>`,
  'today-sun': sun(32, 32, 13),
  'week-star': `<path ${f(WHITE)} d="M9 15l46-1 1 41-46.5.5z"/><path d="M20 9v10M44 9v10"/>` + star(32, 37, 13),
  help: `<circle ${f(PALE)} cx="32" cy="32" r="25"/><path stroke-width="5" d="M23 24c1-6 5-9 10-9 6 0 10 4 10 9 0 7-10 8-10 15"/><circle ${f('#2D2A4A')} stroke-width="0" cx="33" cy="49" r="3.5"/>`,
  'sound-on': `<path ${f(PURPLE)} d="M8 24h10l14-12 .5 40L18 40H8z"/><path stroke-width="3.5" d="M41 22c4 6 4 14 0 20M48 15c8 10 8 24 0 34"/>`,
  'sound-off': `<path ${f(GREY)} d="M8 24h10l14-12 .5 40L18 40H8z"/><path stroke-width="4" d="M41 24l14 16M55 24L41 40"/>`,
  // A grown-up (head and shoulders) with a small key badge: "go get Abba or Mommy" (design §7.3).
  'grown-up':
    `<path ${f(BLUE)} d="M6 58c0-13 7-21 18-21s18 8 18 21z"/>` +
    `<circle ${f('#F3C9A0')} cx="24" cy="22" r="11"/>` +
    `<path stroke-width="2.5" d="M14 18c3-7 15-9 20-1"/>` +
    `<circle ${f(GOLD)} stroke-width="2.5" cx="49" cy="33" r="7.5"/><circle ${f(WHITE)} stroke-width="2" cx="49" cy="33" r="2.5"/>` +
    `<path stroke-width="3.5" d="M49 41v17M49 50h5M49 55.5h4"/>`,
  /** The bare key: kept for the press-and-hold parent gate button. */
  'parent-key':
    `<circle ${f(GOLD)} cx="22" cy="24" r="11"/><circle ${f(WHITE)} cx="22" cy="24" r="4"/>` +
    `<path stroke-width="5" d="M31 30l24 18M45 40l-4 6M51 44.5l-4 6"/>`,
  'switch-child': `<circle ${f(BLUE)} cx="22" cy="28" r="13"/><circle ${f(PINK)} cx="42" cy="36" r="13"/><path stroke-width="2.5" d="M14 52c4 4 10 5 14 4M50 12c-4-4-10-5-14-4"/>`,
  resting:
    cloud(PALE) + `<path stroke="${PURPLE}" stroke-width="3" d="M40 6h9l-9 10h9M50 20h6l-6 7h6"/>` + `<path stroke-width="2.5" d="M21 38c2 2 5 2 7 0M34 38c2 2 5 2 7 0"/>`,
} as const;

export type MvpIconName = keyof typeof DRAWINGS;
