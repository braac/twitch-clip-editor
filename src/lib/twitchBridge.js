/**
 * Live Twitch Bridge & Authenticated Apollo GraphQL Client
 *
 * - Discovers Twitch's live ApolloClient in ~5 React fiber hops from #root (0.01ms,
 *   no hardcoded webpack module IDs), automatically inheriting Twitch's Client-ID,
 *   OAuth, and KPSDK Client-Integrity tokens.
 * - Uses compact pre-structured GraphQL DocumentNode ASTs matching Twitch's exact schema
 *   (zero graphql-parser bundle overhead).
 * - Reads live channel/broadcast metadata & real SEGMENT_METADATA `streamOffset` from
 *   the Clip button's React fiber.
 */

import { sanitizeClipTitle } from './format.js';

// -----------------------------------------------------------------------------
// Compact GraphQL DocumentNode AST Helpers
// -----------------------------------------------------------------------------
const N = (value) => ({ kind: 'Name', value });
const V = (name) => ({ kind: 'Variable', name: N(name) });
const T = (name, nonNull = false) =>
  nonNull
    ? { kind: 'NonNullType', type: { kind: 'NamedType', name: N(name) } }
    : { kind: 'NamedType', name: N(name) };
const A = (name, value) => ({ kind: 'Argument', name: N(name), value });
const F = (name, selections = null, args = []) => ({
  kind: 'Field',
  name: N(name),
  arguments: args,
  directives: [],
  ...(selections ? { selectionSet: { kind: 'SelectionSet', selections } } : {}),
});
const VD = (name, typeName, nonNull = false) => ({
  kind: 'VariableDefinition',
  variable: V(name),
  type: T(typeName, nonNull),
  directives: [],
});
const DOC = (operation, name, varDefs, selections) => ({
  kind: 'Document',
  definitions: [
    {
      kind: 'OperationDefinition',
      operation,
      name: N(name),
      variableDefinitions: varDefs,
      directives: [],
      selectionSet: { kind: 'SelectionSet', selections },
    },
  ],
});

const CROP_RECT_FIELDS = [
  F('topLeft', [F('xPercentage'), F('yPercentage')]),
  F('bottomRight', [F('xPercentage'), F('yPercentage')]),
];

const SUGGESTED_CROPPING_FIELDS = [
  F('portraitClipLayout'),
  F('fullTemplateMetadata', [F('mainFrame', CROP_RECT_FIELDS)]),
  F('stackedTemplateMetadata', [
    F('topFrame', CROP_RECT_FIELDS),
    F('bottomFrame', CROP_RECT_FIELDS),
  ]),
];

const RAW_MEDIA_FIELDS = [
  F('id'),
  F('status'),
  F('aspectRatio'),
  F('assets', [
    F('id'),
    F('aspectRatio'),
    F('renditions', [
      F('bitrate'),
      F('codecs'),
      F('duration'),
      F('height'),
      F('width'),
      F('videoCodec'),
      F('frameRate'),
      F('quality'),
      F('sourceURL'),
    ]),
  ]),
  F('renditions', [F('sourceURL')]),
  F('suggestedCropping', SUGGESTED_CROPPING_FIELDS),
  F('transcription', [
    F('status'),
    F('data', [
      F('segments', [
        F('start'),
        F('end'),
        F('text'),
        F('words', [F('start'), F('end'), F('text')]),
      ]),
    ]),
  ]),
];

