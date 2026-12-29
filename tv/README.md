# IPTViewer for Google TV

The TV app is the PC app's own interface and server code, with a small Android app around it that does what Electron and Node do on the PC.
What it can do and how the remote works is in the [README](../README.md#google-tv) of the project.

## How it works

**The interface** (`src/public`) runs in a see-through WebView that covers the whole screen. Behind it, from front to back, are web pages
(the Web section and YouTube's TV app, each in a WebView of its own), the video, and the theme's colour.

**The server code** (`src/server.js`, `src/lib`) runs in a Web Worker of the interface. The interface's `/api` requests go to it as messages.
Its `node:…` imports lead to small stand-ins in `web/node`. Those that need the outside world (files, requests to providers) ask the Android side.

**The Android side** (`app/src/main/kotlin`) has:

- a server on `127.0.0.1` that hands out the interface's files, reads and writes the app's files and makes requests to the outside.
  It only answers the interface: every request needs a secret that is new each time the app starts.
- the video player (Media3). It gets the channel straight from the provider, over the connection that was opened to check it. One channel, one connection.
- the web pages with their ad blocker, the remote's buttons, the on-screen keyboard and the "now playing" card.

The interface knows it runs on a TV by `isTV` in `src/public/js/util.js`. Texts and buttons that are different on a TV depend on it.

## Folders

- `web/assets.mjs` puts together the web files for the app. Gradle runs it in every build. It stops the build when the PC app's code starts to use something the TV app doesn't have yet.
- `web/node/`: the stand-ins for Node. `web/lib/` replaces files of `src/lib` that work differently on a TV.
- `web/js/`, `web/css/`: the TV's additions to the interface. `player.js` and `keys.js` take the place of the PC app's.
- `web/page/`: scripts for websites.
- `app/`: the Android app.
- `sound/`: the decoder for Dolby, DTS and MP2 sound.
- `test/`: tests for the stand-ins.

## Building

You need Node with the project's packages (`npm install`), the Android SDK, and a JDK (version 17 or newer).
[Android Studio](https://developer.android.com/studio) brings both. To do without it:

1. Install a JDK, from [adoptium.net](https://adoptium.net) for example, and let it set `JAVA_HOME`.
2. Get Google's [command line tools](https://developer.android.com/studio#command-line-tools-only), unpack them to `%LOCALAPPDATA%\Android\Sdk\cmdline-tools\latest` and run this. It shows Google's licence, which you have to accept.
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\cmdline-tools\latest\bin\sdkmanager.bat" "platform-tools" "platforms;android-37.2" "build-tools;36.0.0"
   ```

Then, in the project's folder:

```powershell
npm run build:tv
```

This makes `dist\IPTViewer-TV-<version>.apk`, signed and ready to install. The version is the one in `package.json`.
The build looks for the SDK in `ANDROID_HOME` and the usual folders, and for a JDK in `JAVA_HOME`, next to the SDK (`jdk…`) and in Android Studio.
Everything it downloads goes next to the SDK, and its temporary files to `%LOCALAPPDATA%\IPTViewer-tv-build`.

### The key

Android only installs an update when it has the same signature as the app that is there already. So every version has to be signed with the same key.
It is in `.iptviewer-signing` in your user folder (or the folder `IPTVIEWER_SIGNING` names), not in the project.

- **Keep a backup of that folder, and keep it to yourself.** Without the key, TVs that have the app can't update: it has to be removed and installed again, and loses its settings.
- To build on another PC, copy the folder there.
- `npm run build:tv -- --new-key` makes a key when there is none. That is only for the very first build.

## Trying it out, and tests

In the project's folder, with `ANDROID_HOME` and `JAVA_HOME` set:

```powershell
tv\gradlew -p tv :app:installDebug        # put a test version on the connected TV or emulator (adb devices lists them)
tv\gradlew -p tv :app:testDebugUnitTest   # test the server, the ad blocker's rules and the player's checks
node --test tv/test/*.test.mjs            # test the stand-ins against Node itself
```

The test version has another signature, so remove the released app from the TV first.
Chrome on the PC can look into it: open `chrome://inspect`.

[test/remote](../test/remote/README.md) tests the remote's buttons on an emulated Google TV, and says how to set one up.

## The sound decoder

`app/src/main/jniLibs` has `libsound.so` for each kind of processor: `sound/decoder.c` with four decoders of FFmpeg 9.1 (AC-3, E-AC-3, DTS and MP2).
It is only used for sound the TV can't decode. The files are part of the project and only have to be made again after a change to them:

```bash
tv/sound/build.sh <folder with FFmpeg's source code> <folder of the Android NDK>
```

It runs on Linux, macOS and in Git Bash on Windows.

## Licences

The app contains software made by others. `web/licences.txt` lists it, and the app shows it with the licences in Settings → About.
FFmpeg is under the LGPL 2.1 (`sound/COPYING.LGPLv2.1`). When you change its version or what is built from it, update `web/licences.txt` too.
