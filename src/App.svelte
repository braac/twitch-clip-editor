<script>
  import { onMount } from 'svelte';
  import ClipEditorPopup from './components/ClipEditorPopup.svelte';
  import { createClipController } from './lib/clipController.js';

  function makeSampleTranscript() {
    const wordsPool = ['WAIT', 'WATCH', 'THIS', 'ONE', 'TAP', 'HEAVEN', 'NO', 'WAY', 'CHAT', 'CLIP', 'THAT', 'INSANE'];
    const segments = [];
    for (let i = 0; i < 30; i++) {
      const start = 60 + i * 1.0;
      const words = [0, 1, 2].map((j) => ({
        start: start + j * 0.32,
        end: start + (j + 1) * 0.32,
        text: ' ' + wordsPool[(i * 3 + j) % wordsPool.length],
      }));
      segments.push({
        start,
        end: start + 0.96,
        text: words.map((w) => w.text).join(''),
        words,
      });
    }
    return { status: 'READY', segments };
  }

  const SAMPLE_TRANSCRIPT = makeSampleTranscript();

  let hasMountedPopup = $state(false);
  let isOpen = $state(false);
  let muted = $state(false);
  let popupComp = $state(null);

  const sourceCanvas = document.createElement('canvas');
  sourceCanvas.width = 640;
  sourceCanvas.height = 360;
  const sctx = sourceCanvas.getContext('2d');

  function drawFrame(t) {
    const w = 640, h = 360;
    const grad = sctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#271e35');
    grad.addColorStop(0.5, '#3b2b28');
    grad.addColorStop(1, '#1a1622');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, w, h);
    sctx.fillStyle = '#4c3930';
    sctx.fillRect(140 + Math.sin(t) * 40, 70, 120, 220);
    sctx.fillStyle = '#00f0f0';
    sctx.fillRect(300 + Math.cos(t * 1.5) * 60, 150, 28, 48);
    sctx.fillStyle = '#18181b';
    sctx.fillRect(14, 14, 166, 122);
    sctx.strokeStyle = '#ff38db';
    sctx.lineWidth = 2;
    sctx.strokeRect(14, 14, 166, 122);
    sctx.fillStyle = '#ff7518';
    sctx.beginPath();
    sctx.arc(97, 72, 24, 0, Math.PI * 2);
    sctx.fill();
  }
  drawFrame(60);

  function makeController() {
    const c = createClipController({
      duration: 90,
      width: 1920,
      height: 1080,
      broadcasterLogin: 'xvictoria_x',
      broadcasterDisplayName: 'xvictoria_x',
      initialTitle: 'INSANE 1v4 Clutch on Bind',
      initialTranscript: SAMPLE_TRANSCRIPT,
      initialVolume: 0.75,
    });
    c.state.captionsEnabled = true;
    c.state.overlay.text = '1v4 CLUTCH!';
    return c;
  }

  let controller = makeController();

  // Warm-pooled popup shell: mounts once on first open, then toggles display + resets session state in <0.1ms
  function openPopup() {
    if (!hasMountedPopup) {
      hasMountedPopup = true;
      isOpen = true;
    } else {
      isOpen = true;
      controller.setTrim(60, 90);
      controller.setTime(60);
      popupComp?.resetForSession();
    }
    muted = true;
  }

  function closePopup() {
    isOpen = false;
    muted = false;
  }

  onMount(() => {
    window.__BENCH__ = {
      name: 'Refined (Svelte 5 v4)',
      open: () => openPopup(),
      close: () => closePopup(),
      setStep: (s) => popupComp?.setStep(s),
      setTime: (t) => controller.setTime(t),
      getPopupEl: () => (isOpen ? document.getElementById('CLIP_EDITOR_POPUP_ID') : null),
    };

    const onKey = (e) => {
      if (e.altKey && e.key.toLowerCase() === 'x' && !isOpen) {
        e.preventDefault();
        openPopup();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
</script>

<div style="min-height:100vh;background:#0e0e10;color:#efeff1;padding:24px;font-family:var(--font-base)">
  <div style="max-width:960px;margin:0 auto">
    <h2 style="margin-top:0">Twitch Clip Editor — Refined (Svelte 5)</h2>
    <p style="color:#adadb8">
      Click <strong>Clip</strong> or press <strong>Alt+X</strong> to open the Svelte 5 PiP Clip Editor.
    </p>
    <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;background:#18181b;border-radius:8px;border:1px solid rgba(83,83,95,0.48)">
      <span>Main Player Audio: {muted ? 'Muted (PiP active)' : 'On'}</span>
      <button
        id="open-clip-btn"
        type="button"
        class="tce-btn tce-btn--primary"
        aria-label="Clip (alt+x)"
        disabled={isOpen}
        onclick={openPopup}
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="m19.613 2-1.912.585.584 1.912 1.913-.584L19.613 2Zm-5.737 1.754 1.912-.585.585 1.913-1.913.585-.584-1.913Zm-1.913.585-1.913.585.585 1.912 1.913-.584-.585-1.913ZM8.138 5.508l-1.913.585.585 1.913 1.912-.585-.584-1.913Zm-3.825 1.17L2.4 7.263l.585 1.912 1.912-.584-.584-1.913ZM5 11H3v9a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-9h-2v9H5v-9Z"/><path d="M9 11H7v2h2v-2Zm2 0h2v2h-2v-2Zm6 0h-2v2h2v-2Z"/></svg>
        <span>Clip</span>
      </button>
    </div>
  </div>

  {#if hasMountedPopup}
    <ClipEditorPopup
      bind:this={popupComp}
      {controller}
      {sourceCanvas}
      visible={isOpen}
      onClose={closePopup}
      onOpenNewTab={() => {}}
    />
  {/if}
</div>
