# Clear Reddit Posts

A Chrome extension that deletes your own posts in one subreddit, one at a time, the same way you
would by hand: the post's **…** menu, **Delete**, then **Yes, Delete**. It is for www.reddit.com.

It works on a subreddit's list of posts, and it deletes a post only when:

- the signed-in account wrote it (the post and its menu must both say so);
- it is in the subreddit you opened.

Posts by other people are left alone, including ones you can moderate, and it never presses a
moderator control. It deletes posts, not comments.

It reads Reddit in English (the labels **Delete** and **Yes, Delete**).

> **Deleting is permanent.** The extension cannot bring a post back. If you might want your posts
> later, request a copy of your Reddit data before you start.

---

## Installation

1. Clone or download this folder.
2. Open Chrome and go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick this folder (the one with `manifest.json`).
5. Pin it from the puzzle-piece menu so the icon stays in the toolbar.

---

## Usage

1. Sign in to Reddit and open the subreddit: its list of posts, such as
   `https://www.reddit.com/r/yoursubreddit/`, not a single post.
2. Click the extension's icon. The side panel opens, names the subreddit, and says how many of your
   posts it sees on the page so far. If it can't find the first one's **…** button, it says so
   before you start.
3. Press **Delete my posts**, then **Yes, delete my posts in r/…** within five seconds.
4. Leave the tab alone while it runs. It pauses a few seconds between posts, scrolls to load more,
   and stops when nothing new loads.

A deleted post stays on the page, marked deleted, until you reload.

### When it stops on its own

- For the first two posts, the **…** menu does not open, has no **Delete**, or no **Yes, Delete**
  appears. It says what it saw.
- Three posts in a row are still up after being confirmed.
- After the first delete, five posts in a row have no **Delete**.
- A Reddit menu or Delete dialog stays open and will not close.
- The page moves to another subreddit or sort, or the signed-in account changes.

**Stop** finishes the post in hand, then stops. The panel follows the tab in view; a run keeps going
in its own tab, and switching back shows where it got to.

---

## Something not working?

When Reddit changes its page, the extension may stop finding the menu or the dialog. Under
**Something not working?** in the panel, **Record a delete** watches you delete one post by hand and
writes a report of how the page behaved. The recorder never clicks anything.

1. On the subreddit's list, press **Record a delete**.
2. Delete one of your posts the usual way: its **…** menu, **Delete**, then confirm.
3. A few seconds later, press **Stop recording**, then **Copy report**. Don't reload first: a reload
   loses the recording.

The report holds the page's structure and some of your own data: the subreddit's address, the
usernames on the posts in view, the deleted post's id and link, and the labels of the buttons you
pressed. Values whose names look like secrets (tokens, session ids, email addresses) are blanked,
and links lose their query strings. The extension sends it nowhere. Read it before you paste it
anywhere public, such as an issue here.

---

## Updating

After pulling new code: `chrome://extensions` → **Clear Reddit Posts** → refresh (↺), then reload
the Reddit tab so the new content script loads.

---

## Development

```bash
npm install
npm test
```

Tests use Jest with jsdom:

- `tests/reddit.adapter.test.js`: finds and deletes posts on a stand-in subreddit list built like the
  recorded page: the post's own menu, menu items that are mounted hidden and reused, moderator,
  Share, and Repost controls beside the menu button, and a confirmation slotted into its dialog.
- `tests/content.test.js`: drives the delete loop with a fake adapter.
- `tests/reddit.test.js`: covers the page helpers, which read through open and closed shadow roots.
- `tests/recorder.test.js`: has the recorder watch a delete on a stand-in page whose tag names are
  made up.
- `tests/sidepanel.test.js`: runs the panel against its own HTML with a stand-in `chrome` API.
- `tests/background.test.js`: covers the icon's per-window toggle.
- `tests/scripts-load-together.test.js`: loads the content scripts in one scope, as Chrome does, so
  a name declared twice fails here instead of in the browser.

### Permissions

The extension asks for:

- `storage`, for the debug setting;
- `sidePanel`;
- access to `www.reddit.com`.

It does not ask for the `tabs` permission, so Chrome does not warn that it can read your browsing
history. It sees the address of Reddit tabs only.

### What was checked

- **2026-12-12, signed in, on the live site:** a delete done by hand on a subreddit's list was
  recorded. The post, the menu, the confirmation, and what a deleted post looks like afterward all
  come from that recording.
- **Headless Chromium:** the extension, loaded unpacked, ran on a stand-in built like the recorded
  page. Through its own panel, it deleted every one of the account's posts in the subreddit,
  including posts that loaded on scroll. It left other accounts' posts and another subreddit's
  posts up, and pressed no Share, Repost, or moderator control.

The automatic delete has not yet been run against live Reddit.

### Debugging

Turn on **Debug logging** in the side panel, open DevTools on the Reddit tab, and filter the
Console by `[ClearReddit]`: each post's code and result is logged.

---

## Disclaimer

Use at your own risk. This extension clicks through Reddit's own menus the way a person would; it
does not use an API. When Reddit changes its page, it may stop working, and a run can be stopped
partway. The authors accept no responsibility for posts deleted, or left up, by it.

This project is not affiliated with, endorsed by, or sponsored by Reddit, Inc. Reddit is a trademark
of Reddit, Inc.

---

## Contributing

Issues and pull requests are welcome. Run `npm test` before opening a pull request, and keep to the
rules in [CLAUDE.md](CLAUDE.md): no CSS class selectors, and never act on a post that is not the
signed-in account's.

---

## License

[MIT](LICENSE)
