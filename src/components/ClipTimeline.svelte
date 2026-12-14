<script>
  import { onMount } from 'svelte';
  import { formatMMSS, clamp } from '../lib/format.js';

  let { controller } = $props();

  let rangeEl = $state(null);
  let playheadEl = $state(null);
  let leftHandleEl = $state(null);
  let rightHandleEl = $state(null);
  let bodyBarEl = $state(null);
  let popoverEl = $state(null);
  let popoverLenEl = $state(null);
  let popoverRangeEl = $state(null);

  const MIN_CLIP = 5;

  // Known default geometry inside 760px popup (760 - 32 padding - 44 handles = 684px).
  // Measured lazily on pointerdown/resize ONLY — ZERO forced layout reflow on mount!
  let rangeLeft = 0;
  let rangeWidth = 684;
  let lastLenText = '30.0 / 60s';
  let lastRangeText = '01:00 - 01:30';

  function syncPlayheadDOM(t) {
    if (!playheadEl) return;
    const dur = controller.state.duration || 90;
    const x = (t / dur) * rangeWidth;
    playheadEl.style.transform = `translate3d(${x - 2}px, -50%, 0)`;
  }

  /**
   * 100% Composite-only transform timeline:
   * - Left handle, right handle, center highlight bar (scaleX), and popover ALL move via
   *   GPU `transform: translate3d / scaleX` with ZERO width/left layout mutations!
   */
  function syncTrimDOM(start, end) {
    const dur = controller.state.duration || 90;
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

  onMount(() => {
    // Schedule initial geometry sync on next frame (zero synchronous layout thrash on mount!)
    const rafId = requestAnimationFrame(() => {
      if (rangeEl) {
        const w = rangeEl.clientWidth;
        if (w > 0) rangeWidth = w;
      }
      syncTrimDOM(controller.state.startOffset, controller.state.endOffset);
      syncPlayheadDOM(controller.state.currentTime);
    });
    // Immediate transform with default width so first paint is already positioned
    syncTrimDOM(controller.state.startOffset, controller.state.endOffset);
    syncPlayheadDOM(controller.state.currentTime);

    const offTime = controller.onTime(syncPlayheadDOM);
    const offTrim = controller.onTrim(syncTrimDOM);
    return () => {
      cancelAnimationFrame(rafId);
      offTime();
      offTrim();
    };
  });

  function beginDrag(mode, e) {
    e.stopPropagation();
    e.preventDefault();
    const r = rangeEl.getBoundingClientRect();
    rangeLeft = r.left;
    rangeWidth = r.width || 684;

    const dur = controller.state.duration || 90;
    const maxClip = Math.min(dur, 60);
    const invWidth = dur / rangeWidth;
    const startPointerX = e.clientX;
    const s0 = controller.state.startOffset;
    const e0 = controller.state.endOffset;
    const winLen = e0 - s0;

    if (mode === 'scrub') {
      controller.setTime((e.clientX - rangeLeft) * invWidth);
    }

    function onMove(ev) {
      const t = clamp((ev.clientX - rangeLeft) * invWidth, 0, dur);
      if (mode === 'scrub') {
        controller.setTime(t);
      } else if (mode === 'left') {
        let ns = clamp(t, 0, controller.state.endOffset - MIN_CLIP);
        if (controller.state.endOffset - ns > maxClip) ns = controller.state.endOffset - maxClip;
        controller.setTrim(ns, controller.state.endOffset);
        controller.setTime(ns);
      } else if (mode === 'right') {
        let ne = clamp(t, controller.state.startOffset + MIN_CLIP, dur);
        if (ne - controller.state.startOffset > maxClip) ne = controller.state.startOffset + maxClip;
        controller.setTrim(controller.state.startOffset, ne);
        controller.setTime(ne);
      } else if (mode === 'body') {
        const dt = (ev.clientX - startPointerX) * invWidth;
        const ns = clamp(s0 + dt, 0, dur - winLen);
        controller.setTrim(ns, ns + winLen);
        controller.setTime(ns);
      }
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }
</script>

<!-- Pure CSS gradient ticks (0 tick DOM nodes) + composite-only GPU transform handles -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="tce-timeline"
  dir="ltr"
  role="group"
  aria-label="Clip Editor Timeline"
  onmousedown={(e) => beginDrag('scrub', e)}
>
  <div class="tce-timeline-range" bind:this={rangeEl}>
    <div
      bind:this={playheadEl}
      id="clip-editor-thumb"
      class="tce-playhead"
      role="button"
      tabindex="0"
      aria-label="Clip Current Time"
    ></div>

    <!-- Composite-only center highlight bar (scaled via scaleX, never mutates layout width!) -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      bind:this={bodyBarEl}
      class="tce-trim-bar-layer"
      role="slider"
      tabindex="0"
      aria-label="Clip Editor Slider"
      aria-valuemin="0"
      aria-valuemax="90"
      aria-valuenow="60"
      onmousedown={(e) => beginDrag('body', e)}
    ></div>

    <!-- Composite-only floating popover (contain: strict -> zero parent layout invalidation!) -->
    <div bind:this={popoverEl} class="tce-popover-abs" aria-live="polite" aria-atomic="true">
      <strong bind:this={popoverLenEl}>30.0 / 60s</strong>
      <span bind:this={popoverRangeEl}>01:00 - 01:30</span>
    </div>

    <!-- Left & Right Handles (composite-only translate3d) -->
    <div
      bind:this={leftHandleEl}
      class="tce-trim-handle-abs tce-trim-handle--left"
      role="slider"
      tabindex="0"
      aria-label="Clip Start Time"
      aria-valuemin="0"
      aria-valuemax="90"
      aria-valuenow="60"
      onmousedown={(e) => beginDrag('left', e)}
    >
      <div class="tce-trim-bar"></div>
    </div>

    <div
      bind:this={rightHandleEl}
      class="tce-trim-handle-abs tce-trim-handle--right"
      role="slider"
      tabindex="0"
      aria-label="Clip End Time"
      aria-valuemin="0"
      aria-valuemax="90"
      aria-valuenow="90"
      onmousedown={(e) => beginDrag('right', e)}
    >
      <div class="tce-trim-bar"></div>
    </div>
  </div>
</div>
