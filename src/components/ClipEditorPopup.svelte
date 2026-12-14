<script>
  import { onMount } from 'svelte';
  import {
    formatMMSS,
    clamp,
    round2,
    isFullFrameFitted,
    OVERLAY_FONTS,
    TEXT_COLORS,
    resolveHighlightHex,
    snapToCenter,
    sanitizeClipTitle,
  } from '../lib/format.js';
  import { buildEditedTranscriptionPayload } from '../lib/transcriptIndex.js';
  import { buildPortraitMetadataInput, buildEditPortraitFields } from '../lib/twitchBridge.js';
  import { createPortraitRenderer } from '../lib/portraitRenderer.js';
  import TitleOverlayPanel from './TitleOverlayPanel.svelte';
  import CaptionEditor from './CaptionEditor.svelte';
  import ClipRenderStatus from './ClipRenderStatus.svelte';

  let {
    controller,
    sourceCanvas = null,
    gqlClient = null,
    topOffset = 50,
    visible = true,
    onClose,
    onOpenNewTab,
  } = $props();

  // DOM refs
  let popupEl = $state(null);
  let headerEl = $state(null);
  let landscapeColEl = $state(null);
  let portraitColEl = $state(null);
  let layoutCtaEl = $state(null);
  let belowEl = $state(null);
  let landscapeBoxEl = $state(null);
  let portraitBoxEl = $state(null);
  let videoEl = $state(null);
  let landscapeCanvasEl = $state(null);
  let portraitCanvasEl = $state(null);
  let timeReadoutEl = $state(null);

  // Timeline refs (composite-only GPU transforms)
  let rangeEl = $state(null);
  let playheadEl = $state(null);
  let leftHandleEl = $state(null);
  let rightHandleEl = $state(null);
  let bodyBarEl = $state(null);
  let popoverEl = $state(null);
  let popoverLenEl = $state(null);
  let popoverRangeEl = $state(null);

  // Crop box refs
  let cropFullEl = $state(null);
  let cropTopEl = $state(null);
  let cropBottomEl = $state(null);
  let splitDividerEl = $state(null);

  // Pooled 3-span caption nodes (zero DOM create/destroy during playback)
  let landCapWrapEl = $state(null);
  let portCapWrapEl = $state(null);
  let lSpan0 = $state(null), lSpan1 = $state(null), lSpan2 = $state(null);
  let pSpan0 = $state(null), pSpan1 = $state(null), pSpan2 = $state(null);
  let lNodes = null;
  let pNodes = null;

  // Title overlay refs (cached directly — zero querySelector calls!)
  let guideVEl = $state(null);
  let guideHEl = $state(null);
  let landOvAnchorEl = $state(null);
  let portOvAnchorEl = $state(null);
  let landOvFrameEl = $state(null);
  let landOvBoxEl = $state(null);
  let portOvBoxEl = $state(null);

  // Cold-path UI state
  let isOpen = $state(true);
  let step = $state('create');
  let isReedit = $state(false);
  let clipTitle = $state('');
  let confirmDiscard = $state(false);
  let toastText = $state('');
  let toastKey = $state(0);
  let isPlayingUI = $state(false);
  let templateUI = $state('full');
  let activeCropBox = $state('top');
  let isFitUI = $state(false);
  let volumeUI = $state(0.75);
  let isDraggingVol = $state(false);
  let lastNonZeroVolume = 0.75;
  let videoSrc = $state('');
  let videoCrossOrigin = $state('anonymous');
  let isSaving = $state(false);
  let isLoadingMedia = $state(false);

  // Resizable popup size persistence (1.5x default width = 1140px; min = original 760px)
  const SIZE_STORAGE_KEY = 'tce_refined_popup_size_v1';
  const DEFAULT_POPUP_WIDTH = 1140;
  const MIN_POPUP_WIDTH = 760;
  const MIN_POPUP_HEIGHT = 600;

  function loadSavedSize() {
    try {
      const raw = localStorage.getItem(SIZE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const width = Number(parsed?.width);
      const height = parsed?.height == null ? null : Number(parsed.height);
      if (!Number.isFinite(width) || width <= 0) return null;
      return {
        width: Math.max(MIN_POPUP_WIDTH, width),
        height: height !== null && Number.isFinite(height) && height > 0 ? Math.max(MIN_POPUP_HEIGHT, height) : null,
      };
    } catch {
      return null;
    }
  }

  function savePopupSize(width, height) {
    try {
      localStorage.setItem(
        SIZE_STORAGE_KEY,
        JSON.stringify({
          width: Math.round(width),
          height: height !== null ? Math.round(height) : null,
        }),
      );
    } catch {
      // Ignore storage errors (private browsing / quota)
    }
  }

  const savedSize = loadSavedSize();

  // Cached imperative geometry & memoization state
  let popupW = savedSize?.width ?? Math.min(DEFAULT_POPUP_WIDTH, Math.max(MIN_POPUP_WIDTH, window.innerWidth - 32));
  let popupH = savedSize?.height ?? null;
  let posX = Math.max(8, Math.round(window.innerWidth - Math.min(window.innerWidth - 16, popupW) - 16));
  let posY = 58;
  let rangeWidth = 1060;
  let landW = 830;
  let landH = 467;
  let portH = 458;
  let lastLenText = '30.0 / 60s';
  let lastRangeText = '01:00 - 01:30';
  let lastReadoutSec = -1;
  let renderedCaptionLine = -2;
  let activeWordIdx = -1;
  let lastOvVisible = null;
  let landCtx = null;
  let portraitRenderer = null;
  let landFrameDrawn = false;
  let lastPresentedFrame = -1;
  let lastRenderedMediaTime = -1;

  // Coalesced rAF paint flags (leading-edge immediate + intra-frame batching)
  let timeRafId = 0;
  let trimRafId = 0;
  let popupRafId = 0;
  let resizeRafId = 0;
  let cropRafId = 0;
  let blitRafId = 0;

  // Non-blocking <video> seek pipeline & 60fps playback sync
  let isScrubbing = false;
  let pendingSeekTime = null;
  let pendingSeekFast = false;
  let resumeAfterSeek = false;
  let rvfcId = 0;
  let rvfcActive = false;

  function applyVideoSeek(target, fast) {
    if (!videoEl || videoEl.readyState < 1) return;
    if (fast && typeof videoEl.fastSeek === 'function') {
      videoEl.fastSeek(target);
    } else {
      videoEl.currentTime = target;
    }
  }

  function seekVideo(t) {
    if (!videoEl || videoEl.readyState < 1) return;
    const dur = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : controller.state.duration;
    const clamped = clamp(t, 0, dur);
    const fast = isScrubbing;
    if (videoEl.seeking) {
      pendingSeekTime = clamped;
      pendingSeekFast = fast;
      return;
    }
    pendingSeekTime = null;
    const threshold = fast ? 0.08 : 0.015;
    if (Math.abs(videoEl.currentTime - clamped) > threshold) {
      applyVideoSeek(clamped, fast);
    } else {
      blitPortraitFrame();
    }
  }

  function handleVideoSeeked() {
    blitPortraitFrame();
    if (pendingSeekTime !== null && videoEl && !videoEl.seeking) {
      const next = pendingSeekTime;
      const fast = pendingSeekFast;
      pendingSeekTime = null;
      const threshold = fast ? 0.08 : 0.015;
      if (Math.abs(videoEl.currentTime - next) > threshold) {
        applyVideoSeek(next, fast);
        return;
      }
    }
    if (resumeAfterSeek && videoEl && !videoEl.seeking && !isScrubbing && visible && isOpen) {
      resumeAfterSeek = false;
      if (videoEl.paused) {
        videoEl.play().catch(() => {});
      }
    }
  }

  function startVideoFrameLoop() {
    // Runs strictly while playing (stops on pause/close). Uses rAF gated by
    // video.getVideoPlaybackQuality().totalVideoFrames so Firefox/Zen renders all
    // 60fps instead of rVFC's ~25fps callback throttling, with zero duplicate GPU uploads.
    if (!videoEl || rvfcActive) return;
    rvfcActive = true;
    const onFrame = () => {
      if (!rvfcActive || !videoEl || videoEl.paused) {
        rvfcActive = false;
        return;
      }
      if (!isScrubbing) {
        const st = controller.state;
        const t = videoEl.currentTime;
        if (t < st.startOffset || t >= st.endOffset) {
          videoEl.currentTime = st.startOffset;
          controller.setTime(st.startOffset);
          lastPresentedFrame = -1;
          blitPortraitFrame(false, true);
        } else {
          controller.setTime(t);
          const pf = videoEl.getVideoPlaybackQuality?.().totalVideoFrames;
          if (pf !== undefined) {
            if (pf !== lastPresentedFrame) {
              lastPresentedFrame = pf;
              blitPortraitFrame(false, true);
            }
          } else if (t !== lastRenderedMediaTime) {
            lastRenderedMediaTime = t;
            blitPortraitFrame(false, true);
          }
        }
      }
      rvfcId = requestAnimationFrame(onFrame);
    };
    rvfcId = requestAnimationFrame(onFrame);
  }

  function stopVideoFrameLoop() {
    rvfcActive = false;
    if (rvfcId) {
      cancelAnimationFrame(rvfcId);
      rvfcId = 0;
    }
  }

  export function pauseMedia() {
    isScrubbing = false;
    pendingSeekTime = null;
    resumeAfterSeek = false;
    stopVideoFrameLoop();
    if (videoEl && !videoEl.paused) {
      videoEl.pause();
    }
  }

  export function clearMedia() {
    pauseMedia();
    isPlayingUI = false;
    controller.state.isPlaying = false;
    lastReadoutSec = -1;
    renderedCaptionLine = -2;
    activeWordIdx = -1;
    lastPresentedFrame = -1;
    lastRenderedMediaTime = -1;
    if (!sourceCanvas) {
      videoSrc = '';
      videoCrossOrigin = 'anonymous';
      controller.state.sourceURL = '';
      if (videoEl) {
        videoEl.removeAttribute('src');
        videoEl.load();
      }
      portraitRenderer?.clear();
    }
    if (landCapWrapEl) landCapWrapEl.style.visibility = 'hidden';
    if (portCapWrapEl) portCapWrapEl.style.visibility = 'hidden';
  }

  export function setVisible(next) {
    isOpen = Boolean(next);
    if (!isOpen) clearMedia();
  }

  $effect(() => {
    if (!visible) pauseMedia();
  });

  function measureTimeline() {
    if (rangeEl) {
      const w = rangeEl.clientWidth;
      if (w > 0) rangeWidth = w;
    }
  }

  function setVolumeLevel(next) {
    const clamped = clamp(Number(next) || 0, 0, 1);
    if (clamped > 0) lastNonZeroVolume = clamped;
    volumeUI = clamped;
    controller.state.volume = clamped;
    if (videoEl) {
      videoEl.volume = clamped;
      videoEl.muted = clamped === 0;
    }
  }

  function toggleMute() {
    if (volumeUI > 0) {
      lastNonZeroVolume = volumeUI;
      setVolumeLevel(0);
    } else {
      setVolumeLevel(lastNonZeroVolume > 0 ? lastNonZeroVolume : 0.75);
    }
  }

  function togglePlayPause() {
    resumeAfterSeek = false;
    if (!videoEl) {
      isPlayingUI = !isPlayingUI;
      controller.state.isPlaying = isPlayingUI;
      return;
    }
    if (videoEl.paused) {
      const st = controller.state;
      if (videoEl.currentTime >= st.endOffset - 0.05) {
        videoEl.currentTime = st.startOffset;
      }
      videoEl.play().catch(() => {});
    } else {
      videoEl.pause();
    }
  }

  const MIN_CLIP = 5;

  export function setMediaReady({ sourceURL, duration, suggestedCropping, transcription, rawMediaID }) {
    if (!sourceURL) isLoadingMedia = false;
    const st = controller.state;
    if (rawMediaID) st.rawMediaID = rawMediaID;
    if (duration && Number.isFinite(duration)) st.duration = duration;
    if (sourceURL) {
      st.sourceURL = sourceURL;
      videoSrc = sourceURL;
    }
    st.template = 'full';
    templateUI = 'full';
    if (suggestedCropping) {
      if (suggestedCropping.fullTemplateMetadata?.mainFrame) {
        st.coords.full = [suggestedCropping.fullTemplateMetadata.mainFrame];
      }
      if (suggestedCropping.stackedTemplateMetadata?.topFrame && suggestedCropping.stackedTemplateMetadata?.bottomFrame) {
        st.coords.split = [
          suggestedCropping.stackedTemplateMetadata.topFrame,
          suggestedCropping.stackedTemplateMetadata.bottomFrame,
        ];
      }
    }
    if (transcription?.data?.segments?.length) {
      controller.setTranscript(transcription.data, transcription.status || 'COMPLETE');
    } else if (transcription?.status) {
      controller.setTranscriptionStatus(transcription.status);
    }
    measureTimeline();
    const start = st.duration <= 30 ? 0 : st.duration - 30;
    controller.setTrim(start, st.duration);
    controller.setTime(start);
    flushTrimDOM();
    flushTimeDOM();
    flushCropBoxesDOM(true);
  }

  export function setTranscription(transcription) {
    if (!transcription) return;
    if (transcription.data?.segments?.length) {
      controller.setTranscript(transcription.data, transcription.status || 'COMPLETE');
    } else {
      controller.setTranscript(null, transcription.status || 'COMPLETE');
    }
  }

  export function setLoadingMedia(loading) {
    isLoadingMedia = loading;
  }

  async function handleSaveClip() {
    const cleanTitle = sanitizeClipTitle(clipTitle);
    if (!cleanTitle || isSaving) return;
    const st = controller.state;
    clipTitle = cleanTitle;
    st.clipTitle = cleanTitle;

    if (!gqlClient) {
      setStep('render');
      return;
    }

    isSaving = true;
    try {
      const transcriptionData = st.captionsEnabled
        ? buildEditedTranscriptionPayload(st.transcriptIndex)
        : undefined;
      const segments = [
        {
          durationSeconds: st.endOffset - st.startOffset,
          offsetSeconds: st.startOffset,
        },
      ];
      const portraitMetadata = buildPortraitMetadataInput(st);

      if (isReedit && st.clipSlug && st.sourceAssetID) {
        const res = await gqlClient.mutate('ClipEdit_EditClipMedia', {
          input: {
            slug: st.clipSlug,
            assetID: st.sourceAssetID,
            rawMediaID: st.rawMediaID || undefined,
            shouldFeature: false,
            title: st.clipTitle,
            shouldIncludeCaptions: Boolean(st.captionsEnabled),
            transcriptionData,
            segments,
            ...buildEditPortraitFields(st),
          },
        });
        const clip = res?.data?.editClipMedia?.clip;
        if (clip?.slug) {
          st.clipSlug = clip.slug;
          setStep('render');
        } else {
          showToast(`Edit failed: ${res?.data?.editClipMedia?.error || 'Unknown error'}`);
        }
      } else {
        const res = await gqlClient.mutate('ClipCreation_CreateClipFromRawMedia', {
          input: {
            rawMediaID: st.rawMediaID,
            shouldFeature: false,
            shouldIncludeCaptions: Boolean(st.captionsEnabled),
            transcriptionData,
            title: st.clipTitle,
            segments,
            portraitMetadata,
          },
        });
        const clip = res?.data?.createClipFromRawMedia?.clip;
        const err = res?.data?.createClipFromRawMedia?.error;
        if (clip?.slug) {
          st.clipSlug = clip.slug;
          setStep('render');
        } else if (err === 'TITLE_FAILED') {
          showToast("You can't use that title for your clip.");
        } else if (err === 'CATALOG_DETECTED') {
          showToast('Blocked due to copyrighted audio in this segment.');
        } else {
          showToast(`Unable to create clip (${err || 'unknown error'})`);
        }
      }
    } catch (e) {
      showToast('Network error saving clip. Please try again.');
    } finally {
      isSaving = false;
    }
  }

  export function resetForSession(nextController) {
    clearMedia();
    if (nextController) controller = nextController;
    controller.setCaptionsEnabled(false);
    controller.state.template = 'full';
    if (step !== 'create') step = 'create';
    if (isReedit) isReedit = false;
    if (confirmDiscard) confirmDiscard = false;
    if (clipTitle !== controller.state.clipTitle) clipTitle = controller.state.clipTitle;
    if (templateUI !== 'full') templateUI = 'full';
    if (volumeUI !== controller.state.volume) volumeUI = controller.state.volume;
    const nextFit = isFullFrameFitted(controller.state.coords.full[0]);
    if (isFitUI !== nextFit) isFitUI = nextFit;
    applyPopupSize();
    syncLayoutMetrics();
  }

  export function setStep(next) {
    step = next;
    if (next === 'edit-portrait') {
      // ResizeObserver keeps landW/landH/portH up to date; flush once crop DOM mounts
      queueMicrotask(() => flushCropBoxesDOM(true));
    }
  }

  function showToast(msg) {
    toastText = msg;
    toastKey += 1;
  }

  // ---------------------------------------------------------------------------
  // Hot-Path Composite-Only DOM Updaters
  // ---------------------------------------------------------------------------
  function ensureCaptionNodes() {
    if (lNodes) return;
    lNodes = [lSpan0, lSpan1, lSpan2].map((s) => {
      const n = document.createTextNode('');
      if (s) s.appendChild(n);
      return n;
    });
    pNodes = [pSpan0, pSpan1, pSpan2].map((s) => {
      const n = document.createTextNode('');
      if (s) s.appendChild(n);
      return n;
    });
  }

  function flushTimeDOM() {
    const st = controller.state;
    const t = st.currentTime;
    if (playheadEl) {
      const x = (t / (st.duration || 90)) * rangeWidth;
      playheadEl.style.transform = `translate3d(${x - 2}px, -50%, 0)`;
    }
    const sec = Math.round(t);
    if (sec !== lastReadoutSec && timeReadoutEl) {
      lastReadoutSec = sec;
      timeReadoutEl.firstChild.nodeValue = `${formatMMSS(sec)} / ${formatMMSS(st.duration)}`;
    }
    syncOverlayVisibility(t);
  }

  function scheduleTimeDOM() {
    if (!timeRafId) {
      // Leading-edge immediate write for 0ms latency, coalesce bursts inside same frame
      flushTimeDOM();
      timeRafId = requestAnimationFrame(() => {
        timeRafId = 0;
        flushTimeDOM();
      });
    }
  }

  function flushTrimDOM() {
    const st = controller.state;
    const dur = st.duration || 90;
    const start = st.startOffset;
    const end = st.endOffset;
    const invDur = rangeWidth / dur;
    const x1 = start * invDur;
    const x2 = end * invDur;
    const scaleX = Math.max(0.001, (x2 - x1) / rangeWidth);

    if (leftHandleEl) leftHandleEl.style.transform = `translate3d(${x1 - 22}px, 0, 0)`;
    if (rightHandleEl) rightHandleEl.style.transform = `translate3d(${x2}px, 0, 0)`;
    if (bodyBarEl) bodyBarEl.style.transform = `translate3d(${x1}px, 0, 0) scaleX(${scaleX})`;
    if (popoverEl) popoverEl.style.transform = `translate3d(${(x1 + x2) * 0.5}px, 0, 0) translateX(-50%)`;

    const maxClip = Math.round(Math.min(dur, 60));
    const nextLen = `${(end - start).toFixed(1)} / ${maxClip}s`;
    if (nextLen !== lastLenText && popoverLenEl) {
      lastLenText = nextLen;
      popoverLenEl.firstChild.nodeValue = nextLen;
    }
    const nextRange = `${formatMMSS(start)} - ${formatMMSS(end)}`;
    if (nextRange !== lastRangeText && popoverRangeEl) {
      lastRangeText = nextRange;
      popoverRangeEl.firstChild.nodeValue = nextRange;
    }
  }

  function scheduleTrimDOM() {
    if (!trimRafId) {
      flushTrimDOM();
      trimRafId = requestAnimationFrame(() => {
        trimRafId = 0;
        flushTrimDOM();
      });
    }
  }

  function syncCaptionDOM(lineIdx, wordIdx, force = false) {
    if (!landCapWrapEl || !portCapWrapEl) return;
    ensureCaptionNodes();
    const hide = step === 'edit-portrait' || lineIdx < 0 || !controller.state.captionsEnabled;
    if (hide) {
      if (renderedCaptionLine !== -1) {
        landCapWrapEl.style.visibility = 'hidden';
        portCapWrapEl.style.visibility = 'hidden';
        renderedCaptionLine = -1;
        activeWordIdx = -1;
      }
      return;
    }

    const lSpans = [lSpan0, lSpan1, lSpan2];
    const pSpans = [pSpan0, pSpan1, pSpan2];

    if (force || lineIdx !== renderedCaptionLine) {
      if (renderedCaptionLine === -1 || renderedCaptionLine === -2) {
        landCapWrapEl.style.visibility = 'visible';
        portCapWrapEl.style.visibility = 'visible';
      }
      renderedCaptionLine = lineIdx;
      const words = controller.state.transcriptIndex.lines[lineIdx]?.words;
      const count = words ? words.length : 0;
      for (let i = 0; i < 3; i++) {
        if (i < count) {
          const txt = words[i].text;
          lNodes[i].nodeValue = txt;
          pNodes[i].nodeValue = txt;
          if (lSpans[i]) lSpans[i].style.display = '';
          if (pSpans[i]) pSpans[i].style.display = '';
        } else {
          if (lSpans[i]) lSpans[i].style.display = 'none';
          if (pSpans[i]) pSpans[i].style.display = 'none';
        }
      }
    }

    if (wordIdx !== activeWordIdx) {
      if (activeWordIdx >= 0 && activeWordIdx < 3) {
        lSpans[activeWordIdx]?.classList.remove('tce-cap-word--active');
        pSpans[activeWordIdx]?.classList.remove('tce-cap-word--active');
      }
      if (wordIdx >= 0 && wordIdx < 3) {
        lSpans[wordIdx]?.classList.add('tce-cap-word--active');
        pSpans[wordIdx]?.classList.add('tce-cap-word--active');
      }
      activeWordIdx = wordIdx;
    }
  }

  function syncOverlayDOM() {
    const ov = controller.state.overlay;
    const isEditing = step === 'edit-title-overlay';
    const hasText = Boolean(ov.text.trim());
    const font = OVERLAY_FONTS.find((f) => f.id === ov.font) || OVERLAY_FONTS[0];
    const bgHex = resolveHighlightHex(ov.highlight, ov.color, controller.state.creatorColorHex);
    const colorHex = TEXT_COLORS[ov.color] || '#ffffff';
    const outlineHex = ov.color === 'white' ? '#000000' : '#ffffff';

    const applyTo = (anchorEl, box, frame, tr, baseSize, editable) => {
      if (!anchorEl) return;
      if (!hasText || step === 'edit-portrait') {
        anchorEl.style.display = 'none';
        return;
      }
      anchorEl.style.display = 'block';
      anchorEl.style.left = `${tr.x * 100}%`;
      anchorEl.style.top = `${tr.y * 100}%`;
      anchorEl.style.transform = `translate3d(-50%, -50%, 0) rotate(${tr.rotation}deg)`;

      if (box) {
        box.textContent = ov.text;
        box.style.fontFamily = font.family;
        box.style.fontWeight = String(font.weight);
        box.style.fontSize = `${baseSize * tr.scale}px`;
        box.style.color = colorHex;
        box.style.backgroundColor = bgHex || 'transparent';
        box.style.setProperty('--tce-ov-outline', outlineHex);
        box.classList.toggle('tce-ov-box--outlined', ov.highlight === 'none');
      }
      if (frame) {
        frame.style.borderColor = editable ? 'var(--color-magenta-10)' : 'transparent';
        frame.style.pointerEvents = editable ? 'auto' : 'none';
      }
    };

    lastOvVisible = null;
    applyTo(landOvAnchorEl, landOvBoxEl, landOvFrameEl, ov.landscape, 20, isEditing);
    applyTo(portOvAnchorEl, portOvBoxEl, null, ov.portrait, 14, false);
    syncOverlayVisibility(controller.state.currentTime);
  }

  function syncOverlayVisibility(t) {
    const ov = controller.state.overlay;
    if (!ov.text.trim() || step === 'edit-portrait') return;
    const isEditing = step === 'edit-title-overlay';
    const inRange = t >= ov.startOffset && t <= ov.endOffset;
    const vis = isEditing ? (inRange ? 2 : 1) : (inRange ? 2 : 0);
    if (vis === lastOvVisible) return;
    lastOvVisible = vis;
    const vStr = vis === 0 ? 'hidden' : 'visible';
    const dim = vis === 1;
    if (landOvAnchorEl) {
      landOvAnchorEl.style.visibility = vStr;
      landOvAnchorEl.classList.toggle('tce-ov-anchor--dim', dim);
    }
    if (portOvAnchorEl) {
      portOvAnchorEl.style.visibility = vStr;
      portOvAnchorEl.classList.toggle('tce-ov-anchor--dim', dim);
    }
  }

  function applyBoxGeom(el, r, updateSize) {
    if (!el || !r) return;
    el.style.transform = `translate3d(${(r.topLeft.xPercentage * 0.01) * landW}px, ${(r.topLeft.yPercentage * 0.01) * landH}px, 0)`;
    if (updateSize) {
      el.style.width = `${((r.bottomRight.xPercentage - r.topLeft.xPercentage) * 0.01) * landW}px`;
      el.style.height = `${((r.bottomRight.yPercentage - r.topLeft.yPercentage) * 0.01) * landH}px`;
    }
  }

  function flushCropBoxesDOM(updateSize = true) {
    const c = controller.state.coords;
    if (step === 'edit-portrait') {
      if (templateUI === 'full') {
        applyBoxGeom(cropFullEl, c.full[0], updateSize);
      } else {
        applyBoxGeom(cropTopEl, c.split[0], updateSize);
        applyBoxGeom(cropBottomEl, c.split[1], updateSize);
        if (splitDividerEl) {
          splitDividerEl.style.transform = `translate3d(0, ${(controller.state.splitTopPct * 0.01) * portH}px, 0)`;
        }
      }
    }
    const nextFit = isFullFrameFitted(c.full[0]);
    if (nextFit !== isFitUI) isFitUI = nextFit;
  }

  function schedulePortraitBlit(upload = false) {
    if (blitRafId) return;
    blitRafId = requestAnimationFrame(() => {
      blitRafId = 0;
      blitPortraitFrame(false, upload);
    });
  }

  export function blitPortraitFrame(forceLandscape = false, upload = true) {
    const src = sourceCanvas || (videoEl && videoEl.readyState >= 2 ? videoEl : null);
    if (!src) return;

    if (sourceCanvas && landscapeCanvasEl && (!landFrameDrawn || forceLandscape)) {
      if (!landCtx) landCtx = landscapeCanvasEl.getContext('2d', { alpha: false });
      landCtx.drawImage(sourceCanvas, 0, 0, landscapeCanvasEl.width, landscapeCanvasEl.height);
      landFrameDrawn = true;
    }

    if (!portraitCanvasEl) return;
    if (!portraitRenderer) portraitRenderer = createPortraitRenderer(portraitCanvasEl);
    portraitRenderer.render(src, controller.state, upload);
  }

  // ---------------------------------------------------------------------------
  // Interactive Pointer Handlers (Cached Rects + Leading/Trailing rAF Coalescing)
  // ---------------------------------------------------------------------------
  function fitPreviewToWindow() {
    if (!popupEl || !landscapeColEl || !portraitColEl) return;
    const headerH = headerEl ? headerEl.offsetHeight : 48;
    const belowH = belowEl ? belowEl.offsetHeight : 280;
    const ctaH = layoutCtaEl ? layoutCtaEl.offsetHeight + 8 : 42;
    const bodyPadY = 24;
    const bodyPadX = 34;
    const gap = 12;

    const innerW = Math.max(360, popupW - bodyPadX);
    const maxPopupH = Math.max(360, window.innerHeight - topOffset - 8);
    const targetH = popupH !== null ? Math.min(popupH, maxPopupH) : maxPopupH;

    // Fit both 16:9 landscape and 9:16 portrait (+ Full/Stacked row) inside width AND height
    const hFromWidth = (innerW - gap + ctaH * (9 / 16)) / (16 / 9 + 9 / 16);
    const hFromHeight = targetH - headerH - bodyPadY - belowH - 4;
    const previewH = Math.max(120, Math.floor(Math.min(hFromWidth, hFromHeight)));

    const landBoxW = Math.round(previewH * (16 / 9));
    const portBoxH = Math.max(96, previewH - ctaH);
    const portBoxW = Math.max(112, Math.round(portBoxH * (9 / 16)));

    landscapeColEl.style.width = `${landBoxW}px`;
    portraitColEl.style.width = `${portBoxW}px`;
  }

  function applyPopupSize() {
    if (!popupEl) return;
    const maxW = Math.max(320, window.innerWidth - 16);
    const maxH = Math.max(360, window.innerHeight - topOffset - 8);
    const minW = Math.min(MIN_POPUP_WIDTH, maxW);
    const minH = Math.min(MIN_POPUP_HEIGHT, maxH);

    popupW = clamp(popupW, minW, maxW);
    popupEl.style.width = `${Math.round(popupW)}px`;
    if (popupH !== null) {
      popupH = clamp(popupH, minH, maxH);
      popupEl.style.height = `${Math.round(popupH)}px`;
    } else {
      popupEl.style.height = '';
    }

    fitPreviewToWindow();

    posX = clamp(posX, 0, Math.max(0, window.innerWidth - popupW));
    const curH = popupH ?? popupEl.offsetHeight;
    posY = clamp(posY, topOffset, Math.max(topOffset, window.innerHeight - curH));
    popupEl.style.transform = `translate3d(${Math.round(posX)}px, ${Math.round(posY)}px, 0)`;
  }

  function syncLayoutMetrics() {
    measureTimeline();
    flushTrimDOM();
    flushTimeDOM();
    if (landscapeBoxEl) {
      const lr = landscapeBoxEl.getBoundingClientRect();
      if (lr.width > 0) { landW = lr.width; landH = lr.height; }
    }
    if (portraitBoxEl) {
      const pr = portraitBoxEl.getBoundingClientRect();
      if (pr.height > 0) portH = pr.height;
    }
    flushCropBoxesDOM(true);
  }

  function resetPopupSize() {
    try { localStorage.removeItem(SIZE_STORAGE_KEY); } catch {}
    popupW = Math.min(DEFAULT_POPUP_WIDTH, Math.max(MIN_POPUP_WIDTH, window.innerWidth - 32));
    popupH = null;
    applyPopupSize();
    syncLayoutMetrics();
  }

  function startPopupResize(dir, e) {
    e.stopPropagation();
    e.preventDefault();
    if (!popupEl) return;
    const rect = popupEl.getBoundingClientRect();
    const origW = rect.width;
    const origH = rect.height;
    const origX = posX;
    const origY = posY;
    const startX = e.clientX;
    const startY = e.clientY;
    const hasE = dir.includes('e');
    const hasW = dir.includes('w');
    const hasS = dir.includes('s');
    const hasN = dir.includes('n');

    function flushResize() {
      applyPopupSize();
      syncLayoutMetrics();
    }

    function onMove(ev) {
      if (ev.isTrusted && ev.buttons === 0) {
        onUp();
        return;
      }
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const maxWAll = Math.max(320, window.innerWidth - 16);
      const maxHAll = Math.max(360, window.innerHeight - topOffset - 8);
      const minW = Math.min(MIN_POPUP_WIDTH, maxWAll);
      const minH = Math.min(MIN_POPUP_HEIGHT, maxHAll);

      if (hasE) {
        popupW = clamp(origW + dx, minW, Math.max(minW, window.innerWidth - origX - 8));
        if (!hasN && !hasS) popupH = null;
      } else if (hasW) {
        const rightEdge = origX + origW;
        const nextW = clamp(origW - dx, minW, Math.max(minW, rightEdge - 8));
        popupW = nextW;
        posX = rightEdge - nextW;
        if (!hasN && !hasS) popupH = null;
      }

      if (hasS) {
        popupH = clamp(origH + dy, minH, Math.max(minH, window.innerHeight - origY - 8));
      } else if (hasN) {
        const bottomEdge = origY + origH;
        const nextH = clamp(origH - dy, minH, Math.max(minH, bottomEdge - topOffset));
        popupH = nextH;
        posY = bottomEdge - nextH;
      }

      // Vertical-only resize scales width proportionally so previews fill the new height cleanly
      if ((hasS || hasN) && !hasE && !hasW && popupH !== null) {
        const headerH = headerEl ? headerEl.offsetHeight : 48;
        const belowH = belowEl ? belowEl.offsetHeight : 280;
        const ctaH = layoutCtaEl ? layoutCtaEl.offsetHeight + 8 : 42;
        const availPrevH = Math.max(160, popupH - headerH - 24 - belowH - 2);
        const idealW = Math.round(availPrevH * (16 / 9 + 9 / 16) - ctaH * (9 / 16) + 12 + 34);
        popupW = clamp(idealW, minW, Math.max(minW, window.innerWidth - posX - 8));
      }

      if (!resizeRafId) {
        flushResize();
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = 0;
          flushResize();
        });
      }
    }

    function onUp() {
      if (resizeRafId) { cancelAnimationFrame(resizeRafId); resizeRafId = 0; }
      flushResize();
      savePopupSize(popupW, popupH);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function blurFocusedInput() {
    const active = popupEl?.getRootNode?.()?.activeElement;
    if (active && active !== popupEl && typeof active.blur === 'function') {
      active.blur();
    }
  }

  function handlePopupDragStart(e) {
    const t = e.target;
    if (
      t.closest('a, button, input, label, select, textarea') ||
      t.closest('.tce-timeline, .tce-crop-box, .tce-ov-frame, .tce-split-divider, .tce-resize-handle, .tce-controls-bar')
    ) {
      return;
    }
    blurFocusedInput();
    e.preventDefault();
    const rect = popupEl.getBoundingClientRect();
    const maxX = Math.max(0, window.innerWidth - rect.width);
    const maxY = Math.max(topOffset, window.innerHeight - rect.height);
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = posX;
    const origY = posY;

    function flushPopupPos() {
      popupEl.style.transform = `translate3d(${posX}px, ${posY}px, 0)`;
    }

    function onMove(ev) {
      posX = clamp(origX + (ev.clientX - startX), 0, maxX);
      posY = clamp(origY + (ev.clientY - startY), topOffset, maxY);
      if (!popupRafId) {
        flushPopupPos();
        popupRafId = requestAnimationFrame(() => {
          popupRafId = 0;
          flushPopupPos();
        });
      }
    }
    function onUp() {
      if (popupRafId) { cancelAnimationFrame(popupRafId); popupRafId = 0; }
      flushPopupPos();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function beginTrimDrag(mode, e) {
    blurFocusedInput();
    e.stopPropagation();
    e.preventDefault();
    const r = rangeEl.getBoundingClientRect();
    const rangeLeft = r.left;
    rangeWidth = r.width || 684;

    const dur = controller.state.duration || 90;
    const maxClip = Math.min(dur, 60);
    const invWidth = dur / rangeWidth;
    const startPointerX = e.clientX;
    const s0 = controller.state.startOffset;
    const e0 = controller.state.endOffset;
    const winLen = e0 - s0;
    const clickTime = clamp((e.clientX - rangeLeft) * invWidth, 0, dur);

    // Ignore clicks on the dark timeline track outside the selected trim bars
    if (mode === 'scrub' && e.target !== playheadEl && (clickTime < s0 || clickTime > e0)) {
      return;
    }

    // Pause video while dragging so playback ticks never fight the mouse
    const prevTime = controller.state.currentTime;
    const wasPlaying = Boolean(videoEl && (!videoEl.paused || resumeAfterSeek));
    resumeAfterSeek = false;
    isScrubbing = true;
    if (wasPlaying && !videoEl.paused) videoEl.pause();

    let isSlidingBody = false;

    if (mode === 'scrub') {
      controller.seek(clamp(clickTime, s0, e0));
    }

    function onMove(ev) {
      if (ev.isTrusted && ev.buttons === 0) {
        onUp();
        return;
      }
      const t = clamp((ev.clientX - rangeLeft) * invWidth, 0, dur);
      if (mode === 'scrub') {
        controller.seek(clamp(t, controller.state.startOffset, controller.state.endOffset));
      } else if (mode === 'left') {
        let ns = clamp(t, 0, controller.state.endOffset - MIN_CLIP);
        if (controller.state.endOffset - ns > maxClip) ns = controller.state.endOffset - maxClip;
        controller.setTrim(ns, controller.state.endOffset);
        controller.seek(ns);
      } else if (mode === 'right') {
        let ne = clamp(t, controller.state.startOffset + MIN_CLIP, dur);
        if (ne - controller.state.startOffset > maxClip) ne = controller.state.startOffset + maxClip;
        controller.setTrim(controller.state.startOffset, ne);
        controller.seek(ne);
      } else if (mode === 'body') {
        if (!isSlidingBody && Math.abs(ev.clientX - startPointerX) < 3) return;
        isSlidingBody = true;
        const dt = (ev.clientX - startPointerX) * invWidth;
        const ns = clamp(s0 + dt, 0, dur - winLen);
        const ne = ns + winLen;
        controller.setTrim(ns, ne);
        controller.seek(clamp(prevTime, ns, ne));
      }
    }

    function onUp() {
      isScrubbing = false;
      const st = controller.state;
      if (mode === 'body') {
        if (!isSlidingBody) {
          // Clicking inside the purple bar without dragging seeks directly to the clicked timestamp
          controller.setTime(clickTime);
        } else if (prevTime >= st.startOffset && prevTime < st.endOffset - 0.05) {
          // Keep current seek position when it's still inside the slid clip window
          controller.setTime(prevTime);
        } else {
          // Block moved completely ahead of or behind the seeked point -> play from clip start
          controller.setTime(st.startOffset);
        }
      } else if (mode === 'right') {
        // Restore prior seek position if still valid before the new end; never reset to start
        if (prevTime < st.endOffset - 0.05) {
          controller.setTime(prevTime);
        } else if (wasPlaying) {
          controller.setTime(Math.max(st.startOffset, st.endOffset - 2));
        } else {
          controller.setTime(st.endOffset);
        }
      }
      if (trimRafId) { cancelAnimationFrame(trimRafId); trimRafId = 0; }
      if (timeRafId) { cancelAnimationFrame(timeRafId); timeRafId = 0; }
      flushTrimDOM();
      flushTimeDOM();
      // Issue exact frame-accurate seek after drag ends (overrides any in-flight fastSeek)
      pendingSeekTime = null;
      const targetTime = st.currentTime;
      const shouldResume = Boolean(wasPlaying && targetTime < st.endOffset - 0.05 && videoEl);
      resumeAfterSeek = shouldResume;
      if (videoEl && videoEl.readyState >= 1) {
        const needsSeek = Math.abs(videoEl.currentTime - targetTime) > 0.015 || videoEl.seeking;
        if (needsSeek) {
          videoEl.currentTime = targetTime;
        } else {
          blitPortraitFrame();
        }
        // If already at target and not seeking, play immediately; otherwise handleVideoSeeked resumes cleanly
        if (shouldResume && !videoEl.seeking) {
          resumeAfterSeek = false;
          videoEl.play().catch(() => {});
        }
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startCropDrag(boxKey, corner, e) {
    if (boxKey === 'top' || boxKey === 'bottom') activeCropBox = boxKey;
    e.stopPropagation();
    e.preventDefault();
    const rect = landscapeBoxEl.getBoundingClientRect();
    landW = rect.width || 524;
    landH = rect.height || 295;
    const invW = 100 / landW;
    const invH = 100 / landH;
    const sx = e.clientX;
    const sy = e.clientY;

    const target =
      boxKey === 'full'
        ? controller.state.coords.full[0]
        : boxKey === 'top'
        ? controller.state.coords.split[0]
        : controller.state.coords.split[1];
    const boxEl = boxKey === 'full' ? cropFullEl : boxKey === 'top' ? cropTopEl : cropBottomEl;

    const x10 = target.topLeft.xPercentage;
    const y10 = target.topLeft.yPercentage;
    const x20 = target.bottomRight.xPercentage;
    const y20 = target.bottomRight.yPercentage;
    const w0 = x20 - x10;
    const h0 = y20 - y10;
    const isMove = corner === 'move';

    function flushBox() {
      applyBoxGeom(boxEl, target, !isMove);
      schedulePortraitBlit();
    }

    function onMove(ev) {
      const dx = (ev.clientX - sx) * invW;
      const dy = (ev.clientY - sy) * invH;
      if (isMove) {
        const nx1 = clamp(x10 + dx, 0, 100 - w0);
        const ny1 = clamp(y10 + dy, 0, 100 - h0);
        target.topLeft.xPercentage = round2(nx1);
        target.topLeft.yPercentage = round2(ny1);
        target.bottomRight.xPercentage = round2(nx1 + w0);
        target.bottomRight.yPercentage = round2(ny1 + h0);
      } else {
        if (corner === 'tl' || corner === 'bl') target.topLeft.xPercentage = round2(clamp(x10 + dx, 0, x20 - 12));
        if (corner === 'tr' || corner === 'br') target.bottomRight.xPercentage = round2(clamp(x20 + dx, x10 + 12, 100));
        if (corner === 'tl' || corner === 'tr') target.topLeft.yPercentage = round2(clamp(y10 + dy, 0, y20 - 15));
        if (corner === 'bl' || corner === 'br') target.bottomRight.yPercentage = round2(clamp(y20 + dy, y10 + 15, 100));
      }
      if (!cropRafId) {
        flushBox();
        cropRafId = requestAnimationFrame(() => {
          cropRafId = 0;
          flushBox();
        });
      }
    }

    function onUp() {
      if (cropRafId) { cancelAnimationFrame(cropRafId); cropRafId = 0; }
      flushBox();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      controller.notifyCrop();
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startSplitDividerDrag(e) {
    e.stopPropagation();
    e.preventDefault();
    const pr = portraitBoxEl.getBoundingClientRect();
    portH = pr.height || 342;
    const top0 = pr.top;

    function onMove(ev) {
      controller.state.splitTopPct = clamp(((ev.clientY - top0) / portH) * 100, 15, 85);
      if (splitDividerEl) {
        splitDividerEl.style.transform = `translate3d(0, ${(controller.state.splitTopPct * 0.01) * portH}px, 0)`;
      }
      schedulePortraitBlit();
    }
    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      controller.notifyCrop();
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startOverlayDrag(e) {
    if (step !== 'edit-title-overlay') return;
    e.stopPropagation();
    e.preventDefault();
    const rect = landscapeBoxEl.getBoundingClientRect();
    landW = rect.width || 524;
    landH = rect.height || 295;
    const sx = e.clientX;
    const sy = e.clientY;
    const ix = controller.state.overlay.landscape.x;
    const iy = controller.state.overlay.landscape.y;
    let lastX = sx, lastY = sy, lastT = performance.now(), speed = 0;
    let snapV = false, snapH = false;

    function onMove(ev) {
      const now = performance.now();
      const dt = now - lastT;
      if (dt > 0) {
        speed = Math.hypot(ev.clientX - lastX, ev.clientY - lastY) / dt;
        lastX = ev.clientX; lastY = ev.clientY; lastT = now;
      }
      const rx = snapToCenter(clamp(ix + (ev.clientX - sx) / landW, 0.05, 0.95), landW, speed, snapV);
      const ry = snapToCenter(clamp(iy + (ev.clientY - sy) / landH, 0.05, 0.95), landH, speed, snapH);
      snapV = rx.isSnapped;
      snapH = ry.isSnapped;
      if (guideVEl) guideVEl.style.display = snapV ? 'block' : 'none';
      if (guideHEl) guideHEl.style.display = snapH ? 'block' : 'none';
      controller.state.overlay.landscape.x = rx.position;
      controller.state.overlay.landscape.y = ry.position;
      syncOverlayDOM();
    }
    function onUp() {
      if (guideVEl) guideVEl.style.display = 'none';
      if (guideHEl) guideHEl.style.display = 'none';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function setTemplate(next) {
    controller.state.template = next;
    templateUI = next;
    requestAnimationFrame(() => {
      flushCropBoxesDOM(true);
      schedulePortraitBlit();
    });
    controller.notifyCrop();
  }

  function requestClose() {
    if (step === 'render') onClose?.();
    else confirmDiscard = true;
  }

  onMount(() => {
    posY = topOffset + 8;
    clipTitle = controller.state.clipTitle;
    templateUI = controller.state.template;
    volumeUI = controller.state.volume;
    isFitUI = isFullFrameFitted(controller.state.coords.full[0]);
    if (popupEl) {
      applyPopupSize();
    }

    const offTime = controller.onTime(scheduleTimeDOM);
    const offSeek = controller.onSeek(seekVideo);
    const offTrim = controller.onTrim(scheduleTrimDOM);
    const offCrop = controller.onCrop(() => { flushCropBoxesDOM(true); schedulePortraitBlit(); });
    const offCap = controller.onCaption(syncCaptionDOM);
    const offOv = controller.onOverlay(syncOverlayDOM);

    syncLayoutMetrics();
    syncOverlayDOM();
    schedulePortraitBlit();

    const onWindowResize = () => {
      if (!popupEl) return;
      applyPopupSize();
    };
    window.addEventListener('resize', onWindowResize);

    // Event-driven geometry sync (ResizeObserver eliminates forced layout reads on resize/tab switch)
    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver((entries) => {
        let trimDirty = false;
        let cropDirty = false;
        let belowChanged = false;
        for (const entry of entries) {
          const { width: w, height: h } = entry.contentRect;
          if (entry.target === belowEl) {
            belowChanged = true;
          } else if (entry.target === rangeEl && w > 0 && w !== rangeWidth) {
            rangeWidth = w;
            trimDirty = true;
          } else if (entry.target === landscapeBoxEl && w > 0 && (w !== landW || h !== landH)) {
            landW = w;
            landH = h;
            cropDirty = true;
          } else if (entry.target === portraitBoxEl && h > 0 && h !== portH) {
            portH = h;
            cropDirty = true;
          }
        }
        if (belowChanged) {
          fitPreviewToWindow();
        }
        if (trimDirty) {
          flushTrimDOM();
          flushTimeDOM();
        }
        if (cropDirty) {
          flushCropBoxesDOM(true);
        }
      });
      if (rangeEl) ro.observe(rangeEl);
      if (landscapeBoxEl) ro.observe(landscapeBoxEl);
      if (portraitBoxEl) ro.observe(portraitBoxEl);
      if (belowEl) ro.observe(belowEl);
    }

    // Event-driven cross-tab popup size synchronization
    const onStorage = (e) => {
      if (e.key !== SIZE_STORAGE_KEY) return;
      const next = loadSavedSize();
      if (next) {
        popupW = next.width;
        popupH = next.height;
      } else {
        popupW = Math.min(DEFAULT_POPUP_WIDTH, Math.max(MIN_POPUP_WIDTH, window.innerWidth - 32));
        popupH = null;
      }
      applyPopupSize();
    };
    window.addEventListener('storage', onStorage);

    const onKey = (e) => {
      if (!visible || !isOpen) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
        return;
      }
      const origin = e.composedPath?.()[0] || e.target;
      const tag = origin?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || origin?.isContentEditable) return;
      if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        controller.seek(controller.state.startOffset);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        controller.seek(controller.state.endOffset);
      } else if (e.key === 'm' || e.key === 'M') {
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      stopVideoFrameLoop();
      portraitRenderer?.destroy();
      ro?.disconnect();
      if (timeRafId) cancelAnimationFrame(timeRafId);
      if (trimRafId) cancelAnimationFrame(trimRafId);
      if (popupRafId) cancelAnimationFrame(popupRafId);
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      if (cropRafId) cancelAnimationFrame(cropRafId);
      if (blitRafId) cancelAnimationFrame(blitRafId);
      offTime();
      offSeek();
      offTrim();
      offCrop();
      offCap();
      offOv();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('storage', onStorage);
    };
  });

  const remaining = $derived(100 - clipTitle.length);
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions a11y_no_noninteractive_element_to_interactive_role -->
<section
  bind:this={popupEl}
  id="CLIP_EDITOR_POPUP_ID"
  class={`tce-popup ${visible ? '' : 'tce-popup--hidden'}`}
  role="dialog"
  aria-label="Clip Creation Popup"
  aria-hidden={!visible}
  tabindex="0"
  onmousedown={handlePopupDragStart}
>
  <header class="tce-header" bind:this={headerEl}>
    <!-- Twitch 6-dot drag handle icon -->
    <svg class="tce-grip" width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M7 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM7 8.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM7 13a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm6 0a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z"/>
    </svg>
    <h3 class="tce-title">{isReedit ? 'Edit Clip' : 'Create Clip'}</h3>
    <div class="tce-header-actions">
      {#if !isReedit && step !== 'render'}
        <button
          type="button"
          class="tce-btn tce-btn--icon"
          aria-label="Open Clip Editor in new tab"
          title="Open Clip Editor in new tab"
          onclick={() => onOpenNewTab?.()}
        >
          <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor"><path d="M11 3h6v6h-2V6.41l-6.29 6.3-1.42-1.42L13.59 5H11V3ZM5 5h4v2H5v8h8v-4h2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"/></svg>
        </button>
      {/if}
      <button
        type="button"
        class="tce-btn tce-btn--icon"
        aria-label="Close Clip Editor Popup"
        title="Close"
        onclick={requestClose}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor"><path d="M8.5 10 4 5.5 5.5 4 10 8.5 14.5 4 16 5.5 11.5 10l4.5 4.5-1.5 1.5-4.5-4.5L5.5 16 4 14.5 8.5 10Z"/></svg>
      </button>
    </div>
  </header>

  <div class="tce-body">
    <!-- Side-by-side 16:9 Landscape + 9:16 Portrait Preview -->
    <div class="tce-preview-row">
      <div class="tce-landscape-col" bind:this={landscapeColEl}>
        <div class="tce-box-16x9" bind:this={landscapeBoxEl}>
          {#if sourceCanvas}
            <canvas class="tce-media" bind:this={landscapeCanvasEl} width="640" height="360"></canvas>
          {:else}
            <video
              class="tce-media"
              bind:this={videoEl}
              src={videoSrc || controller.state.sourceURL || undefined}
              crossorigin={videoCrossOrigin}
              preload="auto"
              playsinline
              onclick={() => { if (step !== 'edit-portrait' && step !== 'edit-title-overlay') togglePlayPause(); }}
              onloadedmetadata={() => {
                measureTimeline();
                if (videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
                  controller.state.duration = videoEl.duration;
                  const s = videoEl.duration <= 30 ? 0 : videoEl.duration - 30;
                  controller.setTrim(s, videoEl.duration);
                  videoEl.volume = volumeUI;
                  videoEl.currentTime = s;
                  controller.setTime(s);
                }
                schedulePortraitBlit(true);
              }}
              onloadeddata={() => {
                isLoadingMedia = false;
                lastPresentedFrame = -1;
                blitPortraitFrame(false, true);
                if (videoEl && videoEl.paused && !isScrubbing && visible && isOpen) {
                  videoEl.play().catch(() => {});
                }
              }}
              onerror={() => {
                if (videoCrossOrigin === 'anonymous' && videoSrc && videoEl && videoEl.readyState < 1) {
                  // Retry without CORS if a non-CORS CDN host is ever encountered
                  videoCrossOrigin = undefined;
                  return;
                }
                isLoadingMedia = false;
              }}
              onplay={() => {
                isPlayingUI = true;
                controller.state.isPlaying = true;
                startVideoFrameLoop();
              }}
              onpause={() => {
                isPlayingUI = false;
                controller.state.isPlaying = false;
                stopVideoFrameLoop();
              }}
              onended={() => {
                if (!videoEl || isScrubbing || !visible || !isOpen) return;
                const st = controller.state;
                videoEl.currentTime = st.startOffset;
                controller.setTime(st.startOffset);
                lastPresentedFrame = -1;
                videoEl.play().catch(() => {});
              }}
              onseeked={handleVideoSeeked}
              ontimeupdate={() => {
                if (!videoEl || isScrubbing || rvfcActive) return;
                const st = controller.state;
                if (videoEl.currentTime < st.startOffset || videoEl.currentTime >= st.endOffset) {
                  videoEl.currentTime = st.startOffset;
                }
                controller.setTime(videoEl.currentTime);
                schedulePortraitBlit();
              }}
            ></video>
          {/if}

          {#if step === 'edit-portrait'}
            <div class="tce-crop-mask"></div>
            {#if templateUI === 'full'}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div bind:this={cropFullEl} class="tce-crop-box tce-crop-box--default" onmousedown={(e) => startCropDrag('full', 'move', e)}>
                <div class="tce-crop-handle tce-crop-handle--tl" onmousedown={(e) => startCropDrag('full', 'tl', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--tr" onmousedown={(e) => startCropDrag('full', 'tr', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--br" onmousedown={(e) => startCropDrag('full', 'br', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--bl" onmousedown={(e) => startCropDrag('full', 'bl', e)}></div>
              </div>
            {:else}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div
                bind:this={cropTopEl}
                class={`tce-crop-box tce-crop-box--magenta ${activeCropBox === 'top' ? 'tce-crop-box--active' : ''}`}
                onmousedown={(e) => startCropDrag('top', 'move', e)}
              >
                <div class="tce-crop-handle tce-crop-handle--tl" onmousedown={(e) => startCropDrag('top', 'tl', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--tr" onmousedown={(e) => startCropDrag('top', 'tr', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--br" onmousedown={(e) => startCropDrag('top', 'br', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--bl" onmousedown={(e) => startCropDrag('top', 'bl', e)}></div>
              </div>
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div
                bind:this={cropBottomEl}
                class={`tce-crop-box tce-crop-box--cyan ${activeCropBox === 'bottom' ? 'tce-crop-box--active' : ''}`}
                onmousedown={(e) => startCropDrag('bottom', 'move', e)}
              >
                <div class="tce-crop-handle tce-crop-handle--tl" onmousedown={(e) => startCropDrag('bottom', 'tl', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--tr" onmousedown={(e) => startCropDrag('bottom', 'tr', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--br" onmousedown={(e) => startCropDrag('bottom', 'br', e)}></div>
                <div class="tce-crop-handle tce-crop-handle--bl" onmousedown={(e) => startCropDrag('bottom', 'bl', e)}></div>
              </div>
            {/if}
          {/if}

          <div class="tce-captions" bind:this={landCapWrapEl} style="visibility:hidden">
            <span class="tce-cap-word" bind:this={lSpan0}></span>
            <span class="tce-cap-word" bind:this={lSpan1}></span>
            <span class="tce-cap-word" bind:this={lSpan2}></span>
          </div>

          <div class="tce-ov-layer" dir="ltr">
            <div bind:this={guideVEl} class="tce-ov-guide tce-ov-guide--v" style="display:none"></div>
            <div bind:this={guideHEl} class="tce-ov-guide tce-ov-guide--h" style="display:none"></div>
            <div bind:this={landOvAnchorEl} class="tce-ov-anchor" style="display:none">
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div bind:this={landOvFrameEl} class="tce-ov-frame" onmousedown={startOverlayDrag}>
                <div bind:this={landOvBoxEl} class="tce-ov-box"></div>
              </div>
            </div>
          </div>

          {#if isLoadingMedia}
            <div class="tce-loading-overlay" role="status" aria-live="polite">
              <div class="tce-spinner"></div>
              <span>Creating clip…</span>
            </div>
          {/if}

          <div class="tce-controls-bar" dir="ltr">
            <button
              type="button"
              class="tce-player-btn"
              aria-label={isPlayingUI ? 'Pause' : 'Play'}
              onclick={(e) => { togglePlayPause(); e.currentTarget.blur(); }}
            >
              {#if isPlayingUI}
                <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M10 4H5v16h5V4Zm9 0h-5v16h5V4Z"/>
                </svg>
              {:else}
                <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M7 20.528V3.472c0-.38.405-.603.703-.388L20 12 7.703 20.916c-.298.215-.703-.008-.703-.388Z"/>
                </svg>
              {/if}
            </button>

            <div class={`tce-vol-group ${isDraggingVol ? 'tce-vol-group--active' : ''}`}>
              <button
                type="button"
                class="tce-player-btn"
                aria-label={volumeUI === 0 ? 'Unmute' : 'Mute'}
                onclick={(e) => { toggleMute(); e.currentTarget.blur(); }}
              >
                {#if volumeUI === 0}
                  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12.146 2.857 7 8.004H4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h3l5.146 5.146a.5.5 0 0 0 .854-.353V3.21a.5.5 0 0 0-.854-.354ZM20.5 15.5l-2-2-2 2L15 14l2-2-2-2 1.5-1.5 2 2 2-2L22 10l-2 2 2 2-1.5 1.5Z"/>
                  </svg>
                {:else if volumeUI <= 0.5}
                  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m7 8.004 5.146-5.147a.5.5 0 0 1 .854.354v17.586a.5.5 0 0 1-.854.353L7 16.004H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3Zm8 1a3 3 0 1 1 0 6v-6Z"/>
                  </svg>
                {:else}
                  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m7 8 5.146-5.146a.5.5 0 0 1 .854.353v17.586a.5.5 0 0 1-.854.353L7 16H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h3Zm8-3a7 7 0 1 1 0 14v-2a5 5 0 0 0 0-10V5Z"/>
                    <path d="M15 9a3 3 0 1 1 0 6V9Z"/>
                  </svg>
                {/if}
              </button>

              <div class="tce-vol-slider-wrap">
                <div class="tce-range">
                  <input
                    type="range"
                    class="tce-range-input"
                    min="0"
                    max="100"
                    step="1"
                    aria-label="Volume"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    aria-valuenow={Math.round(volumeUI * 100)}
                    aria-valuetext={`${Math.round(volumeUI * 100)}%`}
                    value={Math.round(volumeUI * 100)}
                    onpointerdown={() => { isDraggingVol = true; }}
                    onpointerup={(e) => { isDraggingVol = false; e.currentTarget.blur(); }}
                    onpointercancel={() => { isDraggingVol = false; }}
                    oninput={(e) => setVolumeLevel(Number(e.currentTarget.value) / 100)}
                    onchange={(e) => { isDraggingVol = false; e.currentTarget.blur(); }}
                  />
                  <div class="tce-range-fill">
                    <div class="tce-range-track">
                      <div class="tce-range-fill-val" style={`width:${Math.round(volumeUI * 100)}%`}></div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <span class="tce-time-readout" bind:this={timeReadoutEl}>01:00 / 01:30</span>
          </div>
        </div>
      </div>

      <!-- 9:16 Portrait Preview -->
      <div class="tce-portrait-col" bind:this={portraitColEl}>
        <div class="tce-box-9x16" bind:this={portraitBoxEl}>
          <canvas class="tce-media" bind:this={portraitCanvasEl} width="360" height="640"></canvas>

          {#if isLoadingMedia}
            <div class="tce-loading-overlay" aria-hidden="true">
              <div class="tce-spinner"></div>
            </div>
          {/if}

          {#if templateUI === 'full'}
            <button
              type="button"
              class="tce-btn tce-fit-btn"
              title={isFitUI ? 'Resize Portrait Version to Fill' : 'Resize Portrait Version to Fit'}
              onclick={() => controller.toggleFitFill()}
            >{isFitUI ? '⤢' : '⤡'}</button>
          {/if}

          {#if step === 'edit-portrait' && templateUI === 'split'}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div bind:this={splitDividerEl} class="tce-split-divider" onmousedown={startSplitDividerDrag}>
              <div class="tce-split-pill">⋯</div>
            </div>
          {/if}

          <div class={`tce-captions ${templateUI === 'split' ? 'tce-captions--stacked' : 'tce-captions--portrait'}`} bind:this={portCapWrapEl} style="visibility:hidden">
            <span class="tce-cap-word tce-cap-word--sm" bind:this={pSpan0}></span>
            <span class="tce-cap-word tce-cap-word--sm" bind:this={pSpan1}></span>
            <span class="tce-cap-word tce-cap-word--sm" bind:this={pSpan2}></span>
          </div>

          <div class="tce-ov-layer" dir="ltr">
            <div bind:this={portOvAnchorEl} class="tce-ov-anchor" style="display:none">
              <div bind:this={portOvBoxEl} class="tce-ov-box"></div>
            </div>
          </div>
        </div>

        <div class="tce-layout-cta-row" bind:this={layoutCtaEl}>
          <div class={`tce-layout-pill ${templateUI === 'full' ? 'tce-layout-pill--selected' : ''}`}>
            <button type="button" class="tce-btn" onclick={() => setTemplate('full')}>Full</button>
          </div>
          <div class={`tce-layout-pill ${templateUI === 'split' ? 'tce-layout-pill--selected' : ''}`}>
            <button type="button" class="tce-btn" onclick={() => setTemplate('split')}>Stacked</button>
          </div>
        </div>
      </div>
    </div>

    <div class="tce-below" bind:this={belowEl}>
    {#if step === 'render'}
      <ClipRenderStatus
        {controller}
        {gqlClient}
        onReedit={() => { isReedit = true; step = 'create'; }}
        onDelete={() => onClose?.()}
        onToast={showToast}
      />
    {:else}
      <div class="tce-tabs" role="tablist" aria-label="Clip editing tools">
        <button type="button" class={`tce-btn tce-tab ${step === 'create' ? 'tce-tab--active' : ''}`} onclick={() => setStep('create')}>Trim</button>
        <button type="button" class={`tce-btn tce-tab ${step === 'edit-portrait' ? 'tce-tab--active' : ''}`} onclick={() => setStep('edit-portrait')}>Edit Layout</button>
        <button type="button" class={`tce-btn tce-tab ${step === 'edit-title-overlay' ? 'tce-tab--active' : ''}`} onclick={() => setStep('edit-title-overlay')}>Overlay</button>
        <button type="button" class={`tce-btn tce-tab ${step === 'edit-captions' ? 'tce-tab--active' : ''}`} onclick={() => setStep('edit-captions')}>Captions</button>
      </div>

      <div class={`tce-tab-panel ${step === 'edit-title-overlay' ? 'tce-tab-panel--scroll' : ''}`}>
        <!-- Pure CSS Gradient Timeline (inline in main component, 0 tick DOM nodes) -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
        <div
          class="tce-timeline"
          style={step === 'create' ? '' : 'display:none'}
          dir="ltr"
          role="group"
          aria-label="Clip Editor Timeline"
          onmousedown={(e) => beginTrimDrag('scrub', e)}
        >
          <div class="tce-timeline-range" bind:this={rangeEl}>
            <div
              bind:this={playheadEl}
              id="clip-editor-thumb"
              class="tce-playhead"
              role="button"
              tabindex="0"
              aria-label="Clip Current Time"
              onmousedown={(e) => beginTrimDrag('scrub', e)}
            ></div>
            <div bind:this={bodyBarEl} class="tce-trim-bar-layer" role="slider" tabindex="0" aria-label="Clip Editor Slider" aria-valuemin="0" aria-valuemax="90" aria-valuenow="60" onmousedown={(e) => beginTrimDrag('body', e)}></div>
            <div bind:this={popoverEl} class="tce-popover-abs" aria-live="polite" aria-atomic="true">
              <strong bind:this={popoverLenEl}>30.0 / 60s</strong>
              <span bind:this={popoverRangeEl}>01:00 - 01:30</span>
            </div>
            <div bind:this={leftHandleEl} class="tce-trim-handle-abs tce-trim-handle--left" role="slider" tabindex="0" aria-label="Clip Start Time" aria-valuemin="0" aria-valuemax="90" aria-valuenow="60" onmousedown={(e) => beginTrimDrag('left', e)}>
              <div class="tce-trim-bar"></div>
            </div>
            <div bind:this={rightHandleEl} class="tce-trim-handle-abs tce-trim-handle--right" role="slider" tabindex="0" aria-label="Clip End Time" aria-valuemin="0" aria-valuemax="90" aria-valuenow="90" onmousedown={(e) => beginTrimDrag('right', e)}>
              <div class="tce-trim-bar"></div>
            </div>
          </div>
        </div>

        {#if step === 'edit-portrait'}
          <div class="tce-layer-bar" style="margin-top:0;flex-wrap:wrap" role="group" aria-label="Layout controls">
            {#if templateUI === 'split'}
              <span class="tce-help">Active layer:</span>
              <button
                type="button"
                class={`tce-btn tce-layer-btn ${activeCropBox === 'top' ? 'tce-layer-btn--active' : ''}`}
                onclick={() => { activeCropBox = 'top'; }}
              >
                <span class="tce-layer-dot tce-layer-dot--magenta"></span>
                Top Frame
              </button>
              <button
                type="button"
                class={`tce-btn tce-layer-btn ${activeCropBox === 'bottom' ? 'tce-layer-btn--active' : ''}`}
                onclick={() => { activeCropBox = 'bottom'; }}
              >
                <span class="tce-layer-dot tce-layer-dot--cyan"></span>
                Bottom Frame
              </button>
              <span class="tce-help">Drag frames on the video or the divider on the portrait preview</span>
            {:else}
              <button type="button" class="tce-btn" onclick={() => controller.toggleFitFill()}>
                {isFitUI ? 'Switch to Fill' : 'Switch to Fit'}
              </button>
              <span class="tce-help">Drag the crop frame or its corners on the video</span>
            {/if}
          </div>
        {:else if step === 'edit-title-overlay'}
          <TitleOverlayPanel {controller} onDone={() => setStep('create')} />
        {:else if step === 'edit-captions'}
          <CaptionEditor {controller} onDone={() => setStep('create')} />
        {/if}
      </div>

      <div class="tce-section">
        <div>
          <div class="tce-label-row">
            <label for="tce-clip-title">Clip Title</label>
            {#if remaining <= 10}
              <span class="tce-help">{remaining} characters left</span>
            {/if}
          </div>
          <input
            id="tce-clip-title"
            class="tce-input"
            type="text"
            maxlength="100"
            placeholder="Add a title (required)"
            value={clipTitle}
            oninput={(e) => {
              clipTitle = e.currentTarget.value;
              controller.state.clipTitle = clipTitle;
            }}
          />
        </div>

        <div class="tce-footer">
          <button type="button" class="tce-btn" onclick={requestClose}>Cancel</button>
          <button
            type="button"
            class="tce-btn tce-btn--primary"
            disabled={!clipTitle.trim() || isSaving || isLoadingMedia}
            onclick={handleSaveClip}
          >{isSaving ? 'Saving...' : isReedit ? 'Save Edits' : 'Save Clip'}</button>
        </div>
      </div>
    {/if}
    </div>
  </div>

  {#if confirmDiscard}
    <div class="tce-modal-backdrop" role="alertdialog" aria-modal="true">
      <div class="tce-modal">
        <h4>{isReedit ? 'Discard Edit?' : 'Discard Clip?'}</h4>
        <p>
          {isReedit
            ? 'Are you sure you want to exit? You will lose any edits made during this session.'
            : 'Are you sure you want to exit? Any changes to your clip will be lost'}
        </p>
        <div class="tce-footer">
          <button type="button" class="tce-btn" onclick={() => { confirmDiscard = false; }}>Keep Editing</button>
          <button type="button" class="tce-btn tce-btn--primary" onclick={() => { confirmDiscard = false; onClose?.(); }}>
            {isReedit ? 'Discard Edit' : 'Discard Clip'}
          </button>
        </div>
      </div>
    </div>
  {/if}
  <!-- 8-direction window resize handles (double-click bottom-right grip to reset size) -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tce-resize-handle tce-resize-handle--n" onpointerdown={(e) => startPopupResize('n', e)}></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tce-resize-handle tce-resize-handle--s" onpointerdown={(e) => startPopupResize('s', e)}></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tce-resize-handle tce-resize-handle--e" onpointerdown={(e) => startPopupResize('e', e)}></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tce-resize-handle tce-resize-handle--w" onpointerdown={(e) => startPopupResize('w', e)}></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tce-resize-handle tce-resize-handle--nw" onpointerdown={(e) => startPopupResize('nw', e)}></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tce-resize-handle tce-resize-handle--ne" onpointerdown={(e) => startPopupResize('ne', e)}></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="tce-resize-handle tce-resize-handle--sw" onpointerdown={(e) => startPopupResize('sw', e)}></div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="tce-resize-handle tce-resize-handle--se"
    title="Drag to resize (double-click to reset)"
    onpointerdown={(e) => startPopupResize('se', e)}
    ondblclick={resetPopupSize}
  >
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
      <line x1="9" y1="3" x2="3" y2="9" />
      <line x1="9" y1="6.5" x2="6.5" y2="9" />
    </svg>
  </div>
</section>

{#if toastText}
  {#key toastKey}
    <div class="tce-snackbar" onanimationend={() => { toastText = ''; }}>{toastText}</div>
  {/key}
{/if}
