# IPTViewer

A Windows desktop app for watching live TV from your IPTV subscription, with a
TV-style interface you can drive entirely from the keyboard or a remote.
No subscription? Livestreams and YouTube work without one.
There is a version for your TV as well: see [Google TV](#google-tv).

- **Live TV**: groups, a channel list showing what's on now, a live preview, and full screen with a channel banner.
  Press OK in full screen for a channel list over the picture.
- **TV Guide**: a programme grid (EPG) for every group, up to a few days ahead, and 6 hours back on channels with catch-up.
- **Catch-up / start over**: replay past programmes on channels where your provider keeps an archive (Xtream logins).
  Pause, skip back and forward, or jump back to live.
- **Reminders**: pick a future programme in the guide and choose *Remind me*. The app asks whether to switch a minute before it starts.
- **Search**: type to search channel names *and* what's on over the next 30 hours.
- **Groups**: search them, hide groups you never watch and reorder the rest (Settings → Manage groups, or hold OK on a group).
- Favorites (with your own order), recently watched, channel-number entry, and previous channel.
- Picture size (fit / fill / stretch), picture-in-picture, sleep timer, and volume and mute that are remembered.
  The channel keeps playing in a corner player while you're in Settings.
- Works with **Xtream Codes** logins (server, username, password) and **M3U** playlists (link or file).
- **Livestreams**: Twitch channels sit in their own group next to your TV channels, with live chat beside the picture.
  Twitch's top 100 live channels are listed below your own. Without a playlist, Live TV shows just Livestreams.
- **YouTube**: YouTube's own TV app (the one on smart TVs), made for the arrow keys and a remote.
- **Game stats**: on sports channels, a panel beside the picture with the live score, team and player stats, and play-by-play.
- **Web**: a built-in browser for sites like YouTube, with an ad blocker, usable with a remote.
- **Watch together**: share what you're watching with friends who also have IPTViewer, with chat, reactions and voice.
  Anyone in the room can change the channel.
- **Private mode** and **Clear history** for the whole app: watch and browse without leaving a trace.
- **Jet black or white**: a dark theme (the default), a light theme, or one that follows Windows.
- **Updates by itself** from this project's [Releases page](https://github.com/TakoKylo/IPTViewer/releases).

## Install

Download the newest version from the [Releases page](https://github.com/TakoKylo/IPTViewer/releases/latest):

- `IPTViewer-Setup-<version>.exe` installs IPTViewer (Start menu and desktop shortcuts) and updates it by itself.
- `IPTViewer-Portable-<version>.exe` runs without installing, from any folder (a USB stick, for example).

If you build it yourself, the same two files are in `dist\`.

The app isn't code-signed, so Windows SmartScreen may show "Windows protected your PC".
Click **More info → Run anyway**.

On first launch, Live TV opens with Livestreams (Twitch's top live channels), which need no subscription.
To add your IPTV channels, choose **Add an IPTV playlist** at the bottom of the groups (or go to Settings) and enter the details from your provider.

## Updates

IPTViewer looks for a new version on the Releases page a little after it starts, then every 6 hours.
Settings → **About & updates** shows what it found, with **Check now** and the release notes.

- **Installed copy**: a new version downloads in the background and installs when you close IPTViewer.
  To switch right away, press **Restart to update** at the top of the window (next to the window buttons).
- **Portable copy**: the new exe downloads into the same folder as the one you're running.
  **Restart to update** starts it and deletes the old exe once it has closed.
- Turn off **Update automatically** to be asked first: **Update available** appears at the top instead, and nothing downloads until you press **Download**.

Each download is checked against the size and SHA-256 fingerprint GitHub lists for the file before it is used.
IPTViewer only sends GitHub the usual request for the latest release (no account, nothing about what you watch).

## Google TV

`IPTViewer-TV-<version>.apk` is IPTViewer for TVs and streaming boxes with **Google TV** or **Android TV** (Android 8 or newer).
It is the same app, made for the remote: Live TV, TV Guide, catch-up, Livestreams, game stats, YouTube, Web, Watch together and private mode.

### Put it on your TV

IPTViewer isn't on Google Play, so the TV asks for your permission once:

1. Get the file onto the TV. Type its link from the Releases page into the **Downloader** app (free on Google Play),
   or copy the file to a USB stick and open it with a file manager app.
2. The TV says it isn't allowed to install unknown apps from there. Open the settings it offers, allow it for that app and go back.
3. Choose **Install**. IPTViewer is now with your other apps.

With `adb` it goes from your PC, when debugging is on in the TV's developer options:
`adb connect <the TV's IP address>`, then `adb install IPTViewer-TV-<version>.apk`.

Then add your channels like on the PC, with **Add an IPTV playlist** at the bottom of the groups.
Long addresses are easier to type on a phone: the remote in the Google TV app has a keyboard, and you can paste there.

New versions download by themselves here too. **Install the update** in Settings → About & updates starts it, and the TV asks you to confirm.

### The remote

The full list is in Settings → Remote & keyboard. A keyboard or mouse connected to the TV works too.

| Button | Action |
| --- | --- |
| ↑ ↓ ← → | Move around · in full screen, ↑ ↓ change channel |
| OK | Play channel · press again for full screen · in full screen: channel list |
| Hold OK | Options. In full screen also: pause, previous channel, start over, chat, game stats, quality, picture size, sleep timer |
| Back | Back · open the side menu · once more: leave the app |
| Hold Back, or Menu (☰) on remotes that have it | Open the side menu from anywhere, YouTube and websites too |
| CH + / − | Next / previous channel · in lists: a page up / down |
| 0–9 | Jump to a channel number |
| ↑ on the first channel | Search |
| Info | Channel options · in full screen: what's on |
| Red · green · yellow · blue | Chat, game stats or the room beside the picture · TV Guide · add / remove favorite · the same as Info |

The TV's own **Guide** and **TV** buttons open Google's Live TV app. Apps can't change that.

### What is different from the PC

- **Dolby, DTS and MPEG-2** need no ffmpeg. The TV plays what it can, and IPTViewer decodes Dolby, DTS and MP2 sound for TVs that can't.
  Whether a channel's picture plays (H.265, for example) depends on the TV.
- **Home** stops the channel. It plays again when you come back. Where the TV has picture-in-picture, the options in full screen offer it.
- **Watch together**: friends can't see channels in a format that only plays on the TV itself (Dolby sound or MPEG-2, for example). The app tells you when that happens.
  Talking needs a microphone connected to the TV.
- **Playlists** are added with a login or a link. A TV has no files to pick.
- **Private mode** needs an up-to-date *Android System WebView* to open websites. Google Play updates it.

## Channels that need converting (Dolby audio, MPEG-2)

The built-in player can't decode some formats, most often Dolby AC-3/E-AC-3 audio and older MPEG-2 video.
IPTViewer converts those channels on the fly with **ffmpeg**, using a copy already on your PC:

```powershell
winget install Gyan.FFmpeg
```

The app finds ffmpeg on your PATH or in the usual install folders. You can also set its location in
**Settings → Playback → Compatibility mode**. That page shows whether ffmpeg was found.

- **Automatic** (default): a channel is converted only when it fails to play normally. The app remembers which channels needed it.
- **Always**: convert every channel. Slower to start, and uses more CPU.
- **Off**: never convert.

You can also turn conversion on or off per channel from the channel options (hold OK).
Converted channels show a *Converted* tag in the info banner.

## Livestreams (Twitch)

Add Twitch channels in **Settings → Livestreams** (type a name or paste a twitch.tv link).
They show up in a **Livestreams** group in Live TV and the TV Guide, live channels first, with the stream title, game and viewer count.
Offline channels stay in the list, dimmed.

- In full screen, **T** shows or hides the chat (read-only; open the channel on twitch.tv to write) and **Q** picks the quality.
  The quality you pick is remembered.
- **Sign in with Twitch** (optional) opens Twitch's own login page; IPTViewer never sees your password.
  Signing in adds the channels you follow, and if you have Twitch Turbo or subscribe to a channel, those streams play without ads.
- Without Turbo or a subscription you see the same ads as on twitch.tv.
  Twitch puts them inside the video stream itself, so the ad blocker can't remove them.
- Twitch support uses the same web endpoints as the twitch.tv site. If Twitch changes them, Twitch channels may stop loading until the app is updated.

Below your own channels, the group lists the **top 100 live channels on Twitch** right now, most-watched first.
The list updates every couple of minutes.

- Hold OK on one and choose **Add to Livestreams** to keep it in your own list, live or not. Adding it to Favorites adds it to your list too.
- In **Settings → Livestreams** you can turn the top list off, or show only channels that stream in one language.

## Game stats

When a sports channel is showing a game, press **T** in full screen for a stats panel beside the picture, like the chat on livestreams.

- **Game**: score and clock, score by period, win probability, the leading players and a side-by-side comparison of team stats.
- **Players**: the box score for each team (line-ups, goals and cards for football / soccer).
- **Plays**: scoring plays and play-by-play (key events and commentary for football / soccer).

Press **T** again for the next page; after the last page T hides the panel. With a mouse, click the tabs, the ✕, or the
stats button in the control bar. While the game is live the panel updates every 15 seconds, and the channel banner
shows the score too.

The game is found from the channel name and the programme that's on now (for example *NFL: Steelers at Jaguars* or
*Live Premier League: Arsenal v Chelsea*). If the app can't tell which game a channel is showing, T lists the games
on now and you pick one. With the remote, hold OK → **Game stats** to pick a different game or go back to finding it
automatically. Channels that aren't showing a game stay full width.

Covered: NFL, NBA, WNBA, NHL, MLB, college football and basketball, and the main football (soccer) leagues and cups:
Premier League, Championship, FA Cup, LaLiga, Bundesliga, Serie A, Ligue 1, Champions League, Europa League, MLS and more.
Scores and stats come from ESPN's public scoreboard service, which isn't an official API: if ESPN changes it, game
stats may stop working until the app is updated.

## YouTube

The **YouTube** section (play-button icon in the menu) runs YouTube's own TV app, the one built into smart TVs,
so it works with the arrow keys, OK and Back like on a TV.

- **Sign in**: choose *Sign in* and enter the code it shows at `yt.be/activate` on your phone or PC (or scan the QR code).
  Or choose **Watch as guest**.
- **Menu** or **F10** opens IPTViewer's side menu. Back on YouTube's home screen leaves it too.
  Leaving the section pauses the video, and coming back carries on where you were.
- **Ads are removed.** IPTViewer takes the ads out of what YouTube sends before its TV app reads them, the way uBlock Origin's YouTube filters do,
  and blocks Google's ad servers. Turn it off in Settings → Web (**Remove ads in YouTube**).
  YouTube changes things often: if videos stop playing or ads come back, switch it off and wait for an update.
  It's against YouTube's terms, like any ad blocker on YouTube. With YouTube Premium you see no ads anyway.
- It keeps its own sign-in, separate from the Web section. In private mode it uses a separate session that is wiped when you turn private mode off.
- YouTube decides what its TV app offers. If YouTube changes it, this section may change with it.

## Web

The **Web** section (globe icon in the menu) is a browser for sites like YouTube, Twitch and Google.
Ads and trackers are blocked with the EasyList / EasyPrivacy filter lists (the same lists uBlock Origin uses), updated every week.

- Use the **shield** button to allow ads on a site you want to support. Settings → Web lists those sites and updates the filter lists.
- With a keyboard or remote, an on-screen pointer moves with the arrows and OK clicks. Clicking a text box lets you type in it; Esc gives the keys back.
- With a mouse it works like a normal browser.
- The browser keeps its own cookies and logins, separate from the rest of the app, and pages can't reach your playlists or settings.
- Sites that need copy protection (Netflix, Disney+, Prime Video and similar) can't play here.
  Google may refuse to sign you in from an embedded browser; YouTube works without signing in.

## Watch together

**Watch together** (the people icon in the menu) lets friends who also have IPTViewer watch what you're watching.

1. Play a channel, open **Watch together** and choose **Start a room**. You get a code like `ABCD-EFGH-JKLM`.
   **Copy invite** puts it on the clipboard to send to your friends.
2. Your friends open **Watch together**, type the code under **Join a room** and press **Join**.
   Your picture and sound appear on their screens.
3. Change channel as usual: everyone sees the new one. Your friends can change it too, with ↑ ↓ or OK on your picture.
   That plays the channel on your app, from your subscription.

In the room you can chat, send reactions that float over the picture, and talk (**Talk** turns on your microphone).
In full screen, **T** shows or hides the people and chat beside the picture, **/** starts a message and **E** sends a reaction.
Anyone can press **Share my picture** to take over: the last person to share is the one everybody sees.

How it works:

- The apps connect straight to each other (WebRTC). There is no IPTViewer server.
  Two free public relays (EMQX and HiveMQ) only help the apps find each other. Everything sent through them is encrypted with a key made from the room code, so the relays can't read it.
- Anyone with the code can join. Make a new room for new people.
- Sharing uploads about 4.5 Mb/s for each friend watching, so it suits a few friends, not a crowd.
- Some networks block direct connections (see below).
- The Web and YouTube sections aren't shared. While you're in one, your friends see no picture; play a channel again to carry on.
- Everyone needs IPTViewer 1.5.0 or newer. Setting up a relay (below) needs 1.5.1.
  From 1.5.2 on, IPTViewer updates itself, so everyone keeps up with new versions.

### If a friend stays on "connecting…"

Some networks block direct connections between apps: many home routers with strict NAT, work and school networks, mobile hotspots.
Settings → **Watch together** checks yours. If it says your network is strict, or the room says a friend can't connect, the apps need a **relay** to pass the connection along.
Only one of you needs one: whoever sets it up can connect to anyone.

The relay is only used when a direct connection fails. It can't see what you watch, because everything stays encrypted between the apps.

**Cloudflare (free, no card needed)**

1. Make a Cloudflare account at dash.cloudflare.com and sign in (**Open Cloudflare** in Settings takes you there).
2. In the dashboard open **Realtime → TURN Server** and create a TURN key.
3. Copy its **Turn Token ID** and **API token** into Settings → Watch together and press **Save**. IPTViewer tries the key before keeping it.

The free plan includes 1,000 GB a month, about 500 hours of a friend watching through the relay.
The key stays on your PC (in `config.json`, not in your settings). Friends' apps only get a login that expires after a day.

**Other TURN server**

If you run your own relay (coturn, for example) or have a paid one, choose **Other TURN server** and fill in its address (`turn:` or `turns:`), username and password. **Test** checks that it answers.

Once a relay is saved, the room starts again with anyone who hasn't connected yet. You don't need to leave and rejoin.

## Private mode and history

Turn on **Private mode** in **Settings → Privacy**, or with **Ctrl+Shift+N** anywhere in the app.
A purple *Private* badge shows next to the clock, and on the channel banner in full screen.

While it's on:

- Channels you watch don't go into *Recently watched*, and the app won't reopen them the next time it starts.
- Web pages open in a separate session that is kept only in memory.
  Its history, cookies and logins are deleted when you turn private mode off or close the app.
  Switching private mode on or off closes the open web page.
- Livestreams play without your Twitch account (so Turbo / subscriber ad-free viewing doesn't apply).
- Channels opened in VLC aren't added to VLC's recent media list.

Private mode lasts until you switch it off or close the app. To have it on every time, tick **Always start in private mode** in Settings → Privacy.

**Clear history** (Settings → Privacy, or hold OK on *Recently watched*):

- **Clear watch history**: recently watched channels, the last channel and the previous channel.
- **Clear web history**: the open page, back / forward history and cached files. You stay signed in to websites.
- **Clear everything**: both of the above, plus website cookies and logins.

Favorites, bookmarks, reminders, livestream channels and settings are always kept.

## Appearance

Pick a theme in **Settings → Appearance**:

- **Dark**: jet black (the default).
- **Light**: white.
- **Match Windows**: follows the light / dark setting in Windows, and changes when Windows does.

Video, the channel banner and the full-screen controls stay dark in every theme, so they don't glare over the picture.
Websites in the Web section that have their own dark mode follow the theme too.

The window has no Windows title bar: the app runs right up to the top edge, with the minimize, maximize and close
buttons at the top right. Drag the top strip of the window to move it, and double-click it to maximize.
In the Web section the address bar row works the same way. While a channel plays the buttons show only when you
move the mouse, and in full screen (F11) they're hidden.

Settings has a list of its sections on the left. Click one to jump to it; it also follows along as you scroll or move with the arrow keys.

If a channel is playing when you open Settings, it keeps playing in a small player in the bottom-right corner.
Click it to go back to Live TV (or the TV Guide, if you came from there). Point at it for two buttons: one pops it
out into a floating picture-in-picture window, the other stops the channel. If the channel was already in a floating
window, it stays there. Opening the Web section still stops the channel, as before.

## Remote / keyboard

Press **?** or **F1** in the app for the full list.

| Key | Action |
| --- | --- |
| ↑ ↓ ← → | Move around |
| OK / Enter | Play channel · press again for full screen |
| Hold OK / right-click | Channel options: favorite, catch-up, start over, convert, copy link… |
| ← / Esc | Back · open the side menu |
| Menu / F10 | Side menu: open it from anywhere, close it again |
| 0–9 | Jump to a channel number |
| Type letters | Search channels and programmes (in the group list: search groups) |
| [ ] | Change group in the TV Guide (or ↑ on the first channel, then ← →) |
| Ctrl+Shift+N | Private mode on / off |

On a remote for the PC, **Back** does what Esc does, **☰** and **Home** are the Menu key, and the channel, play and skip buttons work too.

### In full screen

| Key | Action |
| --- | --- |
| ↑ ↓ | Change channel |
| OK | Channel list (← for groups) |
| → or I | What's on · press again for more |
| Backspace | Previous channel |
| Space | Pause / resume |
| R · C | Start over · catch-up list |
| Z | Picture size |
| P | Picture-in-picture |
| S | Sleep timer (15 / 30 / 60 / 90 / 120 min) |
| M · + · − | Mute · volume |
| F | Add / remove favorite |
| G | TV Guide |
| T | Livestreams: chat on / off · sports: game stats (next page, then off) · in a room: people and chat |
| Q | Livestreams: quality |
| Esc | Leave full screen |

**While watching catch-up**: ← → skip 1 minute, PgUp / PgDn skip 10 minutes forward / back, OK pauses, L goes back to live.

Media keys (play/pause, next/previous track) also work, and the mouse shows an on-screen control bar.

### Watch together

| Key | Action |
| --- | --- |
| ↑ ↓ | On a friend's picture: ask their app to change channel |
| OK | On a friend's picture: pick a channel for everyone |
| T | People and chat beside the picture, on / off |
| / | Type a message (Esc to stop typing) |
| E | Send a reaction |
| Hold OK | Room options: microphone, stop watching, leave |

### In YouTube

| Key | Action |
| --- | --- |
| ↑ ↓ ← → | Move around |
| OK | Pick |
| Esc / Backspace | Back (on YouTube's home screen: leave) |
| Menu / F10 | Side menu (also ← in YouTube's own menu) |
| F5 | Start YouTube again from its home screen |
| F11 | Full screen |

### In Web

| Key | Action |
| --- | --- |
| ↑ ↓ ← → | Move the pointer (scrolls at the top and bottom edges) |
| OK | Click |
| PgUp / PgDn | Scroll a screen up / down |
| Backspace | Previous page |
| Hold OK | Page options: bookmark, zoom, ad blocker |
| Esc | Address bar (again: side menu) |
| F6 / Ctrl+L | Type an address |

## Notes

- Your playlists, favorites and settings are stored in `%APPDATA%\IPTViewer`, not in this folder.
- Errors are logged to `%APPDATA%\IPTViewer\logs\main.log`. A provider dropping a connection no longer shows a crash dialog.
- Streams go through a small built-in proxy on `127.0.0.1`. It only accepts requests from the app itself.
- If a channel still won't play, the error screen offers **Open in VLC** (if installed) and **Copy link**.
- Watch together asks Windows for the microphone only when you press **Talk**. If it can't use it, allow it in Windows Settings → Privacy & security → Microphone.
- If you sign in with Twitch, its sign-in token is stored in `%APPDATA%\IPTViewer\config.json`. Sign out in Settings → Livestreams to remove it.

## Development

```powershell
npm install
npm start              # run the app
npm run build          # build installer + portable exe into dist/
npm run build:tv       # build the Google TV app into dist/ (needs the Android SDK, see tv/README.md)
npm run icons          # regenerate the app icon
npm run server         # run only the internal server (debugging) on http://127.0.0.1:8732
npm run test:remote pc # press a remote's buttons in the real app and check what happens (test/remote/README.md)
npm run release        # publish the built exes and the Google TV app as a GitHub release (see below)
```

Making a release (needs the GitHub CLI, `gh`, signed in):

1. Raise `version` in `package.json` and add a `## <version>` section to `CHANGELOG.md`. That section becomes the release notes the app shows.
2. `npm run build` and `npm run build:tv`, then commit and push.
3. `npm run release`. It checks that the files match the version, the changes are committed and pushed, and that the version isn't published yet,
   then creates the release `v<version>` with the Setup and Portable exes and the TV app. Installed apps find it within 6 hours.
   `npm run release -- --no-tv` leaves the TV app out; TVs then stay on the version they have.

Source layout:

- `src/electron-main.js`: the desktop window. `src/web-main.js`: the Web section's browser session, ad blocker and Twitch sign-in.
- `src/server.js` and `src/lib/`: playlists, guide, catch-up, the stream proxy, ffmpeg conversion (`transcode.js`), Twitch (`twitch.js`), the Watch together relay (`relay.js`) and updates (`updater.js`).
- `src/public/`: the interface.
- `tv/`: the Google TV app. It uses `src/server.js`, `src/lib/` and `src/public/` as they are, so most changes there reach both apps.
  [tv/README.md](tv/README.md) explains how it works and how to build it.
- `test/remote/`: presses a remote's buttons in both apps and checks what happens on the screen.
