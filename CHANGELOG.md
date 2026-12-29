# Changes

Each section is the release note for that version on the Releases page, and what the app shows
under "What's new" when it finds the update.

## 1.5.6

### Fixed: the remote and the side menu
- On the TV, the side menu is closed when you come back to the app. After leaving with Back it was still open.
- On the TV, ☰ also closes the on-screen keyboard when you were typing on a website. The keyboard stayed over the side menu,
  and after that OK and Back did nothing.
- The remote can answer a reminder wherever you are. Over YouTube, a website or a text box, the buttons went to what was behind it.
  **Watch now** leaves YouTube or the website for the channel.
- Options that are open when a channel goes to full screen, or when you press Home on the TV, no longer get stuck over the picture.
- While channels are loading, Back opens the side menu. If they can't be loaded, OK presses **Try again**, in the TV Guide too.
- On the PC, a remote's Back works while you type on a website and in a website's full-screen video.
  A click on a website closes an open side menu.

### Fixed: Watch together
- On the TV, **Change channel** highlights a channel. The on-screen keyboard used to cover the list.
- On the TV, ↑ and ↓ change the channel again as soon as the keyboard is closed after a message.
- A friend's picture no longer starts to play while you are in YouTube or on a website.

## 1.5.5

### New
- **Several playlists together.** A new playlist can join the one you use instead of replacing it. Its channels get groups of their own
  in Live TV and the TV Guide, and Settings → Playlists shows or hides each one.
- **The side menu opens from anywhere**: with ☰ on a remote, or the Menu key or F10. The same button closes it.
  ← in YouTube's own menu opens it too.

### Fixed: the remote and the side menu, on the PC and the TV
- On the TV, ← in a text box left the side menu half open over the page, with the remote still in the text box.
- On the PC, a remote's Back, ☰ and Home buttons did little or nothing.
- Back closes the side menu again. On the TV it only leaves the app if it was Back that opened the menu.
- OK held a little too long pressed the next thing as well, such as **Remove** right after choosing a playlist's bin.
- On slow TVs, a held arrow kept running for seconds after you let go. The TV Guide moves much faster too.
- ← → ↑ ↓ and Back work in every text box, and the highlight no longer gets lost in Settings and Watch together.
- When a website or YouTube doesn't load, OK presses **Try again**. The TV didn't even show that button.
- ← and Back open the side menu while YouTube is still loading. On the TV, YouTube's own **Exit** works too.
- On the PC, OK tries a channel again when it doesn't work, as on the TV.

### Changed
- On the TV, ☰ opened a channel's options before. Hold OK for those.
- On the PC, Esc in the channel list and the TV Guide opens the side menu, like Back on a remote. To go back to full screen, press OK on the channel.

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