export const GQL_DOCS = {
  CreateRawMedia: DOC(
    'mutation',
    'CreateRawMedia',
    [VD('input', 'CreateRawMediaInput', true)],
    [
      F(
        'createRawMedia',
        [F('rawMedia', RAW_MEDIA_FIELDS), F('error', [F('code')])],
        [A('input', V('input'))],
      ),
    ],
  ),

  GetRawMedia: DOC(
    'query',
    'GetRawMedia',
    [VD('id', 'ID', true)],
    [F('rawMedia', RAW_MEDIA_FIELDS, [A('id', V('id'))])],
  ),

  ClipCreation_CreateClipFromRawMedia: DOC(
    'mutation',
    'ClipCreation_CreateClipFromRawMedia',
    [VD('input', 'CreateClipFromRawMediaInput', true)],
    [
      F(
        'createClipFromRawMedia',
        [F('clip', [F('id'), F('slug'), F('title')]), F('error')],
        [A('input', V('input'))],
      ),
    ],
  ),

  ClipEdit_EditClipMedia: DOC(
    'mutation',
    'ClipEdit_EditClipMedia',
    [VD('input', 'EditClipMediaInput', true)],
    [
      F(
        'editClipMedia',
        [F('clip', [F('id'), F('slug'), F('title')]), F('error')],
        [A('input', V('input'))],
      ),
    ],
  ),

  ShareClipRenderStatus: DOC(
    'query',
    'ShareClipRenderStatus',
    [VD('slug', 'ID', true)],
    [
      F(
        'clip',
        [
          F('id'),
          F('slug'),
          F('url'),
          F('title'),
          F('durationSeconds'),
          F('isCatalogDetected'),
          F('catalogCheckState'),
          F('broadcaster', [F('id'), F('login'), F('displayName'), F('primaryColorHex')]),
          F(
            'playbackAccessToken',
            [F('signature'), F('value')],
            [
              A('params', {
                kind: 'ObjectValue',
                fields: [
                  { kind: 'ObjectField', name: N('platform'), value: { kind: 'StringValue', value: 'web' } },
                  { kind: 'ObjectField', name: N('playerType'), value: { kind: 'StringValue', value: 'clips-download' } },
                ],
              }),
            ],
          ),
          F('assets', [
            F('id'),
            F('aspectRatio'),
            F('creationState'),
            F('downloadQualities', [F('quality'), F('sourceURL')]),
            F('portraitMetadata', SUGGESTED_CROPPING_FIELDS),
          ]),
        ],
        [A('slug', V('slug'))],
      ),
    ],
  ),

  Clips_DeleteClips: DOC(
    'mutation',
    'Clips_DeleteClips',
    [VD('input', 'DeleteClipsInput', true)],
    [
      F(
        'deleteClips',
        [F('clips', [F('id'), F('slug')])],
        [A('input', V('input'))],
      ),
    ],
  ),
};

// -----------------------------------------------------------------------------
// Live Twitch Apollo Client Discovery (BFS from #root — typically 5 hops)
// -----------------------------------------------------------------------------
let cachedApolloClient = null;

export function findTwitchApolloClient(targetWindow = window) {
  if (cachedApolloClient) return cachedApolloClient;
  const root = targetWindow.document.getElementById('root');
  if (!root) return null;
  const key = Object.keys(root).find(
    (k) => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'),
  );
  if (!key) return null;

  const queue = [root[key]];
  for (let visited = 0; queue.length && visited < 150; visited++) {
    const f = queue.shift();
    const client = f?.memoizedProps?.client || f?.memoizedProps?.value?.client;
    if (client && typeof client.query === 'function' && typeof client.mutate === 'function') {
      cachedApolloClient = client;
      return client;
    }
    if (f?.child) queue.push(f.child);
    if (f?.sibling) queue.push(f.sibling);
  }
  return null;
}

export function createTwitchApolloBridge(targetWindow = window) {
  return {
    async query(operationName, variables) {
      const client = findTwitchApolloClient(targetWindow);
      if (!client) throw new Error('Twitch Apollo client not found');
      return client.query({
        query: GQL_DOCS[operationName],
        variables,
        fetchPolicy: 'no-cache',
      });
    },
    async mutate(operationName, variables) {
      const client = findTwitchApolloClient(targetWindow);
      if (!client) throw new Error('Twitch Apollo client not found');
      return client.mutate({
        mutation: GQL_DOCS[operationName],
        variables,
        fetchPolicy: 'no-cache',
      });
    },
  };
}

export function readStreamTitle(targetWindow = window, { broadcasterID = null, vodID = null } = {}) {
  // 1. O(1) lookup directly from Twitch's in-memory Apollo cache (works even in Theatre Mode)
  const client = findTwitchApolloClient(targetWindow);
  const cacheMap = client?.cache?.data?.data;
  if (cacheMap) {
    if (vodID && cacheMap[`Video:${vodID}`]?.title) {
      return sanitizeClipTitle(cacheMap[`Video:${vodID}`].title);
    }
    if (broadcasterID && cacheMap[`BroadcastSettings:${broadcasterID}`]?.title) {
      return sanitizeClipTitle(cacheMap[`BroadcastSettings:${broadcasterID}`].title);
    }
  }

  // 2. Fallback to rendered DOM title attribute
  const doc = targetWindow.document;
  const el =
    doc.querySelector('[data-a-target="stream-title"]') ||
    doc.querySelector('[data-a-target="video-title"]');
  if (!el) return '';
  return sanitizeClipTitle(el.getAttribute('title') || el.textContent || '');
}

/**
 * Extracts live channel/broadcast metadata, real SEGMENT_METADATA `streamOffset`,
 * and main player mute/volume controls from the Clip button's React fiber.
 */
