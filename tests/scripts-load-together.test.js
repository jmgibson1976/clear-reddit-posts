// Chrome runs an extension's content scripts in one shared scope, in manifest order, and the panel's
// scripts in one page; a top-level name declared in two of them is a syntax error that stops every
// one from loading. Jest loads each file on its own, so only this test sees the scripts together.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const source = (files) => files.map((file) => fs.readFileSync(path.join(root, file), 'utf8')).join('\n;\n');

describe('scripts that share a scope', () => {
  it('the content scripts load together and register the page’s message listener', () => {
    const files = manifest.content_scripts[0].js;
    const listeners = [];
    const chrome = {
      runtime: { onMessage: { addListener: (fn) => listeners.push(fn) }, sendMessage: () => Promise.resolve() },
      storage: { sync: { get: () => {} }, onChanged: { addListener: () => {} } },
    };

    const load = new Function('chrome', 'module', source(files));
    load(chrome, undefined);

    expect(listeners).toHaveLength(1);
    let reply;
    listeners[0]({ action: 'status' }, {}, (r) => (reply = r));
    expect(reply).toMatchObject({ subreddit: 'sample', running: false, preview: { posts: 0, firstButton: null }, recorder: { recording: false } });
  });

  it('the side panel’s scripts load together', () => {
    const html = fs.readFileSync(path.join(root, 'sidepanel.html'), 'utf8');
    const files = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);

    expect(files).toEqual(['reddit.js', 'sidepanel.js']);
    expect(() => new Function('chrome', 'module', source(files))).not.toThrow();
  });
});
