import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const appSource = fs.readFileSync(new URL('../js/media-library/app.js', import.meta.url), 'utf8');

function mindFunctionSource(name, nextName) {
  const start = appSource.indexOf(`function ${name}(`);
  const end = appSource.indexOf(`function ${nextName}(`, start);
  assert.ok(start >= 0 && end > start);
  return appSource.slice(start, end).replace(/async\s*$/, '');
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function createMindSettingsHarness() {
  const requests = [];
  const refreshes = [];
  const persisted = [];
  const toasts = [];
  const state = {
    mindSettings: { contactName: 'Original' },
    mindSettingsDraft: { contactName: 'Edited' },
    mindSettingsOpen: true,
    mindSettingsBusy: false,
    mindMessages: [],
  };
  const context = vm.createContext({
    state,
    refs: { root: null },
    mindVisitStickyMessages: [],
    mindMutationQueue: Promise.resolve(),
    mindStatePromise: null,
    MIND_BACKGROUND_POSITIONS: ['center center'],
    normalizeText: value => String(value ?? '').trim(),
    safeArray: value => Array.isArray(value) ? value : [],
    sortMindMessages: value => value,
    syncMindVisitStickyMessages() {},
    persistMindSettings: settings => persisted.push({ ...settings }),
    showToast: message => toasts.push(message),
    fetchJson: () => {
      const response = deferred();
      refreshes.push(response);
      return response.promise;
    },
    postJson: (url, body) => {
      const response = deferred();
      requests.push({ url, body, ...response });
      return response.promise;
    },
  });
  vm.runInContext([
    mindFunctionSource('isSameRecord', 'getStoredAlbumCoverKey'),
    mindFunctionSource('normalizeMindSettings', 'normalizeMindMessage'),
    mindFunctionSource('createDefaultMindSettings', 'applyMindState'),
    mindFunctionSource('applyMindState', 'hasFreshMindMessages'),
    `async ${mindFunctionSource('loadMindState', 'shouldRefreshMindOnEnter')}`,
    `async ${mindFunctionSource('saveMindSettings', 'deleteMindMessageById')}`,
  ].join('\n'), context);
  return { context, state, requests, refreshes, persisted, toasts };
}

const flushMindQueue = () => new Promise(resolve => setImmediate(resolve));

describe('Mind settings while requests are pending', () => {
  for (const draft of [{ contactName: 'Original' }, { contactName: '  Original  ', sendButtonColor: ' GREEN ' }]) {
    it(`closes an unchanged settings draft without saving (${JSON.stringify(draft)})`, async () => {
      const { context, state, requests, persisted, toasts } = createMindSettingsHarness();
      const pendingMessage = deferred();
      context.mindMutationQueue = pendingMessage.promise;
      let renders = 0;
      context.refs.root = {};
      context.render = () => { renders += 1; };
      state.mindSettingsDraft = draft;
      const saving = context.saveMindSettings();
      assert.equal(state.mindSettingsOpen, false);
      assert.equal(state.mindSettingsBusy, false);
      assert.equal(state.mindSettingsDraft.contactName, 'Original');
      assert.equal(state.mindSettingsDraft.sendButtonColor, 'green');
      await saving;
      assert.equal(context.mindMutationQueue, pendingMessage.promise);
      assert.equal(requests.length, 0);
      assert.equal(persisted.length, 0);
      assert.equal(toasts.length, 0);
      assert.equal(renders, 1);
    });
  }

  it('saves the submitted snapshot after an earlier message response arrives', async () => {
    const { context, state, requests, persisted } = createMindSettingsHarness();
    const earlierResponse = deferred();
    const earlierMutation = context.enqueueMindMutation(() => earlierResponse.promise)
      .then(context.applyMindState);
    const saving = context.saveMindSettings();
    assert.equal(state.mindSettings.contactName, 'Edited');
    assert.equal(state.mindSettingsOpen, false);

    earlierResponse.resolve({ settings: { contactName: 'Original' }, messages: [] });
    await earlierMutation;
    await flushMindQueue();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.settings.contactName, 'Edited');
    assert.equal(state.mindSettings.contactName, 'Edited');
    assert.equal(persisted.at(-1).contactName, 'Edited');

    requests[0].resolve({ settings: requests[0].body.settings, messages: [] });
    await saving;
    assert.equal(state.mindSettings.contactName, 'Edited');
    assert.equal(state.mindSettingsBusy, false);
  });

  it('keeps an open settings draft when refreshed messages arrive', () => {
    const { context, state } = createMindSettingsHarness();
    context.applyMindState({ settings: { contactName: 'Original' }, messages: [] });
    assert.equal(state.mindSettingsDraft.contactName, 'Edited');
    assert.equal(state.mindSettingsOpen, true);
  });

  it('ignores settings from a refresh started before a completed save', async () => {
    const { context, state, requests, refreshes } = createMindSettingsHarness();
    const refreshing = context.loadMindState();
    const saving = context.saveMindSettings();
    await flushMindQueue();
    requests[0].resolve({ settings: requests[0].body.settings, messages: [] });
    await saving;
    refreshes[0].resolve({ settings: { contactName: 'Original' }, messages: [] });
    await refreshing;
    assert.equal(state.mindSettings.contactName, 'Edited');
    assert.equal(state.mindSettingsDraft.contactName, 'Edited');
  });

  it('keeps a newer draft when an earlier save completes', async () => {
    const { context, state, requests } = createMindSettingsHarness();
    const saving = context.saveMindSettings();
    await flushMindQueue();
    state.mindSettingsOpen = true;
    state.mindSettingsDraft = { ...state.mindSettingsDraft, contactName: 'Next edit' };
    requests[0].resolve({ settings: requests[0].body.settings, messages: [] });
    await saving;
    assert.equal(state.mindSettings.contactName, 'Edited');
    assert.equal(state.mindSettingsDraft.contactName, 'Next edit');
    assert.equal(state.mindSettingsOpen, true);
  });

  it('rolls back a failed save without discarding a newer open draft', async () => {
    const { context, state, requests, toasts } = createMindSettingsHarness();
    const saving = context.saveMindSettings();
    await flushMindQueue();
    state.mindSettingsOpen = true;
    state.mindSettingsDraft = { ...state.mindSettingsDraft, contactName: 'Next edit' };
    requests[0].reject(new Error('Offline'));
    await saving;
    assert.equal(state.mindSettings.contactName, 'Original');
    assert.equal(state.mindSettingsDraft.contactName, 'Next edit');
    assert.equal(state.mindSettingsOpen, true);
    assert.equal(state.mindSettingsBusy, false);
    assert.deepEqual(toasts, ['Offline']);
  });

  it('restores the attempted draft when a save fails with the panel closed', async () => {
    const { context, state, requests } = createMindSettingsHarness();
    const saving = context.saveMindSettings();
    await flushMindQueue();
    requests[0].reject(new Error('Offline'));
    await saving;
    assert.equal(state.mindSettings.contactName, 'Original');
    assert.equal(state.mindSettingsDraft.contactName, 'Edited');
    assert.equal(state.mindSettingsOpen, true);
    assert.equal(state.mindSettingsBusy, false);
  });
});

