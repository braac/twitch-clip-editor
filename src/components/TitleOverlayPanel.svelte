<script>
  import {
    OVERLAY_FONTS,
    TEXT_COLORS,
    HIGHLIGHT_ORDER,
    resolveHighlightHex,
    stripEmojisAndClampText,
    formatMMSS,
  } from '../lib/format.js';

  let { controller } = $props();

  let text = $state(controller.state.overlay.text);
  let font = $state(controller.state.overlay.font);
  let color = $state(controller.state.overlay.color);
  let highlight = $state(controller.state.overlay.highlight);
  let emojiHint = $state(false);
  let timingLabel = $state(
    `${formatMMSS(controller.state.overlay.startOffset)} – ${formatMMSS(controller.state.overlay.endOffset)}`,
  );

  function commit() {
    const ov = controller.state.overlay;
    ov.text = text;
    ov.font = font;
    ov.color = color;
    ov.highlight = highlight;
    controller.notifyOverlay();
  }

  function setPreset(durSec) {
    const st = controller.state;
    st.overlay.startOffset = st.startOffset;
    st.overlay.endOffset =
      durSec === Infinity ? st.endOffset : Math.min(st.endOffset, st.startOffset + durSec);
    timingLabel = `${formatMMSS(st.overlay.startOffset)} – ${formatMMSS(st.overlay.endOffset)}`;
    controller.notifyOverlay();
  }
</script>

<div class="tce-section" style="margin-top:0;gap:6px" role="group" aria-label="Title overlay settings">
  <div class="tce-row" style="flex-wrap:nowrap">
    <input
      id="tce-ov-text"
      class="tce-input"
      style="flex:1;padding:6px 8px"
      maxlength="50"
      placeholder="Add title overlay (preview only — not saved server-side yet)..."
      value={text}
      oninput={(e) => {
        const res = stripEmojisAndClampText(e.currentTarget.value);
        emojiHint = res.removedEmoji;
        text = res.text;
        commit();
      }}
    />
    <button type="button" class="tce-btn" onclick={() => setPreset(Infinity)}>Full</button>
    <button type="button" class="tce-btn" onclick={() => setPreset(5)}>First 5s</button>
    <span class="tce-help" style="white-space:nowrap">{timingLabel} · {text.length}/50</span>
  </div>
  {#if emojiHint}
    <p class="tce-help" role="status">Emojis are not supported in title overlays.</p>
  {/if}

  <div class="tce-row" style="gap:12px">
    <div class="tce-row" style="gap:4px">
      {#each OVERLAY_FONTS as f (f.id)}
        <button
          type="button"
          class={`tce-btn tce-font-chip ${font === f.id ? 'tce-font-chip--active' : ''}`}
          style={`padding:3px 8px;font-family:${f.family};font-weight:${f.weight}`}
          onclick={() => {
            font = f.id;
            commit();
          }}
        >Aa</button>
      {/each}
    </div>

    <div class="tce-row" style="gap:4px">
      {#each Object.entries(TEXT_COLORS) as [key, hex]}
        <button
          type="button"
          class={`tce-swatch ${color === key ? 'tce-swatch--active' : ''}`}
          aria-label={key}
          onclick={() => {
            color = key;
            commit();
          }}
        >
          <span class="tce-swatch-dot" style={`background:${hex}`}></span>
        </button>
      {/each}
    </div>

    <div class="tce-row" style="gap:4px">
      {#each HIGHLIGHT_ORDER as key}
        {@const hex = resolveHighlightHex(key, color, controller.state.creatorColorHex)}
        <button
          type="button"
          class={`tce-swatch ${highlight === key ? 'tce-swatch--active' : ''}`}
          title={key}
          onclick={() => {
            highlight = key;
            commit();
          }}
        >
          {#if hex}
            <span class="tce-swatch-dot" style={`background:${hex}`}></span>
          {:else}
            <span class="tce-swatch-dot" style="background:linear-gradient(45deg,#333 45%,#f44 50%,#333 55%)"></span>
          {/if}
        </button>
      {/each}
    </div>
  </div>
</div>
