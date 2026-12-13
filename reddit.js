/**
 * Reddit adapter and page helpers, for www.reddit.com.
 *
 * Reddit draws its page with web components (Lit), so everything here reads through shadow
 * roots: open ones directly, closed ones through chrome.dom.openOrClosedShadowRoot (content
 * scripts only).
 *
 * Every element and label used to delete was taken from a recording of a delete done by hand on
 * r/<subreddit>, signed in, on 2026-12-12 (recorder.js):
 *   - a post is a <shreddit-post> whose `id` is t3_<code>, whose `permalink` holds
 *     /comments/<code>/, and whose `author-id` and `subreddit-name` say whose it is and where;
 *   - the signed-in account is <shreddit-app user-logged-in="true" logged-in-user-id="t2_…">;
 *   - the post's own menu is its <shreddit-post-overflow-menu post-id="t3_<code>">, which also
 *     carries `author-id` and `current-user-id`; its button is the one with aria-haspopup="menu"
 *     and an `overflow-horizontal` icon ("More options"). Moderator controls sit beside it in the
 *     same post, with their own overflow icons, and are never pressed;
 *   - the menu's items are mounted hidden and reused; Delete is a role="menuitem" reading
 *     exactly "Delete" with a `delete` icon, inside a role="menu";
 *   - the confirmation is a role="dialog" ("Delete post?") whose "Yes, Delete" button is slotted
 *     into it, not nested in it, so dialogs are found along the flat tree (`flatClosest`);
 *   - a deleted post stays on the page, marked deleted, and its links to itself go away.
 */

const SUBREDDIT_LISTING = /^\/r\/([^/]+)(?:\/(hot|new|top|rising|controversial|best))?\/?$/i;
const SKIP_TEXT = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);

const POST = 'shreddit-post';
const APP = 'shreddit-app';
const OVERFLOW_HOST = 'shreddit-post-overflow-menu';
const MENU_BUTTON = 'button[aria-haspopup="menu"]';
const MENU_ICON = 'svg[icon-name="overflow-horizontal"]';
const MENU = '[role="menu"]';
const MENU_ITEM = '[role="menuitem"]';
const DELETE_ICON = 'svg[icon-name="delete"]';
const DIALOG = '[role="dialog"], [role="alertdialog"], dialog';
const COMMENTS_PATH = /\/comments\/([a-z0-9]+)/i;
const POST_ID = /^t3_([a-z0-9]+)$/i;

