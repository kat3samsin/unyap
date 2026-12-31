import { space } from '/__spacefast/client.js';

const login = document.querySelector('#login');
const session = await space.access.getSession();
if (session.state === 'authenticated') {
  document.querySelector('#open-reader').textContent = 'Open VidReader →';
  document.querySelector('#queue-note').textContent = 'Your queue is saved in this browser.';
  login.href = '#how-it-works';
  login.textContent = 'Take a look ↓';
} else {
  login.onclick = event => {
    event.preventDefault();
    space.access.signIn({ returnTo: '/reader/' });
  };
}
