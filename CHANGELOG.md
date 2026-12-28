# Changes

Each section is the release note for that version on the Releases page, and what the app shows
under "What's new" when it finds the update.

## 1.5.4

### New
- **No more ads in YouTube.** The YouTube section now takes the ads out of what YouTube sends, so its TV app has none to play,
  and blocks Google's ad servers. Switch it off in Settings → Web (**Remove ads in YouTube**) if a YouTube change ever stops videos playing.
- **IPTViewer for Google TV.** The same app for TVs and streaming boxes with Google TV or Android TV (Android 8 or newer), made for the remote.
  The file for your TV is IPTViewer-TV-1.5.4.apk. The [README on GitHub](https://github.com/TakoKylo/IPTViewer#google-tv) says how to install it.

## 1.5.3

### New
- **No IPTV subscription needed.** Without a playlist, Live TV opens with Livestreams: Twitch's top 100 live channels,
  plus any you add. The TV Guide lists them too. **Add an IPTV playlist** at the bottom of the groups adds your channels later.
- **YouTube** in the side menu: YouTube's own TV app, the one on smart TVs, made for the arrow keys and a remote.
  Sign in with a code on your phone (yt.be/activate), or choose **Watch as guest**.
  **Menu** or **F10** opens the side menu; Back on YouTube's home screen leaves it.
  - Ads aren't blocked here: YouTube's TV app stops working with the ad blocker on, so you see the ads a TV shows.
    The **Web** section still blocks ads on youtube.com.
  - It has its own sign-in, separate from the Web section. Private mode uses a separate session too, wiped when you turn it off.

## 1.5.2

### New
- **Updates by themselves.** IPTViewer looks for new versions on the Releases page.
  An installed copy downloads them in the background and installs them when you close it.
  A portable copy downloads the new exe next to the old one.
- **Restart to update** appears at the top of the window when a new version is ready.
- Settings → **About & updates**: the version you have, **Check now**, the release notes, and a switch to be asked first.

## 1.5.1

### New
- **Watch together relay** for networks that block direct connections (Settings → Watch together).
  Use Cloudflare's free relay or your own TURN server. Only one person in the room needs one.
- Settings → Watch together checks your network and says whether you need a relay.

### Fixed
- A friend who can't connect no longer stays on "connecting…" forever: the room says why and how to fix it.

## 1.5.0

### New
- **Watch together**: share what you're watching with friends who also have IPTViewer, with chat, reactions and voice.
  Anyone in the room can change the channel.
- A search box for the Groups list in Live TV.

### Changed
- Private mode moved from the side menu to Settings → Privacy. Ctrl+Shift+N still switches it on and off.

## 1.4.4 and earlier

Live TV with the TV Guide and catch-up, Livestreams (Twitch) with chat and the top 100, the Web browser with an ad blocker,
game stats on sports channels, private mode, and the dark and light themes.
