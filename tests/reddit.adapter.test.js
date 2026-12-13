// The adapter, driven against a stand-in subreddit list built like the one recorded on
// www.reddit.com on 2026-12-12 (see reddit.js): <shreddit-post> with its own
// <shreddit-post-overflow-menu>, menu items mounted hidden and reused, moderator controls beside
// the menu button, and a "Delete post?" dialog whose "Yes, Delete" is slotted into it. A deleted
// post stays on the page without its links.
const reddit = require('../reddit');

const { RedditAdapter, flatParent } = reddit;
const ME = 't2_me';
const getClientRects = Element.prototype.getClientRects;
const scrollIntoView = Element.prototype.scrollIntoView;
const timings = RedditAdapter.timings;

const ITEMS = ['Edit post body', 'Save', 'Hide', 'Delete', 'Add spoiler tag'];
const ICONS = { 'Edit post body': 'edit', Save: 'save', Hide: 'hide', Delete: 'delete', 'Add spoiler tag': 'caution', 'Delete chat history': 'delete' };

function post(code, { author = ME, subreddit = 'sample', menuAuthor = author, extraMenuButton = false, strayMenuButton = false, decoy = false } = {}) {
  const link = `/r/${subreddit}/comments/${code}/a_title/`;
  return `
    <shreddit-post id="t3_${code}" permalink="${link}" author="someone" author-id="${author}" subreddit-name="${subreddit}">
      <a slot="full-post-link" href="${link}">A title</a>
      ${decoy ? '<button class="decoy">Yes, Delete</button>' : ''}
      ${strayMenuButton ? '<award-button><button class="mod" aria-haspopup="menu"><svg icon-name="overflow-horizontal"></svg></button></award-button>' : ''}
      <shreddit-post-share-button><button class="mod" type="button" aria-haspopup="menu" aria-expanded="false"><svg icon-name="share"></svg>Share</button></shreddit-post-share-button>
      <rpl-dropdown><button class="mod" type="button" aria-haspopup="menu" aria-expanded="false"><svg icon-name="rotate"></svg>Repost</button></rpl-dropdown>
      <shreddit-async-loader>
        <shreddit-post-overflow-menu post-id="t3_${code}" author-id="${menuAuthor}" current-user-id="${ME}">
          <rpl-tooltip><button aria-label="More options" aria-haspopup="menu" aria-expanded="false"><svg icon-name="overflow-horizontal"></svg></button></rpl-tooltip>
          ${extraMenuButton ? '<button aria-haspopup="menu"><svg icon-name="overflow-horizontal"></svg></button>' : ''}
        </shreddit-post-overflow-menu>
      </shreddit-async-loader>
      <shreddit-post-mod-actions-menu><button class="mod" aria-haspopup="true"><svg icon-name="mod"></svg>Moderation actions menu</button></shreddit-post-mod-actions-menu>
      <click-card><button class="mod" aria-haspopup="true"><svg icon-name="overflow-horizontal"></svg></button></click-card>
      <mod-action-button><button class="mod" aria-label="Remove content">Remove</button></mod-action-button>
    </shreddit-post>`;
}

/**
 * Builds the page and wires it like Reddit. Options change one behavior each:
 * items (labels in the menu), menuRole (false: the items' container is not a role="menu"),
 * deadButton (pressing it opens nothing), opensOnly (pressing it never closes the menu), deleteFromMenu, noDialog, confirmSticks, escapeCloses, buttonDelayMs, loadOnScroll (posts
 * appended by loadMore), signedIn.
 */
