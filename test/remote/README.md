# Testing the remote

This presses the buttons of a remote in the real apps, for Windows and for Google TV, and checks what is on the screen after each one:
which section, what is open, and above all what is highlighted.

```powershell
npm run test:remote pc                  # everything on the PC app (about a minute and a half)
npm run test:remote tv                  # everything on the TV app (about 5 minutes)
npm run test:remote pc "in the menu"    # one group of checks, or those with these words in their name
npm run test:remote pc youtube          # the real YouTube. It needs the internet, so only when you ask for it
```

When something is wrong it says which buttons were pressed and what was on the screen, and saves a picture in `%TEMP%\iptviewer-remote-test\pictures`.

This one presses random buttons, and looks whether the screen still makes sense: one thing is highlighted, the side menu is either open
or closed, and Back leads out of wherever it got to. The same `--seed` presses the same buttons again.

```powershell
node test/remote/random.mjs pc --seconds=60 --seed=4
```

Neither uses your playlists or settings. The apps start with an empty profile and get their channels from a pretend provider on this PC (`provider.mjs`).
If `ffmpeg` is installed, its channels show a test picture.

The checks in a Watch-together room (`room`) start a second PC app for the friend, also when the TV app is tested. The apps don't look for each
other through the public relays then: `room.mjs` carries those messages. The picture and the chat go straight from app to app, as always.

## The PC app

It needs `npm install` and PowerShell 7 (`pwsh`). It runs the code in `src/` as it is now, so nothing has to be built.
To test the built app before a release: `$env:IPTVIEWER_EXE = 'dist\win-unpacked\IPTViewer.exe'`, then the same commands.

The app opens on a Windows desktop of its own that you don't see, so you can keep using the PC. Its keys come in as Windows' own key messages,
with the repeats a held button makes. If you hold Ctrl, Shift or Alt just as a window opens, the test waits until you let go.

## The TV app

It needs an emulated Google TV with the test version of the app on it. To set one up once (about 13 GB), after the steps in [tv/README.md](../../tv/README.md#building):

```powershell
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
& "$sdk\cmdline-tools\latest\bin\sdkmanager.bat" "emulator" "system-images;android-36;google-tv;x86_64"
& "$sdk\cmdline-tools\latest\bin\avdmanager.bat" create avd -n tv36 -d tv_1080p -k "system-images;android-36;google-tv;x86_64"
```

Start it, without a window, and put the app on it. Do the last line again after every change:

```powershell
& "$sdk\emulator\emulator.exe" -avd tv36 -no-window -no-audio -no-snapshot
tv\gradlew -p tv :app:installDebug
```

The remote is one that Android itself believes in: a pretend Bluetooth remote with the buttons of Google's own, and a second one with those that other makers add (☰, for example).
Android makes the repeats while a button is held, like for a real one.

The test clears the app's data, so it only works on emulators.

## A new check

`checks.mjs` has them all. Each starts fresh in a section, presses buttons, and says what should be there then:

```js
check('hold ok', 'OK held on a channel opens its options, Back closes them', async (t) => {
  await t.go('live');                     // options: a channel that plays, no playlist, and more (kit.mjs)
  await t.press('down', 'ok:800');        // held for 800 ms
  await t.sees('the options are open', (s) => s.on.popup);
  await t.press('back');
  await t.sees('the channel is highlighted again', (s) => !s.layers && s.lit[0].startsWith('channel'));
});
```

`see.mjs` is what the kit sees, `pc.mjs` and `tv.mjs` are the two remotes with the names of their buttons, and `withFriend` in `room.mjs` meets a friend in a room.
