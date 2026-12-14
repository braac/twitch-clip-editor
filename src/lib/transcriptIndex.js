/**
 * Pre-indexed transcript structure using Float32Arrays for O(log n) binary search
 * with zero per-tick allocations during video playback.
 */

export function buildTranscriptIndex(transcript, wordsPerLine = 3) {
  if (!transcript?.segments?.length) {
    return {
      lines: [],
      lineStarts: new Float32Array(0),
      lineEnds: new Float32Array(0),
      raw: transcript,
    };
  }

  const lines = [];
  const segs = transcript.segments;
  for (let segIdx = 0; segIdx < segs.length; segIdx++) {
    const words = segs[segIdx].words;
    if (!words || !words.length) continue;
    for (let i = 0; i < words.length; i += wordsPerLine) {
      const end = i + wordsPerLine < words.length ? i + wordsPerLine : words.length;
      const count = end - i;
      const wordStarts = new Float32Array(count);
      const wordEnds = new Float32Array(count);
      const items = new Array(count);
      for (let j = 0; j < count; j++) {
        const w = words[i + j];
        wordStarts[j] = w.start;
        wordEnds[j] = w.end;
        items[j] = {
          segmentIndex: segIdx,
          wordIndex: i + j,
          start: w.start,
          end: w.end,
          text: (w.text ?? '').trim(),
          originalText: (w.text ?? '').trim(),
        };
      }
      lines.push({
        index: lines.length,
        start: wordStarts[0],
        end: wordEnds[count - 1],
        wordStarts,
        wordEnds,
        words: items,
      });
    }
  }

  const lineStarts = new Float32Array(lines.length);
  const lineEnds = new Float32Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    lineStarts[i] = lines[i].start;
    lineEnds[i] = lines[i].end;
  }

  return { lines, lineStarts, lineEnds, raw: transcript };
}

/**
 * O(log n) lookup returning active line index and active word index inside that line.
 * Writes into a caller-supplied out object to avoid garbage collection on hot paths.
 */
export function lookupCaptionAtTime(index, timeSec, out) {
  const starts = index.lineStarts;
  const ends = index.lineEnds;
  const len = starts.length;
  if (len === 0) {
    out.lineIdx = -1;
    out.wordIdx = -1;
    return out;
  }

  let lo = 0;
  let hi = len - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (timeSec < starts[mid]) {
      hi = mid - 1;
    } else if (timeSec > ends[mid]) {
      lo = mid + 1;
    } else {
      found = mid;
      break;
    }
  }

  out.lineIdx = found;
  if (found === -1) {
    out.wordIdx = -1;
    return out;
  }

  const line = index.lines[found];
  const ws = line.wordStarts;
  const we = line.wordEnds;
  let wIdx = -1;
  for (let i = 0; i < ws.length; i++) {
    if (timeSec >= ws[i] && timeSec <= we[i]) {
      wIdx = i;
      break;
    }
  }
  out.wordIdx = wIdx;
  return out;
}

export function buildEditedTranscriptionPayload(index) {
  if (!index?.raw?.segments?.length) return undefined;
  const overrides = new Map();
  for (let li = 0; li < index.lines.length; li++) {
    const words = index.lines[li].words;
    for (let wi = 0; wi < words.length; wi++) {
      const item = words[wi];
      if (item.text !== item.originalText) {
        const clean = item.text
          .replace(/\\/g, '/')
          .replace(/\{/g, '(')
          .replace(/\}/g, ')')
          .replace(/[\r\n]/g, ' ')
          .trim();
        overrides.set(`${item.segmentIndex}:${item.wordIndex}`, clean === '' ? '' : ` ${clean}`);
      }
    }
  }
  if (overrides.size === 0) return undefined;

  return {
    segments: index.raw.segments.map((seg, segIdx) => {
      const words = (seg.words ?? []).map((w, wordIdx) => ({
        start: w.start,
        end: w.end,
        text: overrides.get(`${segIdx}:${wordIdx}`) ?? w.text,
      }));
      return {
        start: seg.start,
        end: seg.end,
        text: words.map((w) => w.text).join(''),
        words,
      };
    }),
  };
}
