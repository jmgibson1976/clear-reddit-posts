/**
 * Records how Reddit's page behaves while you delete one post by hand, so the automatic delete is
 * written against the real page rather than a guess. It never clicks anything.
 *
 * On start it describes the page: which elements carry a post's /comments/ link (the post
 * containers), their attributes, the controls inside the first one, and where the signed-in
 * account's name might be read from. Then, for each click you make, it records the clicked
 * element's path through the page (shadow roots included), the controls, menus, and dialogs that
 * appear and the messages announced before the next press (within APPEAR_WINDOW_MS), and what
 * happens to the post you clicked in.
 *
 * Values that look like secrets are blanked, and links lose their query strings, so the report can
 * be pasted; it still holds usernames and the deleted post's link.
 */

const APPEAR_WINDOW_MS = 8000;
const POLL_MS = 400;
const PRESS_TO_CLICK_MS = 2000;
const MAX_RECORDING_MS = 10 * 60 * 1000;
const MAX_STEPS = 30;
const MAX_APPEARED = 40;
const VALUE_MAX = 100;
const DEEP_PATH_ENTRIES = 6;

const POST_LINK_PATH = /\/comments\/([a-z0-9]+)/i;
const USER_PATH = /^(?:https:\/\/www\.reddit\.com)?\/user\/([^/?#]+)\/?(?:[?#].*)?$/i;
const CONTROLS = [
  'button',
  'a[role]',
  '[role="button"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  'dialog',
  '[aria-haspopup]',
].join(', ');
const REGIONS = '[role="alert"], [role="status"], [aria-live]';
const CONTAINER_TAG = /menu|dialog|modal|overlay|popover|popup|toast/i;
const SHORT_ATTRS = /^(role|aria-.+|icon-name|type|slot|name|id|data-testid|noun|href|open|disabled|popover)$|author|permalink|post|menu|delete|overflow|action|user/i;
const SECRET_NAME = /csrf|token|secret|password|passwd|nonce|cookie|session|email|(^|[-_])(auth|key|sig|signature)($|[-_])/i;

function clip(value, max = VALUE_MAX) {
  const text = String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** An attribute's value as the report shows it: secrets blanked, links without query or fragment. */
function safeValue(name, value) {
  if (SECRET_NAME.test(name)) return '[redacted]';
  const text = String(value);
  return clip(/^(https?:\/\/|\/)/i.test(text) ? text.replace(/[?#].*$/s, '') : text);
}

function attributesOf(el, keep) {
  const attrs = {};
  for (const { name, value } of el.attributes) {
    if (name !== 'class' && name !== 'style' && keep(name)) attrs[name] = safeValue(name, value);
  }
  return attrs;
}

/**
 * A short, JSON-safe description of an element. `full` keeps every attribute but class and style;
 * `deep` adds its text and icon, which costs a walk of its subtree, so ancestors skip it.
 */
function describe(el, { full = false, deep = true } = {}) {
  const out = { tag: el.tagName.toLowerCase() };
  const attrs = attributesOf(el, (name) => full || SHORT_ATTRS.test(name));
  if (Object.keys(attrs).length) out.attrs = attrs;
  if (deep) {
    const label = deepText(el, 80);
    if (label) out.label = clip(label, 60);
    const icon = el.matches('svg[icon-name]') ? el : deepAll(el, 'svg[icon-name]')[0];
    if (icon) out.icon = icon.getAttribute('icon-name');
  }
  const shadow = shadowMode(el);
  if (shadow) out.shadow = shadow;
  if (!isShown(el)) out.hidden = true;
  return out;
}

/** The nearest menu- or dialog-like element at or above el, and how many levels up it is. */
function containerOf(el) {
  let depth = 0;
  for (let node = el; node && depth < 25; node = deepParent(node), depth += 1) {
    const role = node.getAttribute('role');
    if (role === 'menu' || role === 'dialog' || role === 'alertdialog' || node.tagName === 'DIALOG' || node.hasAttribute('popover')) {
      return { depth, ...describe(node, { deep: false }) };
    }
    if (depth > 0 && CONTAINER_TAG.test(node.tagName)) return { depth, ...describe(node, { deep: false }) };
  }
  return null;
}

/** Tag names from el up toward the document, marking where a shadow boundary is crossed. */
function ancestry(el, limit = 14) {
  const out = [];
  for (let node = el; node && out.length < limit; ) {
    const parent = node.parentNode;
    out.push(node.tagName.toLowerCase());
    if (parent && parent.nodeType === 11 && parent.host) {
      out.push(`#shadow-root(${parent.host.shadowRoot ? 'open' : 'closed'})`);
      node = parent.host;
    } else node = node.parentElement;
  }
  return out;
}

/** The post id this element names through a /comments/ path in any attribute, or null. */
function postIdOf(el) {
  for (const { value } of el.attributes) {
    const match = POST_LINK_PATH.exec(value);
    if (match) return match[1].toLowerCase();
  }
  return null;
}

function controlsIn(el) {
  return deepAll(el, CONTROLS)
    .slice(0, MAX_APPEARED)
    .map((control) => ({ ...describe(control), ancestry: ancestry(control, 6) }));
}

/** A click inside a closed shadow root reaches the page as a click on its host; look inside at the click's point. */
function insideClosed(target, event) {
  let el = target;
  for (let depth = 0; depth < 5 && shadowMode(el) === 'closed'; depth += 1) {
    const shadow = shadowRootOf(el);
    const found = typeof shadow.elementFromPoint === 'function' ? shadow.elementFromPoint(event.clientX, event.clientY) : null;
    if (!found || found === el) break;
    el = found;
  }
  return el === target ? null : { ...describe(el), ancestry: ancestry(el, 8) };
}

function describePage(root) {
  const all = deepElements(root);
  const containers = all.filter((el) => el.tagName !== 'A' && postIdOf(el));
  const containerSet = new Set(containers);
  const insidePost = new Set();
  for (const container of containers) for (const el of deepElements(container)) insidePost.add(el);
  const outermost = containers.filter((el) => !insidePost.has(el));

  const byTag = new Map();
  for (const el of containers) {
    const entry = byTag.get(el.tagName) ?? { tag: el.tagName.toLowerCase(), count: 0, outermost: 0, attrNames: new Set(), sample: describe(el, { full: true, deep: false }) };
    entry.count += 1;
    if (!insidePost.has(el)) entry.outermost += 1;
    for (const { name } of el.attributes) entry.attrNames.add(name);
    byTag.set(el.tagName, entry);
  }

  const authorCounts = {};
  for (const el of outermost) {
    for (const { name, value } of el.attributes) {
      if (!/author/i.test(name)) continue;
      authorCounts[name] ??= {};
      authorCounts[name][value] = (authorCounts[name][value] ?? 0) + 1;
    }
  }

  const first = outermost[0];
  const firstPost = first
    ? {
        tag: first.tagName.toLowerCase(),
        ancestry: ancestry(first),
        controls: controlsIn(first),
        userLinks: deepAll(first, 'a[href]')
          .filter((a) => USER_PATH.test(a.getAttribute('href')))
          .map((a) => describe(a)),
      }
    : null;

  const shadowHosts = {};
  for (const el of all) {
    const mode = shadowMode(el);
    if (!mode) continue;
    const key = `${el.tagName.toLowerCase()} (${mode})`;
    shadowHosts[key] = (shadowHosts[key] ?? 0) + 1;
  }

  const outsidePosts = all.filter((el) => !insidePost.has(el) && !containerSet.has(el));
  return {
    elements: all.length,
    postContainers: [...byTag.values()].map(({ attrNames, ...rest }) => ({ ...rest, attrNames: [...attrNames] })),
    authorCounts,
    firstPost,
    signedInCandidates: {
      userLinks: outsidePosts
        .filter((el) => el.tagName === 'A' && USER_PATH.test(el.getAttribute('href') ?? ''))
        .slice(0, 10)
        .map((el) => ({ ...describe(el), ancestry: ancestry(el, 8) })),
      userAttributes: outsidePosts
        .filter((el) => [...el.attributes].some(({ name }) => /user|logged|account|karma|avatar/i.test(name)))
        .slice(0, 15)
        .map((el) => describe(el, { full: true, deep: false })),
    },
    shadowHosts,
  };
}

function createRecorder({ root = document, win = window, now = () => Date.now(), clockMs = () => performance.now() } = {}) {
  let recording = false;
  let startedAt = 0;
  let page = null;
  let steps = [];
  let post = null;
  let pressed = null;
  let timer = null;
  let timing = null;

  function measure(key, fn) {
    const begun = clockMs();
    const out = fn();
    timing[key] = Math.max(timing[key] ?? 0, Math.round(clockMs() - begun));
    return out;
  }

  /** What is on screen now: the shown controls, and what each announcement region says. */
  function snapshot(all) {
    return {
      controls: new Set(all.filter((el) => el.matches(CONTROLS) && isShown(el))),
      regions: new Map(all.filter((el) => el.matches(REGIONS)).map((el) => [el, deepText(el, 200)])),
    };
  }

  function postState(all) {
    const links = all.filter((el) => el.tagName === 'A' && POST_LINK_PATH.exec(el.getAttribute('href') ?? '')?.[1].toLowerCase() === post.id);
    const changed = {};
    for (const { name, value } of post.el.attributes) {
      if (name !== 'class' && name !== 'style' && post.attrs[name] !== value) changed[name] = safeValue(name, value);
    }
    for (const name of Object.keys(post.attrs)) if (!post.el.hasAttribute(name)) changed[name] = null;
    return {
      connected: post.el.isConnected,
      shown: isShown(post.el),
      linksShown: links.filter(isShown).length,
      saysDeleted: /\b(deleted|removed)\b/i.test(deepText(post.el, 2000)),
      ...(Object.keys(changed).length ? { changedAttrs: changed } : {}),
    };
  }

  /** Gone by change from how the post looked at the first click, never by an absolute reading alone. */
  function isGone(state) {
    const first = post.states[0];
    if (!state.connected) return true;
    if (first.shown && !state.shown) return true;
    return first.linksShown > 0 && state.linksShown === 0;
  }

  function watch(step, all, at) {
    for (const el of all) {
      if (step.appeared.length >= MAX_APPEARED) break;
      if (step.before.controls.has(el) || step.seen.has(el) || !el.matches(CONTROLS) || !isShown(el)) continue;
      step.seen.add(el);
      step.appeared.push({ afterMs: at - step.pressedAt, ...describe(el), ancestry: ancestry(el, 10), container: containerOf(el) });
    }
    for (const el of all) {
      if (step.announced.length >= MAX_APPEARED || !el.matches(REGIONS)) continue;
      const text = deepText(el, 200);
      if (!text || text === step.before.regions.get(el) || step.said.get(el) === text) continue;
      step.said.set(el, text);
      step.announced.push({ afterMs: at - step.pressedAt, ...describe(el, { deep: false }), text: clip(text) });
    }
  }

  function tick() {
    const at = now();
    const step = steps.at(-1);
    const watching = step && !step.closed && at - step.pressedAt <= APPEAR_WINDOW_MS;
    if (watching || post) {
      measure('slowestTickMs', () => {
        const all = deepElements(root);
        if (watching) watch(step, all, at);
        if (post) {
          const state = postState(all);
          const key = JSON.stringify(state);
          if (key !== post.lastKey) {
            post.lastKey = key;
            post.states.push({ atMs: at - startedAt, ...state });
          }
        }
      });
      timing.ticks += 1;
    }
    if (recording && at - startedAt > MAX_RECORDING_MS) stop();
  }

  // Only the latest click watches, and only until the next press: what appears is its doing.
  function closeLatest() {
    tick();
    const last = steps.at(-1);
    if (last) last.closed = true;
  }

  // Some menus open on press rather than on click, so what was on screen is taken at the press.
  function onPress() {
    closeLatest();
    pressed = measure('slowestPressMs', () => ({ at: now(), ...snapshot(deepElements(root)) }));
  }

  function startTracking(elements) {
    const id = elements.map((el) => (el.tagName === 'A' ? null : postIdOf(el))).find(Boolean);
    const container = id ? elements.filter((el) => el.tagName !== 'A' && postIdOf(el) === id).at(-1) : null;
    if (!container) return;
    const attrs = {};
    for (const { name, value } of container.attributes) attrs[name] = value;
    post = { el: container, id, tag: container.tagName.toLowerCase(), attrs, controls: controlsIn(container), lastKey: null, states: [] };
  }

  function onClick(event) {
    if (steps.length >= MAX_STEPS) return;
    const path = event.composedPath().filter((node) => node.nodeType === 1 || node.nodeType === 11);
    const elements = path.filter((node) => node.nodeType === 1);
    const target = elements[0];
    if (!target) return;
    const fromPress = pressed && now() - pressed.at <= PRESS_TO_CLICK_MS ? pressed : null;
    pressed = null;
    if (!fromPress) closeLatest();
    if (!post) startTracking(elements);
    const inside = insideClosed(target, event);
    let deepEntries = 0;
    steps.push({
      pressedAt: fromPress?.at ?? now(),
      clicked: describe(target),
      ...(inside ? { clickedInside: inside } : {}),
      path: path.slice(0, 30).map((node) => {
        if (node.nodeType === 11) return `#shadow-root(${node.host?.shadowRoot ? 'open' : 'closed'})`;
        deepEntries += 1;
        return describe(node, { deep: deepEntries <= DEEP_PATH_ENTRIES });
      }),
      inTrackedPost: post ? elements.includes(post.el) : false,
      container: containerOf(target),
      before: fromPress ?? snapshot(deepElements(root)),
      seen: new Set(),
      said: new Map(),
      appeared: [],
      announced: [],
    });
    tick();
  }

  function start() {
    if (recording) return { ok: false, reason: 'already recording' };
    recording = true;
    startedAt = now();
    steps = [];
    post = null;
    pressed = null;
    timing = { ticks: 0 };
    page = measure('describeMs', () => describePage(root));
    win.addEventListener('pointerdown', onPress, true);
    win.addEventListener('click', onClick, true);
    timer = setInterval(tick, POLL_MS);
    return { ok: true };
  }

  function stop() {
    if (!recording) return { ok: false, reason: 'not recording' };
    recording = false;
    tick();
    win.removeEventListener('pointerdown', onPress, true);
    win.removeEventListener('click', onClick, true);
    clearInterval(timer);
    timer = null;
    return { ok: true };
  }

  function summary() {
    return {
      recording,
      clicks: steps.length,
      postGone: post?.states.length ? isGone(post.states.at(-1)) : null,
      hasReport: page !== null,
    };
  }

  function report() {
    if (!page) return null;
    return {
      recorder: 2,
      path: location.pathname,
      closedShadowReadable: typeof globalThis.chrome?.dom?.openOrClosedShadowRoot === 'function',
      timing,
      page,
      steps: steps.map(({ pressedAt, before, seen, said, closed, ...rest }) => ({ atMs: pressedAt - startedAt, ...rest })),
      post: post
        ? {
            tag: post.tag,
            id: post.id,
            attrs: Object.fromEntries(Object.entries(post.attrs).filter(([name]) => name !== 'class' && name !== 'style').map(([name, value]) => [name, safeValue(name, value)])),
            controls: post.controls,
            states: post.states,
            gone: post.states.length ? isGone(post.states.at(-1)) : null,
          }
        : null,
    };
  }

  return { start, stop, summary, report, tick };
}

if (typeof module !== 'undefined') {
  module.exports = { createRecorder, describe, describePage, safeValue, APPEAR_WINDOW_MS, POLL_MS, MAX_STEPS };
}
