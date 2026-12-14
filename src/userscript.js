/**
 * Tampermonkey / Violentmonkey Userscript Entry (`@run-at document-start`)
 *
 * 1. Immediately blocks Twitch from fetching its slow native Clip Editor JS/CSS chunks.
 * 2. Intercepts clicks on Twitch's Clip button & Alt+X shortcut (capture phase).
 * 3. Mounts the ultra-fast Svelte 5 Clip Editor in a warm-pooled Shadow DOM host and
 *    routes CreateRawMedia / GetRawMedia / CreateClipFromRawMedia / ShareClipRenderStatus
 *    / EditClipMedia / DeleteClips through Twitch's live Apollo client (with full auth +
 *    KPSDK Client-Integrity tokens).
 */

import { mount } from 'svelte';
import ClipEditorPopup from './components/ClipEditorPopup.svelte';
import { createClipController } from './lib/clipController.js';
import { installNativeClipAssetBlocker } from './lib/nativeBlocker.js';
import { createTwitchApolloBridge, readTwitchPlayerContext, readStreamTitle } from './lib/twitchBridge.js';
import { createAdaptivePoller } from './lib/asyncPoll.js';
import editorCss from './styles/clip-editor.css?inline';

// Access real page window under Tampermonkey/Violentmonkey sandbox
const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

// 1. Block native Clip Editor JS/CSS chunk fetches right at document-start
installNativeClipAssetBlocker(pageWin);

let shadowHost = null;
let shadowRoot = null;
let popupInstance = null;
let isPopupOpen = false;
let activeController = null;
let activePrevMuted = false;
let activeSetMuted = null;
let activeRawMediaPoller = null;

function ensureShadowRoot() {
  if (shadowRoot) return shadowRoot;
  shadowHost = document.createElement('div');
  shadowHost.id = 'twitch-clip-editor-refined-host';
  shadowHost.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483640;';
  shadowRoot = shadowHost.attachShadow({ mode: 'open' });

  const styleEl = document.createElement('style');
  styleEl.textContent = `${editorCss}\n.tce-popup { pointer-events: auto; }`;
  shadowRoot.appendChild(styleEl);

  const mountEl = document.createElement('div');
  mountEl.id = 'tce-mount';
  shadowRoot.appendChild(mountEl);

  document.body.appendChild(shadowHost);
  return shadowRoot;
}

function stopRawMediaPolling() {
  if (activeRawMediaPoller) {
    activeRawMediaPoller.stop();
    activeRawMediaPoller = null;
  }
}

function closeEditor() {
  if (!isPopupOpen) return;
  isPopupOpen = false;
  stopRawMediaPolling();
  popupInstance?.setVisible?.(false);
  if (shadowHost) {
    shadowHost.style.visibility = 'hidden';
    shadowHost.style.pointerEvents = 'none';
  }
  activeSetMuted?.(activePrevMuted);
}

function selectBestRendition(assets) {
  const landscape = assets?.find((a) => (a.aspectRatio ?? 1.77) >= 1) || assets?.[0];
  const renditions = landscape?.renditions || [];
  if (!renditions.length) return null;
  // Prefer AVC (H.264) if HEVC isn't supported, highest height first
  const avc = renditions.filter((r) => r.videoCodec !== 'HEVC');
  const pool = avc.length ? avc : renditions;
  return [...pool].sort((a, b) => (b.height ?? 0) - (a.height ?? 0))[0];
}

