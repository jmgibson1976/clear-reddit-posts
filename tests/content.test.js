// The delete loop, driven through createClearer with a fake adapter and instant sleeps.

let createClearer;
let MAX_EMPTY_SCROLLS;
let MAX_FAILURES_IN_A_ROW;
let MAX_MISSES_BEFORE_ANY_DELETE;
let MAX_MISSES_IN_A_ROW;

beforeAll(() => {
  global.log = jest.fn();
  global.warn = jest.fn();
  ({ createClearer, MAX_EMPTY_SCROLLS, MAX_FAILURES_IN_A_ROW, MAX_MISSES_BEFORE_ANY_DELETE, MAX_MISSES_IN_A_ROW } =
    require('../content'));
});

afterAll(() => {
  delete global.log;
  delete global.warn;
});

// A subreddit list of the signed-in account's posts by code; `results` says what deleting each one does (default: it goes).
function fakeAdapter(codes, { results = {}, onList = true, loadOnScroll = [] } = {}) {
  let shown = [...codes];
  const pending = [...loadOnScroll];
  const deleted = [];
  return {
    deleted,
    scrolls: 0,
    sub: onList ? 'sample' : null,
    sort: '',
    user: 't2_me',
    inFlight: 0,
    maxInFlight: 0,
    loadMore() {
      this.scrolls++;
      if (pending.length) shown.push(pending.shift());
    },
    subreddit() {
      return this.sub;
    },
    listing() {
      return this.sub && `${this.sub.toLowerCase()}/${this.sort}`;
    },
    signedInUserId() {
      return this.user;
    },
    getPosts: () => shown.map((code) => ({ code, el: { scrollIntoView: jest.fn() } })),
    deletePost: jest.fn(async function ({ code }) {
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      this.inFlight--;
      const result = results[code] ?? { status: 'deleted' };
      if (result.status === 'deleted') {
        shown = shown.filter((c) => c !== code);
        deleted.push(code);
      }
      return result;
    }),
  };
}

