// Settings: playlists (add / switch / refresh / remove), appearance, playback, livestreams (Twitch), Web, privacy, TV guide, shortcuts.
// A list of sections on the left follows the scroll position and the keyboard focus; clicking one jumps to it.
// With the keys: ← from the page goes to that list, ↑ ↓ go through it, → or OK goes into the section.
import { h, icon, fmtTime, fmtDay, isTextInput, logoBox, setLogo, isTV } from '../util.js';
import { prefs } from '../prefs.js';
import { KEYS } from '../keys.js';
import { api } from '../api.js';
import * as epg from '../epgcache.js';
import { viewers, langName, TOP_LANGS } from '../twitch.js';
import { openMenu } from '../menu.js';
import { relayWorks } from '../together.js';

function fmtDate(ms) {
  return new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}

export function settingsView(app) {
  let root;
  let inner;
  let showForm = false;
  let tab = 'xtream';
  let epgStatusEl = null;
  let poll = null;
  let offTwitch = null;
  let offPrivate = null;
  let twSecEl = null;
  let privateBox = null;
  let navEl = null;
  let at = 0; // the control that had the focus last
  let inNav = false; // the keys are in the left list, not in the page
  let pinned = null; // section picked in the left list, kept highlighted until the user scrolls or presses a key

  /** A web link: in your browser, or on a TV in the Web section. */
  const openLink = (url) => (isTV ? app.openWeb(url) : window.open(url, '_blank'));

  /** A settings section with an entry in the left list. */
  const sec = (id, label, navIcon, ...kids) => h('section', { 'data-section': id, 'data-nav': label, 'data-icon': navIcon }, ...kids);

  const focusables = () => [...inner.querySelectorAll('button:not([disabled]), input:not([disabled]), select, [tabindex="0"]')]
    .filter((el) => el.offsetParent !== null && el.type !== 'file');
  /** What you see of a control: a switch or a choice is as big as its label. */
  const shape = (el) => (el.type === 'checkbox' || el.type === 'radio' ? el.closest('label') : null) || el;

  /**
   * While it works, a button can't be pressed again. (It isn't "disabled" for that: then it couldn't have the focus, and
   * somebody with a remote would have nothing highlighted.)
   */
  const working = (btn, on = true) => btn.classList.toggle('busy', on);

  function go(el) {
    if (!el) return;
    inNav = false;
    el.focus({ preventScroll: true });
    shape(el).scrollIntoView({ block: 'nearest' });
    at = Math.max(0, focusables().indexOf(el));
    spy(); // focus events can lag when the window is in the background
  }

  /** ↑ ↓: to the next line, to what is nearest there. */
  function moveLine(down) {
    const list = focusables();
    const cur = document.activeElement;
    if (!list.includes(cur)) {
      go(list[Math.min(at, list.length - 1)]);
      return;
    }
    const r = shape(cur).getBoundingClientRect();
    const beyond = list.map((el) => ({ el, b: shape(el).getBoundingClientRect() })).filter(({ el, b }) => el !== cur && (down ? b.top >= r.bottom - 4 : b.bottom <= r.top + 4));
    if (!beyond.length) {
      root.scrollTo({ top: down ? root.scrollHeight : 0, behavior: 'smooth' }); // there may be more to read
      return;
    }
    const edge = down ? Math.min(...beyond.map(({ b }) => b.top)) : Math.max(...beyond.map(({ b }) => b.bottom));
    const away = ({ b }) => Math.max(0, b.left - r.right, r.left - b.right) * 1e4 + Math.abs(b.left - r.left);
    go(beyond.filter(({ b }) => (down ? b.top - edge : edge - b.bottom) < b.height * 0.6).sort((x, y) => away(x) - away(y))[0].el);
  }

  /** ← →: along the line. False: nothing more that way. */
  function moveAlong(right) {
    const cur = document.activeElement;
    const list = focusables();
    if (!list.includes(cur)) return false;
    const r = shape(cur).getBoundingClientRect();
    const next = list.map((el) => ({ el, b: shape(el).getBoundingClientRect() }))
      .filter(({ el, b }) => el !== cur && b.top < r.bottom - 4 && b.bottom > r.top + 4 && (right ? b.left >= r.right - 2 : b.right <= r.left + 2))
      .sort((x, y) => (right ? x.b.left - y.b.left : y.b.right - x.b.right))[0];
    if (next) go(next.el);
    return !!next;
  }

  // The list of sections, with the keys. (It is hidden in narrow windows, and before there is a playlist.)
  const navShown = () => navEl.offsetParent !== null;
  const section = (id) => inner.querySelector(`[data-section="${id}"]`);

  function toNav() {
    spy();
    inNav = true;
    pinned = navEl.querySelector('.on')?.dataset.id || navEl.firstChild.dataset.id;
    if (root.contains(document.activeElement)) document.activeElement.blur();
    markNav(pinned);
  }

  function moveNav(dir) {
    const items = [...navEl.children];
    const next = items[items.findIndex((x) => x.dataset.id === pinned) + dir];
    if (!next) return;
    pinned = next.dataset.id;
    markNav(pinned);
    section(pinned).scrollIntoView({ block: 'start', behavior: 'smooth' });
  }

  function intoSection() {
    const s = section(pinned);
    s.scrollIntoView({ block: 'start' });
    go(focusables().find((x) => s.contains(x)));
  }

  // ---------------------------------------------------------------- playlists

  function accountLine(s) {
    const a = s.account;
    if (!a) return [];
    const out = [];
    if (a.expires) {
      const days = Math.ceil((a.expires - Date.now()) / 86400000);
      out.push(h('span', { style: days < 7 ? { color: 'var(--warn)' } : null, text: days < 0 ? `Expired ${fmtDate(a.expires)}` : `Expires ${fmtDate(a.expires)}` }));
    } else out.push(h('span', { text: 'No expiry date' }));
    if (a.maxConnections) out.push(h('span', { text: `${a.maxConnections} connection${a.maxConnections > 1 ? 's' : ''}` }));
    if (a.trial) out.push(h('span', { text: 'Trial' }));
    return out;
  }

  function sourceCard(s) {
    const active = s.id === app.source?.id;
    const extra = !active && app.extras.some((x) => x.id === s.id);
    const type = s.type === 'xtream' ? 'Xtream Codes' : s.file ? 'M3U file' : 'M3U playlist';
    const busy = (btn, text) => {
      working(btn);
      btn.lastChild.textContent = text;
    };
    const refreshBtn = h('button', { class: 'btn small', html: icon('refresh') }, h('span', { text: 'Refresh' }));
    refreshBtn.addEventListener('click', async () => {
      busy(refreshBtn, 'Refreshing…');
      try {
        await api.refreshSource(s.id);
        if (active || extra) app.invalidate();
        await app.reloadState();
        app.toast(`${s.name} updated`);
      } catch (err) {
        app.toast(err.message, { error: true });
      }
      render();
    });
    const useBtn = !active && h('button', { class: 'btn small primary', text: 'Use this playlist' });
    if (useBtn) useBtn.addEventListener('click', async () => {
      busy(useBtn, 'Switching…');
      await api.saveSettings({ activeSource: s.id });
      await app.reloadState();
      app.toast(`Switched to ${s.name}`);
      app.showView('live', { force: true });
    });
    // Another playlist's channels can show in Live TV next to the one in use, in groups of their own.
    const extraBtn = !active && h('button', { class: 'btn small', html: icon(extra ? 'minus' : 'plus') }, h('span', { text: extra ? 'Hide from Live TV' : 'Show in Live TV' }));
    if (extraBtn) extraBtn.addEventListener('click', async () => {
      busy(extraBtn, extra ? 'Hiding…' : 'Adding…');
      const ids = app.extras.map((x) => x.id).filter((id) => id !== s.id);
      try {
        await api.saveSettings({ extraSources: extra ? ids : [...ids, s.id] });
        await app.reloadState();
        app.toast(extra ? `${s.name} is no longer in Live TV` : `${s.name} added to Live TV, next to ${app.source.name}`);
      } catch (err) {
        app.toast(err.message, { error: true });
      }
      render();
    });
    const removeBtn = h('button', { class: 'btn small danger', html: icon('trash') }, h('span', { text: 'Remove' }));
    removeBtn.addEventListener('click', async () => {
      const ok = await app.confirm({ title: `Remove "${s.name}"?`, text: 'Its channels, favorites and guide will be removed from this app. Your subscription is not affected.', ok: 'Remove', danger: true });
      if (!ok) return;
      await api.removeSource(s.id);
      await app.reloadState();
      app.toast('Playlist removed');
      render();
    });
    return h('div', { class: `src-card${active ? ' active' : ''}` },
      h('div', { class: 'src-icon', html: icon(s.type === 'xtream' ? 'server' : s.file ? 'file' : 'link') }),
      h('div', { class: 'src-main' },
        h('div', { class: 'src-name' }, h('span', { class: 'ellipsis', text: s.name }),
          active ? h('span', { class: 'badge mono', text: 'In use' }) : extra ? h('span', { class: 'badge soft', text: 'In Live TV' }) : null),
        h('div', { class: 'src-meta' }, h('span', { text: type }), h('span', { text: s.host || s.file || '' }), ...accountLine(s))),
      h('div', { class: 'src-actions' }, useBtn, extraBtn, refreshBtn, removeBtn));
  }

  // ---------------------------------------------------------------- add form

  function field(label, input, hint) {
    return h('div', { class: 'field' }, h('label', { text: label }), input, hint ? h('div', { class: 'hint', text: hint }) : null);
  }

  function addForm(first) {
    const name = h('input', { type: 'text', placeholder: 'e.g. My IPTV', autocomplete: 'off' });
    const server = h('input', { type: 'url', placeholder: 'http://provider.example:8080', autocomplete: 'off', spellcheck: 'false' });
    const user = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
    const pass = h('input', { type: 'password', autocomplete: 'off' });
    const url = h('input', { type: 'url', placeholder: 'http://provider.example/get.php?username=…&password=…&type=m3u_plus', autocomplete: 'off', spellcheck: 'false' });
    const file = h('input', { type: 'file', accept: '.m3u,.m3u8,.txt' });
    const fileName = h('span', { text: 'No file chosen' });
    const pickBtn = h('button', { type: 'button', class: 'btn small', html: icon('folder') }, h('span', { text: 'Choose file…' }));
    pickBtn.addEventListener('click', () => file.click());
    file.addEventListener('change', () => (fileName.textContent = file.files[0]?.name || 'No file chosen'));
    const epgUrl = h('input', { type: 'url', placeholder: 'Leave empty to use the guide from your provider', autocomplete: 'off', spellcheck: 'false' });
    const status = h('div', { class: 'form-status' });
    const submit = h('button', { type: 'submit', class: 'btn primary', html: icon('plus') }, h('span', { text: 'Add playlist' }));
    // With a playlist in use, a new one can join it in Live TV instead of replacing it.
    const extraBox = !first && app.hasPlaylist ? h('input', { type: 'checkbox', checked: true }) : null;

    const tabs = [['xtream', 'Xtream Codes login'], ['m3u', 'M3U link'], ...(isTV ? [] : [['m3u-file', 'M3U file']])]; // a TV has no files to pick
    const tabBar = h('div', { class: 'tabs' }, tabs.map(([id, label]) => h('button', {
      type: 'button',
      class: id === tab ? 'on' : '',
      text: label,
      onclick: () => {
        tab = id;
        render();
        root.querySelector('.form .tabs .on')?.focus();
      },
    })));

    const fields = tab === 'xtream'
      ? [field('Server URL', server, 'The address your provider gave you, including the port if there is one.'), h('div', { class: 'field-row' }, field('Username', user), field('Password', pass))]
      : tab === 'm3u'
        ? [field('Playlist URL', url, 'Paste your M3U / M3U8 link. Xtream "get.php" links are detected and upgraded to a full login automatically.')]
        : [h('div', { class: 'file-drop' }, pickBtn, fileName, file)];
    file.style.display = 'none';

    const form = h('form', { class: 'form', novalidate: true },
      tabBar,
      ...fields,
      field('Name (optional)', name),
      field('TV guide URL (optional)', epgUrl, 'An XMLTV link (.xml or .xml.gz). Only needed if your provider\'s guide is missing.'),
      extraBox ? h('label', { class: 'check' }, extraBox, h('span', {}, `Show its channels next to ${app.source.name}`,
        h('small', { text: 'They get groups of their own in Live TV and the TV Guide. Untick to switch to the new playlist instead.' }))) : null,
      h('div', { class: 'form-actions', style: { display: 'flex', gap: '0.8rem', alignItems: 'center' } },
        submit,
        !first ? h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: () => { showForm = false; render(); } }) : null,
        status));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submit.matches('.busy')) return;
      const body = { type: tab, name: name.value, epgUrl: epgUrl.value, extra: !!extraBox?.checked };
      if (tab === 'xtream') Object.assign(body, { server: server.value, username: user.value, password: pass.value });
      else if (tab === 'm3u') body.url = url.value;
      else {
        const f = file.files[0];
        if (!f) {
          status.className = 'form-status error';
          status.textContent = 'Choose a playlist file first';
          return;
        }
        body.content = await f.text();
        body.filename = f.name;
      }
      working(submit);
      status.className = 'form-status';
      status.replaceChildren(h('div', { class: 'spinner' }), 'Connecting to your provider… large playlists can take a minute.');
      try {
        const { source } = await api.addSource(body);
        await app.reloadState();
        app.toast(body.extra ? `"${source.name}" added next to ${app.source.name}` : `"${source.name}" added`);
        app.showView('live', { force: true });
      } catch (err) {
        working(submit, false);
        status.className = 'form-status error';
        status.textContent = err.message;
      }
    });
    return form;
  }

  // ---------------------------------------------------------------- playback & guide

  function playbackSection() {
    const s = app.state.settings;
    const radio = (value, title, sub) => {
      const input = h('input', { type: 'radio', name: 'fmt', value, checked: s.liveFormat === value });
      input.addEventListener('change', async () => {
        await api.saveSettings({ liveFormat: value });
        app.state.settings.liveFormat = value;
        app.toast('Saved. Applies from the next channel you open.');
      });
      return h('label', { class: 'radio' }, input, h('span', {}, title, h('small', { text: sub })));
    };
    const compatRadio = (value, title, sub) => {
      const input = h('input', { type: 'radio', name: 'compat', value, checked: s.compat === value, disabled: !app.state.ffmpeg && value !== 'off' });
      input.addEventListener('change', async () => {
        const r = await api.saveSettings({ compat: value });
        app.state.settings = r.settings;
        app.syncPlayer();
        app.toast('Saved. Applies from the next channel you open.');
      });
      return h('label', { class: 'radio' }, input, h('span', {}, title, h('small', { text: sub })));
    };
    const ff = app.state.ffmpeg;
    const ffPath = h('input', { type: 'text', value: s.ffmpegPath || '', placeholder: ff ? `Found automatically: ${ff.path}` : 'C:\\ffmpeg\\bin\\ffmpeg.exe', spellcheck: 'false' });
    const saveFf = h('button', { type: 'button', class: 'btn small', text: 'Save' });
    saveFf.addEventListener('click', async () => {
      try {
        const r = await api.saveSettings({ ffmpegPath: ffPath.value });
        app.state.settings = r.settings;
        await app.reloadState();
        app.toast(app.state.ffmpeg ? `Using ffmpeg ${app.state.ffmpeg.version}` : 'ffmpeg not found');
        render();
      } catch (err) {
        app.toast(err.message, { error: true });
      }
    });
    const compatBlock = h('div', { style: { marginTop: '1.6rem' } },
      h('h3', { text: 'Compatibility mode' }),
      h('p', { class: 'lead', text: 'Some channels use sound or video the built-in player cannot decode (often Dolby / AC-3 sound, or old MPEG-2 video). Compatibility mode converts them on the fly with ffmpeg so they play anyway.' }),
      h('div', { class: `form-status${ff ? '' : ' error'}` },
        ff ? h('span', { style: { color: 'var(--good)' }, html: icon('check') }) : h('span', { html: icon('alert') }),
        ff ? `ffmpeg ${ff.version} found${ff.h264 ? '' : ' (without an H.264 encoder: only sound can be converted)'}`
          : 'ffmpeg was not found on this PC. Install it (for example: winget install Gyan.FFmpeg) and restart IPTViewer, or enter its location below.'),
      h('div', { class: 'radio-row', style: { marginTop: '0.8rem' } },
        compatRadio('auto', 'Automatic (recommended)', 'Only channels that fail to play'),
        compatRadio('always', 'Always', 'Every channel (uses more CPU)'),
        compatRadio('off', 'Off', 'Never convert')),
      h('div', { class: 'field', style: { marginTop: '1rem' } },
        h('label', { text: 'ffmpeg location (optional)' }),
        h('div', { style: { display: 'flex', gap: '0.6rem' } }, h('div', { style: { flex: 1, display: 'flex' } }, ffPath), saveFf),
        h('div', { class: 'hint', text: 'Leave empty to find it automatically.' })));
    const startRadio = (value, title, sub) => {
      const input = h('input', { type: 'radio', name: 'startup', value, checked: prefs.ui('startup', 'browse') === value });
      input.addEventListener('change', () => {
        prefs.setUi('startup', value);
        app.toast('Saved');
      });
      return h('label', { class: 'radio' }, input, h('span', {}, title, h('small', { text: sub })));
    };
    const startBlock = h('div', { style: { marginTop: '1.6rem' } },
      h('h3', { text: 'When the app starts' }),
      h('div', { class: 'radio-row' },
        startRadio('browse', 'Show the channel list', 'With the last channel in the preview'),
        startRadio('fullscreen', 'Play the last channel full screen', 'Like switching on a TV')));
    const ua = h('input', { type: 'text', value: s.userAgent, spellcheck: 'false' });
    const saveUa = h('button', { type: 'button', class: 'btn small', text: 'Save' });
    saveUa.addEventListener('click', async () => {
      const r = await api.saveSettings({ userAgent: ua.value });
      app.state.settings = r.settings;
      ua.value = r.settings.userAgent;
      app.toast('User agent saved');
    });
    const resetUa = h('button', { type: 'button', class: 'btn small', text: 'Reset' });
    resetUa.addEventListener('click', async () => {
      const r = await api.saveSettings({ userAgent: '' });
      app.state.settings = r.settings;
      ua.value = r.settings.userAgent;
      app.toast('User agent reset');
    });
    return sec('playback', 'Playback', 'film',
      h('h2', { text: 'Playback' }),
      h('p', { class: 'lead', text: 'Stream format used for Xtream Codes accounts. If one does not work, the other is tried automatically.' }),
      h('div', { class: 'radio-row' },
        radio('ts', 'MPEG-TS (recommended)', 'Fastest channel switching'),
        radio('m3u8', 'HLS', 'Try this if channels keep buffering')),
      h('div', { class: 'field', style: { marginTop: '1.2rem' } },
        h('label', { text: 'User agent' }),
        h('div', { style: { display: 'flex', gap: '0.6rem' } }, h('div', { style: { flex: 1, display: 'flex' } }, ua), saveUa, resetUa),
        h('div', { class: 'hint', text: 'Some providers only allow certain players. Change this only if your provider tells you to.' })),
      isTV ? null : compatBlock, // the TV app's player uses the TV's own decoders
      startBlock);
  }

  function channelsSection() {
    const manage = h('button', { type: 'button', class: 'btn small', html: icon('eye') }, h('span', { text: 'Manage groups…' }));
    manage.addEventListener('click', async () => {
      try {
        await app.catalog('live');
        app.actions.manageGroups();
      } catch (err) {
        app.toast(err.message, { error: true });
      }
    });
    const hidden = prefs.hiddenGroups(app.source.id).length;
    const list = prefs.reminders().filter((r) => r.end > Date.now());
    const rows = list.map((r) => {
      const del = h('button', { type: 'button', class: 'btn small', html: icon('trash'), title: 'Cancel reminder' });
      del.addEventListener('click', () => {
        prefs.removeReminder(r);
        app.emit('reminders');
        render();
      });
      return h('div', { class: 'reminder-row' },
        h('span', { class: 'bell', html: icon('bell') }),
        h('span', { class: 'grow ellipsis', text: `${fmtDay(r.start)} ${fmtTime(r.start)} · ${r.title}` }),
        h('span', { class: 'muted ellipsis', text: r.name }),
        del);
    });
    return sec('channels', 'Channels', 'grid',
      h('h2', { text: 'Channels' }),
      h('p', { class: 'lead', text: `Hide groups you never watch and put your favourite groups first.${hidden ? ` ${hidden} group${hidden > 1 ? 's are' : ' is'} hidden.` : ''}` }),
      h('div', {}, manage),
      h('h3', { style: { marginTop: '1.6rem' }, text: 'Reminders' }),
      rows.length ? h('div', { class: 'reminders' }, rows) : h('p', { class: 'lead', text: 'No reminders. In the TV Guide, press OK on a programme that has not started yet and choose "Remind me".' }));
  }

  // ---------------------------------------------------------------- Livestreams (Twitch)

  function twitchSection() {
    const tw = app.twitch;
    const kids = [
      h('h2', { text: 'Livestreams' }),
      h('p', { class: 'lead', text: `Add Twitch channels here. They appear in a "Livestreams" group in Live TV and the TV Guide, live ones first, with the top live channels on Twitch below them. ${isTV ? 'In full screen, hold OK for the chat and the quality.' : 'In full screen, T shows the chat and Q changes the quality.'}` }),
    ];
    // Sign-in
    if (tw.auth) {
      const out = h('button', { type: 'button', class: 'btn small', text: 'Sign out' });
      out.addEventListener('click', async () => {
        working(out);
        try {
          await app.native?.call('twitch:signout');
        } finally {
          await tw.refresh();
          render();
        }
      });
      const follows = h('input', { type: 'checkbox', checked: tw.follows });
      follows.addEventListener('change', async () => {
        try {
          await tw.setFollows(follows.checked);
          app.toast(follows.checked ? 'Showing the channels you follow' : 'Followed channels hidden');
        } catch (err) {
          app.toast(err.message, { error: true });
        }
        render();
      });
      kids.push(
        h('div', { class: 'form-status' },
          h('span', { style: { color: 'var(--good)' }, html: icon('check') }),
          h('span', { class: 'grow', text: `Signed in as ${tw.auth.displayName}. Twitch Turbo and channel subscriptions apply here, so those channels play without ads.` }),
          out),
        h('label', { class: 'check' }, follows, h('span', {}, 'Show the channels I follow', h('small', { text: 'Added to Livestreams automatically' }))),
        tw.followsError ? h('div', { class: 'form-status error', text: `Followed channels could not be loaded: ${tw.followsError}` }) : null);
    } else if (app.native) {
      const inBtn = h('button', { type: 'button', class: 'btn small primary', html: icon('twitch') }, h('span', { text: 'Sign in with Twitch' }));
      inBtn.addEventListener('click', async () => {
        working(inBtn);
        inBtn.lastChild.textContent = 'Waiting for Twitch…';
        try {
          const r = await app.native.call('twitch:signin');
          if (r?.ok) app.toast(`Signed in as ${r.auth.displayName}`);
          else if (r?.error) app.toast(r.error, { error: true });
        } catch (err) {
          app.toast(err.message, { error: true });
        }
        await tw.refresh();
        render();
      });
      kids.push(h('div', { class: 'twitch-signin' },
        h('p', { class: 'lead', text: 'Optional: sign in to add the channels you follow, and to watch without ads if you have Twitch Turbo or subscribe to a channel. Sign-in happens on Twitch\'s own page; IPTViewer never sees your password.' }),
        inBtn));
    }
    // Twitch's top live channels
    const topBox = h('input', { type: 'checkbox', checked: tw.top });
    topBox.addEventListener('change', async () => {
      try {
        await tw.setTop({ top: topBox.checked });
        app.toast(topBox.checked ? 'Showing the top live channels on Twitch' : 'Top live channels hidden');
      } catch (err) {
        app.toast(err.message, { error: true });
      }
      render();
    });
    const langBtn = h('button', { type: 'button', class: 'btn small', html: icon('globe') }, h('span', { text: langName(tw.topLang) }));
    langBtn.addEventListener('click', () => openMenu(app, {
      title: 'Top live channels',
      subtitle: 'Only channels that stream in',
      side: true,
      items: ['', ...TOP_LANGS].map((code) => ({
        label: langName(code),
        icon: code === tw.topLang ? 'check' : 'blank',
        action: async () => {
          try {
            await tw.setTop({ topLang: code });
            app.toast(code ? `Top live channels in ${langName(code)}` : 'Top live channels in all languages');
          } catch (err) {
            app.toast(err.message, { error: true });
          }
          render();
        },
      })),
    }));
    kids.push(
      h('label', { class: 'check', style: { marginTop: '1rem' } }, topBox, h('span', {}, 'Show the top 100 live channels', h('small', { text: 'The most-watched live channels on Twitch right now, below your own. Updated every couple of minutes.' }))),
      tw.top ? h('div', { class: 'field', style: { marginTop: '0.8rem' } },
        h('label', { text: 'Language' }),
        h('div', { style: { display: 'flex', gap: '0.6rem', alignItems: 'center' } }, langBtn)) : null,
      tw.top && tw.topError ? h('div', { class: 'form-status error', text: `The top channels could not be loaded: ${tw.topError}` }) : null);
    // Add a channel
    const input = h('input', { type: 'text', placeholder: 'Channel name or link, e.g. twitch.tv/name', spellcheck: 'false', autocomplete: 'off' });
    const add = h('button', { type: 'button', class: 'btn small', html: icon('plus') }, h('span', { text: 'Add' }));
    const doAdd = async () => {
      if (!input.value.trim()) return;
      working(add);
      try {
        await tw.add(input.value);
        app.toast('Added to Livestreams');
        input.value = '';
        render();
      } catch (err) {
        app.toast(err.message, { error: true });
        working(add, false);
      }
    };
    add.addEventListener('click', doAdd);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        doAdd();
      }
    });
    kids.push(h('div', { class: 'field', style: { marginTop: '1rem' } },
      h('label', { text: 'Add a channel' }),
      h('div', { style: { display: 'flex', gap: '0.6rem' } }, h('div', { style: { flex: 1, display: 'flex' } }, input), add)));
    const added = tw.items.filter((it) => it.tw.added);
    if (added.length) {
      kids.push(h('div', { class: 'tw-list' }, added.map((it) => {
        const del = h('button', { type: 'button', class: 'btn small', html: icon('trash'), title: `Remove ${it.name}` });
        del.addEventListener('click', async () => {
          await tw.remove(it.tw.login).catch((err) => app.toast(err.message, { error: true }));
          render();
        });
        const box = logoBox();
        setLogo(box, it.logo, it.name);
        return h('div', { class: 'reminder-row' },
          box,
          h('span', { class: 'grow ellipsis', text: it.name }),
          h('span', { class: it.tw.live ? 'live-pill' : 'muted', text: it.tw.live ? `Live · ${viewers(it.tw.viewers)}` : it.tw.missing ? 'Not found' : 'Offline' }),
          del);
      })));
    } else if (!tw.auth) {
      kids.push(h('p', { class: 'lead', text: 'No channels yet.' }));
    }
    if (tw.error) kids.push(h('div', { class: 'form-status error', text: `Twitch could not be reached: ${tw.error}` }));
    return sec('twitch', 'Livestreams', 'twitch', ...kids.filter(Boolean));
  }

  // ---------------------------------------------------------------- Web

  function webSection() {
    if (!app.native) return null;
    const w = app.state.settings.web || {};
    const save = async (patch) => {
      const r = await api.saveSettings({ web: { ...app.state.settings.web, ...patch } });
      app.state.settings = r.settings;
    };
    const on = h('input', { type: 'checkbox', checked: w.adblock !== false });
    on.addEventListener('change', async () => {
      await save({ adblock: on.checked });
      app.toast(on.checked ? 'Ad blocker on. Reload open pages to apply.' : 'Ad blocker off');
    });
    const yt = h('input', { type: 'checkbox', checked: w.youtube !== false });
    yt.addEventListener('change', async () => {
      await save({ youtube: yt.checked });
      app.emit('youtube-adfree', yt.checked); // YouTube starts again with the new setting
      app.toast(yt.checked ? 'Ads removed in YouTube' : 'YouTube shows its ads again');
    });
    const status = h('div', { class: 'form-status' }, h('div', { class: 'spinner' }), 'Checking the filter lists…');
    const update = h('button', { type: 'button', class: 'btn small', html: icon('refresh') }, h('span', { text: 'Update filter lists' }));
    const paintStatus = (a) => {
      if (!a) return;
      status.className = `form-status${a.error && !a.ready ? ' error' : ''}`;
      if (a.loading && !a.ready) status.replaceChildren(h('div', { class: 'spinner' }), 'Downloading the filter lists…');
      else if (a.ready) status.replaceChildren(h('span', { style: { color: 'var(--good)' }, html: icon('check') }), `Filter lists ready, updated ${fmtDay(a.updated)} ${fmtTime(a.updated)}. They update automatically every week.`);
      else status.textContent = `The filter lists could not be downloaded${a.error ? `: ${a.error}` : ''}. Check your internet connection, then press "Update filter lists".`;
    };
    app.native.call('web:stats', 0).then((r) => paintStatus(r.adblock)).catch(() => {});
    update.addEventListener('click', async () => {
      working(update);
      status.replaceChildren(h('div', { class: 'spinner' }), 'Downloading the filter lists…');
      try {
        paintStatus(await app.native.call('web:update-filters'));
      } finally {
        working(update, false);
      }
    });
    const allow = w.allow || [];
    const rows = allow.map((host) => {
      const del = h('button', { type: 'button', class: 'btn small', html: icon('trash'), title: 'Block ads on this site again' });
      del.addEventListener('click', async () => {
        await save({ allow: allow.filter((x) => x !== host) });
        render();
      });
      return h('div', { class: 'reminder-row' }, h('span', { class: 'bell', html: icon('shieldOff') }), h('span', { class: 'grow ellipsis', text: host }), del);
    });
    return sec('web', 'Web', 'globe',
      h('h2', { text: 'Web' }),
      h('p', { class: 'lead', text: 'The Web section is a browser for sites like YouTube and Twitch. It blocks ads and trackers with the same filter lists as uBlock Origin (EasyList, EasyPrivacy). Sites that need copy protection, such as Netflix, Disney+ and Prime Video, cannot play here.' }),
      h('label', { class: 'check' }, on, h('span', {}, 'Block ads and trackers', h('small', { text: 'Turn it off for a single site from the shield button in the Web section' }))),
      status,
      h('div', { style: { display: 'flex', gap: '0.6rem', marginTop: '0.8rem' } }, update),
      h('label', { class: 'check', style: { marginTop: '1rem' } }, yt, h('span', {}, 'Remove ads in YouTube', h('small', { text: 'The YouTube section (YouTube\'s TV app). If videos stop playing after a YouTube change, turn this off.' }))),
      h('p', { class: 'lead', style: { marginTop: '0.8rem' }, text: 'To clear browsing history, cookies and logins, use "Clear history" under Privacy.' }),
      h('h3', { style: { marginTop: '1.4rem' }, text: 'Sites where ads are allowed' }),
      rows.length ? h('div', { class: 'reminders' }, rows) : h('p', { class: 'lead', text: 'None. The ad blocker is on for every site.' }));
  }

  // ---------------------------------------------------------------- Watch together (relay)

  let relayState = null; // what /api/relay says: { kind, keyId | urls, username }
  let relayTab = 'cloudflare';

  function togetherSection() {
    const w = app.together;
    const netEl = h('div', { class: 'form-status wt-netline' });
    const showNet = (n) => {
      if (!n) {
        netEl.replaceChildren(h('div', { class: 'spinner' }), h('span', { text: 'Checking your network…' }));
        return;
      }
      const strict = n.strict || !n.udp;
      const again = h('button', { type: 'button', class: 'btn small', text: 'Check again' });
      again.addEventListener('click', async () => {
        working(again);
        again.textContent = 'Checking…';
        const r = await w.checkNetwork(true);
        const had = netEl.contains(document.activeElement);
        if (netEl.isConnected) showNet(r);
        if (had) netEl.querySelector('button')?.focus();
      });
      netEl.replaceChildren(
        h('span', { style: { color: strict ? 'var(--warn)' : 'var(--good)' }, html: icon(strict ? 'alert' : 'check') }),
        h('span', { class: 'grow', text: !n.udp
          ? 'Your network blocks the connection checks (UDP), so friends can only reach you through a relay.'
          : n.strict
            ? 'Your network is strict (symmetric NAT): friends can only connect to you through a relay.'
            : 'Your network allows direct connections. A friend on a strict network may still need a relay, yours or theirs.' }),
        again);
    };
    showNet(w.network);
    if (!w.network) w.checkNetwork().then((n) => netEl.isConnected && showNet(n));

    const body = h('div', { class: 'wt-relay' });
    const fill = () => {
      const had = body.contains(document.activeElement);
      body.replaceChildren(...relayKids(fill));
      if (had) body.querySelector('.tabs .on, button')?.focus();
    };
    if (relayState) fill();
    else {
      body.append(h('p', { class: 'lead', text: 'Loading…' }));
      api.relay().then((r) => {
        relayState = r;
        if (body.isConnected) fill();
      }, (err) => body.replaceChildren(h('div', { class: 'form-status error', text: err.message })));
    }
    return sec('together', 'Watch together', 'users',
      h('h2', { text: 'Watch together' }),
      h('p', { class: 'lead', text: 'Friends\' apps connect straight to yours. Some networks block that, and then a friend stays on "connecting…". A relay passes the connection along instead. It is only used when a direct connection fails, it can\'t see what you watch (everything stays encrypted between the apps), and only one of you needs one.' }),
      netEl,
      body);
  }

  function relayKids(fill) {
    const st = relayState || { kind: null };
    const out = [];
    if (st.kind) {
      const result = h('div', { class: 'form-status' });
      const test = h('button', { type: 'button', class: 'btn small', html: icon('refresh') }, h('span', { text: 'Test' }));
      test.addEventListener('click', async () => {
        working(test);
        result.className = 'form-status';
        result.replaceChildren(h('div', { class: 'spinner' }), h('span', { text: 'Asking the relay for an address…' }));
        try {
          const ok = await relayWorks((await api.relayIce()).iceServers);
          result.className = `form-status${ok ? '' : ' error'}`;
          result.replaceChildren(h('span', { html: icon(ok ? 'check' : 'alert') }), h('span', { text: ok ? 'The relay works.' : 'The relay did not answer. Check its details, or whether a firewall blocks it.' }));
        } catch (err) {
          result.className = 'form-status error';
          result.textContent = err.message;
        }
        working(test, false);
      });
      const remove = h('button', { type: 'button', class: 'btn small danger', html: icon('trash') }, h('span', { text: 'Remove' }));
      remove.addEventListener('click', async () => {
        try {
          relayState = await api.saveRelay({ kind: null });
          app.toast('Relay removed');
          app.together.relayChanged();
        } catch (err) {
          app.toast(err.message, { error: true });
        }
        fill();
      });
      out.push(
        h('div', { class: 'form-status' },
          h('span', { style: { color: 'var(--good)' }, html: icon('check') }),
          h('span', { class: 'grow', text: st.kind === 'cloudflare' ? `Relay on: Cloudflare (key ${st.keyId})` : `Relay on: ${st.urls.join(', ')}` }),
          test, remove),
        result,
        h('h3', { text: 'Use a different relay' }));
    }
    out.push(relayForm(fill));
    return out;
  }

  function relayForm(fill) {
    const status = h('div', { class: 'form-status' });
    const tabs = [['cloudflare', 'Cloudflare (free)'], ['custom', 'Other TURN server']];
    const tabBar = h('div', { class: 'tabs' }, tabs.map(([id, label]) => h('button', {
      type: 'button',
      class: id === relayTab ? 'on' : '',
      text: label,
      onclick: () => {
        relayTab = id;
        fill();
      },
    })));
    let fields;
    let extra = null;
    let read;
    if (relayTab === 'cloudflare') {
      const keyId = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
      const token = h('input', { type: 'password', autocomplete: 'off' });
      if (!isTV) {
        extra = h('button', { type: 'button', class: 'btn', html: icon('external') }, h('span', { text: 'Open Cloudflare' }));
        extra.addEventListener('click', () => openLink('https://dash.cloudflare.com/'));
      }
      fields = [
        h('ol', { class: 'wt-steps' },
          h('li', { text: `${isTV ? 'On your phone or computer, open dash.cloudflare.com, make' : 'Make'} a free Cloudflare account (no card needed) and sign in.` }),
          h('li', { text: 'In the dashboard, open Realtime → TURN Server and create a TURN key.' }),
          h('li', { text: 'Copy its Turn Token ID and API token into the boxes below, then press Save.' })),
        h('p', { class: 'hint wt-free', text: 'The free plan includes 1,000 GB a month: about 500 hours of a friend watching through the relay.' }),
        h('div', { class: 'field-row' },
          field('Turn Token ID', keyId),
          field('API token', token, `Stays on this ${isTV ? 'TV' : 'PC'}. Friends' apps never see it.`)),
      ];
      read = () => ({ kind: 'cloudflare', keyId: keyId.value, token: token.value });
    } else {
      const urls = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'turn:relay.example.com:3478' });
      const user = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' });
      const pass = h('input', { type: 'password', autocomplete: 'off' });
      fields = [
        field('Address', urls, 'One or more turn: or turns: addresses, separated by spaces.'),
        h('div', { class: 'field-row' }, field('Username', user), field('Password', pass)),
      ];
      read = () => ({ kind: 'custom', urls: urls.value, username: user.value, credential: pass.value });
    }
    const submit = h('button', { type: 'submit', class: 'btn primary', html: icon('check') }, h('span', { text: 'Save' }));
    const form = h('form', { class: 'form', novalidate: true },
      tabBar,
      ...fields,
      h('div', { class: 'form-actions', style: { display: 'flex', gap: '0.8rem', alignItems: 'center' } }, submit, extra),
      status);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      working(submit);
      status.className = 'form-status';
      status.replaceChildren(h('div', { class: 'spinner' }), h('span', { text: relayTab === 'cloudflare' ? 'Checking the key with Cloudflare…' : 'Saving…' }));
      try {
        relayState = await api.saveRelay(read());
        status.replaceChildren(h('div', { class: 'spinner' }), h('span', { text: 'Testing the relay…' }));
        const ok = await relayWorks((await api.relayIce()).iceServers);
        app.toast(ok ? 'Relay saved, and it works' : 'Relay saved, but it did not answer. Use Test to try again.', { error: !ok });
        app.together.relayChanged();
        fill();
      } catch (err) {
        working(submit, false);
        status.className = 'form-status error';
        status.replaceChildren(h('span', { html: icon('alert') }), h('span', { text: err.message }));
      }
    });
    return form;
  }

  // ---------------------------------------------------------------- Privacy

  function privacySection() {
    privateBox = h('input', { type: 'checkbox', checked: app.private });
    privateBox.addEventListener('change', () => app.setPrivate(privateBox.checked));
    const always = h('input', { type: 'checkbox', checked: prefs.ui('startPrivate', false) });
    always.addEventListener('change', () => {
      prefs.setUi('startPrivate', always.checked);
      app.toast(always.checked ? 'IPTViewer will start in private mode' : 'IPTViewer will start normally');
    });
    const clear = h('button', { type: 'button', class: 'btn small', html: icon('trash') }, h('span', { text: 'Clear history…' }));
    clear.addEventListener('click', () => app.actions.clearHistoryMenu());
    const web = app.native
      ? ' Web pages open in a separate session, and their history, cookies and logins are deleted when private mode ends.'
      : '';
    return sec('privacy', 'Privacy', 'shield',
      h('h2', { text: 'Privacy' }),
      h('p', { class: 'lead', text: `In private mode nothing you watch or browse is saved. Channels don't go into Recently watched and don't reopen the next time you start the app.${web} Livestreams play without your Twitch account.` }),
      h('label', { class: 'check' }, privateBox, h('span', {}, 'Private mode', h('small', { text: `${isTV ? 'It' : 'Or press Ctrl+Shift+N anywhere in the app. It'} stays on until you switch it off or close the app.` }))),
      h('label', { class: 'check' }, always, h('span', {}, 'Always start in private mode', h('small', { text: 'Private mode is on every time IPTViewer opens' }))),
      h('div', { style: { display: 'flex', gap: '0.6rem', marginTop: '1rem' } }, clear),
      h('p', { class: 'lead', style: { marginTop: '0.6rem' }, text: app.native
        ? 'Clear what you watched, what you browsed, or everything (including website logins). Favorites, bookmarks, reminders and settings are kept.'
        : 'Clear the list of channels you watched. Favorites, reminders and settings are kept.' }));
  }

  // ---------------------------------------------------------------- Updates (About)

  /** Release notes as plain lines (GitHub's Markdown without the marks; headings in bold). A line wrapped in
      the Markdown joins the one before it; a list inside a list item is indented. */
  const plainNotes = (md) => {
    const lines = [];
    for (const raw of String(md || '').replace(/\r/g, '').split('\n')) {
      const l = raw.trimEnd();
      const prev = lines.at(-1);
      const wrapped = l.trim() && !/^\s*([-*]\s|#{1,6}\s)/.test(l) && prev?.trim() && !/^#{1,6}\s/.test(prev);
      if (wrapped) lines[lines.length - 1] = `${prev} ${l.trim()}`;
      else lines.push(l);
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim().split('\n').flatMap((l, i) => {
      const text = l.replace(/^#{1,6}\s*/, '')
        .replace(/^(\s*)[-*]\s+/, (_, sp) => (sp.length >= 2 ? '    ◦ ' : '• '))
        .replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
      return [i ? '\n' : '', /^#{1,6}\s/.test(l) ? h('b', { text }) : text];
    });
  };

  const ago = (t) => {
    const m = Math.round((Date.now() - t) / 60e3);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : fmtDate(t);
  };

  function updatesBlock() {
    const u = app.updates;
    const box = h('div', { class: 'upd' });
    const fill = (st) => {
      const had = box.contains(document.activeElement) ? document.activeElement.dataset.k : null;
      box.replaceChildren(...updateKids(st));
      if (had) (box.querySelector(`[data-k="${had}"]`) || box.querySelector('button, input'))?.focus();
    };
    const off = app.on('update', (st) => (box.isConnected ? fill(st) : off()));
    fill(u.state);
    if (!u.state) u.refresh();
    return box;
  }

  function updateKids(st) {
    const btn = (k, label, ic, fn, primary) => h('button', { type: 'button', class: `btn small${primary ? ' primary' : ''}`, 'data-k': k, html: icon(ic), onclick: fn }, h('span', { text: label }));
    const u = app.updates;
    if (!st) return [h('div', { class: 'upd-line' }, h('div', { class: 'spinner' }), h('span', { class: 'upd-text', text: 'Looking for updates…' }))];
    const v = st.latest?.version;
    let ic = 'check';
    let color = 'var(--good)';
    let title = `IPTViewer ${st.version}`;
    let sub = '';
    let subErr = false;
    const buttons = [];
    if (st.status === 'checking') {
      ic = null;
      sub = 'Looking for a new version…';
    } else if (st.status === 'downloading') {
      ic = null;
      title = `Downloading IPTViewer ${v}…`;
      sub = `${Math.round((st.progress || 0) * 100)}%`;
    } else if (st.status === 'ready') {
      ic = 'download';
      title = `IPTViewer ${v} is ready`;
      sub = st.mode === 'tv' ? 'Google TV asks you to confirm it.' : st.mode === 'installed'
        ? (st.auto ? 'It installs when you close IPTViewer. Or restart now.' : 'Restart IPTViewer to install it.')
        : 'Restart to switch to it. The old exe is deleted once it has closed.';
      if (app.native) buttons.push(btn('restart', isTV ? 'Install the update' : 'Restart to update', isTV ? 'download' : 'restart', () => u.install(), true));
    } else if (st.status === 'available') {
      ic = 'download';
      color = 'var(--text)';
      title = `IPTViewer ${v} is out`;
      if (st.mode === 'source') sub = `You're on ${st.version}, running from the source code. Update it with git pull.`;
      else if (!st.latest.file) sub = `You're on ${st.version}. Download it from the releases page.`;
      else {
        sub = st.error || `You're on ${st.version}.`;
        subErr = !!st.error;
        buttons.push(btn('download', st.error ? 'Try again' : 'Download', 'download', () => u.download(), true));
      }
    } else if (st.status === 'error') {
      ic = 'alert';
      color = 'var(--warn)';
      sub = `Couldn't look for updates: ${st.error}`;
      subErr = true;
    } else if (st.status === 'latest') {
      title = `IPTViewer ${st.version} is up to date`;
      sub = `Checked ${ago(st.checkedAt)}`;
    } else {
      sub = 'Looks for new versions a little after it starts, then every 6 hours.';
    }
    if (!['checking', 'downloading'].includes(st.status)) buttons.push(btn('check', 'Check now', 'refresh', () => u.check()));
    if (st.latest) buttons.push(btn('notes', 'What\'s new', 'external', () => openLink(st.latest.url)));
    buttons.push(btn('releases', 'All releases', 'external', () => openLink(st.releasesUrl)));

    const kids = [h('div', { class: 'upd-line' },
      ic ? h('span', { class: 'upd-ic', style: { color }, html: icon(ic) }) : h('div', { class: 'spinner' }),
      h('div', { class: 'upd-text' }, h('b', { text: title }), sub ? h('small', { class: subErr ? 'error' : '', text: sub }) : null),
      ...buttons)];
    if (st.status === 'downloading') kids.push(h('div', { class: 'upd-bar' }, h('div', { style: { width: `${Math.round((st.progress || 0) * 100)}%` } })));
    if (st.latest?.notes && st.status !== 'latest') {
      kids.push(h('div', { class: 'upd-notes' }, h('h4', { text: `What's new in ${v}` }), ...plainNotes(st.latest.notes)));
    }
    if (st.mode !== 'source') {
      const auto = h('input', { type: 'checkbox', checked: st.auto, 'data-k': 'auto' });
      auto.addEventListener('change', () => u.setAuto(auto.checked));
      kids.push(h('label', { class: 'check' }, auto, h('span', {}, 'Update automatically', h('small', { text: st.mode === 'tv' ? 'New versions download in the background. IPTViewer tells you when one is ready to install.' : st.mode === 'installed'
        ? 'New versions download in the background and install when you close IPTViewer.'
        : 'New versions download next to this exe. Restart to switch to them; the old exe is then deleted.' }))));
    }
    return kids;
  }

  // ---------------------------------------------------------------- Appearance

  function appearanceSection() {
    const opt = (value, title, sub) => {
      const input = h('input', { type: 'radio', name: 'theme', value, checked: app.theme === value });
      input.addEventListener('change', () => app.setTheme(value));
      return h('label', { class: 'radio theme-opt' }, input, h('i', { class: `swatch ${value}` }), h('span', {}, title, h('small', { text: sub })));
    };
    return sec('appearance', 'Appearance', 'contrast',
      h('h2', { text: 'Appearance' }),
      h('p', { class: 'lead', text: 'Choose how IPTViewer looks. Video, the channel banner and the full-screen controls always stay dark.' }),
      h('div', { class: 'radio-row' },
        opt('dark', 'Dark', 'Jet black'),
        opt('light', 'Light', 'White'),
        isTV ? null : opt('system', 'Match Windows', 'Follows your Windows setting')));
  }

  function guideSection() {
    const s = app.source;
    epgStatusEl = h('div', { class: 'form-status' });
    const url = h('input', { type: 'url', value: s.epgUrl || '', placeholder: 'Automatic (from your provider)', spellcheck: 'false' });
    const save = h('button', { type: 'button', class: 'btn small', text: 'Save' });
    save.addEventListener('click', async () => {
      try {
        await api.updateSource(s.id, { epgUrl: url.value });
        await api.epgRefresh(s.id);
        await app.reloadState();
        epg.reset();
        app.toast('Guide URL saved. Downloading guide…');
        updateGuideStatus();
      } catch (err) {
        app.toast(err.message, { error: true });
      }
    });
    const refresh = h('button', { type: 'button', class: 'btn small', html: icon('refresh') }, h('span', { text: 'Reload guide now' }));
    refresh.addEventListener('click', async () => {
      await api.epgRefresh(s.id);
      epg.reset();
      updateGuideStatus();
    });
    return sec('guide', 'TV Guide', 'guide',
      h('h2', { text: 'TV Guide' }),
      h('p', { class: 'lead', text: `Programme information for "${s.name}". It refreshes automatically twice a day.` }),
      epgStatusEl,
      h('div', { class: 'field', style: { marginTop: '0.8rem' } },
        h('label', { text: 'Guide (XMLTV) URL' }),
        h('div', { style: { display: 'flex', gap: '0.6rem' } }, h('div', { style: { flex: 1, display: 'flex' } }, url), save, refresh)));
  }

  async function updateGuideStatus() {
    if (!epgStatusEl || !app.source) return;
    try {
      const st = await api.epgStatus(app.source.id);
      const el = epgStatusEl;
      el.className = 'form-status';
      if (st.status === 'loading') el.replaceChildren(h('div', { class: 'spinner' }), 'Downloading and reading the guide…');
      else if (st.status === 'ready') {
        el.replaceChildren(h('span', { style: { color: 'var(--good)' }, html: icon('check') }),
          `Guide ready: ${st.channels.toLocaleString()} channels, ${st.programmes.toLocaleString()} programmes, updated ${fmtTime(st.updated)}`
          + (st.error ? ` (last update failed: ${st.error})` : ''));
      } else if (st.status === 'none') el.textContent = 'Your playlist does not include a guide. Add an XMLTV guide URL below.';
      else if (st.status === 'error') {
        el.className = 'form-status error';
        el.textContent = `Guide could not be loaded: ${st.error}`;
      } else el.textContent = 'The guide loads when you open Live TV.';
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------- page

  function renderNav() {
    navEl.replaceChildren(...[...inner.querySelectorAll('section[data-nav]')].map((s) => h('div', {
      class: 'nav-item',
      'data-id': s.dataset.section,
      html: `${icon(s.dataset.icon)}<span>${s.dataset.nav}</span>`,
      onclick: () => {
        pinned = s.dataset.section;
        inNav = false;
        markNav(pinned);
        // Move the keyboard focus there too, so arrow keys carry on from the section picked.
        focusables().find((x) => s.contains(x))?.focus({ preventScroll: true });
        s.scrollIntoView({ block: 'start', behavior: 'smooth' });
      },
    })));
    if (pinned && !section(pinned)) pinned = null;
    spy();
  }

  function markNav(id) {
    for (const it of navEl.children) {
      it.classList.toggle('on', it.dataset.id === id);
      it.classList.toggle('focus', inNav && it.dataset.id === id);
    }
    // The keys are in the page: that is where the bright highlight is. (With a mouse there is none, so it stays here.)
    root.classList.toggle('in-page', !inNav && !document.body.classList.contains('with-mouse') && inner.contains(document.activeElement));
  }

  /** Highlight the section being looked at: the one with the keyboard focus, else the one at the top of the page. */
  function spy() {
    if (!navEl) return;
    if (pinned) return markNav(pinned);
    const view = root.getBoundingClientRect();
    const a = document.activeElement;
    if (a && inner.contains(a)) {
      const r = a.getBoundingClientRect();
      const s = a.closest('section[data-nav]');
      if (s && r.bottom > view.top && r.top < view.bottom) return markNav(s.dataset.section);
    }
    const secs = [...inner.querySelectorAll('section[data-nav]')];
    let cur = secs[0];
    for (const s of secs) if (s.getBoundingClientRect().top - view.top <= view.height * 0.3) cur = s;
    if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) {
      // At the very bottom, short last sections can never reach the top: pick the first one fully in view.
      cur = secs.find((s) => s.getBoundingClientRect().top >= view.top) || cur;
      if (cur && cur.getBoundingClientRect().top - view.top > view.height * 0.3) cur = secs[secs.indexOf(cur) - 1] || cur;
    }
    markNav(cur?.dataset.section);
  }

  function render() {
    const sources = app.state.sources;
    const first = !sources.length;
    const active = document.activeElement;
    // With the keys something has to be highlighted, also when what was is gone now.
    const hadFocus = inner.contains(active) || (active === document.body && !inNav && !app.railOpen && !document.body.classList.contains('with-mouse'));
    inner.replaceChildren(...[
      first
        ? h('div', { class: 'welcome' },
          h('h1', { text: 'Welcome to IPTViewer' }),
          h('p', { text: `Add your IPTV subscription to watch TV channels. You can sign in with the Xtream Codes details from your provider, or use an M3U playlist link${isTV ? '' : ' or file'}.` }),
          h('p', { text: 'No subscription? Livestreams work without one: Twitch\'s top live channels, and any channels you add in Settings → Livestreams.' }),
          isTV ? h('p', { text: 'Long addresses are easier to type on a phone: the remote in the Google TV app has a keyboard, and you can paste there.' }) : null,
          h('div', { style: { display: 'flex', gap: '0.8rem', marginTop: '0.4rem' } },
            h('button', { type: 'button', class: 'btn', html: icon('tv'), onclick: () => app.showView('live') }, h('span', { text: 'Watch Livestreams' }))))
        : null,
      !first
        ? sec('playlists', 'Playlists', 'list',
          h('h2', { text: 'Playlists' }),
          h('div', { class: 'src-list' }, sources.map(sourceCard)),
          !showForm ? h('button', { class: 'btn', style: { marginTop: '1rem' }, html: icon('plus'), onclick: () => { showForm = true; render(); root.querySelector('.form .tabs .on').focus(); } }, h('span', { text: 'Add another playlist' })) : null)
        : null,
      first || showForm ? h('section', {}, first ? h('h2', { text: 'Add your playlist' }) : h('h2', { text: 'Add a playlist' }), addForm(first)) : null,
      appearanceSection(),
      !first ? playbackSection() : null,
      app.source ? channelsSection() : null,
      app.source ? (twSecEl = twitchSection()) : null,
      webSection(),
      togetherSection(),
      privacySection(),
      app.hasPlaylist ? guideSection() : null,
      sec('keys', 'Remote & keyboard', 'keyboard', h('h2', { text: 'Remote & keyboard' }),
        ...KEYS.map(([title, keys]) => h('div', { class: 'read', tabindex: '0' }, h('h3', { text: title }), h('div', { class: 'keys' }, keys.map(([k, d]) => h('div', {}, h('span', { text: d }), h('kbd', { text: k }))))))),
      sec('about', 'About & updates', 'info',
        h('h2', { text: 'About' }),
        updatesBlock(),
        h('p', { class: 'lead', text: app.state.vlc
          ? 'VLC is installed: channels that won\'t play here can be opened in VLC from the error screen.'
          : `Tip: install VLC ${isTV ? 'from Google Play' : 'media player'} to get an "Open in VLC" option for channels the built-in player cannot decode.` }),
        h('p', { class: 'lead', text: `Your playlists, favorites and settings are stored ${isTV ? 'on this TV, inside the app' : `in ${app.state.dataDir}`}` }),
        isTV
          ? h('button', { class: 'btn small', text: 'Open-source licences', onclick: () => app.showLicences() })
          : h('p', { class: 'lead', text: `If something goes wrong, details are written to ${app.state.dataDir}\\logs\\main.log` })),
    ].filter(Boolean));
    root.classList.toggle('first', first);
    renderNav();
    updateGuideStatus();
    if (first) setTimeout(() => !app.railOpen && go(root.querySelector('.form input[type="url"]')), 50);
    else if (hadFocus && !inner.contains(document.activeElement)) go(focusables()[Math.min(at, focusables().length - 1)]);
  }

  return {
    id: 'settings',

    mount(el, opts = {}) {
      inner = h('div', { class: 'settings-inner' });
      navEl = h('nav', { class: 'settings-nav', 'aria-label': 'Settings sections' });
      root = h('div', { class: 'settings' },
        h('header', { class: 'settings-head' },
          h('h1', { text: 'Settings' }),
          h('p', { text: 'Manage your playlists, appearance, playback, livestreams and privacy.' })),
        h('div', { class: 'settings-body' }, navEl, inner));
      root.addEventListener('scroll', spy, { passive: true });
      root.addEventListener('focusin', () => {
        if (inNav) pinned = null; // the mouse clicked on something in the page
        inNav = false;
        spy();
      });
      root.addEventListener('wheel', () => (pinned = null), { passive: true });
      root.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.nav-item')) pinned = null; // scrollbar drags and clicks in the page
      });
      el.append(root);
      // Opened with the keys: they start in the list of sections.
      inNav = (opts.byKeys || isTV) && !opts.section && app.state.sources.length > 0;
      render();
      if (inNav && navShown()) toNav();
      else if (inNav) go(focusables()[0]);
      else if (opts.section && section(opts.section)) {
        pinned = opts.section;
        intoSection();
      }
      // Live status refreshes every minute: redraw only the Livestreams section, and not while it has the focus.
      offTwitch = app.on('twitch', () => {
        if (!twSecEl?.isConnected || twSecEl.contains(document.activeElement)) return;
        const next = twitchSection();
        twSecEl.replaceWith(next);
        twSecEl = next;
      });
      poll = setInterval(updateGuideStatus, 3000);
      // Private mode switched from the menu or with Ctrl+Shift+N while Settings is open.
      offPrivate = app.on('private', (on) => {
        if (privateBox) privateBox.checked = on;
      });
    },

    unmount() {
      clearInterval(poll);
      offTwitch?.();
      offPrivate?.();
    },

    focus() {
      if (inNav) markNav(pinned);
      else if (!inner.contains(document.activeElement)) go(focusables()[Math.min(at, focusables().length - 1)]);
    },

    onKey(e) {
      const k = e.key;
      const a = document.activeElement;
      if (inNav && !navShown()) inNav = false; // the window got narrow
      if (inNav) {
        if (k === 'ArrowDown' || k === 'ArrowUp') moveNav(k === 'ArrowDown' ? 1 : -1);
        else if (k === 'ArrowRight' || k === 'Enter') intoSection();
        else return false; // ← and Back: the side menu
        return true;
      }
      pinned = null;
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        moveLine(k === 'ArrowDown');
        return true;
      }
      if (k === 'ArrowLeft' || k === 'ArrowRight') { // (in a text box: when the text cursor can't go further)
        if (moveAlong(k === 'ArrowRight') || k === 'ArrowRight') return true;
        if (!navShown()) return false;
        toNav();
        return true;
      }
      if (k === 'Escape' && isTextInput(a) && navShown()) {
        toNav();
        return true;
      }
      if (k === 'Enter' && a?.matches('.busy')) return true;
      if (k === 'Enter' && (a?.type === 'radio' || a?.type === 'checkbox')) {
        a.click();
        return true;
      }
      return false;
    },
  };
}
