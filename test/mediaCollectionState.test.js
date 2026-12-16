import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const appSource = fs.readFileSync(new URL('../js/media-library/app.js', import.meta.url), 'utf8');
const spacedId = 'Music/01  track.mp3';
const plainId = 'Music/01 track.mp3';

function functionSource(name) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(appSource);
  assert.ok(match, `Missing ${name}`);
  const rest = appSource.slice(match.index);
  const next = /\r?\n(?:async )?function \w+\(/.exec(rest);
  return rest.slice(0, next?.index ?? rest.length).trim();
}

function createHarness() {
  const state = {
    albumNames: [], albumAssignments: {}, albumCovers: {}, favoriteIds: new Set(),
    playlistNames: [], playlistAssignments: {},
  };
  const posts = [];
  const local = {};
  const context = vm.createContext({
    state, URLSearchParams,
    ALBUM_COVERS_STORAGE_KEY: 'covers',
    PLAYLISTS_STORAGE_KEY: 'playlists',
    PLAYLIST_ASSIGNMENTS_STORAGE_KEY: 'playlist-assignments',
    loadJson: key => local[key],
    saveJson() {}, render() {}, showToast() {},
    safeArray: value => Array.isArray(value) ? value : [],
    getAllItems: () => context.items || [],
    persistAlbumAssignments() {}, persistAlbumCovers() {},
    resolveCollectionAlbums: item => state.albumAssignments[context.getPersistentItemKey(item)] || [],
    postJson: async (url, body) => {
      posts.push({ url, body });
      return { playlistNames: ['Quiet hours'], playlistAssignments: { [body.fileIds[0]]: ['Quiet hours'] } };
    },
    extractFileNameFromPath: value => value.split('/').at(-1),
    inferMimeTypeFromReference: (_id, _name, type) => type,
    buildMediaLookupKeys: () => [],
    toPositiveNumber: (value, fallback) => Number(value) > 0 ? Number(value) : fallback,
    resolveMediaCaptureTimestamp: () => 1700000000000,
    createDatePartsFromDate: date => ({ takenAt: date.toISOString() }),
    inferTagsFromMetadata: () => [],
    inferVideoCategory: () => '',
    inferPrivateAlbum: () => false,
    inferAudioMetadata: () => ({}),
    inferAlbumFromFileId: () => '',
    inferLocationFromMetadata: () => '',
    normalizePreviewDescription: value => value,
    normalizeLegacyTelegramDirectory: value => value,
    shouldDisplayMediaItem: () => true,
  });
  const functions = [
    'normalizeText', 'normalizeAlbumKey', 'getPersistentItemKey', 'getStoredAlbumCoverKey',
    'loadStringRecord', 'loadAlbumCoverRecord',
    'loadStringArrayFromApi', 'loadStringRecordFromApi', 'loadAlbumCoverRecordFromApi', 'loadFavoriteSetFromApi',
    'applyPersistedAlbumState', 'applyPersistedPlaylistState', 'snapshotPersistedAlbumState',
    'snapshotPersistedPlaylistState', 'updatePlaylistMembership',
    'isSameRecord', 'syncAlbumAssignments', 'syncAlbumCovers',
    'hashString', 'encodePathForRoute', 'buildFileRoute', 'buildIndexedMediaItem',
  ];
  if (/^function normalizeFileId\(/m.test(appSource)) functions.push('normalizeFileId');
  vm.runInContext(functions.map(functionSource).join('\n'), context);
  return { context, state, posts, local };
}

describe('Media identity in album and playlist state', () => {
  it('keeps distinct indexed files and download routes when their names differ by repeated spaces', () => {
    const { context } = createHarness();
    const items = [spacedId, plainId].map(name => context.buildIndexedMediaItem({
      name, metadata: { FileType: 'audio/mpeg' },
    }, new Map(), 0));
    assert.equal(items[0].sourceId, spacedId);
    assert.equal(items[1].sourceId, plainId);
    assert.notEqual(items[0].id, items[1].id);
    assert.equal(items[0].sourceUrl, '/file/Music/01%20%20track.mp3');
    assert.equal(items[1].sourceUrl, '/file/Music/01%20track.mp3');
  });

  it('hydrates separate API assignment keys while retaining display-name normalization', () => {
    const { context, state } = createHarness();
    const assignments = { [spacedId]: [' Quiet   hours '], [plainId]: ['Other'] };
    context.applyPersistedPlaylistState({ playlistNames: [' Quiet   hours ', 'Other'], playlistAssignments: assignments });
    context.applyPersistedAlbumState({
      albumNames: [' Quiet   hours ', 'Other'], albumAssignments: assignments,
      albumCovers: { ' Quiet   hours ': spacedId }, favorites: [spacedId, plainId],
    });
    for (const record of [state.playlistAssignments, state.albumAssignments]) {
      assert.equal(Object.keys(record).length, 2);
      assert.deepEqual(Array.from(record[spacedId]), ['Quiet hours']);
      assert.deepEqual(Array.from(record[plainId]), ['Other']);
    }
    assert.equal(state.albumCovers['quiet hours'], spacedId);
    assert.equal(context.getStoredAlbumCoverKey('Quiet hours'), spacedId);
    assert.deepEqual([...state.favoriteIds], [spacedId, plainId]);
  });

  it('retains file identity when restoring cached assignments and album covers', () => {
    const { context, local } = createHarness();
    local.assignments = { [spacedId]: ['Album'], [plainId]: ['Other'] };
    local.covers = { Album: spacedId };
    const assignments = context.loadStringRecord('assignments');
    assert.equal(Object.keys(assignments).length, 2);
    assert.deepEqual(Array.from(assignments[spacedId]), ['Album']);
    assert.equal(context.loadAlbumCoverRecord().album, spacedId);
  });

  it('sends the selected file ID unchanged and retains it in the playlist response', async () => {
    const { context, state, posts } = createHarness();
    context.items = [{ id: 'managed-selected', sourceId: spacedId }, { id: 'managed-other', sourceId: plainId }];
    await context.updatePlaylistMembership('Quiet hours', 'managed-selected', 'add', { silent: true, returnPayload: true });
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, '/api/manage/playlists');
    assert.deepEqual(Array.from(posts[0].body.fileIds), [spacedId]);
    assert.deepEqual(Array.from(state.playlistAssignments[spacedId]), ['Quiet hours']);
    assert.equal(state.playlistAssignments[plainId], undefined);
  });

  it('keeps valid album membership and covers when pruning a refreshed library', () => {
    const { context, state } = createHarness();
    state.albumNames = ['Album', 'Other'];
    state.albumAssignments = { [spacedId]: ['Album'], [plainId]: ['Other'], missing: ['Album'] };
    state.albumCovers = { album: spacedId, other: plainId };
    context.items = [{ id: 'managed-selected', sourceId: spacedId }, { id: 'managed-other', sourceId: plainId }];
    context.syncAlbumAssignments(context.items, { pruneMissing: true });
    context.syncAlbumCovers(context.items);
    const snapshot = context.snapshotPersistedAlbumState();
    assert.deepEqual(Object.keys(snapshot.albumAssignments), [spacedId, plainId]);
    assert.equal(snapshot.albumCovers.album, spacedId);
    assert.equal(snapshot.albumCovers.other, plainId);
    assert.equal(context.getPersistentItemKey({ id: spacedId }), spacedId);
  });
});
