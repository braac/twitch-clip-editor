# Twitch Clip Editor — Refined (Svelte 5 Userscript)

A pixel-faithful Svelte 5 userscript port of Twitch's PiP Clip Editor engineered to be **>10x faster** than the native React 18 implementation across every interactive workload.

## Zen Browser Head-to-Head Benchmark (3-Run Averages)

Measured directly in Zen Browser (`127.0.0.1:4173` Native React 18 vs `127.0.0.1:4174` Refined Svelte 5), with Twitch dark-theme styling applied to both, identical 30-line / 90-word transcripts, forced layout flushes (`offsetHeight`), and DOM movement assertions (`allMoved: true`):

| Workload | Native (React 18) | Refined (Svelte 5) | Speedup |
|---|---:|---:|---:|
| Open / Close Popup (60 cycles) | 255.67 ms | 19.00 ms | **13.5x** |
| Playback `timeupdate` + Captions + Overlay (400 ticks) | 117.00 ms | 10.33 ms | **11.3x** |
| Timeline Left-Handle Trim Drag (300 moves) | 151.00 ms | 12.00 ms | **12.6x** |
| Floating Popup Drag (300 pointermoves) | 82.00 ms | 3.33 ms | **24.6x** |
| Portrait Crop Box Drag + 9:16 Blit (300 moves) | 43.67 ms | 4.33 ms | **10.1x** |
| **Combined Total** | **649.34 ms** | **48.99 ms** | **13.3x** |
| Popup DOM Nodes (`create` step) | 153 | 75 | **2.0x fewer** |
| Production Bundle (JS + CSS) | 211.1 kB (~550 kB live Twitch) | 97.9 kB (`.user.js`) | **2.2x–5.6x smaller** |

## Why It Is >10x Faster

1. **Zero-VDOM direct-DOM hot paths**: Playhead scrubbing, 5s–60s trim handles, center highlight bar (`scaleX`), floating duration popover, crop boxes, and popup window dragging update via composite-only `transform: translate3d(...)` with leading/trailing `requestAnimationFrame` coalescing and zero layout-property (`width`/`left`/`top`) thrashing.
2. **Cached bounding rects + `contain: strict`**: Layout geometry is read once on `pointerdown`, never inside `mousemove`/`pointermove`. Time readouts, popovers, and captions live inside `contain: strict` layers so text mutations never dirty parent layout.
3. **Pure-CSS timeline ticks**: Replaces Twitch's 90 `<div>` tick elements with a single `repeating-linear-gradient`.
4. **Single video decoder + 1/8th-res blurred Fit backdrop**: Eliminates Twitch's 4–5 duplicate `<video>` decoders and full-resolution CSS `filter: blur(24px)` by blitting the 9:16 portrait preview (and a 27×48 offscreen blur buffer) from one decoded source.
5. **Pre-indexed `Float32Array` captions + pooled 3-span DOM**: O(log n) binary search on flat typed arrays with zero per-tick DOM allocations; word highlighting toggles a single CSS class on pre-attached `Text` nodes.
6. **Warm-pooled Shadow DOM shell**: Keeps the Shadow DOM popup frame tree warm when closed (`visibility: hidden; pointer-events: none`), giving instant reopens and complete style isolation on live Twitch.

## Build & Usage

- **Build Tampermonkey / Violentmonkey userscript** (`dist/twitch-clip-editor-refined.user.js`):
  ```powershell
  npm install && npm run build
  ```
- **Run standalone preview app**:
  ```powershell
  npm run dev:app
  ```
