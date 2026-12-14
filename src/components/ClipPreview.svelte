<script module>
  // Module-level singleton 1/8th-res blur buffer (allocated ONCE across all mounts, only if Fit mode used)
  let sharedBlurCanvas = null;
  let sharedBlurCtx = null;
  function getBlurSurface() {
    if (!sharedBlurCanvas) {
      sharedBlurCanvas = document.createElement('canvas');
      sharedBlurCanvas.width = 27;
      sharedBlurCanvas.height = 48;
      sharedBlurCtx = sharedBlurCanvas.getContext('2d');
    }
    return { canvas: sharedBlurCanvas, ctx: sharedBlurCtx };
  }
</script>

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
  } from '../lib/format.js';

  let {
    controller,
    step = 'create',
    sourceCanvas = null,
    onChangeStep,
    onPlayPause,
  } = $props();

  let landscapeBoxEl = $state(null);
  let portraitBoxEl = $state(null);
  let videoEl = $state(null);
  let landscapeCanvasEl = $state(null);
  let portraitCanvasEl = $state(null);
  let timeReadoutEl = $state(null);

  // Crop box refs (pure GPU transform: translate3d + scaleX/scaleY during drag/resize!)
  let cropFullEl = $state(null);
  let cropTopEl = $state(null);
  let cropBottomEl = $state(null);
  let splitDividerEl = $state(null);

  // Fixed pre-allocated caption pools (3 spans landscape + 3 spans portrait = ZERO DOM alloc/GC on playback!)
  let landCapWrapEl = $state(null);
  let portCapWrapEl = $state(null);
  let lSpan0 = $state(null), lSpan1 = $state(null), lSpan2 = $state(null);
  let pSpan0 = $state(null), pSpan1 = $state(null), pSpan2 = $state(null);

  // Title overlay refs
  let guideVEl = $state(null);
  let guideHEl = $state(null);
  let landOvAnchorEl = $state(null);
  let portOvAnchorEl = $state(null);

  let isPlayingUI = $state(false);
  let templateUI = $state('full');
  let isFitUI = $state(false);
  let volumeUI = $state(0.75);

  // Cached dimensions (measured lazily in rAF / pointerdown — NEVER forcing reflow on mount!)
  let landW = 524;
  let landH = 295;
  let portH = 342;
  let lastReadoutSec = -1;
  let renderedCaptionLine = -2;
  let activeWordIdx = -1;
  let lastOvVisible = null;
  let portraitBlitScheduled = false;
  let landCtx = null;
  let portCtx = null;

  function schedulePortraitBlit() {
    if (portraitBlitScheduled) return;
    portraitBlitScheduled = true;
    requestAnimationFrame(() => {
      portraitBlitScheduled = false;
      blitPortraitFrame();
    });
  }

  function applyBoxPosition(el, r, updateSize) {
    if (!el || !r) return;
    const x = (r.topLeft.xPercentage * 0.01) * landW;
    const y = (r.topLeft.yPercentage * 0.01) * landH;
    el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (updateSize) {
      const w = ((r.bottomRight.xPercentage - r.topLeft.xPercentage) * 0.01) * landW;
      const h = ((r.bottomRight.yPercentage - r.topLeft.yPercentage) * 0.01) * landH;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    }
  }

  function syncCropBoxesDOM(updateSize = true) {
    const c = controller.state.coords;
    if (step === 'edit-portrait') {
      if (templateUI === 'full') {
        applyBoxPosition(cropFullEl, c.full[0], updateSize);
      } else {
        applyBoxPosition(cropTopEl, c.split[0], updateSize);
        applyBoxPosition(cropBottomEl, c.split[1], updateSize);
        if (splitDividerEl) {
          splitDividerEl.style.transform = `translate3d(0, ${(controller.state.splitTopPct * 0.01) * portH}px, 0)`;
        }
      }
    }
    const nextFit = isFullFrameFitted(c.full[0]);
    if (nextFit !== isFitUI) isFitUI = nextFit;
    schedulePortraitBlit();
  }

  export function blitPortraitFrame() {
    const src = sourceCanvas || (videoEl && videoEl.readyState >= 2 ? videoEl : null);
    if (!src) return;

    if (sourceCanvas && landscapeCanvasEl) {
      if (!landCtx) landCtx = landscapeCanvasEl.getContext('2d', { alpha: false });
      landCtx.drawImage(sourceCanvas, 0, 0, landscapeCanvasEl.width, landscapeCanvasEl.height);
    }

    if (!portraitCanvasEl) return;
    if (!portCtx) portCtx = portraitCanvasEl.getContext('2d', { alpha: false });
    const pw = portraitCanvasEl.width;
    const ph = portraitCanvasEl.height;
    const sw = src.videoWidth || src.width;
    const sh = src.videoHeight || src.height;
    if (!sw || !sh) return;

    const st = controller.state;
    if (st.template === 'full') {
      const r = st.coords.full[0];
      if (isFullFrameFitted(r)) {
        const { canvas: bCan, ctx: bCtx } = getBlurSurface();
        bCtx.drawImage(src, sw * 0.25, 0, sw * 0.5, sh, 0, 0, 27, 48);
        portCtx.drawImage(bCan, 0, 0, 27, 48, 0, 0, pw, ph);
        const fitH = pw * (sh / sw);
        portCtx.drawImage(src, 0, 0, sw, sh, 0, (ph - fitH) * 0.5, pw, fitH);
      } else {
        const sx = (r.topLeft.xPercentage * 0.01) * sw;
        const sy = (r.topLeft.yPercentage * 0.01) * sh;
        const cw = ((r.bottomRight.xPercentage - r.topLeft.xPercentage) * 0.01) * sw;
        const ch = ((r.bottomRight.yPercentage - r.topLeft.yPercentage) * 0.01) * sh;
        portCtx.drawImage(src, sx, sy, cw, ch, 0, 0, pw, ph);
      }
    } else {
      const topH = Math.round((st.splitTopPct * 0.01) * ph);
      const t = st.coords.split[0];
      const b = st.coords.split[1];
      portCtx.drawImage(
        src,
        (t.topLeft.xPercentage * 0.01) * sw,
        (t.topLeft.yPercentage * 0.01) * sh,
        ((t.bottomRight.xPercentage - t.topLeft.xPercentage) * 0.01) * sw,
        ((t.bottomRight.yPercentage - t.topLeft.yPercentage) * 0.01) * sh,
        0, 0, pw, topH,
      );
      portCtx.drawImage(
        src,
        (b.topLeft.xPercentage * 0.01) * sw,
        (b.topLeft.yPercentage * 0.01) * sh,
        ((b.bottomRight.xPercentage - b.topLeft.xPercentage) * 0.01) * sw,
        ((b.bottomRight.yPercentage - b.topLeft.yPercentage) * 0.01) * sh,
        0, topH, pw, ph - topH,
      );
    }
  }

  function syncTimeReadout(t) {
    const sec = Math.round(t);
    if (sec !== lastReadoutSec && timeReadoutEl) {
      lastReadoutSec = sec;
      timeReadoutEl.firstChild.nodeValue = `${formatMMSS(sec)} / ${formatMMSS(controller.state.duration)}`;
    }
    syncOverlayVisibility(t);
  }

  let lNodes = null;
  let pNodes = null;

  function ensureCaptionTextNodes() {
    if (lNodes) return;
    const lSpans = [lSpan0, lSpan1, lSpan2];
    const pSpans = [pSpan0, pSpan1, pSpan2];
    lNodes = lSpans.map((s) => {
      const n = document.createTextNode('');
      if (s) s.appendChild(n);
      return n;
    });
    pNodes = pSpans.map((s) => {
      const n = document.createTextNode('');
      if (s) s.appendChild(n);
      return n;
    });
  }

  /**
   * Zero-allocation pooled caption updater:
   * Never creates or destroys DOM nodes — updates pre-attached Text.nodeValue on 3 spans
   * and toggles `.tce-cap-word--active` in O(1) when word index changes.
   */
  function syncCaptionDOM(lineIdx, wordIdx) {
    if (!landCapWrapEl || !portCapWrapEl) return;
    ensureCaptionTextNodes();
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

    if (lineIdx !== renderedCaptionLine) {
      if (renderedCaptionLine === -1 || renderedCaptionLine === -2) {
        landCapWrapEl.style.visibility = 'visible';
        portCapWrapEl.style.visibility = 'visible';
      }
      renderedCaptionLine = lineIdx;
      const words = controller.state.transcriptIndex.lines[lineIdx]?.words;
      const count = words ? words.length : 0;
      for (let i = 0; i < 3; i++) {
        const ls = lSpans[i];
        const ps = pSpans[i];
        if (i < count) {
          const txt = words[i].text;
          lNodes[i].nodeValue = txt;
          pNodes[i].nodeValue = txt;
          if (ls) ls.style.display = '';
          if (ps) ps.style.display = '';
        } else {
          if (ls) ls.style.display = 'none';
          if (ps) ps.style.display = 'none';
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

    const applyTo = (anchorEl, tr, baseSize, editable) => {
      if (!anchorEl) return;
      if (!hasText || step === 'edit-portrait') {
        anchorEl.style.display = 'none';
        return;
      }
      anchorEl.style.display = 'block';
      anchorEl.style.left = `${tr.x * 100}%`;
      anchorEl.style.top = `${tr.y * 100}%`;
      anchorEl.style.transform = `translate3d(-50%, -50%, 0) rotate(${tr.rotation}deg)`;

      const box = anchorEl.querySelector('.tce-ov-box');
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
      const frame = anchorEl.querySelector('.tce-ov-frame');
      if (frame) {
        frame.style.borderColor = editable ? 'var(--color-magenta-10)' : 'transparent';
        frame.style.pointerEvents = editable ? 'auto' : 'none';
      }
    };

    lastOvVisible = null;
    applyTo(landOvAnchorEl, ov.landscape, 20, isEditing);
    applyTo(portOvAnchorEl, ov.portrait, 14, false);
    syncOverlayVisibility(controller.state.currentTime);
  }

  function syncOverlayVisibility(t) {
    const ov = controller.state.overlay;
    if (!ov.text.trim() || step === 'edit-portrait') return;
    const isEditing = step === 'edit-title-overlay';
    const vis = isEditing ? (t >= ov.startOffset && t <= ov.endOffset ? 2 : 1) : (t >= ov.startOffset && t <= ov.endOffset ? 2 : 0);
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

  function startCropDrag(boxKey, corner, e) {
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
        // Composite-only translate3d — zero width/height layout invalidation!
        boxEl.style.transform = `translate3d(${(nx1 * 0.01) * landW}px, ${(ny1 * 0.01) * landH}px, 0)`;
      } else {
        if (corner === 'tl' || corner === 'bl') target.topLeft.xPercentage = round2(clamp(x10 + dx, 0, x20 - 12));
        if (corner === 'tr' || corner === 'br') target.bottomRight.xPercentage = round2(clamp(x20 + dx, x10 + 12, 100));
        if (corner === 'tl' || corner === 'tr') target.topLeft.yPercentage = round2(clamp(y10 + dy, 0, y20 - 15));
        if (corner === 'bl' || corner === 'br') target.bottomRight.yPercentage = round2(clamp(y20 + dy, y10 + 15, 100));
        applyBoxPosition(boxEl, target, true);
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
    syncCropBoxesDOM(true);
    controller.notifyCrop();
  }

  let mounted = false;
  $effect(() => {
    step;
    if (!mounted) return;
    if (step === 'edit-portrait' && landscapeBoxEl) {
      const r = landscapeBoxEl.getBoundingClientRect();
      if (r.width > 0) { landW = r.width; landH = r.height; }
      if (portraitBoxEl) {
        const pr = portraitBoxEl.getBoundingClientRect();
        if (pr.height > 0) portH = pr.height;
      }
    }
    syncCropBoxesDOM(true);
    syncOverlayDOM();
    syncCaptionDOM(controller.state.captionHit.lineIdx, controller.state.captionHit.wordIdx);
  });

  onMount(() => {
    mounted = true;
    templateUI = controller.state.template;
    volumeUI = controller.state.volume;
    isFitUI = isFullFrameFitted(controller.state.coords.full[0]);

    const offTime = controller.onTime(syncTimeReadout);
    const offCrop = controller.onCrop(() => syncCropBoxesDOM(true));
    const offCap = controller.onCaption(syncCaptionDOM);
    const offOv = controller.onOverlay(syncOverlayDOM);

    syncTimeReadout(controller.state.currentTime);
    syncOverlayDOM();
    schedulePortraitBlit();

    return () => {
      mounted = false;
      offTime();
      offCrop();
      offCap();
      offOv();
    };
  });
</script>

<div class="tce-preview-row">
  <!-- 16:9 Landscape Version -->
  <div class="tce-landscape-col">
    <div class="tce-box-16x9" bind:this={landscapeBoxEl}>
      {#if sourceCanvas}
        <canvas class="tce-media" bind:this={landscapeCanvasEl} width="640" height="360"></canvas>
      {:else}
        <video
          class="tce-media"
          bind:this={videoEl}
          src={controller.state.sourceURL || undefined}
          playsinline
          ontimeupdate={() => {
            if (videoEl) controller.setTime(videoEl.currentTime);
            schedulePortraitBlit();
          }}
        ></video>
      {/if}

      {#if step === 'edit-portrait'}
        <div class="tce-crop-mask"></div>
        {#if templateUI === 'full'}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            bind:this={cropFullEl}
            class="tce-crop-box tce-crop-box--default"
            onmousedown={(e) => startCropDrag('full', 'move', e)}
          >
            <div class="tce-crop-handle tce-crop-handle--tl" onmousedown={(e) => startCropDrag('full', 'tl', e)}></div>
            <div class="tce-crop-handle tce-crop-handle--tr" onmousedown={(e) => startCropDrag('full', 'tr', e)}></div>
            <div class="tce-crop-handle tce-crop-handle--br" onmousedown={(e) => startCropDrag('full', 'br', e)}></div>
            <div class="tce-crop-handle tce-crop-handle--bl" onmousedown={(e) => startCropDrag('full', 'bl', e)}></div>
          </div>
        {:else}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            bind:this={cropTopEl}
            class="tce-crop-box tce-crop-box--magenta"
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
            class="tce-crop-box tce-crop-box--cyan"
            onmousedown={(e) => startCropDrag('bottom', 'move', e)}
          >
            <div class="tce-crop-handle tce-crop-handle--tl" onmousedown={(e) => startCropDrag('bottom', 'tl', e)}></div>
            <div class="tce-crop-handle tce-crop-handle--tr" onmousedown={(e) => startCropDrag('bottom', 'tr', e)}></div>
            <div class="tce-crop-handle tce-crop-handle--br" onmousedown={(e) => startCropDrag('bottom', 'br', e)}></div>
            <div class="tce-crop-handle tce-crop-handle--bl" onmousedown={(e) => startCropDrag('bottom', 'bl', e)}></div>
          </div>
        {/if}
      {/if}

      <!-- Pooled 3-span Captions (0 DOM allocations during playback!) -->
      <div class="tce-captions" bind:this={landCapWrapEl} style="visibility:hidden">
        <span class="tce-cap-word" bind:this={lSpan0}> </span>
        <span class="tce-cap-word" bind:this={lSpan1}> </span>
        <span class="tce-cap-word" bind:this={lSpan2}> </span>
      </div>

      <!-- Interactive Title Overlay + Magnetic Snap Guides -->
      <div class="tce-ov-layer" dir="ltr">
        <div bind:this={guideVEl} class="tce-ov-guide tce-ov-guide--v" style="display:none"></div>
        <div bind:this={guideHEl} class="tce-ov-guide tce-ov-guide--h" style="display:none"></div>
        <div bind:this={landOvAnchorEl} class="tce-ov-anchor" style="display:none">
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div class="tce-ov-frame" onmousedown={startOverlayDrag}>
            <div class="tce-ov-box"></div>
          </div>
        </div>
      </div>

      <!-- Bottom Inline Controls -->
      <div class="tce-controls-bar">
        <button
          type="button"
          class="tce-btn tce-btn--icon"
          aria-label={isPlayingUI ? 'Pause' : 'Play'}
          onclick={() => {
            isPlayingUI = !isPlayingUI;
            controller.state.isPlaying = isPlayingUI;
            if (videoEl) isPlayingUI ? videoEl.play().catch(() => {}) : videoEl.pause();
            onPlayPause?.(isPlayingUI);
          }}
        >
          {isPlayingUI ? '❚❚' : '▶'}
        </button>
        <button
          type="button"
          class="tce-btn tce-btn--icon"
          aria-label="Go to Clip Start"
          onclick={() => controller.setTime(controller.state.startOffset)}
        >⏮</button>
        <button
          type="button"
          class="tce-btn tce-btn--icon"
          aria-label="Go to Clip End"
          onclick={() => controller.setTime(controller.state.endOffset)}
        >⏭</button>
        <input
          type="range"
          class="tce-volume"
          min="0"
          max="1"
          step="0.05"
          aria-label="Volume"
          value={volumeUI}
          oninput={(e) => {
            volumeUI = Number(e.currentTarget.value);
            controller.state.volume = volumeUI;
            if (videoEl) videoEl.volume = volumeUI;
          }}
        />
        <span class="tce-time-readout" bind:this={timeReadoutEl}>01:00 / 01:30</span>
      </div>
    </div>
  </div>

  <!-- 9:16 Portrait Preview (Single Canvas Blit — 0 extra <video> decoders) -->
  <div class="tce-portrait-col">
    <div class="tce-box-9x16" bind:this={portraitBoxEl}>
      <canvas class="tce-media" bind:this={portraitCanvasEl} width="216" height="384"></canvas>

      {#if templateUI === 'full'}
        <button
          type="button"
          class="tce-btn tce-fit-btn"
          title={isFitUI ? 'Resize Portrait Version to Fill' : 'Resize Portrait Version to Fit'}
          onclick={() => controller.toggleFitFill()}
        >
          {isFitUI ? '⤢' : '⤡'}
        </button>
      {/if}

      {#if step === 'edit-portrait' && templateUI === 'split'}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          bind:this={splitDividerEl}
          class="tce-split-divider"
          onmousedown={startSplitDividerDrag}
        >
          <div class="tce-split-pill">⋯</div>
        </div>
      {/if}

      <div
        class={`tce-captions ${templateUI === 'split' ? 'tce-captions--stacked' : 'tce-captions--portrait'}`}
        bind:this={portCapWrapEl}
        style="visibility:hidden"
      >
        <span class="tce-cap-word tce-cap-word--sm" bind:this={pSpan0}> </span>
        <span class="tce-cap-word tce-cap-word--sm" bind:this={pSpan1}> </span>
        <span class="tce-cap-word tce-cap-word--sm" bind:this={pSpan2}> </span>
      </div>

      <div class="tce-ov-layer" dir="ltr">
        <div bind:this={portOvAnchorEl} class="tce-ov-anchor" style="display:none">
          <div class="tce-ov-box"></div>
        </div>
      </div>
    </div>

    <div class="tce-layout-cta-row">
      {#if step === 'edit-portrait'}
        <div class={`tce-layout-pill ${templateUI === 'full' ? 'tce-layout-pill--selected' : ''}`}>
          <button type="button" class="tce-btn" onclick={() => setTemplate('full')}>Full</button>
        </div>
        <div class={`tce-layout-pill ${templateUI === 'split' ? 'tce-layout-pill--selected' : ''}`}>
          <button type="button" class="tce-btn" onclick={() => setTemplate('split')}>Stacked</button>
        </div>
      {:else}
        <button
          type="button"
          class="tce-btn"
          style="width:100%"
          onclick={() => onChangeStep?.('edit-portrait')}
        >
          Edit Layout
        </button>
      {/if}
    </div>
  </div>
</div>
