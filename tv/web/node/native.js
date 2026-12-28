/** Asks the app around the page (Api.kt). Rejects when it answers with an error. */
export async function native(path, data) {
  const r = await fetch(`/native/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) throw new Error(out.error || `HTTP ${r.status}`);
  return out;
}
