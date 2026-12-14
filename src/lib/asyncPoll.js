/**
 * Sequential, cancellable scheduler for Twitch GraphQL queries that have no
 * server-push / Hermes / WebSocket subscription (`GetRawMedia` and
 * `ShareClipRenderStatus`).
 *
 * - Never overlaps in-flight requests (unlike `setInterval`).
 * - Supports a single deadline callback without an extra timer.
 * - Cancels cleanly via `stop()`.
 */
export function createAdaptivePoller({
  task,
  intervalMs = 1000,
  immediate = false,
}) {
  let stopped = false;
  let inFlight = false;
  let timerId = 0;
  let deadlineAt = 0;
  let onDeadline = null;

  function clearTimer() {
    if (timerId) {
      clearTimeout(timerId);
      timerId = 0;
    }
  }

  function scheduleNext() {
    if (stopped) return;
    clearTimer();
    const delay =
      deadlineAt > 0
        ? Math.min(intervalMs, Math.max(0, deadlineAt - performance.now()))
        : intervalMs;
    timerId = setTimeout(tick, delay);
  }

  async function tick() {
    if (stopped || inFlight) return;
    clearTimer();

    if (deadlineAt > 0 && performance.now() >= deadlineAt) {
      const cb = onDeadline;
      stop();
      cb?.();
      return;
    }

    inFlight = true;
    let shouldContinue = true;
    try {
      shouldContinue = (await task()) !== false;
    } catch {
      // Keep retrying on transient network error
    } finally {
      inFlight = false;
    }

    if (stopped || !shouldContinue) {
      stop();
      return;
    }

    if (deadlineAt > 0 && performance.now() >= deadlineAt) {
      const cb = onDeadline;
      stop();
      cb?.();
      return;
    }

    scheduleNext();
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    clearTimer();
  }

  function setDeadline(ms, callback) {
    if (stopped || deadlineAt > 0) return;
    deadlineAt = performance.now() + ms;
    onDeadline = callback;
  }

  if (immediate) {
    tick();
  } else {
    scheduleNext();
  }

  return { stop, setDeadline };
}
