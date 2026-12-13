/**
 * Shared debug logger.
 *
 * Scripts call `log(...)` instead of `console.log`. Logging is a no-op unless
 * "Debug logging" is on in the side panel, which stores { debugMode: true } in
 * chrome.storage.sync. The flag is cached because content scripts cannot await
 * storage before their first synchronous run.
 */

let _debugEnabled = false;

chrome.storage.sync.get('debugMode', ({ debugMode }) => {
  _debugEnabled = !!debugMode;
});

chrome.storage.onChanged.addListener((changes) => {
  if ('debugMode' in changes) {
    _debugEnabled = !!changes.debugMode.newValue;
  }
});

/**
 * Logs to the console only when debug mode is enabled.
 * @param {...any} args
 */
function log(...args) {
  if (_debugEnabled) console.log('[ClearReddit]', ...args);
}

/**
 * Always logs warnings regardless of debug mode.
 * @param {...any} args
 */
function warn(...args) {
  console.warn('[ClearReddit]', ...args);
}

if (typeof module !== 'undefined') module.exports = { log, warn };
