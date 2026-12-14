<script>
  import { onMount } from 'svelte';
  import { buildSignedDownloadUrl } from '../lib/twitchBridge.js';
  import { createAdaptivePoller } from '../lib/asyncPoll.js';

  let { controller, gqlClient = null, onReedit, onDelete, onToast } = $props();

  let statusText = $state('Saving Clip...');
  let complete = $state(false);
  let hasError = $state(false);
  let copied = $state(false);
  let renderedClip = $state(null);
  let sourceAsset = $state(null);
  let portraitAsset = $state(null);

  onMount(() => {
    let disposed = false;

    // Standalone preview mode (no live Twitch Apollo client): complete on CSS transition/demo completion
    if (!gqlClient || !controller.state.clipSlug) {
      statusText = 'Processing preview...';
      const demoDone = setTimeout(() => {
        if (disposed) return;
        statusText = 'Completed';
        complete = true;
        onToast?.('Clip created!');
      }, 1500);
      return () => {
        disposed = true;
        clearTimeout(demoDone);
      };
    }

    // Live Twitch: Twitch exposes no push/Hermes subscription for clip render state,
    // so use sequential, visibilitychange-aware polling on ShareClipRenderStatus.
    const slug = controller.state.clipSlug;
    const poller = createAdaptivePoller({
      intervalMs: 1000,
      immediate: true,
      async task() {
        if (disposed) return false;
        const res = await gqlClient.query('ShareClipRenderStatus', { slug });
        const clip = res?.data?.clip;
        if (!clip || disposed) return true;
        renderedClip = clip;

        if (clip.isCatalogDetected) {
          hasError = true;
          statusText = 'Clip could not be created due to copyrighted audio';
          return false;
        }

        const assets = clip.assets || [];
        const src = assets.find((a) => (a.aspectRatio ?? 1.77) >= 1) || assets[0] || null;
        const port = assets.find((a) => (a.aspectRatio ?? 1.77) < 1) || null;
        sourceAsset = src;
        portraitAsset = port;
        if (src?.id) controller.state.sourceAssetID = src.id;

        if (src?.creationState === 'CREATED') {
          statusText = 'Completed';
          complete = true;
          onToast?.('Clip created!');
          return false;
        }
        if (src?.creationState === 'FAILED') {
          hasError = true;
          statusText = 'Error rendering clip';
          return false;
        }
        if (src?.creationState === 'IN_PROGRESS') {
          statusText = 'Rendering clip...';
        }
        return true;
      },
    });

    return () => {
      disposed = true;
      poller.stop();
    };
  });

  function copyLink() {
    const slug = controller.state.clipSlug || 'RefinedClipSlug';
    const url = renderedClip?.url || `https://www.twitch.tv/${controller.state.broadcasterLogin}/clip/${slug}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    copied = true;
    onToast?.('Clip link copied!');
  }

  function downloadAsset(kind) {
    const asset = kind === 'portrait' ? portraitAsset : sourceAsset;
    const url = buildSignedDownloadUrl(asset, renderedClip);
    if (url) {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.click();
    } else {
      onToast?.(gqlClient ? 'Asset still processing...' : `Downloading ${kind} MP4...`);
    }
  }

  async function handleDelete() {
    if (gqlClient && controller.state.clipSlug) {
      try {
        await gqlClient.mutate('Clips_DeleteClips', {
          input: { slugs: [controller.state.clipSlug] },
        });
        onToast?.('Clip deleted');
      } catch {
        onToast?.('Failed to delete clip');
        return;
      }
    }
    onDelete?.();
  }
</script>

<div class="tce-section">
  <h3 style="margin:6px 0 0;font-size:15px">{controller.state.clipTitle}</h3>

  {#if !complete}
    <div class="tce-progress-card">
      <div class="tce-label-row">
        <span>{statusText}</span>
        <span>{hasError ? 'Stopped' : 'Processing'}</span>
      </div>
      <div class="tce-progress-track">
        <div
          class={`tce-progress-fill ${hasError ? 'tce-progress-fill--error' : 'tce-progress-fill--running'}`}
        ></div>
      </div>
    </div>
  {:else}
    <div class="tce-row" style="margin-top:8px">
      <button
        type="button"
        class={`tce-btn ${copied ? 'tce-btn--copied' : ''}`}
        onclick={copyLink}
        onanimationend={() => { copied = false; }}
      >
        {copied ? 'Copied!' : 'Copy Link'}
      </button>
      <button type="button" class="tce-btn tce-yt" onclick={() => onToast?.('Open Clip Manager to export to YouTube')}>YouTube</button>
      <span class="tce-tt-wrap">
        <button type="button" class="tce-btn" onclick={() => onToast?.('Open Clip Manager to export to TikTok')}>TikTok</button>
      </span>
      <button type="button" class="tce-btn tce-ig" onclick={() => onToast?.('Open Clip Manager to export to Instagram')}>Instagram</button>
      <button type="button" class="tce-btn tce-sc" onclick={() => onToast?.('Open Clip Manager to export to Snapchat')}>Snapchat</button>
      <button type="button" class="tce-btn" onclick={() => downloadAsset('landscape')}>Download 16:9</button>
      {#if portraitAsset || !gqlClient}
        <button type="button" class="tce-btn" onclick={() => downloadAsset('portrait')}>Download 9:16</button>
      {/if}
      <button type="button" class="tce-btn" onclick={() => onReedit?.()}>Edit</button>
      <button type="button" class="tce-btn" style="color:#ff8280" onclick={handleDelete}>Delete</button>
    </div>
  {/if}
</div>
