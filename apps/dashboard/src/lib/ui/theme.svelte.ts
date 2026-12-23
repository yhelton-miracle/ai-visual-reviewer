import { browser } from '$app/env';

class Theme {
  dark = $state(browser ? document.documentElement.classList.contains('dark') : false);
  toggle() {
    this.dark = !this.dark;
    document.documentElement.classList.toggle('dark', this.dark);
    try {
      localStorage.setItem('air-theme', this.dark ? 'dark' : 'light');
    } catch {}
  }
}
export const theme = new Theme();
