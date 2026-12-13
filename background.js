/**
 * Background service worker: toggles the side panel when the extension icon is clicked.
 *
 * Which windows have the panel open is tracked through long-lived ports from sidepanel.js, named
 * `sidepanel:<windowId>`: a port exists while that window's panel is open and disconnects when it
 * closes, and the panel reconnects after a service worker restart.
 */

const openPanels = new Map();

chrome.runtime.onConnect.addListener((port) => {
  const match = /^sidepanel:(\d+)$/.exec(port.name);
  if (!match) return;
  const windowId = Number(match[1]);
  openPanels.set(windowId, port);
  port.onDisconnect.addListener(() => {
    if (openPanels.get(windowId) === port) openPanels.delete(windowId);
  });
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!openPanels.has(tab.windowId)) {
    // Opening must stay synchronous in the click handler, before any await, or Chrome refuses it.
    chrome.sidePanel.open({ windowId: tab.windowId }).catch((error) => console.warn('[ClearReddit] side panel', error));
    return;
  }
  if (chrome.sidePanel.close) {
    await chrome.sidePanel.close({ windowId: tab.windowId });
  } else {
    // Older Chrome has no close(); disabling and re-enabling closes the panel in every window.
    await chrome.sidePanel.setOptions({ enabled: false });
    await chrome.sidePanel.setOptions({ enabled: true, path: 'sidepanel.html' });
  }
});
