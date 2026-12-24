// Size + SHA-1 of a file on the SharePoint server (to confirm OneDrive synced it).
// Run in a logged-in browser tab on the <tenant>.sharepoint.com origin (Claude in Chrome
// javascript_tool, or Playwright --extension browser_evaluate as an async function body).
// The drive-item JSON only carries quickXorHash, so the content is downloaded and hashed.
// Worked 2026-12-08 via Playwright --extension (matched local sha1sum).
// Edit SITE and PATH (path relative to the library root, unencoded).
const SITE = 'https://_TENANT_.sharepoint.com/sites/_SITE_';   // value: the subject's Fuentes note in the vault
const PATH = 'Folder/file.html';
const base = `${SITE}/_api/v2.0/drive/root:/${PATH.split('/').map(encodeURIComponent).join('/')}`;
const meta = await (await fetch(`${base}?$select=size,lastModifiedDateTime,file`, {credentials: 'include', cache: 'no-store'})).json();
const r = await fetch(`${base}:/content`, {credentials: 'include', cache: 'no-store'});
const buf = await r.arrayBuffer();
const h = await crypto.subtle.digest('SHA-1', buf);
({status: r.status, size: meta.size, lastModified: meta.lastModifiedDateTime, bytes: buf.byteLength,
  sha1: [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, '0')).join('')});