describe('mind visit-side persistence', () => {
  it('keeps current-visit web messages on the right until Mind is actually left', () => {
    const appSource = fs.readFileSync(new URL('../js/media-library/app.js', import.meta.url), 'utf8');

    assert.match(appSource, /let mindVisitStickyMessages = \[\];/);
    assert.match(appSource, /function isMindMessageStickyForVisit/);
    assert.match(appSource, /forceRight: isMindMessageStickyForVisit\(message, stickyMessages\)/);
    assert.match(appSource, /function clearMindVisitStickyMessages\(\)/);
    assert.match(appSource, /const leavingMind = state\.primaryFilter === 'Mind'/);
    assert.match(appSource, /if \(state\.primaryFilter !== 'Mind'\) \{\s*clearMindVisitStickyMessages\(\);/);
  });

  it('serializes the next-visit mirror behind the same Mind mutation queue', () => {
    const appSource = fs.readFileSync(new URL('../js/media-library/app.js', import.meta.url), 'utf8');

    assert.match(appSource, /function enqueueMindMutation\(task\)/);
    assert.match(appSource, /mindMirrorPromise = enqueueMindMutation\(\(\) => postJson\('\/api\/manage\/mind', \{ action: 'mirror' \}\)\)/);
  });

  it('resolves photo-backed wallpaper URLs before falling back to uploaded wallpaper data', () => {
    const appSource = fs.readFileSync(new URL('../js/media-library/app.js', import.meta.url), 'utf8');

    assert.match(appSource, /const wallpaperItem = resolveMindWallpaperItem\(settings\);/);
    assert.match(appSource, /if \(wallpaperItem\) \{/);
    assert.match(appSource, /return normalizeText\(wallpaperItem\.sourceUrl \|\| wallpaperItem\.thumbnailUrl \|\| ''\);/);
    assert.match(appSource, /return normalizeText\(settings\?\.backgroundImageData\);/);
  });

  it('keeps photo wallpaper selection as an id-only draft choice', () => {
    const appSource = fs.readFileSync(new URL('../js/media-library/app.js', import.meta.url), 'utf8');

    assert.match(appSource, /backgroundPhotoId: normalizeText\(actionTarget\.dataset\.id\),/);
    assert.match(appSource, /backgroundImageData: ''/);
  });
});