const RedditAdapter = {
  deleteLabel: 'Delete',
  confirmLabel: 'Yes, Delete',
  backLabel: 'Go Back',
  timings: { buttonMs: 5000, menuMs: 4000, dialogMs: 5000, goneMs: 10000, pollMs: 150 },

  /** The subreddit whose post listing this path shows, or null (a single post's page is not one). */
  subreddit(pathname = location.pathname) {
    return SUBREDDIT_LISTING.exec(pathname)?.[1] ?? null;
  },

  /** The listing a path shows, subreddit and sort, lowercased; a run is tied to one. */
  listing(pathname = location.pathname) {
    const match = SUBREDDIT_LISTING.exec(pathname);
    return match ? `${match[1].toLowerCase()}/${(match[2] ?? '').toLowerCase()}` : null;
  },

  /** The signed-in account's id (t2_…), or null when signed out. */
  signedInUserId() {
    const app = document.querySelector(APP);
    if (app?.getAttribute('user-logged-in') !== 'true') return null;
    return app.getAttribute('logged-in-user-id') || null;
  },

  /** The signed-in account's posts in this subreddit that are still up, in page order. */
  getPosts() {
    const me = this.signedInUserId();
    const subreddit = this.subreddit()?.toLowerCase();
    if (!me || !subreddit) return [];
    const posts = [];
    for (const el of document.querySelectorAll(POST)) {
      const code = postCode(el);
      if (!code || el.getAttribute('author-id') !== me) continue;
      if ((el.getAttribute('subreddit-name') ?? '').toLowerCase() !== subreddit) continue;
      if (!linksTo(el, code)) continue;
      posts.push({ code, el });
    }
    return posts;
  },

  /**
   * Deletes one post through its own menu and the confirmation dialog. Each control pressed must
   * be newly shown by the press before it, so a menu or dialog left from earlier is never used.
   * @returns {Promise<{status: 'deleted'|'no-button'|'no-menu'|'no-delete'|'no-confirm'|'not-gone'|'blocked', seen?: string[]}>}
   */
  async deletePost(post) {
    const me = this.signedInUserId();
    if (!(await this._clearPage())) return { status: 'blocked', seen: openLabels() };
    const menu = await this._waitFor(() => menuButtonFor(post, me), this.timings.buttonMs);
    if (!menu) return { status: 'no-button', seen: [] };

    const shownBeforeMenu = new Set(this._deleteItems(menu.host).filter(isShown));
    press(menu.button);
    const item = await this._waitFor(
      () => this._deleteItems(menu.host).find((el) => isShown(el) && !shownBeforeMenu.has(el)) ?? null,
      this.timings.menuMs,
    );
    if (!item) {
      // A press the page ignored is a different failure from a menu that opened without Delete.
      if (openMenus(menu.host).length === 0 && menu.button.getAttribute('aria-expanded') !== 'true') return { status: 'no-menu', seen: [] };
      const seen = menuLabels(menu.host);
      await this._closeMenu(menu);
      return { status: 'no-delete', seen };
    }

    const shownBeforeConfirm = new Set(this._confirmButtons());
    press(item);
    const confirm = await this._waitFor(
      () => this._confirmButtons().find((el) => !shownBeforeConfirm.has(el)) ?? null,
      this.timings.dialogMs,
    );
    if (!confirm) {
      // Some flows delete straight from the menu, with nothing to confirm.
      if (!linksTo(post.el, post.code)) return { status: 'deleted' };
      const seen = dialogLabels();
      await this._closeDialog();
      await this._closeMenu(menu);
      return { status: 'no-confirm', seen };
    }

    press(confirm);
    const gone = await this._waitFor(() => !post.el.isConnected || !linksTo(post.el, post.code), this.timings.goneMs);
    if (!gone) await this._closeDialog();
    return { status: gone ? 'deleted' : 'not-gone' };
  },

  /**
   * What a run would start on, read without pressing anything: how many of the account's posts
   * are on the page, and whether the first one's menu button can be found (null with no posts).
   */
  preview() {
    const posts = this.getPosts();
    return { posts: posts.length, firstButton: posts.length ? menuButtonFor(posts[0], this.signedInUserId()) !== null : null };
  },

  /** Brings the last post to the bottom of the view so Reddit loads the next ones. */
  loadMore() {
    const last = [...document.querySelectorAll(POST)].at(-1);
    last?.scrollIntoView?.({ block: 'end' });
    window.scrollBy?.(0, window.innerHeight);
  },

  /** The menu's Delete items under the post's overflow menu: exact label, delete icon, inside a menu. */
  _deleteItems(host) {
    return deepAll(host, MENU_ITEM).filter(
      (el) => deepText(el) === this.deleteLabel && deepAll(el, DELETE_ICON).length > 0 && flatClosest(el, MENU),
    );
  },

  /** Shown confirm buttons: exact label, inside a dialog along the flat tree. */
  _confirmButtons() {
    return deepAll(document, 'button').filter((el) => isShown(el) && deepText(el) === this.confirmLabel && flatClosest(el, DIALOG));
  },

  /** Before each post: no post menu open and no confirmation up. Escape, then the controls that close them. */
  async _clearPage() {
    if (!busy(this)) return true;
    dismiss();
    if (await this._waitFor(() => !busy(this) || null, 600)) return true;
    for (const host of deepAll(document, OVERFLOW_HOST)) {
      const button = deepAll(host, MENU_BUTTON).find((b) => b.getAttribute('aria-expanded') === 'true');
      if (button && openMenus(host).length) press(button);
    }
    pressBack(this);
    return (await this._waitFor(() => !busy(this) || null, 1000)) === true;
  },

  async _closeMenu({ host, button }) {
    dismiss();
    const closed = await this._waitFor(() => openMenus(host).length === 0 || null, 600);
    if (!closed && button.getAttribute('aria-expanded') === 'true') press(button);
  },

  async _closeDialog() {
    dismiss();
    const closed = await this._waitFor(() => this._confirmButtons().length === 0 || null, 600);
    if (!closed) pressBack(this);
  },

  async _waitFor(test, timeoutMs) {
    const start = Date.now();
    for (;;) {
      const found = test();
      if (found) return found;
      if (Date.now() - start >= timeoutMs) return null;
      await new Promise((resolve) => setTimeout(resolve, this.timings.pollMs));
    }
  },
};

