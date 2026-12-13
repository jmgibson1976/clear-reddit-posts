/**
 * Side panel script.
 *
 * Stays open across tab changes and re-reads the active tab, so it always names the subreddit the
 * next run would clear. Deleting is irreversible, so Start takes two clicks: the first arms it and
 * names the subreddit, the second (after CONFIRM_MIN_MS, so a double-click is not a confirmation,
 * and within CONFIRM_WINDOW_MS) sends "start" with that subreddit, and the page refuses if it is no
 * longer on that subreddit's list.
 *
 * Run status from a page is shown only while that page's tab is the one in view; switching back
 * asks the page for its last status, so a result reached while away is not lost. Answers from an
 * earlier tab are dropped (detectSeq).
 *
 * The recorder (recorder.js) sits under "Something not working?": starting it needs a subreddit's
 * list, but a recording can be stopped and its report copied from any Reddit page, since the page
 * keeps both when Reddit moves to another address without reloading. While it records, the panel
 * asks the page for its summary every POLL_MS.
 */

const CONFIRM_WINDOW_MS = 5000;
const CONFIRM_MIN_MS = 700;
const POLL_MS = 1000;
const REDDIT_HOST = 'www.reddit.com';
const OPEN_A_LIST = 'Open the subreddit on www.reddit.com whose posts you want to clear: its list of posts, not a single post.';
const SIGN_IN = 'Sign in to Reddit on this page first.';

const elPlace = document.getElementById('place');
const elStatus = document.getElementById('status-box');
const elRecordStatus = document.getElementById('record-status');
const elReport = document.getElementById('report');
const btnStart = document.getElementById('btn-start');
const btnStop = document.getElementById('btn-stop');
const btnRecord = document.getElementById('btn-record');
const btnCopy = document.getElementById('btn-copy');
const chkDebug = document.getElementById('chk-debug');

let activeTabId = null;
let subreddit = null;
let page = { reachable: false, signedIn: false, running: false, stopping: false, recording: false };
let armedAt = 0;
let armedUntil = 0;
let detectSeq = 0;
let poll = null;

chrome.storage.sync.get('debugMode', ({ debugMode }) => {
  chkDebug.checked = !!debugMode;
});

chkDebug.addEventListener('change', () => {
  chrome.storage.sync.set({ debugMode: chkDebug.checked });
});

async function detectTab() {
  const seq = ++detectSeq;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (seq !== detectSeq || !tab) return;
  activeTabId = tab.id;
  disarm();
  stopPolling();
  clearReport();
  elRecordStatus.textContent = '';
  page = { reachable: false, signedIn: false, running: false, stopping: false, recording: false };

  // Without the "tabs" permission, Chrome gives the URL only of reddit.com tabs; any other tab has none.
  const url = tab.url ? new URL(tab.url) : null;
  subreddit = null;
  if (!url || url.hostname !== REDDIT_HOST) {
    elPlace.textContent = 'Not on Reddit';
    setStatus(OPEN_A_LIST, 'error');
    updateButtons();
    return;
  }
  subreddit = RedditAdapter.subreddit(url.pathname);
  elPlace.textContent = subreddit ? `r/${subreddit}` : 'Not a subreddit’s list of posts';
  updateButtons();
  refresh(seq);
}

function refresh(seq = detectSeq) {
  chrome.tabs.sendMessage(activeTabId, { action: 'status' }, (resp) => {
    if (seq !== detectSeq) return;
    if (chrome.runtime.lastError || !resp) {
      stopPolling();
      page.reachable = false;
      updateButtons();
      setStatus('Reload the page once so the extension can reach it.', 'error');
      return;
    }
    show(resp, seq);
  });
}

function show(resp, seq) {
  page = { reachable: true, signedIn: !!resp.signedIn, running: !!resp.running, stopping: !!resp.stopping, recording: !!resp.recorder?.recording };
  updateButtons();
  if (page.running) {
    if (resp.last?.type === 'progress') render(resp.last);
    else setStatus('Deleting…');
  } else if (page.stopping) {
    setStatus('Stopping after the post in hand.');
  } else if (resp.last && resp.last.type !== 'progress') {
    render(resp.last);
  } else if (!subreddit) {
    setStatus(OPEN_A_LIST, 'error');
  } else if (!page.signedIn) {
    setStatus(SIGN_IN, 'error');
  } else {
    setStatus(readyLine(resp.preview));
  }
  if (resp.recorder) showRecorder(resp.recorder, seq);
}

// What the page found, read without pressing anything, so a run that cannot work says so before it starts.
function readyLine(preview) {
  const ready = `Ready to delete your posts in r/${subreddit}.`;
  if (!preview) return ready;
  if (preview.posts === 0) return `${ready}\nNone of your posts are on the page yet; more load as it scrolls.`;
  const found = `${ready}\nFound ${preview.posts} of your posts on the page so far; more load as it scrolls.`;
  return preview.firstButton ? found : `${found}\nThe first one's "More options" button was not found yet. It may still be loading; if this stays, a run would likely stop at once.`;
}

function updateButtons() {
  const { reachable, signedIn, running, stopping, recording } = page;
  btnStart.disabled = !reachable || !subreddit || !signedIn || running || stopping || recording;
  btnStop.disabled = !running;
  btnRecord.disabled = !reachable || running || stopping || (!recording && !subreddit);
  btnRecord.textContent = recording ? 'Stop recording' : 'Record a delete';
  btnRecord.classList.toggle('recording', recording);
}

// The port tells background.js which window's panel is open; reconnect if the service worker restarts.
chrome.windows.getCurrent().then(({ id }) => {
  const connect = () => chrome.runtime.connect({ name: `sidepanel:${id}` }).onDisconnect.addListener(connect);
  connect();
});

