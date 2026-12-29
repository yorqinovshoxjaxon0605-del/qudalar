document.getElementById('art').innerHTML = sideView({ type: 'semi', color: '#17695b' });
document.getElementById('login').onsubmit = async (e) => {
  e.preventDefault();
  const button = e.target.querySelector('button'), msg = document.getElementById('login-msg');
  button.disabled = true; msg.textContent = '';
  const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: document.getElementById('key').value }) }).catch(() => null);
  if (res?.ok) return location.replace(location.pathname === '/simple' ? '/simple' : '/');
  msg.textContent = (await res?.json().catch(() => null))?.error ?? 'The server did not answer. Try again.';
  button.disabled = false;
  document.getElementById('key').select();
};
