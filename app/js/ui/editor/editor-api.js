// editor-api.js - the app's calls for the video editor (/api/editor/*).
async function req(method, url, body) {
  const r = await fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `${method} ${url} failed (${r.status})`), { status: r.status, current: data.current });
  return data;
}
export const api = {
  list: () => req('GET', '/api/editor/edits'),
  get: (id) => req('GET', `/api/editor/edits/${id}`),
  create: (doc) => req('POST', '/api/editor/edits', doc),
  save: (id, doc, rev) => req('PUT', `/api/editor/edits/${id}`, { doc, rev }),
  remove: (id) => req('DELETE', `/api/editor/edits/${id}`),
  media: (items, retry) => req('POST', '/api/editor/media', { items, retry: !!retry }),
  exportStatus: () => req('GET', '/api/editor/export'),
  exportStart: (doc, titles) => req('POST', '/api/editor/export', { doc, titles }),
  exportCancel: () => req('POST', '/api/editor/export/cancel', {}),
};
