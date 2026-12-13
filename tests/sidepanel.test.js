// The side panel, run against its own HTML with a stand-in chrome API.
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'sidepanel.html'), 'utf8');
const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).replace(/<script[^>]*><\/script>/g, '');

const LISTING = { id: 7, url: 'https://www.reddit.com/r/sample/' };
const POST_PAGE = { id: 7, url: 'https://www.reddit.com/r/sample/comments/abc123/a_title/' };
const OTHER_SITE = { id: 8 }; // without the "tabs" permission, Chrome omits a non-Reddit tab's URL
const NOT_RECORDING = { recording: false, clicks: 0, postGone: null, hasReport: false };
const IDLE = { subreddit: 'sample', signedIn: true, running: false, stopping: false, last: null, recorder: NOT_RECORDING };

let listeners;
let sent;
let page;
let currentTab;

function installChrome() {
  listeners = { activated: [], updated: [], message: [] };
  sent = [];
  global.chrome = {
    runtime: {
      lastError: undefined,
      connect: () => ({ onDisconnect: { addListener: () => {} } }),
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
    },
    storage: { sync: { get: (_key, cb) => cb({ debugMode: false }), set: jest.fn() } },
    windows: { getCurrent: () => Promise.resolve({ id: 1 }) },
    tabs: {
      query: jest.fn(() => Promise.resolve([currentTab])),
      onActivated: { addListener: (fn) => listeners.activated.push(fn) },
      onUpdated: { addListener: (fn) => listeners.updated.push(fn) },
      sendMessage: jest.fn((tabId, msg, cb) => {
        sent.push({ tabId, msg });
        const reply = page(msg, tabId);
        if (reply === 'unreachable') {
          chrome.runtime.lastError = { message: 'Could not establish connection.' };
          cb(undefined);
          chrome.runtime.lastError = undefined;
        } else cb(reply);
      }),
    },
  };
}

