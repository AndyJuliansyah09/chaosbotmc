'use strict';

const login = document.getElementById('login');
const submit = document.getElementById('loginSubmit');
const error = document.getElementById('loginError');
const botLogin = location.pathname === '/bot-login';
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);

document.getElementById('loginTitle').textContent = botLogin ? 'Masuk ke My Bot' : 'Masuk ke dashboard';
if (/^[\w-]{43}$/.test(token)) {
  submit.hidden = false;
} else {
  document.getElementById('loginHint').textContent =
    'Kirim b!webme atau b!mybot di WhatsApp untuk mendapatkan tautan masuk pribadi.';
}

login.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.hidden || submit.disabled) return;
  submit.disabled = true;
  error.textContent = '';
  try {
    const response = await BotMCTransport.fetch('/api/member-login', {
      method: 'POST',
      headers: {'content-type':'application/json','x-requested-with':'dash'},
      body: JSON.stringify({token}),
    });
    if (!response.ok) throw new Error('Link tidak berlaku. Minta link baru lewat WhatsApp.');
    location.replace(botLogin ? '/member?view=bots' : '/member?view=home');
  } catch (failure) {
    error.textContent = failure.message;
    submit.disabled = false;
  }
});
