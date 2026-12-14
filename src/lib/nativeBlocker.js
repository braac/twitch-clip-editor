/**
 * Native Twitch Clip Editor Chunk Blocker (`@run-at document-start`)
 * Prevents Twitch from fetching its slow native Clip Editor JS & CSS chunks
 * (ClipEditorPopupPortal, caption-editor, title-overlay, create) over the network.
 */

const BLOCKED_CLIP_ASSET_RE =
  /assets\/features\.clip-editor\.(clip-editor-popup|components\.create|components\.common\.(caption-editor|title-overlay))/i;

const blockedUrls = [];

function getNodeAssetUrl(node) {
  if (!node || node.nodeType !== 1) return null;
  const tag = node.tagName;
  if (tag === 'SCRIPT') return node.src || node.getAttribute?.('src') || null;
  if (tag === 'LINK') return node.href || node.getAttribute?.('href') || null;
  return null;
}

function shouldBlockNode(node) {
  const url = getNodeAssetUrl(node);
  return Boolean(url && BLOCKED_CLIP_ASSET_RE.test(url));
}

function blockNode(node) {
  const url = getNodeAssetUrl(node);
  blockedUrls.push(url);
  // Neutralize URL and resolve asynchronously so webpack doesn't hang waiting on the tag
  if (node.tagName === 'SCRIPT') {
    node.removeAttribute('src');
    queueMicrotask(() => node.onerror?.(new Event('error')));
  } else if (node.tagName === 'LINK') {
    node.removeAttribute('href');
    queueMicrotask(() => node.onload?.(new Event('load')));
  }
  return node;
}

export function installNativeClipAssetBlocker(targetWindow = window) {
  if (targetWindow.__TCE_BLOCKER_INSTALLED__) return;
  targetWindow.__TCE_BLOCKER_INSTALLED__ = true;
  targetWindow.__TCE_BLOCKED_ASSETS__ = blockedUrls;

  const NodeProto = targetWindow.Node.prototype;
  const origAppendChild = NodeProto.appendChild;
  const origInsertBefore = NodeProto.insertBefore;

  NodeProto.appendChild = function patchedAppendChild(child) {
    if (shouldBlockNode(child)) return blockNode(child);
    return origAppendChild.call(this, child);
  };

  NodeProto.insertBefore = function patchedInsertBefore(newNode, refNode) {
    if (shouldBlockNode(newNode)) return blockNode(newNode);
    return origInsertBefore.call(this, newNode, refNode);
  };
}
