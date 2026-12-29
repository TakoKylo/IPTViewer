// Talks to a page through Chromium's own debugging connection: to look at it, not to press anything.
export async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('The page does not answer')); });
  let n = 0;
  const waiting = new Map();
  const errors = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      waiting.get(m.id)?.done(m);
      waiting.delete(m.id);
    } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  };
  let gone = false;
  ws.onclose = () => {
    gone = true;
    for (const { no } of waiting.values()) no(new Error('The page is gone (did the app close?)'));
  };
  const send = (method, params = {}) => new Promise((done, no) => {
    if (gone) return no(new Error('The page is gone (did the app close?)'));
    const id = ++n;
    waiting.set(id, { done, no });
    setTimeout(() => waiting.delete(id) && no(new Error(`The page did not answer for 20 seconds (${method} ${JSON.stringify(params).slice(0, 200)})`)), 20000).unref();
    return ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  return {
    send,
    errors,
    close: () => ws.close(),
    async evaluate(expression) {
      const { result: r } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r?.result?.value;
    },
  };
}

/** Cuts a page off from the network, or only from some addresses ("*example.com/s/*"). Gives a function that ends it. */
export async function offline(page, urls) {
  await page.send('Network.enable');
  const { error } = urls ? await page.send('Network.setBlockedURLs', { urls })
    : await page.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  if (error) throw new Error(error.message);
  return page.close;
}
