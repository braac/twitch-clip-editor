/**
 * High-performance imperative + minimal-reactive controller for the Clip Editor.
 *
 * Key performance invariant:
 * - Hot-path 60-240Hz mutations (playhead ticks, timeline handle drags, crop box drags,
 *   title overlay drags) notify lightweight direct-DOM listeners with ZERO Svelte reactivity
 *   cascades and ZERO array/object allocations.
 * - Cold-path UI state (step switches, modals, template selection, render status) uses
 *   simple callbacks / Svelte runes.
 */

import { getDefaultTemplateCoordinates, isFullFrameFitted, FULL_FRAME_COORDS, clamp } from './format.js';
import { buildTranscriptIndex, lookupCaptionAtTime } from './transcriptIndex.js';

export function createClipController({
  duration = 90,
  width = 1920,
  height = 1080,
  sourceURL = '',
  broadcasterLogin = 'xvictoria_x',
  broadcasterDisplayName = 'xvictoria_x',
  initialTitle = '',
  initialTranscript = null,
  initialVolume = 0.75,
  creatorColorHex = '#9147ff',
} = {}) {
  const aspectRatio = width / height;
  const defaultCoords = getDefaultTemplateCoordinates(aspectRatio);

  const state = {
    // Media
    duration,
    width,
    height,
    aspectRatio,
    sourceURL,
    broadcasterLogin,
    broadcasterDisplayName,
    creatorColorHex,

    // Playback & trim (mutated in-place on hot path)
    isPlaying: false,
    volume: initialVolume,
    currentTime: duration <= 30 ? 0 : duration - 30,
    startOffset: duration <= 30 ? 0 : duration - 30,
    endOffset: duration,

    // Portrait crop (mutated in-place on hot path)
    template: 'full', // 'full' | 'split'
    splitTopPct: 33.33,
    coords: defaultCoords,
    lastFilledFull: { ...defaultCoords.full[0] },

    // Title overlay
    overlay: {
      enabled: false,
      text: '',
      font: 'roobert_bold',
      color: 'white',
      highlight: 'creator',
      startOffset: duration <= 30 ? 0 : duration - 30,
      endOffset: duration,
      landscape: { x: 0.5, y: 0.5, scale: 1, rotation: 0 },
      portrait: { x: 0.5, y: 0.2, scale: 0.7, rotation: 0 },
    },

    // Captions
    captionsEnabled: false,
    transcriptionStatus: initialTranscript?.segments?.length ? 'COMPLETE' : 'IDLE',
    transcriptIndex: buildTranscriptIndex(initialTranscript),
    captionHit: { lineIdx: -1, wordIdx: -1 },

    // Metadata
    clipTitle: initialTitle,
    clipSlug: null,
  };

  // Direct imperative subscriber sets (zero VDOM, zero framework scheduling overhead)
  const timeListeners = new Set();
  const seekListeners = new Set();
  const trimListeners = new Set();
  const cropListeners = new Set();
  const overlayListeners = new Set();

  let lastCaptionLine = -2;
  let lastCaptionWord = -2;
  const captionListeners = new Set();
  const transcriptListeners = new Set();

  function emitTime() {
    const t = state.currentTime;
    for (const fn of timeListeners) fn(t);

    if (state.captionsEnabled && state.transcriptIndex.lines.length > 0) {
      lookupCaptionAtTime(state.transcriptIndex, t, state.captionHit);
      if (state.captionHit.lineIdx !== lastCaptionLine || state.captionHit.wordIdx !== lastCaptionWord) {
        lastCaptionLine = state.captionHit.lineIdx;
        lastCaptionWord = state.captionHit.wordIdx;
        for (const fn of captionListeners) fn(lastCaptionLine, lastCaptionWord);
      }
    }
  }

  function setTime(nextTime) {
    const clamped = clamp(nextTime, state.startOffset, state.endOffset);
    if (clamped === state.currentTime) return;
    state.currentTime = clamped;
    emitTime();
  }

  function seek(nextTime) {
    const clamped = clamp(nextTime, state.startOffset, state.endOffset);
    state.currentTime = clamped;
    emitTime();
    for (const fn of seekListeners) fn(clamped);
  }

  function setTrim(nextStart, nextEnd) {
    state.startOffset = nextStart;
    state.endOffset = nextEnd;
    for (const fn of trimListeners) fn(nextStart, nextEnd);
  }

  function notifyCrop() {
    for (const fn of cropListeners) fn();
  }

  function notifyOverlay() {
    for (const fn of overlayListeners) fn();
  }

  function setCaptionsEnabled(enabled, force = false) {
    state.captionsEnabled = enabled;
    lastCaptionLine = -2;
    lastCaptionWord = -2;
    if (enabled) {
      lookupCaptionAtTime(state.transcriptIndex, state.currentTime, state.captionHit);
      lastCaptionLine = state.captionHit.lineIdx;
      lastCaptionWord = state.captionHit.wordIdx;
      for (const fn of captionListeners) fn(lastCaptionLine, lastCaptionWord, force);
    } else {
      for (const fn of captionListeners) fn(-1, -1, force);
    }
  }

  function notifyCaptionEdit() {
    if (state.captionsEnabled) setCaptionsEnabled(true, true);
  }

  function toggleFitFill() {
    const curr = state.coords.full[0];
    if (isFullFrameFitted(curr)) {
      state.coords.full[0] = {
        topLeft: { ...state.lastFilledFull.topLeft },
        bottomRight: { ...state.lastFilledFull.bottomRight },
      };
    } else {
      state.lastFilledFull = {
        topLeft: { ...curr.topLeft },
        bottomRight: { ...curr.bottomRight },
      };
      state.coords.full[0] = {
        topLeft: { ...FULL_FRAME_COORDS.topLeft },
        bottomRight: { ...FULL_FRAME_COORDS.bottomRight },
      };
    }
    notifyCrop();
  }

  function setTranscriptionStatus(status) {
    state.transcriptionStatus = status || 'IDLE';
    for (const fn of transcriptListeners) fn(state.transcriptIndex, state.transcriptionStatus);
  }

  function setTranscript(raw, status = 'COMPLETE') {
    state.transcriptIndex = buildTranscriptIndex(raw);
    state.transcriptionStatus = status;
    lastCaptionLine = -2;
    lastCaptionWord = -2;
    for (const fn of transcriptListeners) fn(state.transcriptIndex, state.transcriptionStatus);
    if (state.captionsEnabled) setCaptionsEnabled(true, true);
  }

  return {
    state,
    setTime,
    seek,
    setTrim,
    notifyCrop,
    notifyOverlay,
    setCaptionsEnabled,
    notifyCaptionEdit,
    toggleFitFill,
    setTranscriptionStatus,
    setTranscript,
    onTime(fn) {
      timeListeners.add(fn);
      return () => timeListeners.delete(fn);
    },
    onSeek(fn) {
      seekListeners.add(fn);
      return () => seekListeners.delete(fn);
    },
    onTrim(fn) {
      trimListeners.add(fn);
      return () => trimListeners.delete(fn);
    },
    onCrop(fn) {
      cropListeners.add(fn);
      return () => cropListeners.delete(fn);
    },
    onOverlay(fn) {
      overlayListeners.add(fn);
      return () => overlayListeners.delete(fn);
    },
    onCaption(fn) {
      captionListeners.add(fn);
      return () => captionListeners.delete(fn);
    },
    onTranscript(fn) {
      transcriptListeners.add(fn);
      return () => transcriptListeners.delete(fn);
    },
  };
}
