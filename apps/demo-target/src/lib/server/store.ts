/**
 * In-memory per-session store. The demo target is the "system under test": each browser session gets
 * its own notes and settings so parallel AI runs never interfere with each other.
 */
export interface Note {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  updatedAt: number;
}
export interface Settings {
  displayName: string;
  theme: 'light' | 'dark';
  compact: boolean;
}
interface Session {
  user: { email: string } | null;
  notes: Note[];
  settings: Settings;
  bug: boolean;
  touchedAt: number;
}

const sessions = new Map<string, Session>();
let seq = 0;

export const DEMO_USER = { email: 'demo@example.com', password: 'demo1234' };

function seedNotes(): Note[] {
  const now = Date.now();
  return [
    {
      id: 'welcome',
      title: 'Welcome to Notely',
      body: 'This is your first note. Edit or delete it any time.',
      pinned: true,
      updatedAt: now - 60_000,
    },
    {
      id: 'groceries',
      title: 'Groceries',
      body: 'Milk, eggs, matcha, rice',
      pinned: false,
      updatedAt: now - 3_600_000,
    },
  ];
}

export function getSession(id: string): Session {
  let s = sessions.get(id);
  if (!s) {
    s = {
      user: null,
      notes: seedNotes(),
      settings: { displayName: 'Demo User', theme: 'light', compact: false },
      bug: false,
      touchedAt: Date.now(),
    };
    sessions.set(id, s);
  }
  s.touchedAt = Date.now();
  // GC idle sessions (1h)
  if (sessions.size > 500)
    for (const [k, v] of sessions) if (Date.now() - v.touchedAt > 3_600_000) sessions.delete(k);
  return s;
}

export function newId(): string {
  seq += 1;
  return `n${Date.now().toString(36)}${seq}`;
}
