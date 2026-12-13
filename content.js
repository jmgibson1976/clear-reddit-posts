/**
 * Content script: runs the delete loop on a subreddit's list of posts, and the recorder.
 *
 * Messages from the side panel:
 *   { action: "start", subreddit }  begin deleting, if the page is still on that subreddit's list
 *   { action: "stop"   }  stop after the post in hand
 *   { action: "status" }  { subreddit, signedIn, running, stopping, last, recorder }
 *   { action: "record" | "record-stop" | "report" }  the recorder (recorder.js)
 *
 * Status sent back:
 *   { type: "progress", deleted, skipped }
 *   { type: "done",     deleted, skipped, unconfirmed }
 *   { type: "error",    message, deleted }
 *
 * The loop is ClearThreadsPosts' (keep them alike, so a fix carries across). Posts go one at a time
 * with a pause between them; the page loads more as it scrolls, so the loop scrolls when it runs
 * out and ends when nothing new loads. Until the first post is deleted, a menu or dialog without
 * the expected control stops the run quickly and says what it showed; after that,
 * MAX_MISSES_IN_A_ROW posts without one stop it. A run is tied to the list (subreddit and sort) and
 * the signed-in account it started with, and stops if either changes.
 */

const DELAY_MIN_MS = 2500;
const DELAY_JITTER_MS = 2000;
const SCROLL_WAIT_MS = 2500;
const MAX_EMPTY_SCROLLS = 3;
const MAX_FAILURES_IN_A_ROW = 3;
const MAX_MISSES_BEFORE_ANY_DELETE = 2;
const MAX_MISSES_IN_A_ROW = 5;

/**
 * Builds the delete loop around an adapter; the browser wiring and the tests both use it.
 * @param {{adapter: object, send: Function, sleep?: Function, scroll?: Function, pause?: Function}} deps
 * @returns {{start: Function, stop: Function, isRunning: Function, status: Function}}
 */
