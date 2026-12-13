// Page helpers: the subreddit a path lists, and reading through open and closed shadow roots.
const { RedditAdapter, deepAll, deepContains, deepParent, deepText, shadowMode } = require('../reddit');

const closedRoots = new WeakMap();
const attachShadow = Element.prototype.attachShadow;

// Chrome's chrome.dom.openOrClosedShadowRoot, which refuses anything but an HTML element (an svg throws).
function chromeOpenOrClosed(el) {
  if (!(el instanceof HTMLElement)) throw new TypeError('Error in invocation of dom.openOrClosedShadowRoot(HTMLElement element)');
  return closedRoots.get(el) ?? null;
}

beforeAll(() => {
  Element.prototype.attachShadow = function (init) {
    const root = attachShadow.call(this, init);
    if (init.mode === 'closed') closedRoots.set(this, root);
    return root;
  };
});

afterAll(() => {
  Element.prototype.attachShadow = attachShadow;
});

afterEach(() => {
  delete global.chrome;
});

describe('subreddit', () => {
  it.each([
    ['/r/sample', 'sample'],
    ['/r/sample/', 'sample'],
    ['/r/Sample/new/', 'Sample'],
    ['/r/sample/top', 'sample'],
    ['/r/sample/comments/abc123/a_title/', null],
    ['/r/sample/about/', null],
    ['/user/sample_user/', null],
    ['/', null],
  ])('%s lists the posts of %s', (pathname, expected) => {
    expect(RedditAdapter.subreddit(pathname)).toBe(expected);
  });
});

describe('reading through shadow roots', () => {
  function build() {
    document.body.innerHTML = '<x-post><span>light</span></x-post>';
    const host = document.querySelector('x-post');
    const open = host.attachShadow({ mode: 'open' });
    open.innerHTML = '<slot></slot><x-menu></x-menu>';
    const inner = open.querySelector('x-menu');
    const closed = inner.attachShadow({ mode: 'closed' });
    closed.innerHTML = '<button aria-label="Open actions"><svg icon-name="overflow-horizontal"><title>More</title></svg>Actions</button>';
    return { host, inner, button: closed.querySelector('button') };
  }

  it('finds elements in open shadow roots, and in closed ones only through chrome.dom', () => {
    const { button, inner } = build();
    expect(deepAll(document, 'x-menu')).toEqual([inner]);
    expect(deepAll(document, 'button')).toEqual([]);

    global.chrome = { dom: { openOrClosedShadowRoot: chromeOpenOrClosed } };
    expect(deepAll(document, 'button')).toEqual([button]);
    expect(shadowMode(inner)).toBe('closed');
  });

  it('walks up out of a shadow root to its host', () => {
    const { host, inner } = build();
    expect(deepParent(inner)).toBe(host);
    expect(deepContains(host, inner)).toBe(true);
    expect(deepContains(inner, host)).toBe(false);
  });

  it('reads shadow text without icon titles', () => {
    const { host } = build();
    global.chrome = { dom: { openOrClosedShadowRoot: chromeOpenOrClosed } };
    expect(deepText(host)).toBe('Actions light');
  });

  it('stops reading once it has enough text', () => {
    document.body.innerHTML = `<div>${'<p>word</p>'.repeat(50)}</div>`;
    expect(deepText(document.body, 10).length).toBeLessThan(30);
  });
});

describe('deepAll from a host', () => {
  it('includes what is inside the host’s own shadow root', () => {
    document.body.innerHTML = '<x-post></x-post>';
    const host = document.querySelector('x-post');
    host.attachShadow({ mode: 'open' }).innerHTML = '<button>Inside</button>';
    expect(deepAll(host, 'button').map((el) => el.textContent)).toEqual(['Inside']);
  });
});
