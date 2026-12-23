// When the run needs a human and the tab is in the background: flash the title and (if allowed) notify.
let flashTimer: ReturnType<typeof setInterval> | null = null;
let baseTitle = '';

export function needAttention(message: string) {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') return;
  if (!flashTimer) {
    baseTitle = document.title;
    let on = false;
    flashTimer = setInterval(() => {
      on = !on;
      document.title = on ? `● ${message}` : baseTitle;
    }, 1000);
    const stop = () => {
      if (document.visibilityState !== 'visible') return;
      if (flashTimer) clearInterval(flashTimer);
      flashTimer = null;
      document.title = baseTitle;
      document.removeEventListener('visibilitychange', stop);
    };
    document.addEventListener('visibilitychange', stop);
  }
  if ('Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(message, { icon: '/favicon.svg', tag: 'air-attention' });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  }
}

export async function askNotificationPermission(): Promise<boolean> {
  if (!('Notification' in window)) return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}