// A page whose recorder behaves like recorder.js: start, stop, a summary, and a report.
function recordingPage(base = IDLE) {
  const recorder = { ...NOT_RECORDING };
  return (msg) => {
    if (msg.action === 'status') return { ...base, recorder: { ...recorder } };
    if (msg.action === 'record') Object.assign(recorder, { recording: true, hasReport: true, clicks: 0 });
    if (msg.action === 'record-stop') Object.assign(recorder, { recording: false, clicks: 3, postGone: true });
    if (msg.action === 'report') return { recorder: 2, steps: [] };
    return { ok: true };
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const $ = (id) => document.getElementById(id);

async function openPanel(tab, reply = (msg) => (msg.action === 'status' ? { ...IDLE } : { ok: true })) {
  currentTab = tab;
  page = reply;
  document.body.innerHTML = body;
  jest.isolateModules(() => require('../sidepanel'));
  await flush();
}

function clickStartTwice(gapMs = 2000) {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
  $('btn-start').click();
  now.mockReturnValue(1_000_000 + gapMs);
  $('btn-start').click();
  now.mockRestore();
}

beforeAll(() => {
  global.RedditAdapter = require('../reddit').RedditAdapter;
});

beforeEach(() => {
  jest.useFakeTimers();
  installChrome();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

afterAll(() => {
  delete global.chrome;
  delete global.RedditAdapter;
});

describe('side panel: deleting', () => {
  it('names the subreddit in view and readies Start', async () => {
    await openPanel(LISTING);

    expect($('place').textContent).toBe('r/sample');
    expect($('status-box').textContent).toBe('Ready to delete your posts in r/sample.');
    expect($('btn-start').disabled).toBe(false);
    expect($('btn-stop').disabled).toBe(true);
  });

  it('says before a run how many of the account’s posts the page shows, and whether the first can be reached', async () => {
    await openPanel(LISTING, () => ({ ...IDLE, preview: { posts: 12, firstButton: true } }));
    expect($('status-box').textContent).toBe('Ready to delete your posts in r/sample.\nFound 12 of your posts on the page so far; more load as it scrolls.');

    await openPanel(LISTING, () => ({ ...IDLE, preview: { posts: 3, firstButton: false } }));
    expect($('status-box').textContent).toMatch(/The first one's "More options" button was not found yet\. It may still be loading/);
    expect($('btn-start').disabled).toBe(false);

    await openPanel(LISTING, () => ({ ...IDLE, preview: { posts: 0, firstButton: null } }));
    expect($('status-box').textContent).toMatch(/None of your posts are on the page yet/);
  });

  it('refuses another site without asking it anything', async () => {
    await openPanel(OTHER_SITE);

    expect($('place').textContent).toBe('Not on Reddit');
    expect($('btn-start').disabled).toBe(true);
    expect($('btn-record').disabled).toBe(true);
    expect(sent).toEqual([]);
  });

  it('refuses to start on a single post', async () => {
    await openPanel(POST_PAGE, () => ({ ...IDLE, subreddit: null }));

    expect($('place').textContent).toBe('Not a subreddit’s list of posts');
    expect($('btn-start').disabled).toBe(true);
    expect($('status-box').textContent).toMatch(/its list of posts/);
  });

  it('asks for a sign-in when Reddit is signed out', async () => {
    await openPanel(LISTING, () => ({ ...IDLE, signedIn: false }));

    expect($('status-box').textContent).toBe('Sign in to Reddit on this page first.');
    expect($('btn-start').disabled).toBe(true);
  });

  it('needs a second click to start, and starts on the subreddit it named', async () => {
    await openPanel(LISTING);
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);

    $('btn-start').click();
    expect(sent.map((s) => s.msg.action)).toEqual(['status']);
    expect($('btn-start').textContent).toBe('Yes, delete my posts in r/sample');

    now.mockReturnValue(1_002_000);
    $('btn-start').click();
    now.mockRestore();
    expect(sent.at(-1)).toEqual({ tabId: 7, msg: { action: 'start', subreddit: 'sample' } });
    expect($('btn-stop').disabled).toBe(false);
  });

  it('does not take a double-click as the confirmation', async () => {
    await openPanel(LISTING);

    clickStartTwice(150);

    expect(sent.map((s) => s.msg.action)).toEqual(['status']);
    expect($('btn-start').textContent).toBe('Yes, delete my posts in r/sample');
  });

  it('says why the page refused to start', async () => {
    await openPanel(LISTING, (msg) => (msg.action === 'status' ? { ...IDLE } : { ok: false, reason: 'subreddit changed' }));

    clickStartTwice();

    expect($('status-box').textContent).toMatch(/different subreddit now/);
    expect($('btn-start').disabled).toBe(false);
    expect($('btn-stop').disabled).toBe(true);
  });

  it('shows status only from the tab in view', async () => {
    await openPanel(LISTING);
    const deliver = (msg, tabId) => listeners.message.forEach((fn) => fn(msg, { tab: { id: tabId } }));

    deliver({ type: 'done', deleted: 9, skipped: 0, unconfirmed: 0 }, 99);
    expect($('status-box').textContent).toBe('Ready to delete your posts in r/sample.');

    deliver({ type: 'done', deleted: 4, skipped: 0, unconfirmed: 0 }, 7);
    expect($('status-box').textContent).toBe('Done. Deleted 4 post(s).');
  });

  it('says plainly when a run found no posts at all', async () => {
    await openPanel(LISTING, () => ({ ...IDLE, last: { type: 'done', deleted: 0, skipped: 0, unconfirmed: 0, empty: true } }));

    expect($('status-box').textContent).toMatch(/^Found no posts of yours to delete in this list\. .*reads Reddit in English/);
  });

  it('shows the result a run reached while the panel was looking elsewhere', async () => {
    await openPanel(LISTING, () => ({ ...IDLE, last: { type: 'done', deleted: 5, skipped: 1, unconfirmed: 0 } }));

    expect($('status-box').textContent).toBe('Done. Deleted 5 post(s).\nSkipped 1 with no Delete option.');
  });

  it('keeps Start off while a stopped run finishes its post, and after Stop is pressed', async () => {
    await openPanel(LISTING, () => ({ ...IDLE, stopping: true }));
    expect($('status-box').textContent).toBe('Stopping after the post in hand.');
    expect($('btn-start').disabled).toBe(true);

    await openPanel(LISTING, () => ({ ...IDLE, running: true }));
    $('btn-stop').click();
    expect($('btn-start').disabled).toBe(true);
    expect($('btn-stop').disabled).toBe(true);
  });

  it('keeps Start off when the page cannot be reached', async () => {
    await openPanel(LISTING, () => 'unreachable');

    expect($('status-box').textContent).toMatch(/Reload the page/);
    expect($('btn-start').disabled).toBe(true);
  });

  it('keeps Start off while a recording runs', async () => {
    await openPanel(LISTING, () => ({ ...IDLE, recorder: { ...NOT_RECORDING, recording: true } }));

    expect($('btn-start').disabled).toBe(true);
    expect($('btn-record').textContent).toBe('Stop recording');
  });

  it('shows the tab switched to last, even when an earlier check answers later', async () => {
    let releaseFirst;
    await openPanel(OTHER_SITE);
    chrome.tabs.query
      .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = () => resolve([LISTING]))))
      .mockImplementationOnce(() => Promise.resolve([OTHER_SITE]));

    listeners.activated.forEach((fn) => fn());
    listeners.activated.forEach((fn) => fn());
    await flush();
    releaseFirst();
    await flush();

    expect($('place').textContent).toBe('Not on Reddit');
    expect($('btn-start').disabled).toBe(true);
  });

  it('drops a status answer from a tab no longer in view', async () => {
    let answer;
    await openPanel(LISTING);
    chrome.tabs.sendMessage.mockImplementation((_tabId, _msg, cb) => (answer = cb));
    listeners.activated[0]();
    await flush();

    currentTab = OTHER_SITE;
    listeners.activated[0]();
    await flush();
    answer({ ...IDLE });

    expect($('place').textContent).toBe('Not on Reddit');
    expect($('btn-start').disabled).toBe(true);
  });
});

describe('side panel: recording', () => {
  it('records, follows the page while recording, then shows and copies the report', async () => {
    const writeText = jest.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await openPanel(LISTING, recordingPage());

    $('btn-record').click();
    await flush();
    expect($('btn-record').textContent).toBe('Stop recording');
    expect($('record-status').textContent).toMatch(/^Recording\. 0 click\(s\)/);

    const polls = chrome.tabs.sendMessage.mock.calls.length;
    jest.advanceTimersByTime(1000);
    expect(chrome.tabs.sendMessage.mock.calls.length).toBeGreaterThan(polls);

    $('btn-record').click();
    await flush();
    expect($('btn-record').textContent).toBe('Record a delete');
    expect($('record-status').textContent).toMatch(/Recorded 3 click\(s\)\. The post is gone from the page\./);
    expect(JSON.parse($('report').value)).toEqual({ recorder: 2, steps: [] });
    expect($('report').hidden).toBe(false);

    const afterStop = chrome.tabs.sendMessage.mock.calls.length;
    jest.advanceTimersByTime(3000);
    expect(chrome.tabs.sendMessage.mock.calls.length).toBe(afterStop);

    $('btn-copy').click();
    await flush();
    expect(writeText).toHaveBeenCalledWith($('report').value);
    expect($('record-status').textContent).toBe('Report copied.');
  });

  it('selects the report for copying by hand when the clipboard refuses', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true });
    await openPanel(LISTING, recordingPage());
    $('btn-record').click();
    await flush();
    $('btn-record').click();
    await flush();

    $('btn-copy').click();
    await flush();

    expect($('record-status').textContent).toMatch(/press Cmd\+C/);
  });

  it('keeps a finished report reachable after Reddit moves to another address', async () => {
    await openPanel(POST_PAGE, (msg) =>
      msg.action === 'report'
        ? { recorder: 2, steps: [] }
        : { ...IDLE, subreddit: null, recorder: { recording: false, clicks: 3, postGone: true, hasReport: true } },
    );

    expect(JSON.parse($('report').value)).toEqual({ recorder: 2, steps: [] });
    expect($('btn-copy').disabled).toBe(false);
    expect($('btn-record').disabled).toBe(true);
  });

  it('lets a recording be stopped from a page that left the list', async () => {
    await openPanel(POST_PAGE, () => ({ ...IDLE, subreddit: null, recorder: { ...NOT_RECORDING, recording: true, clicks: 2, postGone: false } }));

    expect($('btn-record').disabled).toBe(false);
    expect($('btn-record').textContent).toBe('Stop recording');
  });

  it('keeps Record off while a delete run is going', async () => {
    await openPanel(LISTING, () => ({ ...IDLE, running: true }));

    expect($('btn-record').disabled).toBe(true);
  });
});