async function openRefinedClipEditor() {
  if (isPopupOpen) return;

  const ctx = readTwitchPlayerContext(pageWin);
  // Respect Twitch's own permission flag if present and disallowed
  if (ctx?.canCreateClip && ctx.canCreateClip.isAllowed === false) return;

  const resolvedCtx = ctx || {
    broadcasterLogin: pageWin.location.pathname.split('/')[1] || '',
    broadcastID: null,
    vodID: null,
    streamTitle: readStreamTitle(pageWin),
    offsetSeconds: 0,
    volume: 0.75,
    muted: false,
    setMuted: null,
  };

  activePrevMuted = resolvedCtx.muted;
  activeSetMuted = resolvedCtx.setMuted;
  isPopupOpen = true;

  const gql = createTwitchApolloBridge(pageWin);
  const root = ensureShadowRoot();
  shadowHost.style.visibility = 'visible';

  if (!popupInstance) {
    activeController = createClipController({
      broadcasterLogin: resolvedCtx.broadcasterLogin,
      broadcasterDisplayName: resolvedCtx.broadcasterLogin,
      initialTitle: resolvedCtx.streamTitle || '',
      initialVolume: activePrevMuted ? 0 : resolvedCtx.volume,
    });
    popupInstance = mount(ClipEditorPopup, {
      target: root.getElementById('tce-mount'),
      props: {
        controller: activeController,
        gqlClient: gql,
        visible: true,
        onClose: closeEditor,
        onOpenNewTab: () => {
          const params = new URLSearchParams();
          if (resolvedCtx.offsetSeconds != null) params.set('offsetSeconds', String(resolvedCtx.offsetSeconds));
          if (resolvedCtx.broadcastID) params.set('broadcastID', resolvedCtx.broadcastID);
          if (resolvedCtx.broadcasterLogin) params.set('broadcasterLogin', resolvedCtx.broadcasterLogin);
          if (resolvedCtx.vodID) params.set('vodID', resolvedCtx.vodID);
          window.open(`https://clips.twitch.tv/create?${params.toString()}`, '_blank');
          closeEditor();
        },
      },
    });
  } else {
    activeController.state.broadcasterLogin = resolvedCtx.broadcasterLogin;
    activeController.state.broadcasterDisplayName = resolvedCtx.broadcasterLogin;
    activeController.state.clipTitle = resolvedCtx.streamTitle || '';
    activeController.state.volume = activePrevMuted ? 0 : resolvedCtx.volume;
    activeController.state.clipSlug = null;
    activeController.state.rawMediaID = null;
    activeController.setCaptionsEnabled(false);
    activeController.setTranscript(null, 'PENDING');
    popupInstance.setVisible?.(true);
    popupInstance.resetForSession();
  }

  // Trigger real CreateRawMedia + 1s GetRawMedia polling on live Twitch
  // (continues polling up to 10s after CREATED while server-side transcription is PENDING)
  if (resolvedCtx.broadcastID || resolvedCtx.vodID) {
    stopRawMediaPolling();
    activeController.setTranscriptionStatus('PENDING');
    popupInstance.setLoadingMedia(true);
    try {
      const res = await gql.mutate('CreateRawMedia', {
        input: {
          vodID: resolvedCtx.vodID,
          broadcastID: resolvedCtx.vodID ? null : resolvedCtx.broadcastID,
          offsetSeconds: resolvedCtx.offsetSeconds,
        },
      });
      const rm = res?.data?.createRawMedia?.rawMedia;
      if (!rm) {
        popupInstance.setLoadingMedia(false);
        return;
      }

      let mediaApplied = false;

      const applyMedia = (media) => {
        mediaApplied = true;
        const best = selectBestRendition(media.assets);
        const fallbackUrl = media.renditions?.[0]?.sourceURL;
        popupInstance.setMediaReady({
          rawMediaID: media.id,
          sourceURL: best?.sourceURL || fallbackUrl || '',
          duration: best?.duration || 90,
          suggestedCropping: media.suggestedCropping,
          transcription: media.transcription,
        });
        resolvedCtx.setMuted?.(true);
      };

      const startPolling = (id, withTranscriptionDeadline = false) => {
        stopRawMediaPolling();
        activeRawMediaPoller = createAdaptivePoller({
          intervalMs: 1000,
          immediate: false,
          async task() {
            if (!isPopupOpen) return false;
            const pollRes = await gql.query('GetRawMedia', { id });
            const next = pollRes?.data?.rawMedia;
            if (!next || !isPopupOpen) return true;

            if (!mediaApplied) {
              if (next.status === 'CREATED') {
                applyMedia(next);
                if (next.transcription?.status === 'PENDING') {
                  activeRawMediaPoller?.setDeadline(10_000, () => {
                    popupInstance?.setTranscription?.({ status: 'TIMED_OUT', data: null });
                  });
                  return true;
                }
                return false;
              }
              if (next.status === 'FAILED') {
                popupInstance.setLoadingMedia(false);
                return false;
              }
              return true;
            }

            if (next.transcription?.status !== 'PENDING') {
              popupInstance?.setTranscription?.(next.transcription || { status: 'COMPLETE', data: null });
              return false;
            }
            return true;
          },
        });
        if (withTranscriptionDeadline) {
          activeRawMediaPoller.setDeadline(10_000, () => {
            popupInstance?.setTranscription?.({ status: 'TIMED_OUT', data: null });
          });
        }
      };

      if (rm.status === 'CREATED') {
        applyMedia(rm);
        if (rm.transcription?.status === 'PENDING' && rm.id) {
          startPolling(rm.id, true);
        }
      } else if (rm.status === 'CREATING' && rm.id) {
        startPolling(rm.id, false);
      } else {
        popupInstance.setLoadingMedia(false);
      }
    } catch (err) {
      popupInstance.setLoadingMedia(false);
      console.error('[Twitch Clip Editor Refined] CreateRawMedia failed:', err);
    }
  }
}

// 2. Capture-phase interception of Twitch's Clip button & Alt+X shortcut (runs before React & Mousetrap)
window.addEventListener(
  'click',
  (e) => {
    const btn = e.target?.closest?.('button[aria-label^="Clip ("]');
    if (!btn) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    openRefinedClipEditor();
  },
  true,
);

window.addEventListener(
  'keydown',
  (e) => {
    if (e.altKey && e.key.toLowerCase() === 'x') {
      e.preventDefault();
      e.stopImmediatePropagation();
      openRefinedClipEditor();
    }
  },
  true,
);
