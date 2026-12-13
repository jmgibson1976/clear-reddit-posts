// The icon toggle, driven through background.js with a stand-in chrome API.

let onConnect;
let onClicked;

function load({ hasClose = true } = {}) {
  global.chrome = {
    runtime: { onConnect: { addListener: (fn) => (onConnect = fn) } },
    action: { onClicked: { addListener: (fn) => (onClicked = fn) } },
    sidePanel: {
      open: jest.fn(() => Promise.resolve()),
      setOptions: jest.fn(() => Promise.resolve()),
      ...(hasClose ? { close: jest.fn(() => Promise.resolve()) } : {}),
    },
  };
  jest.isolateModules(() => require('../background'));
}

function panelPort(windowId) {
  const port = { name: `sidepanel:${windowId}`, disconnectListeners: [] };
  port.onDisconnect = { addListener: (fn) => port.disconnectListeners.push(fn) };
  port.disconnect = () => port.disconnectListeners.forEach((fn) => fn());
  onConnect(port);
  return port;
}

afterEach(() => {
  delete global.chrome;
});

describe('background icon toggle', () => {
  it('opens the panel in the window whose icon was clicked', async () => {
    load();

    await onClicked({ windowId: 3 });

    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 3 });
  });

  it('closes only that window’s panel when it is open', async () => {
    load();
    panelPort(3);

    await onClicked({ windowId: 3 });

    expect(chrome.sidePanel.close).toHaveBeenCalledWith({ windowId: 3 });
    expect(chrome.sidePanel.open).not.toHaveBeenCalled();
  });

  it('opens a panel in a second window instead of closing the first one’s', async () => {
    load();
    panelPort(3);

    await onClicked({ windowId: 4 });

    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 4 });
    expect(chrome.sidePanel.close).not.toHaveBeenCalled();
  });

  it('forgets a panel once it closes', async () => {
    load();
    panelPort(3).disconnect();

    await onClicked({ windowId: 3 });

    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 3 });
  });

  it('falls back to disabling and re-enabling the panel where close() does not exist', async () => {
    load({ hasClose: false });
    panelPort(3);

    await onClicked({ windowId: 3 });

    expect(chrome.sidePanel.setOptions.mock.calls).toEqual([[{ enabled: false }], [{ enabled: true, path: 'sidepanel.html' }]]);
  });

  it('ignores ports that are not a side panel’s', async () => {
    load();
    onConnect({ name: 'something-else', onDisconnect: { addListener: () => {} } });

    await onClicked({ windowId: 3 });

    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 3 });
  });
});
