# Clear Reddit Posts — Claude Instructions

A Chrome Manifest V3 extension that deletes the signed-in account's own posts in one subreddit on
www.reddit.com. Built on the shape of
[ClearThreadsPosts](https://github.com/jmgibson1976/ClearThreadsPosts); its delete loop and stop
rules are ported here, so keep the two alike and carry fixes across.

## Architecture

```
manifest.json              Chrome MV3 manifest (www.reddit.com only)
background.js              Service worker: toggles the side panel, per window
reddit.js                  Adapter: finds the account's posts, deletes one through menu + dialog; shadow-DOM helpers
recorder.js                createRecorder(): watches a delete done by hand, never clicks
content.js                 createClearer(): the delete loop (pause, scroll, stop rules); message wiring
sidepanel.html / .js       Side panel: names the subreddit, two-click Start, Stop, progress; the recorder
logger.js                  log()/warn() with the [ClearReddit] prefix
tests/                     Jest + jsdom
```

## Where the selectors come from

Every element and label the adapter uses was read from a recorder report of a delete done by hand,
signed in, on 2026-12-12; `reddit.js`'s header lists them. When Reddit changes its page, get a new
report (the panel's **Something not working?**) and change the adapter from it, never from guesses.
The automatic delete has not yet run against live Reddit; until it has, say so.

## Rules

- **A post is deleted only when the signed-in account wrote it, in the subreddit in view.** The
  account is `shreddit-app[logged-in-user-id]` (with `user-logged-in="true"`); the post's
  `author-id` must match, and so must its overflow menu's `author-id` and `current-user-id`.
- **Press only the three recorded controls:** the button in the post's own
  `shreddit-post-overflow-menu` that opens a menu and carries the `overflow-horizontal` icon
  (exactly one, or none is pressed); the menu item reading exactly `Delete` with the `delete` icon,
  inside a `role="menu"`; and the button reading exactly `Yes, Delete` inside a dialog. Share,
  Repost, and moderator controls sit beside the menu button and are never pressed.
- **Every control pressed is newly shown by the press before it**; menu items are mounted hidden
  and reused. **A post starts only on a clear page**: an open post menu or confirmation is closed
  with Escape, then its own button or **Go Back**, or the run stops as `blocked`.
- **Before a run, the panel reports `preview()`**: how many of the account's posts are on the page,
  and whether the first one's menu button resolves. It presses nothing. A button press that opens
  no menu is `no-menu`, kept apart from a menu without Delete (`no-delete`).
- **Dialogs are found along the flat tree** (`flatClosest`): the confirm button is slotted into
  the dialog, not nested in it.
- **Gone means its links are gone.** A deleted post stays on the page, marked deleted; `linksTo`
  decides, never the element leaving.
- **Read through shadow roots** with `deepAll`, `deepText`, `deepParent`. Closed roots go through
  `chrome.dom.openOrClosedShadowRoot`, which throws for anything but an HTML element (an `svg`
  does), so `shadowRootOf` checks first; the tests' stand-in throws the same way.
- **Never select by CSS class names**; Reddit's are utility classes.
- **Content scripts share one scope**, so a top-level name may be declared in only one of them;
  `tests/scripts-load-together.test.js` holds this.
- **Shown is not "has a box".** A host with `display: contents` has no client rects of its own, so
  `isShown` looks at what it renders.
- **The recorder never clicks**, credits what appears only to the latest click, and blanks
  secret-looking values (`safeValue`), since people paste its report.
- **The loop** is ClearThreadsPosts': two-click Start (`CONFIRM_MIN_MS`, so a double-click is not a
  confirmation), one loop at a time, tied to the list (subreddit and sort) and the signed-in
  account it started with, and the same thresholds.
- **Test stand-ins:** the adapter's copies the recorded structure with Reddit's real tag names; the
  recorder's uses made-up names, since it must work on a page it knows nothing about.
- No `tabs` permission: Chrome reveals only www.reddit.com tab URLs to the panel.
