/**
 * Zero-allocation math, formatting, crop geometry, and title-overlay utilities.
 */

// Pre-built MM:SS string table for 0..3599 seconds (avoids padStart/template allocations on hot ticks)
const MMSS_TABLE = new Array(3600);
for (let s = 0; s < 3600; s++) {
  const m = (s / 60) | 0;
  const r = s - m * 60;
  MMSS_TABLE[s] = (m < 10 ? '0' + m : '' + m) + ':' + (r < 10 ? '0' + r : '' + r);
}

export function formatMMSS(sec) {
  const idx = sec <= 0 ? 0 : Math.round(sec);
  if (idx < 3600) return MMSS_TABLE[idx];
  const m = (idx / 60) | 0;
  const r = idx - m * 60;
  return `${m < 10 ? '0' : ''}${m}:${r < 10 ? '0' : ''}${r}`;
}

export function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function round2(n) {
  return Math.round(n * 100) * 0.01;
}

export const FULL_FRAME_COORDS = Object.freeze({
  topLeft: Object.freeze({ xPercentage: 0, yPercentage: 0 }),
  bottomRight: Object.freeze({ xPercentage: 100, yPercentage: 100 }),
});

export function getDefaultTemplateCoordinates(aspectRatio = 16 / 9) {
  const halfFull = 28.125 / aspectRatio;
  const halfSplit = 42.1875 / aspectRatio;
  return {
    full: [
      {
        topLeft: { xPercentage: round2(50 - halfFull), yPercentage: 0 },
        bottomRight: { xPercentage: round2(50 + halfFull), yPercentage: 100 },
      },
    ],
    split: [
      {
        topLeft: { xPercentage: round2(100 - halfSplit), yPercentage: 37.5 },
        bottomRight: { xPercentage: 100, yPercentage: 62.5 },
      },
      {
        topLeft: { xPercentage: round2(50 - halfSplit), yPercentage: 0 },
        bottomRight: { xPercentage: round2(50 + halfSplit), yPercentage: 100 },
      },
    ],
  };
}

export function isFullFrameFitted(rect) {
  return Boolean(
    rect &&
      rect.topLeft.xPercentage === 0 &&
      rect.topLeft.yPercentage === 0 &&
      rect.bottomRight.xPercentage === 100 &&
      rect.bottomRight.yPercentage === 100,
  );
}

export const OVERLAY_FONTS = Object.freeze([
  { id: 'roobert_bold', label: 'Roobert Bold', family: 'Roobert, Inter, sans-serif', weight: 700 },
  { id: 'roobert', label: 'Roobert', family: 'Roobert, Inter, sans-serif', weight: 400 },
  { id: 'crimson_pro_bold', label: 'Crimson Pro Bold', family: '"Crimson Pro", Georgia, serif', weight: 700 },
  { id: 'crimson_pro', label: 'Crimson Pro', family: '"Crimson Pro", Georgia, serif', weight: 400 },
  { id: 'space_mono_bold', label: 'Space Mono Bold', family: '"Space Mono", Consolas, monospace', weight: 700 },
  { id: 'space_mono', label: 'Space Mono', family: '"Space Mono", Consolas, monospace', weight: 400 },
  { id: 'bebas_neue', label: 'Bebas Neue', family: '"Bebas Neue", Impact, sans-serif', weight: 400 },
]);

export const TEXT_COLORS = Object.freeze({
  white: '#ffffff',
  black: '#000000',
});

export const HIGHLIGHT_COLORS = Object.freeze({
  purple: '#9147ff',
  blue: '#1f69ff',
  green: '#00db84',
  red: '#eb0400',
  orange: '#ff7518',
});

export const HIGHLIGHT_ORDER = Object.freeze([
  'creator',
  'purple',
  'blue',
  'green',
  'red',
  'orange',
  'contrast',
  'none',
]);

export function resolveHighlightHex(highlight, color, creatorColorHex) {
  switch (highlight) {
    case 'none':
      return null;
    case 'creator':
      return creatorColorHex || HIGHLIGHT_COLORS.purple;
    case 'contrast':
      return color === 'white' ? TEXT_COLORS.black : TEXT_COLORS.white;
    default:
      return HIGHLIGHT_COLORS[highlight] || HIGHLIGHT_COLORS.purple;
  }
}

const EMOJI_ATOM = String.raw`(?:\p{Emoji}(?:\u{FE0F}|\u{20E3})+|\p{Emoji_Presentation}|\p{Emoji_Modifier})`;
const EMOJI_REGEX = new RegExp(
  String.raw`\u{200D}?${EMOJI_ATOM}(?:\u{200D}${EMOJI_ATOM})*\u{200D}?|[\u{FE0F}\u{20E3}]`,
  'gu',
);

export function stripEmojisAndClampText(raw) {
  const withoutEmoji = raw.replace(EMOJI_REGEX, '');
  let text = withoutEmoji;
  if (text.length > 50) {
    text = text.slice(0, 50);
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  }
  return { text, removedEmoji: withoutEmoji !== raw };
}

export function snapToCenter(position, framePx, speed, wasSnapped) {
  const isSnapped = Math.abs(position - 0.5) * framePx <= 8 && (wasSnapped || speed <= 0.5);
  return { position: isSnapped ? 0.5 : position, isSnapped };
}

export function sanitizeClipTitle(raw, maxLen = 100) {
  if (!raw) return '';
  let text = String(raw)
    .replace(/[\u0000-\u001F\u007F\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > maxLen) {
    text = text.slice(0, maxLen);
    // Avoid splitting a UTF-16 surrogate pair (e.g. emoji) at the boundary
    if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
    text = text.trimEnd();
  }
  return text;
}

export function computeRenderPercent(elapsedSec, timeConstant = 2) {
  const pct = Math.floor(100 * (1 - Math.exp(-elapsedSec / timeConstant)));
  return pct > 99 ? 99 : pct < 0 ? 0 : pct;
}