function createClearer({ adapter, send, sleep = defaultSleep, scroll = () => adapter.loadMore(), pause = randomPause }) {
  let running = false;
  let active = null;
  let last = null;

  const report = (payload) => {
    last = payload;
    send(payload);
  };

  async function run(subreddit, listing, me, stats) {
    const attempted = new Set();
    let failures = 0;
    let misses = 0;
    let lastMiss = null;
    let emptyScrolls = 0;

    const fail = (message) => {
      running = false;
      report({ type: 'error', deleted: stats.deleted, message });
    };

    while (running) {
      if (adapter.listing() !== listing) {
        return fail(`The page left the r/${subreddit} list the run started on, so the run stopped. Deleted ${stats.deleted}.`);
      }
      if (adapter.signedInUserId() !== me) {
        return fail(`The signed-in Reddit account changed, so the run stopped. Deleted ${stats.deleted}.`);
      }
      const next = adapter.getPosts().find((post) => !attempted.has(post.code));
      if (!next) {
        if (emptyScrolls >= MAX_EMPTY_SCROLLS) break;
        emptyScrolls++;
        scroll();
        await sleep(SCROLL_WAIT_MS);
        continue;
      }
      emptyScrolls = 0;
      attempted.add(next.code);
      next.el.scrollIntoView?.({ block: 'center' });

      const { status, seen = [] } = await adapter.deletePost(next);
      log('post', next.code, status, seen);
      if (status === 'blocked') {
        const shown = seen.length ? seen.join(', ') : 'nothing readable';
        return fail(
          `A Reddit menu or Delete dialog stayed open, so the run stopped rather than guess which post it belonged to. It showed: ${shown}. Deleted ${stats.deleted}.`
        );
      }
      if (status === 'deleted') {
        stats.deleted++;
        failures = 0;
        misses = 0;
      } else {
        if (status === 'no-delete' || status === 'no-button' || status === 'no-menu') stats.skipped++;
        else {
          stats.unconfirmed++;
          failures++;
        }
        if (status !== 'not-gone') {
          lastMiss = { status, seen };
          misses++;
          if (stats.deleted === 0 && misses >= MAX_MISSES_BEFORE_ANY_DELETE) return fail(missMessage(lastMiss));
          if (misses >= MAX_MISSES_IN_A_ROW) {
            return fail(`${misses} posts in a row had no Delete to press. ${missMessage(lastMiss, false)} Deleted ${stats.deleted}.`);
          }
        }
        if (failures >= MAX_FAILURES_IN_A_ROW) {
          const latest =
            status === 'not-gone'
              ? 'The last was confirmed but its link stayed on screen; reload the subreddit to see whether it went, then run it again.'
              : missMessage({ status, seen }, false);
          return fail(`${failures} posts in a row did not go. ${latest} Deleted ${stats.deleted}.`);
        }
      }
      report({ type: 'progress', deleted: stats.deleted, skipped: stats.skipped });
      await sleep(pause());
    }

    const stopped = !running;
    running = false;
    if (!stopped && stats.deleted === 0 && lastMiss) return fail(missMessage(lastMiss));
    report({ type: 'done', ...stats, ...(attempted.size === 0 && !stopped ? { empty: true } : {}) });
  }

  return {
    start(expected) {
      if (running) return { ok: false, reason: 'already running' };
      // A stopped run finishes the post in hand first; a second loop beside it would click over it.
      if (active) return { ok: false, reason: 'stopping' };
      const subreddit = adapter.subreddit();
      if (!subreddit) return { ok: false, reason: 'not on a subreddit' };
      // The panel confirmed a named subreddit; never start on another one.
      if (expected !== undefined && expected.toLowerCase() !== subreddit.toLowerCase()) return { ok: false, reason: 'subreddit changed' };
      const me = adapter.signedInUserId();
      if (!me) return { ok: false, reason: 'not signed in' };
      const listing = adapter.listing();
      running = true;
      last = null;
      const stats = { deleted: 0, skipped: 0, unconfirmed: 0 };
      active = run(subreddit, listing, me, stats)
        .catch((error) => {
          running = false;
          warn('the delete loop failed', error);
          report({ type: 'error', deleted: stats.deleted, message: `Something went wrong: ${error?.message ?? error}` });
        })
        .finally(() => {
          active = null;
        });
      return { ok: true };
    },
    stop() {
      running = false;
      return { ok: true };
    },
    isRunning: () => running,
    status: () => ({ running, stopping: !running && active !== null, last }),
  };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function missMessage({ status, seen }, nothingDeleted = true) {
  const shown = seen.length ? seen.join(', ') : 'nothing readable';
  const outcome = nothingDeleted ? ', so nothing was deleted' : '';
  if (status === 'no-button') return `The post's "More options" button could not be found${outcome}.`;
  if (status === 'no-menu') return `The post's "More options" button was pressed, but its menu did not open${outcome}.`;
  return status === 'no-delete'
    ? `The post's menu had no Delete${outcome}. The menu showed: ${shown}.`
    : `Delete was chosen, but no "Yes, Delete" button appeared to confirm it${outcome}. The dialog showed: ${shown}.`;
}

// Uneven pauses, a person's pace, so Reddit does not read the run as a burst.
function randomPause() {
  return DELAY_MIN_MS + Math.floor(Math.random() * DELAY_JITTER_MS);
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  const clearer = createClearer({
    adapter: RedditAdapter,
    send: (payload) => chrome.runtime.sendMessage(payload).catch(() => {}),
  });
  const recorder = createRecorder();
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    const recording = recorder.summary().recording;
    const deleting = clearer.status().running || clearer.status().stopping;
    if (msg.action === 'start') sendResponse(recording ? { ok: false, reason: 'recording' } : clearer.start(msg.subreddit));
    if (msg.action === 'stop') sendResponse(clearer.stop());
    if (msg.action === 'status') {
      sendResponse({
        subreddit: RedditAdapter.subreddit(),
        signedIn: RedditAdapter.signedInUserId() !== null,
        ...(clearer.status().running ? {} : { preview: RedditAdapter.preview() }),
        ...clearer.status(),
        recorder: recorder.summary(),
      });
    }
    if (msg.action === 'record') sendResponse(deleting ? { ok: false, reason: 'running' } : recorder.start());
    if (msg.action === 'record-stop') sendResponse(recorder.stop());
    if (msg.action === 'report') sendResponse(recorder.report());
  });
}

if (typeof module !== 'undefined') {
  module.exports = { createClearer, MAX_EMPTY_SCROLLS, MAX_FAILURES_IN_A_ROW, MAX_MISSES_BEFORE_ANY_DELETE, MAX_MISSES_IN_A_ROW };
}