chrome.tabs.onActivated.addListener(() => detectTab());
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (tabId === activeTabId && (info.status === 'complete' || info.url)) detectTab();
});

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.tab?.id === activeTabId) render(msg);
});

function render(msg) {
  if (msg.type === 'progress') {
    setStatus(`Deleted ${msg.deleted} post(s)…${msg.skipped ? `\nSkipped ${msg.skipped} with no Delete option.` : ''}`);
  }
  if (msg.type === 'done') {
    const notes = [
      msg.skipped ? `Skipped ${msg.skipped} with no Delete option.` : '',
      msg.unconfirmed ? `${msg.unconfirmed} did not disappear; reload and run again to retry them.` : '',
    ].filter(Boolean);
    const summary = msg.empty
      ? 'Found no posts of yours to delete in this list. If it still shows posts of yours, the extension could not recognize them (it reads Reddit in English).'
      : `Done. Deleted ${msg.deleted} post(s).`;
    setStatus([summary, ...notes].join('\n'), 'done');
    finished();
  }
  if (msg.type === 'error') {
    setStatus(msg.message, 'error');
    finished();
  }
}

function finished() {
  page.running = false;
  page.stopping = false;
  updateButtons();
}

const START_REFUSALS = {
  'not on a subreddit': OPEN_A_LIST,
  'subreddit changed': 'The page is on a different subreddit now. Check the name above and start again.',
  'not signed in': SIGN_IN,
  'already running': 'It is already running on this page.',
  stopping: 'Still finishing the last post. Try again in a few seconds.',
  recording: 'Stop the recording first.',
};

btnStart.addEventListener('click', () => {
  if (!subreddit) return;
  if (Date.now() > armedUntil) {
    armedAt = Date.now();
    armedUntil = armedAt + CONFIRM_WINDOW_MS;
    btnStart.textContent = `Yes, delete my posts in r/${subreddit}`;
    btnStart.classList.add('confirming');
    setStatus(`This deletes every post of yours in r/${subreddit} that Reddit lets you delete. It cannot be undone.\nClick again within ${CONFIRM_WINDOW_MS / 1000} seconds to start.`);
    setTimeout(() => {
      if (Date.now() > armedUntil) disarm();
    }, CONFIRM_WINDOW_MS + 50);
    return;
  }
  if (Date.now() - armedAt < CONFIRM_MIN_MS) return;
  disarm();
  page.running = true;
  updateButtons();
  setStatus('Deleting…');
  chrome.tabs.sendMessage(activeTabId, { action: 'start', subreddit }, (resp) => {
    if (chrome.runtime.lastError || !resp?.ok) {
      setStatus(START_REFUSALS[resp?.reason] ?? 'Could not reach the page. Reload it and try again.', 'error');
      page.running = resp?.reason === 'already running';
      updateButtons();
    }
  });
});

btnStop.addEventListener('click', () => {
  chrome.tabs.sendMessage(activeTabId, { action: 'stop' }, () => void chrome.runtime.lastError);
  page.running = false;
  page.stopping = true;
  updateButtons();
  setStatus('Stopping after the post in hand.');
});

function disarm() {
  armedUntil = 0;
  btnStart.textContent = 'Delete my posts';
  btnStart.classList.remove('confirming');
}

function setStatus(text, cls = '') {
  elStatus.textContent = text;
  elStatus.className = cls;
}

// Recorder

function postLine(postGone) {
  if (postGone === null) return 'No post clicked yet.';
  return postGone ? 'The post is gone from the page.' : 'The post is still on the page.';
}

function showRecorder(summary, seq) {
  if (summary.recording) {
    elRecordStatus.textContent = `Recording. ${summary.clicks} click(s) so far. ${postLine(summary.postGone)}`;
    startPolling();
    return;
  }
  stopPolling();
  if (!summary.hasReport) {
    elRecordStatus.textContent = '';
    return;
  }
  elRecordStatus.textContent = `Recorded ${summary.clicks} click(s). ${postLine(summary.postGone)}\nCopy the report below.`;
  loadReport(seq);
}

function loadReport(seq) {
  chrome.tabs.sendMessage(activeTabId, { action: 'report' }, (report) => {
    if (seq !== detectSeq || chrome.runtime.lastError || !report) return;
    elReport.value = JSON.stringify(report, null, 1);
    elReport.hidden = false;
    btnCopy.disabled = false;
  });
}

function clearReport() {
  elReport.value = '';
  elReport.hidden = true;
  btnCopy.disabled = true;
}

function startPolling() {
  if (!poll) poll = setInterval(() => refresh(), POLL_MS);
}

function stopPolling() {
  clearInterval(poll);
  poll = null;
}

btnRecord.addEventListener('click', () => {
  const seq = detectSeq;
  btnRecord.disabled = true;
  if (!page.recording) clearReport();
  chrome.tabs.sendMessage(activeTabId, { action: page.recording ? 'record-stop' : 'record' }, (resp) => {
    if (chrome.runtime.lastError) {
      elRecordStatus.textContent = 'Could not reach the page. Reload it and try again.';
      updateButtons();
      return;
    }
    if (resp?.ok === false && resp.reason === 'running') elRecordStatus.textContent = 'Stop the delete run first.';
    refresh(seq);
  });
});

btnCopy.addEventListener('click', () => {
  navigator.clipboard.writeText(elReport.value).then(
    () => (elRecordStatus.textContent = 'Report copied.'),
    () => {
      elReport.focus();
      elReport.select();
      elRecordStatus.textContent = 'Could not copy automatically. The report is selected; press Cmd+C (Ctrl+C on Windows).';
    },
  );
});

detectTab();