/** The post's code from its id, when its permalink agrees; otherwise null. */
function postCode(el) {
  const code = POST_ID.exec(el.getAttribute('id') ?? '')?.[1]?.toLowerCase();
  const linked = COMMENTS_PATH.exec(el.getAttribute('permalink') ?? '')?.[1]?.toLowerCase();
  return code && code === linked ? code : null;
}

/** Whether the post still shows a link to itself; a deleted post stays on the page without one. */
function linksTo(el, code) {
  return deepAll(el, 'a[href]').some((a) => isShown(a) && COMMENTS_PATH.exec(a.getAttribute('href'))?.[1]?.toLowerCase() === code);
}

/**
 * The post's own menu button, when exactly one overflow menu names this post and the signed-in
 * account as both author and viewer, and it holds exactly one shown menu button with the overflow icon.
 */
function menuButtonFor(post, me) {
  if (!me || !post.el.isConnected) return null;
  const hosts = deepAll(post.el, OVERFLOW_HOST).filter((host) => host.getAttribute('post-id') === `t3_${post.code}`);
  if (hosts.length !== 1) return null;
  const [host] = hosts;
  if (host.getAttribute('author-id') !== me || host.getAttribute('current-user-id') !== me) return null;
  const buttons = deepAll(host, MENU_BUTTON).filter((b) => isShown(b) && deepAll(b, MENU_ICON).length > 0);
  return buttons.length === 1 ? { host, button: buttons[0] } : null;
}

function openMenus(host) {
  return deepAll(host, MENU).filter(isShown);
}

function busy(adapter) {
  return deepAll(document, OVERFLOW_HOST).some((host) => openMenus(host).length > 0) || adapter._confirmButtons().length > 0;
}

function pressBack(adapter) {
  const back = deepAll(document, 'button').find((el) => isShown(el) && deepText(el) === adapter.backLabel && flatClosest(el, DIALOG));
  if (back) press(back);
}

function menuLabels(host) {
  return [...new Set(deepAll(host, MENU_ITEM).filter(isShown).map((el) => deepText(el)).filter(Boolean))];
}

function dialogLabels() {
  return [...new Set(deepAll(document, 'button').filter((el) => isShown(el) && flatClosest(el, DIALOG)).map((el) => deepText(el)).filter(Boolean))];
}

function openLabels() {
  const menus = deepAll(document, OVERFLOW_HOST).flatMap((host) => (openMenus(host).length ? menuLabels(host) : []));
  return [...new Set([...menus, ...dialogLabels()])];
}

/** The parent in the flat tree, as the page is drawn: a slotted element's slot, else its parent, else its shadow host. */
function flatParent(node) {
  if (node.assignedSlot) return node.assignedSlot;
  if (node.parentElement) return node.parentElement;
  const parent = node.parentNode;
  return parent && parent.nodeType === 11 ? parent.host : null;
}

function flatClosest(el, selector) {
  for (let node = el; node; node = flatParent(node)) if (node.matches?.(selector)) return node;
  return null;
}

