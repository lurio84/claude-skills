// Claude in Chrome recipe (worked 2026-12-14 on WhatsApp Web): search a word across ALL chats.
// Step 1: take a screenshot, left_click the sidebar search box (top-left, "Buscar un chat o iniciar uno nuevo"),
//         then `type` the word (e.g. "examen"). Synthetic input events don't trigger WhatsApp's search.
// Step 2 (javascript_tool): list the "Mensajes" results (chat title, date, author, snippet). Click a result
//         (screenshot first: screenshot coords ≈ CSS coords × 0.82 at 1920 px width) to jump to that chat,
//         then read it with chrome-whatsapp-read.js step 2.
await new Promise(r => setTimeout(r, 3000));
const p = document.querySelector('#pane-side');
const items = p ? [...p.querySelectorAll('[role="listitem"], [role="row"]')].map(e => e.innerText.replace(/\s+/g, ' ').slice(0, 150)) : [];
window._s = items; items.length + '\n' + items.slice(0, 15).join('\n').slice(0, 950)