export function readTwitchPlayerContext(targetWindow = window) {
  const doc = targetWindow.document;
  const clipBtn = doc.querySelector('button[aria-label^="Clip ("]');
  if (!clipBtn) return null;
  const fiberKey = Object.keys(clipBtn).find((k) => k.startsWith('__reactFiber'));
  if (!fiberKey) return null;

  let fiber = clipBtn[fiberKey];
  for (let i = 0; i < 35 && fiber; i++) {
    const p = fiber.memoizedProps;
    if (p && p.channel_data && p.mediaPlayerInstance) {
      const user = p.channel_data?.userByAttribute;
      const vodID = p.content?.vodID ?? p.content?.videoID ?? null;
      const isLive = !vodID && Boolean(user?.stream?.id);

      // On live streams, Twitch stores SEGMENT_METADATA streamOffset in the first useState hook
      const hookOffset =
        fiber.memoizedState && typeof fiber.memoizedState.memoizedState === 'number'
          ? fiber.memoizedState.memoizedState
          : null;
      const playerPos =
        typeof p.mediaPlayerInstance.getPosition === 'function'
          ? p.mediaPlayerInstance.getPosition()
          : 0;

      const offsetSeconds = Math.floor(isLive && hookOffset != null ? hookOffset : playerPos);
      const broadcasterID = user?.id ?? null;

      return {
        broadcasterID,
        broadcasterLogin: user?.login ?? targetWindow.location.pathname.split('/')[1] ?? '',
        broadcastID: user?.stream?.id ?? null,
        vodID,
        streamTitle: readStreamTitle(targetWindow, { broadcasterID, vodID }),
        offsetSeconds,
        volume: p.volume ?? 0.5,
        muted: Boolean(p.muted),
        setMuted: typeof p.setMuted === 'function' ? p.setMuted : null,
        canCreateClip: p.clip_creation_perms?.canCreateClip ?? null,
      };
    }
    fiber = fiber.return;
  }
  return null;
}

export function buildSignedDownloadUrl(asset, clip) {
  const quality = asset?.downloadQualities?.[0];
  const token = clip?.playbackAccessToken;
  if (!quality?.sourceURL || !token?.signature || !token?.value) return null;
  const sep = quality.sourceURL.includes('?') ? '&' : '?';
  return `${quality.sourceURL}${sep}sig=${encodeURIComponent(token.signature)}&token=${encodeURIComponent(token.value)}`;
}

function sanitizeCropRect(rect) {
  if (!rect?.topLeft || !rect?.bottomRight) return null;
  return {
    topLeft: {
      xPercentage: Number(rect.topLeft.xPercentage),
      yPercentage: Number(rect.topLeft.yPercentage),
    },
    bottomRight: {
      xPercentage: Number(rect.bottomRight.xPercentage),
      yPercentage: Number(rect.bottomRight.yPercentage),
    },
  };
}

export function buildPortraitMetadataInput(controllerState) {
  const { template, coords } = controllerState;
  if (template === 'split') {
    const topFrame = sanitizeCropRect(coords.split?.[0]);
    const bottomFrame = sanitizeCropRect(coords.split?.[1]);
    if (!topFrame || !bottomFrame) return undefined;
    return {
      layout: 'STACKED',
      splitMetadata: { topFrame, bottomFrame },
    };
  }
  const mainFrame = sanitizeCropRect(coords.full?.[0]);
  if (!mainFrame) return undefined;
  return {
    layout: 'FULL',
    fullHeightMetadata: { mainFrame },
  };
}

export function buildEditPortraitFields(controllerState) {
  const { template, coords } = controllerState;
  if (template === 'split') {
    const topFrame = sanitizeCropRect(coords.split?.[0]);
    const bottomFrame = sanitizeCropRect(coords.split?.[1]);
    if (topFrame && bottomFrame) {
      return {
        layout: 'STACKED',
        splitMetadata: { topFrame, bottomFrame },
        aspectRatio: 0.5625,
      };
    }
  } else {
    const mainFrame = sanitizeCropRect(coords.full?.[0]);
    if (mainFrame) {
      const dx = mainFrame.bottomRight.xPercentage - mainFrame.topLeft.xPercentage;
      const dy = mainFrame.bottomRight.yPercentage - mainFrame.topLeft.yPercentage;
      return {
        layout: 'FULL',
        fullHeightMetadata: { mainFrame },
        aspectRatio: dy > 0 ? dx / dy : 0.5625,
      };
    }
  }
  return { splitMetadata: null, fullHeightMetadata: null, aspectRatio: null, layout: null };
}
