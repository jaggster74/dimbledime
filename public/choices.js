// The questions a parent answers about an AI assistant. Used in Settings and on the page that approves one.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const $ = (i) => document.getElementById(i);
export const choices = (kids, v = {}) => `<label for="c-name">Name</label><input id="c-name" value="${esc(v.name)}" maxlength="30" autocomplete="off">
  <fieldset style="margin-top:12px"><legend>Which children can it see?</legend>${kids.map((k) => `<label class="tick"><input type="checkbox" name="c-kid" value="${k.id}"${!v.kids || v.kids.includes(k.id) ? ' checked' : ''}> ${esc(k.name)}</label>`).join('')}</fieldset>
  <label for="c-level">What can it do?</label><select id="c-level"><option value="read">Read only</option><option value="write"${v.level === 'write' ? ' selected' : ''}>Read and write</option></select>
  <p class="soft" id="c-about" style="margin-top:8px"></p>
  <div id="c-more"><label for="c-free">Money it can record each day without your OK</label><input id="c-free" type="number" inputmode="decimal" step="0.01" min="0" max="100" value="${((v.free ?? 0) / 100).toFixed(2)}"><p class="soft" style="margin-top:8px">With 0, any money it adds or spending it records waits for you in the app. Moves between a child's own jars, goals and new chores happen right away. Each assistant and each key has its own amount. Anyone who can use this one can use it up, so keep it small if your children can.</p></div>`;
export function watchChoices() {
  const show = () => {
    const w = $('c-level').value === 'write'; $('c-more').hidden = !w;
    $('c-about').textContent = w ? "It can also record spending, add money, move money between a child's own jars, add goals and chores, and mark chores done. Chores never pay until you OK them. It can't approve anything, or change allowances, existing chores or settings." : 'It can see balances, chores and history. It can\'t change anything.';
  };
  $('c-level').onchange = show; show();
}
export const chosen = () => ({ name: $('c-name').value, level: $('c-level').value, kids: [...document.querySelectorAll('[name=c-kid]:checked')].map((x) => +x.value), free: Math.round(parseFloat($('c-free').value || '0') * 100) });