function wireReddit(postsHtml, opts = {}) {
  const { items = ITEMS, menuRole = true, deadButton = false, opensOnly = false, deleteFromMenu = false, noDialog = false, confirmSticks = false, escapeCloses = true, buttonDelayMs = 0, loadOnScroll = [], signedIn = true } = opts;
  document.body.innerHTML = `
    <shreddit-app user-logged-in="${signedIn}" logged-in-user-id="${ME}">
      <shreddit-feed>${postsHtml.join('')}</shreddit-feed>
      <div id="post-deletion-confirmation-modal">
        <rpl-modal-card>
          <button id="closeBtn" slot="close-button" aria-label="Close"><svg icon-name="close"></svg></button>
          <button id="deleteBtn" slot="primary-button">Yes, Delete</button>
          <button id="backBtn" slot="secondary-button">Go Back</button>
        </rpl-modal-card>
      </div>
    </shreddit-app>`;

  const modal = document.getElementById('post-deletion-confirmation-modal');
  modal.attachShadow({ mode: 'open' }).innerHTML = '<div role="dialog" aria-modal="true" aria-label="Delete post?" hidden><slot></slot></div>';
  const dialog = modal.shadowRoot.querySelector('[role="dialog"]');
  modal.querySelector('rpl-modal-card').attachShadow({ mode: 'open' }).innerHTML =
    '<div><slot name="close-button"></slot><slot name="primary-button"></slot><slot name="secondary-button"></slot></div>';

  const pressed = [];
  let pending = null;
  const menus = [];
  const removeLinks = (el) => {
    el.querySelectorAll('a[href]').forEach((a) => a.remove());
    el.append('[deleted]');
  };

  function wirePost(el) {
    const host = el.querySelector('shreddit-post-overflow-menu');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<div data-post-click-location="overflow-button"><rpl-dropdown><slot></slot><faceplate-menu slot="content" hidden>${items
      .map((label) => `<li><div role="menuitem"><span><svg icon-name="${ICONS[label] ?? 'x'}"></svg><span>${label}</span></span></div></li>`)
      .join('')}</faceplate-menu></rpl-dropdown></div>`;
    const menu = shadow.querySelector('faceplate-menu');
    menu.attachShadow({ mode: 'open' }).innerHTML = menuRole ? '<ul role="menu"><slot></slot></ul>' : '<ul><slot></slot></ul>';
    menus.push(menu);
    const button = host.querySelector('button[aria-label="More options"]');
    if (buttonDelayMs) {
      button.remove();
      setTimeout(() => host.querySelector('rpl-tooltip').append(button), buttonDelayMs);
    }
    button.addEventListener('click', () => {
      if (deadButton) return;
      const open = opensOnly || menu.hidden;
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    });
    for (const item of menu.querySelectorAll('[role="menuitem"]')) {
      item.addEventListener('click', () => {
        pressed.push(item.textContent.trim());
        if (item.textContent.trim() !== 'Delete') return;
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        if (deleteFromMenu) removeLinks(el);
        else if (!noDialog) {
          pending = el;
          dialog.hidden = false;
        }
      });
    }
    el.querySelectorAll('button.mod, button.decoy').forEach((b) => b.addEventListener('click', () => pressed.push(`forbidden: ${b.textContent || b.getAttribute('aria-label')}`)));
  }

  document.querySelectorAll('shreddit-post').forEach(wirePost);
  document.getElementById('deleteBtn').addEventListener('click', () => {
    pressed.push('Yes, Delete');
    if (confirmSticks) return;
    dialog.hidden = true;
    removeLinks(pending);
  });
  document.getElementById('backBtn').addEventListener('click', () => {
    pressed.push('Go Back');
    dialog.hidden = true;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !escapeCloses) return;
    menus.forEach((m) => (m.hidden = true));
    dialog.hidden = true;
  });

  const queued = [...loadOnScroll];
  Element.prototype.scrollIntoView = function () {
    if (this.matches('shreddit-post') && queued.length) {
      const holder = document.createElement('div');
      holder.innerHTML = post(queued.shift());
      const added = holder.firstElementChild;
      document.querySelector('shreddit-feed').append(added);
      wirePost(added);
    }
  };

  return { pressed, dialog, menus, openDialog: () => (dialog.hidden = false) };
}

beforeAll(() => {
  // jsdom lays nothing out: an element has a box unless something above it in the drawn (flat) tree is hidden.
  Element.prototype.getClientRects = function () {
    if (!this.isConnected) return [];
    for (let node = this; node; node = flatParent(node)) if (node.hidden) return [];
    return [{}];
  };
  window.scrollBy = () => {};
});

beforeEach(() => {
  RedditAdapter.timings = { buttonMs: 300, menuMs: 300, dialogMs: 300, goneMs: 300, pollMs: 10 };
});

afterAll(() => {
  Element.prototype.getClientRects = getClientRects;
  Element.prototype.scrollIntoView = scrollIntoView;
  RedditAdapter.timings = timings;
});

describe('signed-in account and posts', () => {
  it('reads the signed-in account from the app element, and none when it says signed out, whatever id it still holds', () => {
    wireReddit([post('aaa111')]);
    expect(RedditAdapter.signedInUserId()).toBe(ME);

    wireReddit([post('aaa111')], { signedIn: false });
    expect(RedditAdapter.signedInUserId()).toBeNull();
    expect(RedditAdapter.getPosts()).toEqual([]);
  });

  it('lists only the signed-in account’s posts in this subreddit that are still up', () => {
    wireReddit([post('aaa111'), post('bbb222', { author: 't2_other' }), post('ccc333', { subreddit: 'elsewhere' }), post('ddd444')]);
    document.querySelector('#t3_ddd444 a').remove();

    expect(RedditAdapter.getPosts().map((p) => p.code)).toEqual(['aaa111']);
  });

  it('skips a post whose id and permalink disagree', () => {
    wireReddit([post('aaa111')]);
    document.querySelector('shreddit-post').setAttribute('permalink', '/r/sample/comments/zzz999/a_title/');

    expect(RedditAdapter.getPosts()).toEqual([]);
  });

  it.each([
    ['/r/sample/', 'sample/'],
    ['/r/Sample/new/', 'sample/new'],
    ['/r/sample/comments/abc/x/', null],
  ])('reads %s as the list %s', (pathname, expected) => {
    expect(RedditAdapter.listing(pathname)).toBe(expected);
  });
});

describe('deletePost', () => {
  it('deletes through More options, Delete, and Yes, Delete, and never touches the moderator controls', async () => {
    const { pressed } = wireReddit([post('aaa111')]);
    const [first] = RedditAdapter.getPosts();

    expect(await RedditAdapter.deletePost(first)).toEqual({ status: 'deleted' });
    expect(pressed).toEqual(['Delete', 'Yes, Delete']);
    expect(first.el.isConnected).toBe(true);
    expect(RedditAdapter.getPosts()).toEqual([]);
  });

  it('deletes post after post through menus whose items were mounted hidden and are reused', async () => {
    const { pressed } = wireReddit([post('aaa111'), post('bbb222')]);

    for (const p of RedditAdapter.getPosts()) expect(await RedditAdapter.deletePost(p)).toEqual({ status: 'deleted' });

    expect(pressed).toEqual(['Delete', 'Yes, Delete', 'Delete', 'Yes, Delete']);
  });

  it('waits for a menu button that loads late', async () => {
    wireReddit([post('aaa111')], { buttonDelayMs: 50 });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'deleted' });
  });

  it('leaves alone a post whose menu names another author', async () => {
    const { pressed } = wireReddit([post('aaa111', { menuAuthor: 't2_other' })]);

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'no-button', seen: [] });
    expect(pressed).toEqual([]);
  });

  it('looks for the menu button only in the post’s own menu, not elsewhere in the post', async () => {
    const { pressed } = wireReddit([post('aaa111', { strayMenuButton: true })]);

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'deleted' });
    expect(pressed).toEqual(['Delete', 'Yes, Delete']);
  });

  it('says so when pressing the menu button opens nothing', async () => {
    const { pressed } = wireReddit([post('aaa111')], { deadButton: true });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'no-menu', seen: [] });
    expect(pressed).toEqual([]);
  });

  it('never presses a Delete that was showing before its own press', async () => {
    const { pressed, menus } = wireReddit([post('aaa111')], { buttonDelayMs: 100, opensOnly: true });
    setTimeout(() => (menus[0].hidden = false), 30);

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toMatchObject({ status: 'no-delete' });
    expect(pressed).toEqual([]);
  });

  it('never confirms a "Yes, Delete" that was showing before Delete was pressed', async () => {
    const { pressed, openDialog } = wireReddit([post('aaa111')], { buttonDelayMs: 100 });
    setTimeout(openDialog, 30);

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toMatchObject({ status: 'no-confirm' });
    expect(pressed).toEqual(['Delete']);
  });

  it('refuses a menu with two candidate buttons rather than pick one', async () => {
    const { pressed } = wireReddit([post('aaa111', { extraMenuButton: true })]);

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toMatchObject({ status: 'no-button' });
    expect(pressed).toEqual([]);
  });

  it('reports what the menu showed when it has no Delete, and closes it', async () => {
    const { menus } = wireReddit([post('aaa111')], { items: ['Save', 'Hide'] });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'no-delete', seen: ['Save', 'Hide'] });
    expect(menus[0].hidden).toBe(true);
  });

  it('presses only an item reading exactly Delete', async () => {
    const { pressed } = wireReddit([post('aaa111')], { items: ['Save', 'Delete chat history'] });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'no-delete', seen: ['Save', 'Delete chat history'] });
    expect(pressed).toEqual([]);
  });

  it('presses no Delete that is not in a menu', async () => {
    const { pressed } = wireReddit([post('aaa111')], { menuRole: false });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toMatchObject({ status: 'no-delete' });
    expect(pressed).toEqual([]);
  });

  it('closes the menu with its own button when Escape does not', async () => {
    const { menus } = wireReddit([post('aaa111')], { items: ['Save'], escapeCloses: false });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toMatchObject({ status: 'no-delete' });
    expect(menus[0].hidden).toBe(true);
  });

  it('counts a delete with nothing to confirm', async () => {
    wireReddit([post('aaa111')], { deleteFromMenu: true });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'deleted' });
  });

  it('never presses a "Yes, Delete" outside a dialog', async () => {
    const { pressed } = wireReddit([post('aaa111', { decoy: true })], { noDialog: true });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'no-confirm', seen: [] });
    expect(pressed).toEqual(['Delete']);
  });

  it('reports a confirmed post whose link stays, and closes the dialog', async () => {
    const { dialog } = wireReddit([post('aaa111')], { confirmSticks: true, escapeCloses: false });

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'not-gone' });
    expect(dialog.hidden).toBe(true);
  });

  it('closes a confirmation left open before starting, and never confirms it', async () => {
    const { pressed, openDialog } = wireReddit([post('aaa111')], { escapeCloses: false });
    openDialog();

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'deleted' });
    expect(pressed).toEqual(['Go Back', 'Delete', 'Yes, Delete']);
  });

  it('closes another post’s open menu before starting', async () => {
    const { menus, pressed } = wireReddit([post('aaa111'), post('bbb222')]);
    menus[1].hidden = false;

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'deleted' });
    expect(menus[1].hidden).toBe(true);
    expect(pressed).toEqual(['Delete', 'Yes, Delete']);
  });

  it('stops as blocked when a confirmation will not close', async () => {
    const { pressed, openDialog } = wireReddit([post('aaa111')], { escapeCloses: false });
    document.getElementById('backBtn').remove();
    openDialog();

    expect(await RedditAdapter.deletePost(RedditAdapter.getPosts()[0])).toEqual({ status: 'blocked', seen: ['Yes, Delete'] });
    expect(pressed).toEqual([]);
  });
});

describe('preview', () => {
  it('counts the account’s posts and checks the first one’s menu button, pressing nothing', () => {
    const { pressed } = wireReddit([post('aaa111'), post('bbb222', { author: 't2_other' }), post('ccc333')]);

    expect(RedditAdapter.preview()).toEqual({ posts: 2, firstButton: true });
    expect(pressed).toEqual([]);
  });

  it('says when the first post’s menu button cannot be found', () => {
    wireReddit([post('aaa111', { menuAuthor: 't2_other' })]);

    expect(RedditAdapter.preview()).toEqual({ posts: 1, firstButton: false });
  });

  it('says when there are no posts to check', () => {
    wireReddit([post('aaa111', { author: 't2_other' })]);

    expect(RedditAdapter.preview()).toEqual({ posts: 0, firstButton: null });
  });
});

describe('loadMore', () => {
  it('brings the last post into view so the next ones load', () => {
    wireReddit([post('aaa111')], { loadOnScroll: ['bbb222'] });

    RedditAdapter.loadMore();

    expect(RedditAdapter.getPosts().map((p) => p.code)).toEqual(['aaa111', 'bbb222']);
  });
});
