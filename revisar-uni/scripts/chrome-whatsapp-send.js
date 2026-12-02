// Claude in Chrome recipe: send a multi-paragraph message to a WhatsApp Web chat (worked 2026-11-27, group «PGPI»).
// Only with Lucas's explicit OK on the exact text (memory feedback_mensajes_grupo). Write «1)» not «1.» (WhatsApp auto-numbers).
// Step 1: open the chat with chrome-whatsapp-read.js step 1 + a real computer left_click on the returned {x,y}.
// Step 2 (javascript_tool): check the header and focus the composer. Clicking the composer by coordinates can fall
//   outside the screenshot frame (the DOM rect is in a different scale), so focus it from the DOM instead:
/*
const box = document.querySelector('#main footer [contenteditable="true"]'); box.focus();
const head = document.querySelector('#main header').innerText.split('\n')[0];
JSON.stringify({ head, focused: document.activeElement === box, empty: !box.innerText.trim() });   // head must equal the chat title
*/
// Step 3: computer `type` one paragraph per call; between paragraphs computer `key` "shift+Enter"
//   (repeat 2 for a blank line). A plain Enter sends.
// Step 4 (javascript_tool): read box.innerText back and compare with the approved text; screenshot; then computer `key` "Enter".
// Step 5 (javascript_tool): confirm it was sent: last message's pre-plain-text has today's time and «Lucas Ronquillo», composer empty:
/*
await new Promise(r => setTimeout(r, 3000));
const ns = [...document.querySelectorAll('#main [data-pre-plain-text]')]; const l = ns[ns.length - 1];
JSON.stringify({ pre: l.getAttribute('data-pre-plain-text'), start: l.innerText.slice(0, 60),
  box: document.querySelector('#main footer [contenteditable="true"]').innerText.trim().length });
*/

// 2026-12-02 (worked, group «PGPI»): DELETE FOR EVERYONE one of our own messages, only with Lucas's OK.
// 1) javascript_tool: find the node by its pre-plain-text (e.g. '[17:35, 2/12/2026] Lucas') and scrollIntoView({block:'center'}).
// 2) screenshot; computer `hover` over the bubble; `zoom` on its top-right corner to find the ▾ chevron; left_click it.
// 3) Menu: «Eliminar» (bottom item) → the chat enters selection mode with that message ticked → check «1 seleccionado»
//    → click the trash icon bottom-right → dialog → «Eliminar para todos». The bubble becomes «Eliminaste este mensaje».
// - Before deleting, re-read the chat: replies quoting the message stay, quoting a deleted bubble (tell Lucas first).
// - The menu also offers «Editar» (own message, shortly after sending) — an alternative to delete + re-send.
// - The chat row y-position in the sidebar shifts between runs (notification banner, new messages): always take a
//   screenshot and click the PGPI row from it; check `#main header` equals the title before reading or pasting
//   (2026-12-02 a stale coordinate opened another chat).
