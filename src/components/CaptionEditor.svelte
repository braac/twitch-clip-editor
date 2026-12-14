<script>
  import { onMount } from 'svelte';
  import { formatMMSS } from '../lib/format.js';

  let { controller } = $props();

  let captionsOn = $state(controller.state.captionsEnabled);
  let activeLine = $state(controller.state.captionHit.lineIdx);
  let lines = $state(controller.state.transcriptIndex.lines);
  let trStatus = $state(controller.state.transcriptionStatus);
  let clipStart = $state(controller.state.startOffset);
  let clipEnd = $state(controller.state.endOffset);

  const visibleLines = $derived(
    lines.filter((l) => l.end >= clipStart && l.start <= clipEnd),
  );

  onMount(() => {
    const offCap = controller.onCaption((lineIdx) => {
      activeLine = lineIdx;
    });
    const offTr = controller.onTranscript((idx, status) => {
      lines = idx.lines;
      trStatus = status;
    });
    const offTrim = controller.onTrim((s, e) => {
      clipStart = s;
      clipEnd = e;
    });
    return () => {
      offCap();
      offTr();
      offTrim();
    };
  });
</script>

<div class="tce-cap-panel" role="tabpanel" aria-label="Edit Captions">
  <div class="tce-row">
    <label class="tce-row" style="cursor:pointer">
      <input
        type="checkbox"
        checked={captionsOn}
        disabled={trStatus === 'PENDING' || lines.length === 0}
        onchange={(e) => {
          captionsOn = e.currentTarget.checked;
          controller.setCaptionsEnabled(captionsOn);
        }}
      />
      <strong>Show Captions on Clip</strong>
    </label>
    <span class="tce-help">
      {#if trStatus === 'PENDING'}
        Generating server-side captions from Twitch…
      {:else if visibleLines.length > 0}
        Click row to seek · Word edits save on channels you own/edit
      {:else if lines.length > 0}
        No captions inside the selected trim range
      {:else if trStatus === 'TIMED_OUT' || trStatus === 'FAILED'}
        Captions unavailable for this clip
      {:else}
        No speech detected in this clip
      {/if}
    </span>
  </div>

  {#if visibleLines.length > 0}
    <div class="tce-cap-grid">
      {#each visibleLines as line (line.index)}
        <!-- svelte-ignore a11y_click_events_have_key_events a11y_no_static_element_interactions -->
        <div
          class={`tce-cap-row ${activeLine === line.index ? 'tce-cap-row--active' : ''}`}
          onclick={() => controller.seek(line.start)}
        >
          <span class="tce-help" style="font-variant-numeric:tabular-nums;flex-shrink:0">
            {formatMMSS(Math.max(0, line.start - clipStart))} - {formatMMSS(Math.max(0, line.end - clipStart))}
          </span>
          <div class="tce-row" style="gap:6px">
            {#each line.words as word}
              <input
                type="text"
                class="tce-cap-input"
                value={word.text}
                size={Math.max(2, word.text.length)}
                spellcheck="false"
                onclick={(e) => e.stopPropagation()}
                oninput={(e) => {
                  word.text = e.currentTarget.value;
                  e.currentTarget.size = Math.max(2, word.text.length);
                  if (!captionsOn) {
                    captionsOn = true;
                    controller.setCaptionsEnabled(true, true);
                  } else {
                    controller.notifyCaptionEdit();
                  }
                }}
              />
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>