// A full pointer-and-mouse sequence at the element's center, as a real click sends, crossing shadow roots.
function press(el) {
  const box = el.getBoundingClientRect?.();
  const at = box ? { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 } : {};
  const Pointer = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  const init = { bubbles: true, cancelable: true, composed: true, view: window, ...at };
  el.dispatchEvent(new Pointer('pointerdown', init));
  el.dispatchEvent(new MouseEvent('mousedown', init));
  el.dispatchEvent(new Pointer('pointerup', init));
  el.dispatchEvent(new MouseEvent('mouseup', init));
  el.dispatchEvent(new MouseEvent('click', init));
}

function dismiss() {
  const init = { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true, composed: true };
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', init));
}

/**
 * The element's shadow root, open or closed, or null. A closed root is looked for only on custom
 * elements (a hyphen in the name), which keeps a walk of a large page cheap, and only on HTML
 * elements, since Chrome's call throws for anything else (an svg).
 */
function shadowRootOf(el) {
  if (el.shadowRoot) return el.shadowRoot;
  if (!(el instanceof HTMLElement) || !el.localName.includes('-')) return null;
  const dom = globalThis.chrome?.dom;
  return typeof dom?.openOrClosedShadowRoot === 'function' ? dom.openOrClosedShadowRoot(el) ?? null : null;
}

/** 'open', 'closed', or null for an element with no shadow root. */
function shadowMode(el) {
  if (el.shadowRoot) return 'open';
  return shadowRootOf(el) ? 'closed' : null;
}

/** Every element under root, shadow trees included (root's own, if it is a host), in document order per tree. */
function deepElements(root = document) {
  const out = [];
  const walk = (node) => {
    for (const el of node.querySelectorAll('*')) {
      out.push(el);
      const shadow = shadowRootOf(el);
      if (shadow) walk(shadow);
    }
  };
  const own = root.nodeType === 1 ? shadowRootOf(root) : null;
  if (own) walk(own);
  walk(root);
  return out;
}

/** Elements under root, shadow trees included, that match the selector. */
function deepAll(root, selector) {
  return deepElements(root).filter((el) => el.matches(selector));
}

/** The parent element, crossing out of a shadow root to its host. */
function deepParent(node) {
  if (node.parentElement) return node.parentElement;
  const parent = node.parentNode;
  return parent && parent.nodeType === 11 && parent.host ? parent.host : null;
}

/** Whether ancestor contains node, across shadow boundaries. */
function deepContains(ancestor, node) {
  for (let el = node; el; el = deepParent(el)) if (el === ancestor) return true;
  return false;
}

/** The element's text, shadow content included, without svg titles, scripts, or styles; stops past max characters. */
function deepText(el, max = Infinity) {
  const parts = [];
  let length = 0;
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (length > max) return;
      if (child.nodeType === 3) {
        parts.push(child.nodeValue);
        length += child.nodeValue.length;
      }
      if (child.nodeType !== 1 || SKIP_TEXT.has(child.tagName) || child.namespaceURI === 'http://www.w3.org/2000/svg') continue;
      const shadow = shadowRootOf(child);
      if (shadow) walk(shadow);
      walk(child);
    }
  };
  const shadow = shadowRootOf(el);
  if (shadow) walk(shadow);
  walk(el);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Laid out on the page now; a closed menu's or dialog's items have no boxes. An element with no box
 * of its own (display: contents, common on component hosts) is shown when something inside it is.
 */
function isShown(el) {
  if (!el.isConnected) return false;
  if (el.getClientRects().length > 0) return true;
  if (getComputedStyle(el).display !== 'contents') return false;
  return [...(shadowRootOf(el)?.children ?? []), ...el.children].some(isShown);
}

if (typeof module !== 'undefined') {
  module.exports = { RedditAdapter, deepAll, deepContains, deepElements, deepParent, deepText, flatClosest, flatParent, isShown, shadowMode, shadowRootOf };
}
