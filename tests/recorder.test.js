// The recorder, watching a delete done by hand on a stand-in page. The stand-in's tag names are
// made up: they say nothing about Reddit's markup, which is what the recorder exists to find out.
// Its overflow button sits in a closed shadow root and its menu and dialog in a separate portal,
// because either may be true on the live page.
const reddit = require('../reddit');

Object.assign(global, reddit);
const { createRecorder, APPEAR_WINDOW_MS, POLL_MS } = require('../recorder');

const closedRoots = new WeakMap();
const attachShadow = Element.prototype.attachShadow;

// Chrome's chrome.dom.openOrClosedShadowRoot, which refuses anything but an HTML element (an svg throws).
function chromeOpenOrClosed(el) {
  if (!(el instanceof HTMLElement)) throw new TypeError('Error in invocation of dom.openOrClosedShadowRoot(HTMLElement element)');
  return closedRoots.get(el) ?? null;
}
const getClientRects = Element.prototype.getClientRects;

let clock;
let recorder;

function advance(ms) {
  clock += ms;
  jest.advanceTimersByTime(ms);
}

function press(el, { pressOnly = false } = {}) {
  el.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
  if (!pressOnly) el.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
}

function post(code, author) {
  return `<x-post permalink="/r/sample/comments/${code}/a_title/" author="${author}"><a href="/r/sample/comments/${code}/a_title/">A title</a></x-post>`;
}

function buildPage({ opensOnPress = false, boxless = false } = {}) {
  document.body.innerHTML = `
    <header>
      <a href="/user/sample_user/?utm_source=header&token=t0p">sample_user</a>
      <div user-name="sample_user" user-session-token="s3cret" data-user-email="someone@example.com"></div>
    </header>
    <main>${post('aaa111', 'sample_user')}${post('bbb222', 'other_user')}</main>
    <x-portal></x-portal>`;
  // A component host with no box of its own: only what it renders has one.
  if (boxless) document.querySelectorAll('x-post').forEach((host) => (host.style.display = 'contents'));

  const portal = document.querySelector('x-portal').attachShadow({ mode: 'open' });
  portal.innerHTML = `
    <div role="menu" hidden><div role="menuitem"><svg icon-name="delete"><title>Delete</title></svg><span>Delete</span></div></div>
    <div role="dialog" hidden><button>Cancel</button><button>Yes, delete</button></div>
    <div role="status"></div>`;
  const menu = portal.querySelector('[role="menu"]');
  const dialog = portal.querySelector('[role="dialog"]');
  const [cancel, confirm] = dialog.querySelectorAll('button');

  const buttons = [...document.querySelectorAll('x-post')].map((host) => {
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<slot></slot><x-overflow></x-overflow>';
    const inner = shadow.querySelector('x-overflow').attachShadow({ mode: 'closed' });
    inner.innerHTML = '<button aria-label="Open actions" aria-haspopup="menu"><svg icon-name="overflow-horizontal"><title>More</title></svg></button>';
    const button = inner.querySelector('button');
    button.addEventListener(opensOnPress ? 'pointerdown' : 'click', () => {
      menu.dataset.for = host.getAttribute('permalink');
      menu.hidden = false;
    });
    return button;
  });

  menu.querySelector('[role="menuitem"]').addEventListener('click', () => {
    menu.hidden = true;
    dialog.hidden = false;
  });
  cancel.addEventListener('click', () => (dialog.hidden = true));
  confirm.addEventListener('click', () => {
    dialog.hidden = true;
    document.querySelector(`x-post[permalink="${menu.dataset.for}"]`).remove();
    portal.querySelector('[role="status"]').textContent = 'Post deleted';
  });

  return { buttons, menu, dialog, confirm, deleteItem: menu.querySelector('[role="menuitem"]') };
}

