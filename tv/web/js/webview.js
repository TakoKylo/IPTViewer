// Websites in the TV app. On the PC the Web and YouTube sections put them in Electron's <webview> element. Here
// the element only keeps the place: the app shows the website there itself, behind this see-through page
// (Pages.kt). The element has the parts of Electron's that the sections use, so they work unchanged.
const { native } = window;

const pages = new Map();
let ids = 0;
let app;

/** What the ad blocker needs to know; goes along with everything that loads a page. */
const rules = () => app.state?.settings.web || {};

// Zoom goes by site, like in a browser. In private mode it isn't saved.
const ZOOM = 'iptviewer-zoom';
let zooms = {};
try {
  zooms = JSON.parse(localStorage.getItem(ZOOM)) || {};
} catch { /* start fresh */ }
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** Electron's key names, as Android calls them. */
const KEYS = {
  Up: 'DPAD_UP', Down: 'DPAD_DOWN', Left: 'DPAD_LEFT', Right: 'DPAD_RIGHT', Enter: 'ENTER', Escape: 'ESCAPE', Space: 'SPACE',
  Backspace: 'DEL', Delete: 'FORWARD_DEL', Tab: 'TAB', Home: 'MOVE_HOME', End: 'MOVE_END', PageUp: 'PAGE_UP', PageDown: 'PAGE_DOWN',
};

class WebPage extends HTMLElement {
  constructor() {
    super();
    this.page = ++ids;
    this.now = { url: '', back: false, forward: false };
    this.size = new ResizeObserver(() => this.place());
    this.look = new MutationObserver(() => this.place());
    // To the Web section this event means that somebody clicked on the page. Here it also comes when the app's window
    // gets the focus back, for example after a full-screen video.
    this.addEventListener('focus', (e) => e.isTrusted && e.stopImmediatePropagation());
    this.mouse();
  }

  /** A mouse, or a remote that works like one: this element is in front of the page, so it hands everything on. */
  mouse() {
    const at = (e) => ({ id: this.page, x: e.offsetX / innerWidth, y: e.offsetY / innerWidth });
    this.addEventListener('mousemove', (e) => native.send('page:point', at(e)));
    this.addEventListener('wheel', (e) => native.send('page:wheel', { ...at(e), dy: -e.deltaY / innerWidth }), { passive: true });
    this.addEventListener('click', async (e) => {
      native.send('page:tap', at(e));
      if (app.viewId !== 'web') return; // YouTube has the remote anyway
      if (await this.isTyping()) this.dispatchEvent(new Event('focus')); // on a text box: typing goes to the page now
      else this.blur();
    });
  }

  connectedCallback() {
    this.tabIndex = -1; // so it can have the focus
    pages.set(this.page, this);
    native.send('page:open', {
      id: this.page, partition: this.getAttribute('partition'), url: this.getAttribute('src'), rules: rules(), zooms,
      light: document.documentElement.dataset.theme === 'light',
    });
    this.size.observe(this);
    this.look.observe(this, { attributes: true, attributeFilter: ['class'] });
    this.place();
  }

  disconnectedCallback() {
    this.size.disconnect();
    this.look.disconnect();
    pages.delete(this.page);
    native.send('page:close', this.page);
  }

  /** Tells the app where the page goes, as parts (0 to 1) of the window. */
  place() {
    const r = this.getBoundingClientRect();
    const shown = r.width > 0 && !this.classList.contains('behind');
    native.send('page:place', { id: this.page, shown, x: r.left / innerWidth, y: r.top / innerHeight, w: r.width / innerWidth, h: r.height / innerHeight });
  }

  /** News from the app about this page. */
  hear({ what, ...m }) {
    const tell = (name, more) => this.dispatchEvent(Object.assign(new Event(name), more));
    if (m.url && what !== 'fail') this.now = { url: m.url, back: m.back, forward: m.forward };
    switch (what) {
      case 'start': tell('did-start-loading'); break;
      case 'commit':
        tell('did-navigate', { url: m.url, httpResponseCode: m.code });
        tell('dom-ready');
        break;
      case 'history': tell('did-navigate-in-page', { url: m.url, isMainFrame: true }); break;
      case 'stop': tell('did-stop-loading'); break;
      case 'title': tell('page-title-updated', { title: m.title }); break;
      case 'icons': tell('page-favicon-updated', { favicons: m.icons }); break;
      case 'fail': tell('did-fail-load', { isMainFrame: true, errorCode: m.code, errorDescription: m.text, validatedURL: m.url }); break;
      case 'fullscreen': tell(m.on ? 'enter-html-full-screen' : 'leave-html-full-screen'); break;
      case 'focus': super.focus({ preventScroll: true }); break; // a click on the page
      case 'close': tell('close'); break;
      case 'left': if (focusedPage() === this) app.view.onNative?.({ key: 'left' }); break; // ← had nowhere to go in YouTube
      default:
    }
  }

  // ---------------------------------------------------------------- Electron's methods
  async loadURL(url) {
    native.send('page:load', { id: this.page, url, rules: rules() });
  }
  getURL() {
    return this.now.url;
  }
  canGoBack() {
    return this.now.back;
  }
  canGoForward() {
    return this.now.forward;
  }
  goBack() {
    native.send('page:go', { id: this.page, step: -1 });
  }
  goForward() {
    native.send('page:go', { id: this.page, step: 1 });
  }
  reload() {
    native.send('page:load', { id: this.page, url: '', rules: rules() });
  }
  setAudioMuted(muted) {
    native.send('page:mute', { id: this.page, muted });
  }
  getWebContentsId() {
    return this.page;
  }
  executeJavaScript(code) {
    return native.call('page:js', { id: this.page, code });
  }
  getZoomFactor() {
    return zooms[hostOf(this.now.url)] || 1;
  }
  setZoomFactor(zoom) {
    zooms = { ...zooms, [hostOf(this.now.url)]: zoom };
    if (!app.private) localStorage.setItem(ZOOM, JSON.stringify(zooms));
    native.send('page:zoom', { id: this.page, zooms });
  }
  focus() {
    super.focus({ preventScroll: true });
    native.send('page:focus', this.page);
  }
  blur() {
    super.blur();
    native.send('page:blur', this.page);
    // Nobody types there any more. (While a website has Android's focus, there is no "focusout" to tell the app so.)
    native.send('text', false);
    native.send('keyboard:close');
  }
  sendInputEvent({ type, x, y, deltaY, keyCode }) {
    const at = { id: this.page, x: x / innerWidth, y: y / innerWidth };
    if (type === 'mouseMove') native.send('page:point', at);
    else if (type === 'mouseUp') native.send('page:tap', at);
    else if (type === 'mouseWheel') native.send('page:wheel', { ...at, dy: deltaY / innerWidth });
    else if (type === 'keyDown' && KEYS[keyCode]) native.send('page:key', { id: this.page, key: KEYS[keyCode] });
    else if (type === 'char') native.send('page:text', { id: this.page, text: keyCode });
  }

  /** (Only here.) After a click: is it on a text box now, also one in a frame of the page? */
  isTyping() {
    return native.call('page:typing', this.page);
  }
}

/** The page that has the remote and keyboard now, if one has. */
export const focusedPage = () => (document.activeElement instanceof WebPage ? document.activeElement : null);

export function installWebviews(theApp) {
  app = theApp;
  customElements.define('web-page', WebPage);
  const create = document.createElement;
  document.createElement = function (tag, ...more) {
    return create.call(this, tag === 'webview' ? 'web-page' : tag, ...more);
  };
  native.on('page', ({ id, ...news }) => pages.get(id)?.hear(news));
}
