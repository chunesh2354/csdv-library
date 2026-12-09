// Stand-in for the real account service.
//
// Everything here lives in this browser only: accounts in localStorage, uploaded
// SVGs in IndexedDB. Nothing is verified and no email is sent. It exists so the
// sign-in, upload and review screens can be built and tried before the hosted
// service is connected. A Supabase version exposing the same `window.Backend`
// methods replaces this file; nothing else on the page needs to change.
(() => {
  if (window.Backend) return;   // the real account service is connected
  const KEY = 'asset-community.v1';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const state = Object.assign({ users: {}, session: null, assets: [], favs: {}, invites: [], threads: [] }, load());
  const TOPICS = ['Ideas', 'Questions', 'Requests', 'Show your work'];
  const safeLink = v => { v = String(v || '').trim().slice(0, 200); if (!v) return ''; if (!/^https?:\/\//i.test(v)) v = 'https://' + v; if (!/^https?:\/\/[^\s\/]+\.[^\s]+$/i.test(v)) throw new Error('That link does not look like a web address.'); try { return new URL(v).href; } catch { throw new Error('That link does not look like a web address.'); } };
  const INVITES_EACH = 10;
  // Lets the very first member in. On the live site the founder's account is created by hand instead.
  const FOUNDER_CODE = 'FOUNDER-PREVIEW';
  const newCode = () => { const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', pick = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => abc[b % abc.length]).join(''); return pick(4) + '-' + pick(4); };
  const save = () => localStorage.setItem(KEY, JSON.stringify(state));
  const uid = p => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const listeners = new Set();
  const changed = () => { save(); listeners.forEach(fn => fn(me())); };
  const me = () => { const u = state.users[state.session]; return u && !u.suspended ? u : null; };
  const ROLES = ['Architect', 'Architecture student', 'Other'];
  const canReview = u => !!(u && (u.moderator || u.admin));
  const needAdmin = () => { const u = need(); if (!u.admin) throw new Error('Only the administrator can do that.'); return u; };
  const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const need = () => { const u = me(); if (!u) throw new Error('Sign in first.'); return u; };
  // Accepts a full LinkedIn address or just the profile name, and always stores a linkedin.com address.
  const safeLinkedIn = v => {
    v = String(v || '').trim().slice(0, 200); if (!v) return '';
    if (/^[\w%-]{3,100}$/.test(v)) return 'https://www.linkedin.com/in/' + v;
    if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
    let u; try { u = new URL(v); } catch { throw new Error('That does not look like a LinkedIn address.'); }
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname) || u.pathname.length < 2) throw new Error('Enter your LinkedIn profile address, such as linkedin.com/in/yourname.');
    return 'https://' + u.hostname + u.pathname.replace(/\/+$/, '');
  };
  const MIN_PASSWORD = 8;
  const mail = v => { v = String(v || '').trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error('That does not look like an email address.'); return v; };
  const find = email => Object.values(state.users).find(x => x.email === email);
  // even in the preview, never keep a password as typed
  const scramble = async (email, password) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email + '\n' + password))), b => b.toString(16).padStart(2, '0')).join('');
  let recovering = false; const recoveryListeners = new Set();

  // uploaded SVG text, keyed by asset id
  const db = new Promise((res, rej) => {
    const r = indexedDB.open('asset-community', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('svg');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const idb = async (mode, fn) => {
    const store = (await db).transaction('svg', mode).objectStore('svg');
    return new Promise((res, rej) => { const r = fn(store); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  };
  const urls = new Map();
  const urlFor = async id => {
    if (!urls.has(id)) {
      const svg = await idb('readonly', s => s.get(id));
      urls.set(id, svg ? URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) : '');
    }
    return urls.get(id);
  };

  window.Backend = {
    preview: true, // the page shows a notice while this stand-in is in use
    previewCode: FOUNDER_CODE,
    invitesEach: INVITES_EACH,

    user: async () => me(),
    onChange: fn => { listeners.add(fn); },

    // ---- signing in (preview: nothing is emailed, so links and confirmations happen instantly) ----
    minPassword: MIN_PASSWORD,

    async signIn(email, password) {
      const u = find(mail(email));
      if (!u) throw new Error('This email is not a member yet. Choose Join and enter your invite code.');
      if (u.suspended) throw new Error('This account has been suspended. Contact the administrator.');
      if (!password) throw new Error('Enter your password.');
      if (!u.pass || u.pass !== await scramble(u.email, password)) throw new Error('That email and password do not match. If you never set a password, use "Email me a link instead".');
      state.session = u.id; changed();
    },

    async join(email, password, code, profile) {
      email = mail(email); profile = profile || {};
      if (find(email)) throw new Error('This email is already a member. Choose Sign in.');
      if (String(password || '').length < MIN_PASSWORD) throw new Error(`Choose a password of at least ${MIN_PASSWORD} characters.`);
      code = String(code || '').trim().toUpperCase();
      if (!code) throw new Error('Enter your invite code.');
      const inv = state.invites.find(i => i.code === code), founder = code === FOUNDER_CODE;
      if (!founder) {
        if (!inv) throw new Error('That invite code is not valid.');
        if (inv.usedBy) throw new Error('That invite code has already been used.');
      }
      const name = clip(profile.name, 60), college = clip(profile.college, 80), year = clip(profile.year, 30);
      if (!name) throw new Error('Tell us your name.');
      if (!ROLES.includes(profile.role)) throw new Error('Tell us whether you are an architect or a student.');
      if (profile.role === 'Architecture student' && (!college || !year)) throw new Error('Students: add your college and your year.');
      const u = { id: uid('u_'), email, name, role: profile.role, year: profile.role === 'Architecture student' ? year : '', college,
                  moderator: founder, admin: founder, suspended: false, invitedBy: inv ? inv.owner : null, created: Date.now(), pass: await scramble(email, password) };
      state.users[u.id] = u;
      if (inv) inv.usedBy = u.id;
      for (let i = 0; i < INVITES_EACH; i++) state.invites.push({ code: newCode(), owner: u.id, usedBy: null });
      state.session = u.id; changed(); return {};
    },

    async sendLink(email) {
      const u = find(mail(email));
      if (!u) throw new Error('This email is not a member yet. Choose Join and enter your invite code.');
      if (u.suspended) throw new Error('This account has been suspended. Contact the administrator.');
      state.session = u.id; changed(); return {};
    },
    async resetPassword(email) {
      const u = find(mail(email));
      if (u && !u.suspended) { state.session = u.id; changed(); recovering = true; recoveryListeners.forEach(fn => fn()); }
      return { sent: true, email: mail(email), preview: true };
    },
    async setPassword(password) {
      const u = need();
      if (String(password || '').length < MIN_PASSWORD) throw new Error(`Choose a password of at least ${MIN_PASSWORD} characters.`);
      u.pass = await scramble(u.email, password); recovering = false; changed();
    },
    onRecovery: fn => { recoveryListeners.add(fn); if (recovering) fn(); },

    // Your own invite codes and who, if anyone, has used each one.
    async invites() {
      const u = need();
      return state.invites.filter(i => i.owner === u.id).map(i => ({ code: i.code, usedBy: i.usedBy ? (state.users[i.usedBy] || {}).name || 'Someone' : null }));
    },
    async signInGoogle() { throw new Error('Google sign-in works once the account service is connected.'); },
    async signOut() { state.session = null; changed(); },

    roles: ROLES,
    async updateProfile({ name, role, year, college, bio, link, linkedin }) {
      const u = need();
      if (linkedin !== undefined) u.linkedin = safeLinkedIn(linkedin);
      if (bio !== undefined) u.bio = clip(bio, 600);
      if (link !== undefined) u.link = safeLink(link);
      if (name !== undefined) { name = clip(name, 60); if (!name) throw new Error('Give yourself a name.'); u.name = name; }
      if (role !== undefined) { if (!ROLES.includes(role)) throw new Error('Choose architect or student.'); u.role = role; }
      if (college !== undefined) u.college = clip(college, 80);
      if (year !== undefined) u.year = u.role === 'Architecture student' ? clip(year, 30) : '';
      if (u.role === 'Architecture student' && (!u.college || !u.year)) throw new Error('Students: add your college and your year.');
      changed(); return u;
    },

    // ---- members and their intro boards ----
    async people() {
      need();
      return Object.values(state.users).filter(m => !m.suspended).map(m => ({
        id: m.id, name: m.name, role: m.role || '', year: m.year || '', college: m.college || '', bio: m.bio || '', link: m.link || '', linkedin: m.linkedin || '',
        joined: m.created || 0, uploads: state.assets.filter(a => a.owner === m.id && a.status === 'approved').length,
      })).sort((x, y) => x.name.localeCompare(y.name));
    },

    // ---- discussions ----
    topics: TOPICS,
    async threads() {
      need();
      const nm = id => (state.users[id] || {}).name || 'Someone';
      return state.threads.map(t => ({ id: t.id, title: t.title, topic: t.topic, author: t.author, authorName: nm(t.author), created: t.created,
        replies: t.posts.length, last: t.posts.length ? t.posts[t.posts.length - 1].created : t.created })).sort((x, y) => y.last - x.last);
    },
    async thread(id) {
      need();
      const t = state.threads.find(x => x.id === id); if (!t) throw new Error('That discussion no longer exists.');
      const nm = i => (state.users[i] || {}).name || 'Someone';
      return { id: t.id, title: t.title, topic: t.topic, body: t.body, author: t.author, authorName: nm(t.author), created: t.created,
               posts: t.posts.map(p => ({ ...p, authorName: nm(p.author) })) };
    },
    async postThread({ title, topic, body }) {
      const u = need(); title = clip(title, 120); body = clip(body, 4000);
      if (!title) throw new Error('Give the discussion a title.');
      if (!body) throw new Error('Write something to start the discussion.');
      if (!TOPICS.includes(topic)) throw new Error('Choose a topic.');
      const t = { id: uid('t_'), title, topic, body, author: u.id, created: Date.now(), posts: [] };
      state.threads.push(t); changed(); return t.id;
    },
    async reply(threadId, body) {
      const u = need(), t = state.threads.find(x => x.id === threadId); if (!t) throw new Error('That discussion no longer exists.');
      body = clip(body, 4000); if (!body) throw new Error('Write a reply first.');
      t.posts.push({ id: uid('p_'), author: u.id, body, created: Date.now() }); changed();
    },
    // Your own posts, or anyone's if you review.
    async removeThread(id) {
      const u = need(), t = state.threads.find(x => x.id === id); if (!t) return;
      if (t.author !== u.id && !canReview(u)) throw new Error('You can only remove your own discussions.');
      state.threads = state.threads.filter(x => x !== t); changed();
    },
    async removeReply(threadId, id) {
      const u = need(), t = state.threads.find(x => x.id === threadId), p = t && t.posts.find(x => x.id === id); if (!p) return;
      if (p.author !== u.id && !canReview(u)) throw new Error('You can only remove your own replies.');
      t.posts = t.posts.filter(x => x !== p); changed();
    },

    // ---- administrator only ----
    async members() {
      needAdmin();
      return Object.values(state.users).map(m => ({
        id: m.id, name: m.name, email: m.email, role: m.role || '', year: m.year || '', college: m.college || '',
        joined: m.created || 0, invitedBy: m.invitedBy ? (state.users[m.invitedBy] || {}).name || '' : '',
        uploads: state.assets.filter(a => a.owner === m.id).length,
        invitesUsed: state.invites.filter(i => i.owner === m.id && i.usedBy).length,
        invitesTotal: state.invites.filter(i => i.owner === m.id).length,
        moderator: !!m.moderator, admin: !!m.admin, suspended: !!m.suspended,
      })).sort((x, y) => y.joined - x.joined);
    },
    async setMember(id, { moderator, suspended, moreInvites }) {
      const a = needAdmin(), m = state.users[id];
      if (!m) throw new Error('That member no longer exists.');
      if (moderator !== undefined) m.moderator = !!moderator;
      if (suspended !== undefined) { if (m.id === a.id) throw new Error('You cannot suspend yourself.'); m.suspended = !!suspended; }
      if (moreInvites) for (let i = 0; i < moreInvites; i++) state.invites.push({ code: newCode(), owner: m.id, usedBy: null });
      changed();
    },

    // Approved assets, plus your own, plus everything if you review.
    async assets() {
      const u = me();
      const out = [];
      for (const a of state.assets) {
        if (!(a.status === 'approved' || (u && (a.owner === u.id || canReview(u))))) continue;
        out.push({ ...a, ownerName: (state.users[a.owner] || {}).name || 'Someone', url: await urlFor(a.id) });
      }
      return out;
    },

    async submit({ name, cat, svg, w, h, hue, lum, hex }) {
      const u = need();
      const a = { id: uid('c:'), owner: u.id, name: String(name).trim().slice(0, 80), cat: String(cat).trim().slice(0, 60),
                  status: 'pending', w, h, hue, lum, hex, bytes: new Blob([svg]).size, created: Date.now() };
      if (!a.name || !a.cat) throw new Error('Every asset needs a name and a category.');
      await idb('readwrite', s => s.put(svg, a.id));
      state.assets.push(a); changed(); return a;
    },

    async review(id, status) {
      const u = need(); if (!canReview(u)) throw new Error('Only reviewers can do that.');
      if (!['approved', 'rejected', 'pending'].includes(status)) throw new Error('Unknown status.');
      const a = state.assets.find(x => x.id === id); if (!a) throw new Error('That asset no longer exists.');
      a.status = status; changed();
    },

    async remove(id) {
      const u = need(), a = state.assets.find(x => x.id === id);
      if (!a) return;
      if (a.owner !== u.id && !canReview(u)) throw new Error('You can only remove your own uploads.');
      state.assets = state.assets.filter(x => x.id !== id);
      await idb('readwrite', s => s.delete(id));
      changed();
    },

    async favourites() { const u = me(); return u ? [...(state.favs[u.id] || [])] : []; },
    async setFavourite(ids, on) {
      const u = need(), set = new Set(state.favs[u.id] || []);
      for (const id of ids) on ? set.add(id) : set.delete(id);
      state.favs[u.id] = [...set]; changed();
    },

    // Clears every stand-in account, upload and favourite from this browser.
    async wipe() {
      localStorage.removeItem(KEY);
      await idb('readwrite', s => s.clear());
      location.reload();
    },
  };
})();
