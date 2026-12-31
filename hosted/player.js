// Speak to the existing embed without running YouTube scripts in the reader.
const origin = 'https://www.youtube-nocookie.com';

export class Player {
  constructor(frame, { events }) {
    const send = message => frame.contentWindow?.postMessage(JSON.stringify({ ...message, id: 1, channel: 'widget' }), origin);
    const command = (func, ...args) => send({ event: 'command', func, args });
    const listen = () => send({ event: 'listening' });
    const poll = setInterval(listen, 250);
    const timeout = setTimeout(() => this.destroy(), 15000);
    let initialized = false;
    let currentTime;
    let state;
    const receive = event => {
      if (event.origin !== origin || event.source !== frame.contentWindow || typeof event.data !== 'string') return;
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message?.id !== 1 || message.channel !== 'widget') return;
      const { info } = message;
      if (message.event === 'initialDelivery' || message.event === 'infoDelivery') {
        if (Number.isFinite(info?.currentTime) && info.currentTime >= 0) currentTime = info.currentTime;
        if (message.event === 'initialDelivery' && !initialized) {
          initialized = true;
          clearInterval(poll);
          for (const name of ['onReady', 'onStateChange', 'onError']) command('addEventListener', name);
        }
      } else if (initialized && message.event === 'onReady') {
        clearTimeout(timeout);
        events.onReady({ target: this });
      } else if (initialized && message.event === 'onStateChange' && [-1, 0, 1, 2, 3, 5].includes(info)) {
        state = info;
        events.onStateChange({ data: state });
      } else if (message.event === 'onError') {
        events.onError();
      }
    };
    this.destroy = () => {
      clearTimeout(timeout);
      clearInterval(poll);
      window.removeEventListener('message', receive);
    };
    this.getCurrentTime = () => currentTime;
    this.getPlayerState = () => state;
    this.seekTo = (seconds, allowSeekAhead) => command('seekTo', seconds, allowSeekAhead);
    this.playVideo = () => command('playVideo');
    window.addEventListener('message', receive);
    listen();
  }
}
