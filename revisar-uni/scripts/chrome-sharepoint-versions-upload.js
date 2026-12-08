// SharePoint (PGPI-L8-308) file versions + guarded replace, run via Claude in Chrome
// javascript_tool on any page of https://uses0.sharepoint.com/sites/PGPI-L8-308 (cookie auth).
// Worked 2026-12-08 (deck Cierre_TSL-2627.pptx). Notes:
// - Read: v2.0 drive API works with cookies. Write via v2.0 PUT -> 403 accessDenied;
//   use the classic REST API with a form digest instead.
// - Library root is "Documentos compartidos" (Spanish site), not "Shared Documents".
// - 423 SPFileLockException = someone has the file open in PowerPoint; OneDrive sync
//   copies don't reach the server either while it is locked. Check the version list,
//   never trust the local sync folder.
// - To get a local file into the page: add an <input type=file>, find it, then
//   mcp__claude-in-chrome__file_upload with its ref; keep the File in window.

const SITE = '/sites/PGPI-L8-308';
const H = { headers: { Accept: 'application/json' } };

// 1) Version list of a file (path under the library root, URL-encoded)
async function versions(relPath /* e.g. 'PRESENTACI%C3%93N/Cierre_TSL-2627.pptx' */) {
  const v = await fetch(`${SITE}/_api/v2.0/drive/root:/${relPath}:/versions?$select=id,size,lastModifiedDateTime,lastModifiedBy`, H).then(x => x.json());
  return v.value.map(x => [x.id, x.size, x.lastModifiedDateTime, x.lastModifiedBy.user.displayName]);
}

// 2) Replace file content, only if the server copy is still the expected one
async function guardedReplace(serverRelPath /* '/sites/PGPI-L8-308/Documentos compartidos/...' */, file, expectedLastModified) {
  const U = `${SITE}/_api/web/GetFileByServerRelativePath(decodedurl='${serverRelPath.replace(/'/g, "''")}')`;
  const J = { headers: { Accept: 'application/json;odata=nometadata' } };
  const m = await fetch(U + '?$select=Length,TimeLastModified,UIVersionLabel', J).then(x => x.json());
  if (m.TimeLastModified !== expectedLastModified) return { aborted: true, server: m };
  const d = await fetch(`${SITE}/_api/contextinfo`, { method: 'POST', ...J }).then(x => x.json());
  const r = await fetch(U + '/$value', { method: 'POST', headers: { 'X-RequestDigest': d.FormDigestValue, 'X-HTTP-Method': 'PUT' }, body: file });
  const after = await fetch(U + '?$select=Length,TimeLastModified,UIVersionLabel', J).then(x => x.json());
  return { status: r.status /* 423 = locked */, after };
}
// Queue pattern used 2026-12-08: setInterval(() => guardedReplace(...), 60000), stop on
// success or abort, and write the outcome into document.title so Lucas sees it in the tab.
