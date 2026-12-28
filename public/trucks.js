// Drawings of the trucks: topView() for the map, sideView() for the list and details.
// "type" (semi or box) and "color" for each truck are chosen when the truck is added.
const cabColor = (t) => (/^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#1b7f6e');

// Shading shared by every drawing.
document.body.insertAdjacentHTML('afterbegin', `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  <linearGradient id="tk-round"><stop stop-opacity=".38"/><stop offset=".22" stop-color="#fff" stop-opacity=".3"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-opacity=".42"/></linearGradient>
  <linearGradient id="tk-side" x2="0" y2="1"><stop stop-color="#fff" stop-opacity=".45"/><stop offset=".3" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-opacity=".28"/></linearGradient>
  <linearGradient id="tk-glass" x2="1" y2="1"><stop stop-color="#7f9dac"/><stop offset=".5" stop-color="#2b3d47"/><stop offset="1" stop-color="#16222a"/></linearGradient>
  <linearGradient id="tk-metal" x2="0" y2="1"><stop stop-color="#8d979b"/><stop offset=".3" stop-color="#f2f5f6"/><stop offset="1" stop-color="#6d777b"/></linearGradient>
</defs></svg>`);

// Seen from above, pointing north; the map turns it to the truck's heading.
function topView(t) {
  const box = t.type === 'box';
  const front = box ? -40 : -50, back = box ? 40 : 50, start = front + (box ? 20 : 25);
  let ribs = '';
  for (let y = start + 7; y < back - 4; y += 7) ribs += `M-11 ${y}H11`;
  return `<g class="turn">
    <rect x="-9" y="${front + 14}" width="18" height="${back - front - 20}" fill="#23292b"/>
    ${box ? '' : `<path d="M-12.5 ${front + 23}v9M12.5 ${front + 23}v9" stroke="#15191a" stroke-width="3"/>`}
    <path d="M-10 ${front + 6}h-5v5M10 ${front + 6}h5v5" fill="none" stroke="#1c2224" stroke-width="2.4"/>
    <path d="M-11 ${front + 21}V${front + 5}Q-11 ${front} -6 ${front}H6Q11 ${front} 11 ${front + 5}V${front + 21}Z" fill="${cabColor(t)}"/>
    <path d="M-9.5 ${front + 3.5}Q0 ${front} 9.5 ${front + 3.5}L8 ${front + 8.5}Q0 ${front + 6} -8 ${front + 8.5}Z" fill="url(#tk-glass)"/>
    <rect x="-7" y="${front + 11}" width="14" height="8" rx="2" fill="#fff" opacity=".22"/>
    <path d="M-10 ${front + 1.5}h4M6 ${front + 1.5}h4" stroke="#fff3b8" stroke-width="2"/>
    <path d="M-11 ${front + 21}V${front + 5}Q-11 ${front} -6 ${front}H6Q11 ${front} 11 ${front + 5}V${front + 21}Z" fill="url(#tk-round)"/>
    <rect x="-12" y="${start}" width="24" height="${back - start}" rx="1.5" fill="#f3f5f5"/>
    <path d="${ribs}" stroke="#aeb8bb" stroke-width=".9"/>
    <rect x="-12" y="${start}" width="24" height="3.5" fill="${cabColor(t)}"/>
    <rect x="-12" y="${start}" width="24" height="${back - start}" rx="1.5" fill="url(#tk-round)" stroke="#4c5659" stroke-width=".8"/>
    <path d="M-11 ${back - .6}h5M6 ${back - .6}h5" stroke="#d3261a" stroke-width="2.4"/></g>`;
}

const wheel = (x) => `<circle cx="${x}" cy="80" r="12" fill="#1b1f21"/><circle cx="${x}" cy="80" r="7.2" fill="url(#tk-metal)"/><circle cx="${x}" cy="80" r="2.6" fill="#4a5356"/>`;

function sideView(t) {
  const box = t.type === 'box', x0 = box ? 52 : 4, w = box ? 156 : 206, c = cabColor(t);
  let ribs = '';
  for (let x = x0 + 12; x < x0 + w - 4; x += 12) ribs += `M${x} 10V64`;
  return `<svg class="side" viewBox="0 0 300 96" aria-hidden="true">
    <ellipse cx="${box ? 172 : 148}" cy="91" rx="${box ? 122 : 146}" ry="4" opacity=".16"/>
    <rect x="${x0 + 4}" y="66" width="${276 - x0}" height="7" fill="#2a3133"/>
    <rect x="${x0}" y="7" width="${w}" height="60" rx="2" fill="#f3f5f5"/>
    <rect x="${x0}" y="50" width="${w}" height="7" fill="${c}"/>
    <path d="${ribs}" stroke="#c3cbcd"/>
    <rect x="${x0}" y="7" width="${w}" height="60" rx="2" fill="url(#tk-side)" stroke="#59646a"/>
    <rect x="${x0}" y="60" width="4" height="7" fill="#d3261a"/>
    ${box ? '' : '<path d="M150 67v18M145 86h10" stroke="#596468" stroke-width="3"/>'}
    <rect x="214" y="70" width="33" height="15" rx="5" fill="url(#tk-metal)" stroke="#596468"/>
    <g><path d="M220 72V20Q220 5 236 5H262Q276 6 281 24L288 47V78Q288 82 284 82H282A15 15 0 0 0 253 78L252 72Z" fill="${c}"/>
    <path d="M220 72V20Q220 5 236 5H262Q276 6 281 24L288 47V78Q288 82 284 82H282A15 15 0 0 0 253 78L252 72Z" fill="url(#tk-side)" stroke="#22292b" stroke-opacity=".55"/></g>
    <path d="M247 25H269Q274 25 276 32L280 46H247Z" fill="url(#tk-glass)" stroke="#1a2225"/>
    <path d="M243 21V68H254M272 47V63" fill="none" stroke="#000" stroke-opacity=".35"/>
    <path d="M247 53h8" stroke="#15191a" stroke-width="2.4"/>
    <rect x="279" y="27" width="5" height="16" rx="2" fill="#1b2123"/>
    <rect x="281" y="60" width="7" height="8" rx="2" fill="#fff3b8" stroke="#6b7471" stroke-width=".7"/>
    <rect x="279" y="72" width="11" height="10" rx="2" fill="#2a3133"/>
    ${(box ? [84, 267] : [30, 57, 84, 200, 267]).map(wheel).join('')}</svg>`;
}
