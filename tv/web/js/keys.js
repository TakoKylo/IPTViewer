// What the remote's buttons do, shown in Settings and in the help pop-up. (The PC app's keys.js lists the keyboard's.)
export const KEYS = [
  ['Browsing', [
    ['↑ ↓ ← →', 'Move around'],
    ['OK', 'Play channel · press again for full screen'],
    ['Hold OK / Info', 'Channel options (favorite, catch-up, start over…)'],
    ['← / Back', 'Back · open the side menu'],
    ['Hold Back / Menu', 'Side menu, from anywhere'],
    ['Back in the side menu', 'Close it · leave the app, if it was Back that opened it'],
    ['↑ on the first channel', 'Search channels and programmes'],
    ['↑ in the TV Guide', 'On the first channel: change group with ← →'],
    ['0 – 9', 'Jump to a channel number'],
  ]],
  ['Full screen', [
    ['↑ ↓ / CH + −', 'Next / previous channel'],
    ['OK', 'Channel list (← for groups)'],
    ['→ / Info', 'What\'s on · press again for more'],
    ['Hold OK', 'Pause, previous channel, start over, catch-up, chat, game stats, quality, picture size, sleep timer…'],
    ['Play / pause', 'Pause / resume'],
    ['Back', 'Leave full screen'],
  ]],
  ['Catch-up', [
    ['← →', 'Back / forward 1 minute'],
    ['OK', 'Pause / resume'],
    ['Hold OK', 'Back to live TV and more'],
  ]],
  ['Watch together', [
    ['↑ ↓', 'On a friend\'s picture: ask their app to change channel'],
    ['OK', 'On a friend\'s picture: pick a channel for everyone'],
    ['Hold OK', 'In full screen: write a message, reactions, microphone'],
  ]],
  ['YouTube', [
    ['↑ ↓ ← →', 'Move around'],
    ['OK', 'Pick'],
    ['Back', 'Back (on YouTube\'s home screen: leave)'],
    ['Hold Back', 'Side menu (also ← in YouTube\'s own menu)'],
  ]],
  ['Web', [
    ['↑ ↓ ← →', 'Move the pointer (scrolls at the edges)'],
    ['OK', 'Click'],
    ['Back', 'Previous page'],
    ['CH + −', 'Scroll a screen up / down'],
    ['Hold OK', 'Page options: address bar, bookmark, zoom, ad blocker'],
  ]],
  ['Coloured buttons, on remotes that have them', [
    ['Red', 'Chat, game stats or the room beside the picture'],
    ['Green', 'TV Guide'],
    ['Yellow', 'Add / remove favorite'],
    ['Blue', 'The same as Info'],
  ]],
];