beforeAll(() => {
  Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init);
    if (init.mode === 'closed') closedRoots.set(this, root);
    return root;
  };
  // jsdom lays nothing out: an element has a box unless it, or anything above it, is hidden.
  Element.prototype.getClientRects = function () {
    if (this.style?.display === 'contents') return [];
    for (let node = this; node; node = reddit.deepParent(node)) if (node.hidden || node.hasAttribute('data-unmeasurable')) return [];
    return this.isConnected ? [{}] : [];
  };
});

afterAll(() => {
  Element.prototype.attachShadow = attachShadow;
  Element.prototype.getClientRects = getClientRects;
});

beforeEach(() => {
  jest.useFakeTimers();
  clock = 0;
  global.chrome = { dom: { openOrClosedShadowRoot: chromeOpenOrClosed } };
  recorder = createRecorder({ now: () => clock });
});

afterEach(() => {
  recorder.stop();
  jest.useRealTimers();
  delete global.chrome;
});

describe('recorder', () => {
  it('describes the posts, their authors, and the first post’s controls, through a closed shadow root', () => {
    buildPage();
    recorder.start();

    const { page, closedShadowReadable } = recorder.report();

    expect(closedShadowReadable).toBe(true);
    expect(page.postContainers).toEqual([
      expect.objectContaining({ tag: 'x-post', count: 2, outermost: 2, attrNames: ['permalink', 'author'] }),
    ]);
    expect(page.authorCounts).toEqual({ author: { sample_user: 1, other_user: 1 } });
    expect(page.firstPost.controls).toContainEqual(
      expect.objectContaining({ tag: 'button', attrs: { 'aria-label': 'Open actions', 'aria-haspopup': 'menu' }, icon: 'overflow-horizontal' }),
    );
    expect(page.firstPost.controls.find((c) => c.tag === 'button').ancestry).toContain('#shadow-root(closed)');
    expect(page.signedInCandidates.userLinks).toEqual([expect.objectContaining({ tag: 'a', label: 'sample_user', attrs: { href: '/user/sample_user/' } })]);
    expect(page.shadowHosts).toMatchObject({ 'x-overflow (closed)': 2, 'x-post (open)': 2, 'x-portal (open)': 1 });
  });

  it('records each click, what it brought up, and the post going away', () => {
    const { buttons, deleteItem, confirm } = buildPage();
    recorder.start();

    press(buttons[0]);
    advance(POLL_MS);
    press(deleteItem);
    advance(POLL_MS);
    press(confirm);
    advance(POLL_MS);

    const { steps, post } = recorder.report();
    expect(steps).toHaveLength(3);
    expect(steps[0]).toMatchObject({ clicked: { tag: 'x-overflow', shadow: 'closed' }, inTrackedPost: true });
    expect(steps[0].path).toContain('#shadow-root(open)');
    expect(steps[0].appeared).toContainEqual(
      expect.objectContaining({ tag: 'div', attrs: { role: 'menuitem' }, label: 'Delete', icon: 'delete', container: expect.objectContaining({ attrs: { role: 'menu' } }) }),
    );
    expect(steps[0].appeared).not.toContainEqual(expect.objectContaining({ attrs: { role: 'dialog' } }));
    expect(steps[1]).toMatchObject({ clicked: { attrs: { role: 'menuitem' } }, inTrackedPost: false });
    expect(steps[1].appeared).toContainEqual(expect.objectContaining({ tag: 'button', label: 'Yes, delete', container: expect.objectContaining({ attrs: { role: 'dialog' } }) }));
    expect(steps[2].clicked).toMatchObject({ tag: 'button', label: 'Yes, delete' });

    expect(post).toMatchObject({ tag: 'x-post', id: 'aaa111', attrs: { author: 'sample_user' }, gone: true });
    expect(post.controls).toContainEqual(expect.objectContaining({ tag: 'button', attrs: { 'aria-label': 'Open actions', 'aria-haspopup': 'menu' } }));
    expect(steps[2].announced).toEqual([expect.objectContaining({ attrs: { role: 'status' }, text: 'Post deleted' })]);
    expect(post.states[0]).toMatchObject({ connected: true, shown: true, linksShown: 1 });
    expect(post.states.at(-1)).toMatchObject({ connected: false, shown: false, linksShown: 0 });
    expect(recorder.summary()).toMatchObject({ recording: true, clicks: 3, postGone: true });
  });

  it('judges a post with no box of its own by what it renders, not as gone', () => {
    const { buttons, deleteItem, confirm } = buildPage({ boxless: true });
    recorder.start();

    press(buttons[0]);
    advance(POLL_MS);
    expect(recorder.summary().postGone).toBe(false);
    expect(recorder.report().post.states[0]).toMatchObject({ connected: true, shown: true });

    press(deleteItem);
    advance(POLL_MS);
    press(confirm);
    advance(POLL_MS);
    expect(recorder.summary().postGone).toBe(true);
  });

  it('does not call a post gone that never measured as shown', () => {
    const { buttons } = buildPage();
    document.querySelector('x-post').setAttribute('data-unmeasurable', '');
    recorder.start();

    press(buttons[0]);
    advance(POLL_MS);

    expect(recorder.report().post.states[0]).toMatchObject({ connected: true, shown: false, linksShown: 0 });
    expect(recorder.summary().postGone).toBe(false);
  });

  it('blanks values that look like secrets and drops query strings from links', () => {
    buildPage();
    recorder.start();

    const { userAttributes, userLinks } = recorder.report().page.signedInCandidates;

    expect(userAttributes).toContainEqual(
      expect.objectContaining({ attrs: { 'user-name': 'sample_user', 'user-session-token': '[redacted]', 'data-user-email': '[redacted]' } }),
    );
    expect(JSON.stringify(recorder.report())).not.toMatch(/s3cret|someone@example\.com|t0p|utm_source/);
    expect(userLinks[0].attrs.href).toBe('/user/sample_user/');
  });

  it('reports how long its page walks took', () => {
    const { buttons } = buildPage();
    recorder.start();
    press(buttons[0]);
    advance(POLL_MS);

    expect(recorder.report().timing).toEqual({
      describeMs: expect.any(Number),
      slowestPressMs: expect.any(Number),
      slowestTickMs: expect.any(Number),
      ticks: expect.any(Number),
    });
  });

  it('catches a menu that opens on press rather than on click', () => {
    const { buttons } = buildPage({ opensOnPress: true });
    recorder.start();

    press(buttons[0]);
    advance(POLL_MS);

    expect(recorder.report().steps[0].appeared).toContainEqual(expect.objectContaining({ attrs: { role: 'menuitem' }, label: 'Delete' }));
  });

  it('lists only what appeared within the window after each press', () => {
    const { buttons, menu } = buildPage();
    recorder.start();

    press(buttons[0]);
    menu.hidden = true;
    advance(APPEAR_WINDOW_MS + POLL_MS);
    menu.hidden = false;
    advance(POLL_MS);

    expect(recorder.report().steps[0].appeared).toEqual([]);
  });

  it('stops listening when stopped, and starts fresh the next time', () => {
    const { buttons } = buildPage();
    recorder.start();
    press(buttons[0]);
    recorder.stop();

    press(buttons[1]);
    expect(recorder.summary()).toMatchObject({ recording: false, clicks: 1, hasReport: true });

    recorder.start();
    expect(recorder.report()).toMatchObject({ steps: [], post: null });
  });

  it('refuses a second start while recording', () => {
    buildPage();
    expect(recorder.start()).toEqual({ ok: true });
    expect(recorder.start()).toEqual({ ok: false, reason: 'already recording' });
  });

  it('has no report before the first recording', () => {
    expect(recorder.report()).toBeNull();
    expect(recorder.summary()).toEqual({ recording: false, clicks: 0, postGone: null, hasReport: false });
  });

  it('stops by itself after ten minutes', () => {
    buildPage();
    recorder.start();
    advance(10 * 60 * 1000 + POLL_MS);
    expect(recorder.summary().recording).toBe(false);
  });
});
