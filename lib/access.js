// Who may open the site. Everyone signs in with a personal ID such as FT-7K3MQ-9XDRT.
// Only a fingerprint (hash) of each ID is stored, so an ID is shown once and cannot be looked up later.
import { createHash, randomBytes, randomInt } from 'node:crypto';

const LETTERS = '23456789ABCDEFGHJKMNPQRSTVWXYZ'; // no 0/O, 1/I/L or U, which are easy to mix up
const SESSION_MS = 30 * 86_400_000;
const hash = (v) => createHash('sha256').update(v).digest('hex');
const clean = (id) => String(id ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const newId = () => { const c = Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join(''); return `FT-${c.slice(0, 5)}-${c.slice(5)}`; };
export const emptyAccess = () => ({ nextId: 1, users: [], sessions: [] });
const view = ({ id, name, role, createdAt }) => ({ id, name, role, createdAt });

export class Access {
  constructor(store) { this.store = store; this.s = store.state; }

  // On the very first start there is nobody yet, so one manager is made. Returns the ID to show, or null.
  // guest is an optional ID for people who may only look.
  async firstManager(chosen, guest) {
    if (this.s.users.length) return null;
    if (chosen && clean(chosen).length < 10) throw new Error('ADMIN_ID must have at least 10 letters or digits.');
    if (guest && (clean(guest).length < 10 || clean(guest) === clean(chosen))) throw new Error('GUEST_ID must have at least 10 letters or digits and differ from ADMIN_ID.');
    const { key } = await this.add('Manager', 'manager', chosen);
    if (guest) await this.add('Guests', 'viewer', guest);
    return key;
  }
  async add(name, role, key = newId()) {
    const u = { id: `u${this.s.nextId++}`, name, role, hash: hash(clean(key)), createdAt: Date.now() };
    this.s.users.push(u);
    await this.store.save();
    return { ...view(u), key };
  }
  list() { return this.s.users.map(view); }
  managers() { return this.s.users.filter((u) => u.role === 'manager').length; }

  async remove(id) {
    this.s.users = this.s.users.filter((u) => u.id !== id);
    this.s.sessions = this.s.sessions.filter((x) => x.userId !== id);
    await this.store.save();
  }
  // Replaces a lost or leaked ID and signs that person out everywhere.
  async renew(id) {
    const u = this.s.users.find((x) => x.id === id), key = newId();
    u.hash = hash(clean(key));
    this.s.sessions = this.s.sessions.filter((x) => x.userId !== id);
    await this.store.save();
    return { ...view(u), key };
  }

  async signIn(key, now = Date.now()) {
    const h = hash(clean(key)), u = this.s.users.find((x) => x.hash === h);
    if (!u) return null;
    const token = randomBytes(32).toString('hex');
    this.s.sessions = this.s.sessions.filter((x) => x.until > now);
    this.s.sessions.push({ hash: hash(token), userId: u.id, until: now + SESSION_MS });
    await this.store.save();
    return { token, user: view(u), maxAge: SESSION_MS / 1000 };
  }
  who(token, now = Date.now()) {
    if (!token) return null;
    const h = hash(token), x = this.s.sessions.find((v) => v.hash === h && v.until > now);
    const u = x && this.s.users.find((v) => v.id === x.userId);
    return u ? view(u) : null;
  }
  async signOut(token) {
    const h = hash(token ?? '');
    this.s.sessions = this.s.sessions.filter((x) => x.hash !== h);
    await this.store.save();
  }
}
