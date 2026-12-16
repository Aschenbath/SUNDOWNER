import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {
  buildMomentMutationPayload,
  deriveMomentCalendarMonth,
  normalizeMomentDraftAttachments,
  normalizeMomentPosts,
} from '../js/media-library/moments-state.js';

const appSource = fs.readFileSync(new URL('../js/media-library/app.js', import.meta.url), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

function functionSource(name) {
  const match = new RegExp(`^(?:async )?function ${name}\\(`, 'm').exec(appSource);
  assert.ok(match, `Missing ${name}`);
  const rest = appSource.slice(match.index);
  const next = /\r?\n(?:async )?function \w+\(/.exec(rest);
  return rest.slice(0, next?.index ?? rest.length).trim();
}

function post(id, body = `Original ${id}`, fileIds = []) {
  return {
    id, body, date: '2026-05-16', createdAt: '2026-05-16T12:00:00Z',
    attachments: fileIds.map(fileId => ({ fileId, metadata: { FileType: 'image/jpeg' } })),
  };
}

function createHarness(posts = [post('a'), post('b')]) {
  const requests = [];
  const persisted = [];
  const syncs = [];
  const rendered = [];
  const state = {
    momentsPosts: normalizeMomentPosts(posts), momentsDatesWithPhotos: {},
    momentsSelectedDate: '2026-05-16', momentsCalendarMonth: '2026-05',
    momentsDraftBody: '', momentsDraftDate: '', momentsDraftAttachments: [],
    momentsEditingPostId: '', momentsSaveSequences: new Map(),
    momentsPublishing: false, momentsHydrated: true, momentsLoading: false,
    momentsError: '', primaryFilter: 'Moments',
  };
  const context = vm.createContext({
    state, refs: { root: null }, FormData, URL,
    momentsSaveSequence: 0, momentsStatePromise: null, momentsMutationQueues: new Map(),
    MOMENTS_CACHE_KEY: 'moments',
    buildMomentMutationPayload, deriveMomentCalendarMonth,
    normalizeMomentDraftAttachments, normalizeMomentPosts,
    safeArray: value => Array.isArray(value) ? value : [],
    render() {}, showToast() {}, revokeMomentDraftPreviews() {}, patchMomentsPostSaveResult() {},
    renderMomentsState: () => rendered.push(state.momentsPosts.map(post => post.body)),
    patchMomentsPostCard: () => false,
    patchMomentsSelectedDateView: () => false,
    performSyncLiveMedia: () => { syncs.push(true); return Promise.resolve(); },
    saveJson: (_key, value) => persisted.push(JSON.parse(JSON.stringify(value))),
    fetchMomentsJson: (url, options = {}) => new Promise((resolve, reject) => {
      requests.push({ url, method: options.method || 'GET', body: options.body, resolve, reject });
    }),
  });
  const names = [
    'normalizeText', 'normalizeFileId', 'getMomentPostById',
    'getMomentPayloadSignature', 'getMomentPostSignature', 'isMomentDraftUnchanged',
    'applyOptimisticMomentEdit', 'replaceMomentPostLocally', 'buildMomentsDatesWithPhotos',
    'setMomentSelectedDate', 'chooseMomentSelectedDate', 'applyMomentsPayload',
    'persistMomentsPayload', 'clearMomentDraft', 'startEditingMoment',
    'buildMomentFormData', 'loadMoments', 'publishMoment', 'deleteMomentById',
  ];
  if (/^function enqueueMomentMutation\(/m.test(appSource)) names.push('enqueueMomentMutation');
  vm.runInContext(names.map(functionSource).join('\n'), context);
  state.momentsDatesWithPhotos = context.buildMomentsDatesWithPhotos();
  async function edit(id, body) {
    context.startEditingMoment(context.getMomentPostById(id));
    state.momentsDraftBody = body;
    await context.publishMoment();
    await flush();
  }
  return { context, state, requests, persisted, syncs, rendered, edit };
}

describe('Moments saves with delayed and failed requests', () => {
  it('closes an unchanged draft silently without sending a request', async () => {
    const { state, requests, edit } = createHarness();
    await edit('a', 'Original a');
    assert.equal(state.momentsEditingPostId, '');
    assert.equal(requests.length, 0);
  });

  it('saves line-break-only changes instead of treating them as unchanged', async () => {
    const { requests, edit } = createHarness([post('a', 'first second')]);
    await edit('a', 'first\nsecond');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.get('body'), 'first\nsecond');
    requests[0].resolve({ post: post('a', 'first\nsecond') });
    await flush();
  });

  it('distinguishes attachment IDs containing repeated spaces when checking a draft', async () => {
    const { context, state, requests } = createHarness([post('a', 'Photo', ['photos/a  b.jpg'])]);
    context.startEditingMoment(context.getMomentPostById('a'));
    state.momentsDraftAttachments = normalizeMomentDraftAttachments([
      { source: 'existing', fileId: 'photos/a b.jpg' },
    ]);
    await context.publishMoment();
    await flush();
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].body.getAll('existingFileIds[]'), ['photos/a b.jpg']);
    requests[0].resolve({ post: post('a', 'Photo', ['photos/a b.jpg']) });
    await flush();
  });

  it('shows attachment reordering immediately while the save is pending', async () => {
    const { context, state, requests } = createHarness([post('a', 'Photo', ['a.jpg', 'b.jpg'])]);
    context.startEditingMoment(context.getMomentPostById('a'));
    state.momentsDraftAttachments = state.momentsDraftAttachments.slice().reverse();
    await context.publishMoment();
    await flush();
    assert.deepEqual(state.momentsPosts[0].attachments.map(item => item.fileId), ['b.jpg', 'a.jpg']);
    requests[0].resolve({ post: post('a', 'Photo', ['b.jpg', 'a.jpg']) });
    await flush();
  });

  it('rolls back only the failed post while another post saves successfully', async () => {
    const { context, state, requests, edit } = createHarness();
    await edit('a', 'Edited a');
    await edit('b', 'Edited b');
    assert.equal(requests.length, 2, 'independent posts should save concurrently');
    requests[1].resolve({ post: post('b', 'Edited b') });
    await flush();
    state.momentsSelectedDate = '2026-06-01';
    state.momentsCalendarMonth = '2026-06';
    requests[0].reject(new Error('Synthetic save failed'));
    await flush();
    assert.equal(context.getMomentPostById('a').body, 'Original a');
    assert.equal(context.getMomentPostById('b').body, 'Edited b');
    assert.equal(state.momentsSelectedDate, '2026-06-01');
    assert.equal(state.momentsCalendarMonth, '2026-06');
    assert.match(state.momentsError, /Synthetic save failed/);
  });

  it('does not restore a successfully deleted post when a different deletion fails', async () => {
    const { context, state, requests } = createHarness();
    const first = context.deleteMomentById('a');
    const second = context.deleteMomentById('b');
    await flush();
    requests[1].resolve({ success: true });
    await second;
    requests[0].reject(new Error('Synthetic delete failed'));
    await first;
    assert.deepEqual(Array.from(state.momentsPosts, item => item.id), ['a']);
  });

  it('serializes edits to one post while keeping the latest draft visible immediately', async () => {
    const { context, requests, persisted, edit } = createHarness();
    await edit('a', 'First edit');
    await edit('a', 'Second edit');
    assert.equal(context.getMomentPostById('a').body, 'Second edit');
    assert.equal(context.state.momentsPublishing, false);
    assert.equal(context.state.momentsEditingPostId, '');
    assert.equal(requests.length, 1);
    requests[0].resolve({ post: post('a', 'First edit') });
    await flush();
    assert.equal(requests.length, 2);
    assert.equal(requests[1].body.get('body'), 'Second edit');
    assert.equal(context.getMomentPostById('a').body, 'Second edit');
    requests[1].resolve({ post: post('a', 'Second edit') });
    await flush();
    assert.equal(persisted.at(-1).posts.find(item => item.id === 'a').body, 'Second edit');
    assert.equal(context.momentsMutationQueues.size, 0);
    assert.equal(context.state.momentsSaveSequences.size, 0);
  });

  it('restores the original confirmed post when consecutive edits both fail', async () => {
    const { context, requests, edit } = createHarness();
    await edit('a', 'First edit');
    await edit('a', 'Second edit');
    requests[0].reject(new Error('First failed'));
    await flush();
    assert.equal(context.getMomentPostById('a').body, 'Second edit');
    requests[1].reject(new Error('Second failed'));
    await flush();
    assert.equal(context.getMomentPostById('a').body, 'Original a');
  });

  it('restores the last successful save when a later queued edit fails', async () => {
    const { context, requests, edit } = createHarness();
    await edit('a', 'First edit');
    await edit('a', 'Second edit');
    requests[0].resolve({ post: post('a', 'First edit') });
    await flush();
    requests[1].reject(new Error('Second failed'));
    await flush();
    assert.equal(context.getMomentPostById('a').body, 'First edit');
  });

  it('keeps a deleted post absent when an earlier edit finishes', async () => {
    const { context, requests, persisted, edit } = createHarness();
    await edit('a', 'Edited a');
    const deleting = context.deleteMomentById('a');
    await flush();
    assert.equal(context.getMomentPostById('a'), null);
    requests[0].resolve({ post: post('a', 'Edited a') });
    await flush();
    assert.equal(context.getMomentPostById('a'), null);
    assert.equal(requests[1].method, 'DELETE');
    requests[1].resolve({ success: true });
    await deleting;
    assert.equal(persisted.at(-1).posts.some(item => item.id === 'a'), false);
  });

  it('restores a confirmed edit if the deletion queued after it fails', async () => {
    const { context, requests, edit } = createHarness();
    await edit('a', 'Edited a');
    const deleting = context.deleteMomentById('a');
    requests[0].resolve({ post: post('a', 'Edited a') });
    await flush();
    requests[1].reject(new Error('Delete failed'));
    await deleting;
    assert.equal(context.getMomentPostById('a').body, 'Edited a');
    assert.equal(context.momentsMutationQueues.size, 0);
  });

  it('preserves a newly opened draft and calendar position when a save finishes', async () => {
    const { context, state, requests, edit } = createHarness();
    await edit('a', 'Edited a');
    context.startEditingMoment(context.getMomentPostById('b'));
    state.momentsDraftBody = 'Unsaved b';
    state.momentsSelectedDate = '2026-06-01';
    state.momentsCalendarMonth = '2026-06';
    requests[0].resolve({ post: post('a', 'Edited a') });
    await flush();
    assert.equal(state.momentsEditingPostId, 'b');
    assert.equal(state.momentsDraftBody, 'Unsaved b');
    assert.equal(state.momentsSelectedDate, '2026-06-01');
    assert.equal(state.momentsCalendarMonth, '2026-06');
  });

  for (const loadDuringSave of [false, true]) {
    it(`ignores a stale refresh started ${loadDuringSave ? 'during' : 'before'} a save`, async () => {
      const { context, requests, edit } = createHarness();
      let loading;
      if (!loadDuringSave) loading = context.loadMoments();
      await edit('a', 'Edited a');
      if (loadDuringSave) loading = context.loadMoments();
      requests.find(item => item.method === 'PATCH').resolve({ post: post('a', 'Edited a') });
      await flush();
      requests.find(item => item.method === 'GET').resolve({ posts: [post('a'), post('b')] });
      await loading;
      assert.equal(context.getMomentPostById('a').body, 'Edited a');
    });
  }

  it('applies a normal refresh when no mutations overlap it', async () => {
    const { context, requests, persisted } = createHarness();
    const loading = context.loadMoments();
    requests[0].resolve({ posts: [post('a', 'Remote edit')] });
    await loading;
    assert.equal(context.getMomentPostById('a').body, 'Remote edit');
    assert.equal(persisted.at(-1).posts.length, 1);
  });

  it('renders a first visit after its background list request finishes', async () => {
    const { context, state, requests, rendered } = createHarness([]);
    context.refs.root = {};
    state.momentsHydrated = false;
    const loading = context.loadMoments({ forceRender: false });
    requests[0].resolve({ posts: [post('a', 'Loaded from server')] });
    await loading;
    assert.equal(state.momentsLoading, false);
    assert.equal(rendered.length, 1);
    assert.deepEqual(Array.from(rendered[0]), ['Loaded from server']);
  });

  it('does not rerender another route when a background Moments request finishes', async () => {
    const { context, state, requests, rendered } = createHarness();
    context.refs.root = {};
    const loading = context.loadMoments();
    state.primaryFilter = 'Photos';
    requests[0].resolve({ posts: [post('a', 'Loaded from server')] });
    await loading;
    assert.equal(rendered.length, 0);
  });

  it('preserves the browsed calendar month when refreshing unchanged selected dates', async () => {
    const { context, state, requests } = createHarness();
    const loading = context.loadMoments();
    state.momentsCalendarMonth = '2026-06';
    requests[0].resolve({ posts: [post('a')] });
    await loading;
    assert.equal(state.momentsCalendarMonth, '2026-06');
  });

  it('retains the source card of an active editor when a remote list omits it', async () => {
    const { context, state, requests } = createHarness();
    const loading = context.loadMoments();
    context.startEditingMoment(context.getMomentPostById('a'));
    state.momentsDraftBody = 'Still editing';
    requests[0].resolve({ posts: [post('b')] });
    await loading;
    assert.equal(context.getMomentPostById('a').body, 'Original a');
    assert.equal(state.momentsDraftBody, 'Still editing');
  });

  it('does not show a stale refresh error over a successful save', async () => {
    const { context, state, requests, edit } = createHarness();
    const loading = context.loadMoments();
    await edit('a', 'Edited a');
    requests[1].resolve({ post: post('a', 'Edited a') });
    await flush();
    requests[0].reject(new Error('Old read failed'));
    await loading;
    assert.equal(context.getMomentPostById('a').body, 'Edited a');
    assert.equal(state.momentsError, '');
  });

  it('does not restore a deleted post from a refresh that started during deletion', async () => {
    const { context, requests } = createHarness();
    const deleting = context.deleteMomentById('a');
    await flush();
    const loading = context.loadMoments();
    requests[0].resolve({ success: true });
    await deleting;
    requests[1].resolve({ posts: [post('a'), post('b')] });
    await loading;
    assert.equal(context.getMomentPostById('a'), null);
  });

  it('does not rescan the media library after a text-only edit', async () => {
    const { requests, syncs, edit } = createHarness();
    await edit('a', 'Edited a');
    requests[0].resolve({ post: post('a', 'Edited a') });
    await flush();
    assert.equal(syncs.length, 0);
  });

  it('refreshes the media library after uploading a new photo in an edit', async () => {
    const { context, state, requests, syncs } = createHarness();
    context.startEditingMoment(context.getMomentPostById('a'));
    state.momentsDraftAttachments = normalizeMomentDraftAttachments([
      { source: 'upload', file: new File(['synthetic'], 'new.jpg', { type: 'image/jpeg' }) },
    ]);
    await context.publishMoment();
    await flush();
    assert.equal(requests[0].method, 'PATCH');
    assert.equal(requests[0].body.get('photos').name, 'new.jpg');
    requests[0].resolve({ post: post('a', 'Original a', ['new.jpg']) });
    await flush();
    assert.equal(syncs.length, 1);
  });

  it('keeps a repeated-space photo ID when editing text and adding another library photo', async () => {
    const { context, state, requests, syncs } = createHarness([post('a', 'Photo', ['photos/a  b.jpg'])]);
    context.startEditingMoment(context.getMomentPostById('a'));
    state.momentsDraftBody = 'Edited photo';
    state.momentsDraftAttachments = [...state.momentsDraftAttachments,
      ...normalizeMomentDraftAttachments([{ source: 'existing', fileId: 'photos/new.jpg' }])];
    await context.publishMoment();
    await flush();
    assert.deepEqual(state.momentsPosts[0].attachments.map(item => item.fileId), ['photos/a  b.jpg', 'photos/new.jpg']);
    requests[0].resolve({ post: post('a', 'Edited photo', ['photos/a  b.jpg', 'photos/new.jpg']) });
    await flush();
    assert.equal(syncs.length, 0);
  });

  it('keeps a new draft when an earlier new post finishes publishing', async () => {
    const { context, state, requests, persisted } = createHarness();
    state.momentsDraftBody = 'New post';
    const publishing = context.publishMoment();
    await flush();
    context.startEditingMoment(context.getMomentPostById('b'));
    state.momentsDraftBody = 'Unsaved b';
    requests[0].resolve({ post: post('created', 'New post') });
    await publishing;
    assert.equal(state.momentsEditingPostId, 'b');
    assert.equal(state.momentsDraftBody, 'Unsaved b');
    assert.equal(persisted.at(-1).posts.some(item => item.id === 'created'), true);
  });

  it('sends one create request when publish is activated twice before completion', async () => {
    const { context, state, requests } = createHarness();
    state.momentsDraftBody = 'New post';
    const publishing = context.publishMoment();
    await context.publishMoment();
    assert.equal(requests.length, 1);
    requests[0].resolve({ post: post('created', 'New post') });
    await publishing;
    assert.equal(state.momentsDraftBody, '');
    assert.equal(state.momentsPublishing, false);
  });

  it('does not turn an edit of a removed post into a new post', async () => {
    const { context, state, requests } = createHarness();
    state.momentsEditingPostId = 'removed';
    state.momentsDraftBody = 'Keep this draft';
    const publishing = context.publishMoment();
    await flush();
    assert.equal(requests.length, 0);
    await publishing;
    assert.equal(state.momentsDraftBody, 'Keep this draft');
    assert.match(state.momentsError, /no longer available/);
  });
});