function run(adapter) {
  const sent = [];
  let finish;
  let finished;
  const next = () => {
    finished = new Promise((resolve) => {
      finish = resolve;
    });
  };
  next();
  const clearer = createClearer({
    adapter,
    send: (msg) => {
      sent.push(msg);
      if (msg.type === 'done' || msg.type === 'error') finish(msg);
    },
    sleep: () => Promise.resolve(),
    pause: () => 0,
  });
  return {
    clearer,
    sent,
    get finished() {
      return finished;
    },
    next,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const noDelete = { status: 'no-delete', seen: ['Copy link', 'Report'] };
const noConfirm = { status: 'no-confirm', seen: ['Cancel', 'Remove'] };
const notGone = { status: 'not-gone' };

describe('createClearer', () => {
  it('deletes every post, scrolls through the adapter for more, and reports the count when nothing new loads', async () => {
    const adapter = fakeAdapter(['A', 'B'], { loadOnScroll: ['C'] });
    const { clearer, finished } = run(adapter);

    expect(clearer.start()).toEqual({ ok: true });
    const done = await finished;

    expect(adapter.deleted).toEqual(['A', 'B', 'C']);
    expect(done).toEqual({ type: 'done', deleted: 3, skipped: 0, unconfirmed: 0 });
    expect(adapter.scrolls).toBe(1 + MAX_EMPTY_SCROLLS);
  });

  it('stops early, saying what the menu showed, when the first posts have no Delete', async () => {
    const codes = ['A', 'B', 'C', 'D', 'E'];
    const adapter = fakeAdapter(codes, { results: Object.fromEntries(codes.map((c) => [c, noDelete])) });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(MAX_MISSES_BEFORE_ANY_DELETE);
    expect(error.type).toBe('error');
    expect(error.message).toBe("The post's menu had no Delete, so nothing was deleted. The menu showed: Copy link, Report.");
    expect(clearer.isRunning()).toBe(false);
  });

  it('stops early, saying what the dialog showed, when Delete is never confirmable', async () => {
    const codes = ['A', 'B', 'C'];
    const adapter = fakeAdapter(codes, { results: Object.fromEntries(codes.map((c) => [c, noConfirm])) });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(MAX_MISSES_BEFORE_ANY_DELETE);
    expect(error.message).toMatch(/no "Yes, Delete" button appeared to confirm it.*The dialog showed: Cancel, Remove\./);
  });

  it('says what the menu showed when the only post had no Delete', async () => {
    const adapter = fakeAdapter(['A'], { results: { A: noDelete } });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(error.type).toBe('error');
    expect(error.message).toMatch(/The menu showed: Copy link, Report\./);
  });

  it('once a post is deleted, a post with no Delete is a skip, not a stop', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C', 'D'], { results: { B: noDelete, C: noDelete, D: noDelete } });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const done = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(4);
    expect(done).toEqual({ type: 'done', deleted: 1, skipped: 3, unconfirmed: 0 });
  });

  it('stops after posts stay on screen several times in a row, without claiming why', async () => {
    const codes = ['A', 'B', 'C', 'D', 'E'];
    const adapter = fakeAdapter(codes, { results: Object.fromEntries(codes.map((c) => [c, notGone])) });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(MAX_FAILURES_IN_A_ROW);
    expect(error.message).toBe(
      `${MAX_FAILURES_IN_A_ROW} posts in a row did not go. The last was confirmed but its link stayed on screen; reload the subreddit to see whether it went, then run it again. Deleted 0.`
    );
    expect(clearer.isRunning()).toBe(false);
  });

  it('a deleted post resets the in-a-row count', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C', 'D', 'E'], { results: { A: notGone, B: notGone, D: notGone, E: notGone } });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const done = await finished;

    expect(done).toEqual({ type: 'done', deleted: 1, skipped: 0, unconfirmed: 4 });
  });

  it('refuses to start off a subreddit list', () => {
    const adapter = fakeAdapter(['A'], { onList: false });
    const { clearer } = run(adapter);

    expect(clearer.start()).toEqual({ ok: false, reason: 'not on a subreddit' });
    expect(adapter.deletePost).not.toHaveBeenCalled();
  });

  it('refuses to start on a subreddit other than the one the panel confirmed', () => {
    const adapter = fakeAdapter(['A']);
    const { clearer } = run(adapter);

    expect(clearer.start('elsewhere')).toEqual({ ok: false, reason: 'subreddit changed' });
    expect(clearer.isRunning()).toBe(false);
    expect(adapter.deletePost).not.toHaveBeenCalled();
  });

  it('refuses to start signed out', () => {
    const adapter = fakeAdapter(['A']);
    adapter.user = null;
    const { clearer } = run(adapter);

    expect(clearer.start('sample')).toEqual({ ok: false, reason: 'not signed in' });
    expect(adapter.deletePost).not.toHaveBeenCalled();
  });

  it('starts when the confirmed subreddit is the page’s, whatever its case', async () => {
    const harness = run(fakeAdapter(['A']));

    expect(harness.clearer.start('Sample')).toEqual({ ok: true });
    expect(await harness.finished).toMatchObject({ type: 'done', deleted: 1 });
  });

  it('refuses a second start while running, and stop ends the loop', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C']);
    adapter.deletePost.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      clearer.stop();
      return { status: 'deleted' };
    });
    const { clearer, finished } = run(adapter);

    expect(clearer.start()).toEqual({ ok: true });
    expect(clearer.start()).toEqual({ ok: false, reason: 'already running' });
    const done = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(1);
    expect(done).toMatchObject({ type: 'done', deleted: 1 });
  });

  it('refuses Start while a stopped run finishes its post, so two loops never click at once', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C', 'D']);
    const harness = run(adapter);
    const { clearer } = harness;

    clearer.start();
    clearer.stop();

    expect(clearer.status()).toMatchObject({ running: false, stopping: true });
    expect(clearer.start()).toEqual({ ok: false, reason: 'stopping' });
    await harness.finished;
    await settle();

    harness.next();
    expect(clearer.start()).toEqual({ ok: true });
    await harness.finished;
    expect(adapter.maxInFlight).toBe(1);
    expect(adapter.deleted).toEqual(['A', 'B', 'C', 'D']);
  });

  it('stops when the page moves to another subreddit mid-run', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C']);
    adapter.deletePost.mockImplementationOnce(async () => {
      adapter.sub = 'elsewhere';
      return { status: 'deleted' };
    });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(1);
    expect(error).toEqual({
      type: 'error',
      deleted: 1,
      message: 'The page left the r/sample list the run started on, so the run stopped. Deleted 1.',
    });
  });

  it('stops when the list changes sort mid-run', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C']);
    adapter.deletePost.mockImplementationOnce(async () => {
      adapter.sort = 'new';
      return { status: 'deleted' };
    });
    const { clearer, finished } = run(adapter);

    clearer.start('sample');
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(1);
    expect(error.message).toMatch(/left the r\/sample list the run started on/);
  });

  it('stops when the signed-in account changes mid-run', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C']);
    adapter.deletePost.mockImplementationOnce(async () => {
      adapter.user = 't2_someone_else';
      return { status: 'deleted' };
    });
    const { clearer, finished } = run(adapter);

    clearer.start('sample');
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(1);
    expect(error).toEqual({ type: 'error', deleted: 1, message: 'The signed-in Reddit account changed, so the run stopped. Deleted 1.' });
  });

  it('counts a post whose menu would not open, or could not be found, as skipped', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C', 'D'], { results: { B: { status: 'no-menu', seen: [] }, C: { status: 'no-button', seen: [] } } });
    const { clearer, finished } = run(adapter);

    clearer.start();

    expect(await finished).toMatchObject({ type: 'done', deleted: 2, skipped: 2 });
  });

  it('says so when the post’s menu does not open', async () => {
    const codes = ['A', 'B', 'C'];
    const adapter = fakeAdapter(codes, { results: Object.fromEntries(codes.map((c) => [c, { status: 'no-menu', seen: [] }])) });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(MAX_MISSES_BEFORE_ANY_DELETE);
    expect(error.message).toBe('The post\'s "More options" button was pressed, but its menu did not open, so nothing was deleted.');
  });

  it('says so when the post’s menu button cannot be found', async () => {
    const codes = ['A', 'B', 'C'];
    const adapter = fakeAdapter(codes, { results: Object.fromEntries(codes.map((c) => [c, { status: 'no-button', seen: [] }])) });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(MAX_MISSES_BEFORE_ANY_DELETE);
    expect(error.message).toBe('The post\'s "More options" button could not be found, so nothing was deleted.');
  });

  it('stops at once, saying what was open, when a menu or dialog will not close', async () => {
    const adapter = fakeAdapter(['A', 'B', 'C'], { results: { B: { status: 'blocked', seen: ['Cancel', 'Delete'] } } });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(2);
    expect(error).toEqual({
      type: 'error',
      deleted: 1,
      message:
        'A Reddit menu or Delete dialog stayed open, so the run stopped rather than guess which post it belonged to. It showed: Cancel, Delete. Deleted 1.',
    });
  });

  it('after a delete, stops on a streak of posts with no Delete instead of opening every menu', async () => {
    const codes = Array.from({ length: 20 }, (_, i) => `P${i}`);
    const results = Object.fromEntries(codes.slice(1).map((c) => [c, noDelete]));
    const adapter = fakeAdapter(codes, { results });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(adapter.deletePost).toHaveBeenCalledTimes(1 + MAX_MISSES_IN_A_ROW);
    expect(error.message).toBe(
      `${MAX_MISSES_IN_A_ROW} posts in a row had no Delete to press. The post's menu had no Delete. The menu showed: Copy link, Report. Deleted 1.`
    );
  });

  it('says so when it found no posts at all, rather than a bare zero', async () => {
    const { clearer, finished } = run(fakeAdapter([]));

    clearer.start();

    expect(await finished).toEqual({ type: 'done', deleted: 0, skipped: 0, unconfirmed: 0, empty: true });
  });

  it('reports the real count when the loop crashes partway', async () => {
    const adapter = fakeAdapter(['A', 'B']);
    adapter.deletePost.mockImplementationOnce(async () => ({ status: 'deleted' }));
    adapter.deletePost.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    const { clearer, finished } = run(adapter);

    clearer.start();
    const error = await finished;

    expect(error).toEqual({ type: 'error', deleted: 1, message: 'Something went wrong: boom' });
    await settle();
    expect(clearer.status()).toMatchObject({ running: false, stopping: false });
  });

  it('keeps the last status for a panel that reconnects', async () => {
    const { clearer, finished } = run(fakeAdapter(['A']));

    expect(clearer.status()).toEqual({ running: false, stopping: false, last: null });
    clearer.start();
    const done = await finished;

    expect(clearer.status().last).toEqual(done);
  });
});
