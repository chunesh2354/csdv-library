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
  const state = Object.assign({ users: {}, session: null, assets: [], favs: {}, invites: [], threads: [], reports: [], featured: [], downloads: [], log: [],
    settings: { siteName: 'CSDV', invitesEach: 10, maxUploadKb: 2048, signupsPaused: false, uploadsPaused: true, announcement: '' } }, load());
  const TOPICS = ['Ideas', 'Questions', 'Requests', 'Show your work'];
  const safeLink = v => { v = String(v || '').trim().slice(0, 200); if (!v) return ''; if (!/^https?:\/\//i.test(v)) v = 'https://' + v; if (!/^https?:\/\/[^\s\/]+\.[^\s]+$/i.test(v)) throw new Error('That link does not look like a web address.'); try { return new URL(v).href; } catch { throw new Error('That link does not look like a web address.'); } };
  const INVITES_EACH = 10;   // the starting value; the live figure is state.settings.invitesEach
  // Lets the very first member in. On the live site the founder's account is created by hand instead.
  const FOUNDER_CODE = 'FOUNDER-PREVIEW';
  const newCode = () => { const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', pick = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => abc[b % abc.length]).join(''); return pick(4) + '-' + pick(4); };
  const save = () => localStorage.setItem(KEY, JSON.stringify(state));
  const uid = p => p + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const listeners = new Set();
  const changed = () => { save(); listeners.forEach(fn => fn(me())); };
  // ?preview&old behaves like a database that has not had script 12 yet: no pictures, no events, no Google
  const OLD = new URLSearchParams(location.search).has('old');
  state.events ||= []; let googleUser = null;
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
  // one place that decides what a valid set of site settings is
  const cleanSettings = v => {
    const n = (x, lo, hi, what) => { x = Math.round(Number(x)); if (!(x >= lo && x <= hi)) throw new Error(`${what} must be between ${lo} and ${hi}.`); return x; };
    const siteName = clip(v.siteName, 40); if (!siteName) throw new Error('The site needs a name.');
    return { siteName, invitesEach: n(v.invitesEach, 0, 100, 'Invites per new member'), maxUploadKb: n(v.maxUploadKb, 50, 2048, 'Upload size limit'),
             signupsPaused: !!v.signupsPaused, uploadsPaused: v.uploadsPaused !== false, announcement: clip(v.announcement, 300) };
  };
  const log = (action, detail = '') => { const u = me(); state.log.push({ at: Date.now(), actor: u ? u.id : null, action, detail: String(detail).slice(0, 400) }); };
  const needReviewer = () => { const u = need(); if (!canReview(u)) throw new Error('Only reviewers can do that.'); return u; };
  const nameOf = id => (state.users[id] || {}).name || 'Someone';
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

    user: async () => { const u = me(); return u && { ...u, extras: !OLD, joined: u.created }; },
    pending: () => googleUser || ((state.users[state.session] || {}).suspended ? { suspended: true } : null),
    refresh: async () => changed(),
    extras: async () => ({ pictures: !OLD, events: !OLD, google: !OLD }),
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
        if (state.settings.signupsPaused) throw new Error('Joining is paused for now.');
        if (!inv) throw new Error('That invite code is not valid.');
        if (inv.usedBy) throw new Error('That invite code has already been used.');
      }
      const name = clip(profile.name, 60), college = clip(profile.college, 160), year = clip(profile.year, 30);
      if (!name) throw new Error('Tell us your name.');
      if (!ROLES.includes(profile.role)) throw new Error('Tell us whether you are an architect or a student.');
      if (!college) throw new Error('Enter your college or university.');
      if (profile.role === 'Architecture student' && !year) throw new Error('Students: add your college and your year.');
      const u = { id: uid('u_'), email, name, role: profile.role, year: profile.role === 'Architecture student' ? year : '', college, studios:clip(profile.studios,400), collegeOnly:true,
                  pic: profile.pic || '', bg: profile.bg || '', link: safeLink(profile.link), linkedin: safeLinkedIn(profile.linkedin),
                  moderator: founder, admin: founder, suspended: false, invitedBy: inv ? inv.owner : null, created: Date.now(), pass: await scramble(email, password) };
      state.users[u.id] = u;
      if (inv) inv.usedBy = u.id;
      for (let i = 0; i < state.settings.invitesEach; i++) state.invites.push({ code: newCode(), owner: u.id, usedBy: null });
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
    // pretends to be Google: arrives signed in, but not yet a member
    async signInGoogle() { googleUser = { email: 'google.person@example.com', name: 'Google Person' }; changed(); },
    async finishJoining(code, p) {
      const g = googleUser; if (!g) throw new Error('Sign in first.');
      await this.join(g.email, 'preview-only', code, p); googleUser = null; changed();
    },
    async validateInvite(code) {
      code = String(code || '').trim().toUpperCase(); if (code === FOUNDER_CODE) return;
      const inv = state.invites.find(i => i.code === code && !i.usedBy);
      if (!inv || state.settings.signupsPaused) throw new Error('This invitation is invalid or already used. Ask for a fresh link.');
      return { name: nameOf(inv.owner), code: inv.code };
    },
    async foundingSeat() { return null; },
    async foundingAdmin(action) { const f = state.founding ||= { token: 'preview', claimed: 41, enabled: true }; needAdmin(); if (action === 'pause' || action === 'resume') f.enabled = action === 'resume'; if (action === 'rotate') f.token = uid('t'); save(); return { ...f }; },
    async signOut() { state.session = null; googleUser = null; changed(); },

    roles: ROLES,
    async updateProfile({ name, role, year, college, studios, bio, link, linkedin, pic, bg }) {
      const u = need();
      if (!OLD && pic !== undefined) u.pic = pic; if (!OLD && bg !== undefined) u.bg = bg;
      if (linkedin !== undefined) u.linkedin = safeLinkedIn(linkedin);
      if (bio !== undefined) u.bio = clip(bio, 600);
      if (link !== undefined) u.link = safeLink(link);
      if (name !== undefined) { name = clip(name, 60); if (!name) throw new Error('Give yourself a name.'); u.name = name; }
      if (role !== undefined) { if (!ROLES.includes(role)) throw new Error('Choose architect or student.'); u.role = role; }
      if (college !== undefined) {
        if (!clip(college,160)) throw new Error('Enter your college or university.');
        if (u.college !== clip(college,160)) u.collegeOnly = true;
        u.college = clip(college,160);
      }
      if (studios !== undefined) u.studios = clip(studios,400);
      if (year !== undefined) u.year = u.role === 'Architecture student' ? clip(year, 30) : '';
      if (u.role === 'Architecture student' && (!u.college || !u.year)) throw new Error('Students: add your college and your year.');
      changed(); return u;
    },

    // ---- members and their intro boards ----
    async universities(term) {
      const names = new Map();
      for (const u of Object.values(state.users)) {
        const label = (u.college || '').trim().replace(/\s+/g, ' ');
        if (!u.suspended && (u.collegeOnly || u.role === 'Architecture student') && label.toLowerCase().includes(term.toLowerCase()))
          names.set(label.toLowerCase(), label);
      }
      return [...names.values()].sort().slice(0, 6);
    },
    async people() {
      need();
      return Object.values(state.users).filter(m => !m.suspended).map(m => ({
        id: m.id, name: m.name, role: m.role || '', year: m.year || '', college: m.college || '', bio: m.bio || '', link: m.link || '', linkedin: m.linkedin || '',
        pic: OLD ? '' : m.pic || '', bg: OLD ? '' : m.bg || '', invitedBy: m.invitedBy || null, admin: !!m.admin, moderator: !!m.moderator,
        joined: m.created || 0, uploads: state.assets.filter(a => a.owner === m.id && a.status === 'approved').length,
      })).sort((x, y) => x.name.localeCompare(y.name));
    },

    // ---- discussions ----
    topics: TOPICS,
    async threads() {
      need();
      const nm = id => (state.users[id] || {}).name || 'Someone';
      return state.threads.map(t => ({ id: t.id, title: t.title, topic: t.topic, author: t.author, authorName: nm(t.author), created: t.created,
        body: t.body, voices: t.posts.map(p => p.author), replies: t.posts.length, pinned: !!t.pinned, last: t.posts.length ? t.posts[t.posts.length - 1].created : t.created })).sort((x, y) => y.last - x.last);
    },
    async thread(id) {
      need();
      const t = state.threads.find(x => x.id === id); if (!t) throw new Error('That discussion no longer exists.');
      const nm = i => (state.users[i] || {}).name || 'Someone';
      return { id: t.id, title: t.title, topic: t.topic, body: t.body, author: t.author, authorName: nm(t.author), created: t.created, pinned: !!t.pinned,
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

    // ---- events ----
    async events() {
      const u = need();
      return state.events.filter(v => v.state !== 'suggested' || v.host === u.id || u.admin).map(({ posts, ...v }) => ({ ...v, going: [...v.going], url: u.admin || v.host === u.id || v.going.includes(u.id) ? v.url : '' })).sort((x, y) => x.at - y.at);
    },
    async eventPosts(id) { need(); return [...((state.events.find(v => v.id === id) || {}).posts || [])]; },
    async askEvent(id, body) { const u = need(); body = clip(body, 4000); if (!body) throw new Error('Write something first.'); state.events.find(v => v.id === id).posts.push({ id: uid('q_'), author: u.id, body, created: Date.now() }); save(); },
    async removeEventPost(id) { need(); for (const v of state.events) v.posts = v.posts.filter(p => p.id !== id); save(); },
    async joinEvent(id) {
      const u = need(), v = state.events.find(x => x.id === id); if (!v || v.state === 'suggested') throw new Error('That event no longer exists.');
      if (v.state === 'cancelled') throw new Error('That event is cancelled.'); if (v.going.includes(u.id)) return;
      if (v.places && v.going.length >= v.places) throw new Error('It just filled up.'); v.going.push(u.id); save();
    },
    async leaveEvent(id) { const u = need(), v = state.events.find(x => x.id === id); v.going = v.going.filter(g => g !== u.id); save(); },
    async suggestEvent({ title, about, at }) {
      const u = need(); title = clip(title, 80); about = clip(about, 4000); if (!title || !about) throw new Error('Give it a name and say what people will do.');
      state.events.push({ id: uid('e_'), title, about, host: u.id, at: at || 0, mins: 60, online: true, address: '', url: '', places: 0, bring: '', bg: 'blueprint', state: 'suggested', recording: '', files: '', going: [], posts: [] }); save();
    },
    async saveEvent(v) {
      needAdmin(); let x = state.events.find(y => y.id === v.id); const fresh = !x || x.state === 'suggested';
      if (!x) state.events.push(x = { id: uid('e_'), going: [], posts: [] });
      Object.assign(x, { host: v.host, title: clip(v.title, 80), about: clip(v.about, 4000), at: +new Date(v.at), mins: v.mins, online: v.online, address: v.online ? '' : clip(v.address, 200), url: v.online ? safeLink(v.url) : '',
        places: v.places || 0, bring: clip(v.bring, 300), bg: v.bg, recording: safeLink(v.recording), files: safeLink(v.files), state: fresh ? 'live' : x.state });
      x.going = x.going.filter(g => g !== v.host); log(fresh ? 'Published an event' : 'Changed an event', x.title); save(); return x.id;
    },
    async setEventState(id, st) { needAdmin(); const v = state.events.find(x => x.id === id); if (st === 'declined') state.events = state.events.filter(x => x !== v); else v.state = st; log(st === 'declined' ? 'Turned down a workshop idea' : st === 'cancelled' ? 'Cancelled an event' : 'Put an event back on', v.title); save(); },
    async dropFromEvent(id, member) { needAdmin(); const v = state.events.find(x => x.id === id); v.going = v.going.filter(g => g !== member); save(); },

    // ---- reports, featuring, pinning ----
    async report({ kind, target, label, reason }) {
      const u = need(); reason = clip(reason, 500); if (!reason) throw new Error('Say what is wrong, so a reviewer knows what to look for.');
      if (!['asset', 'thread', 'reply'].includes(kind)) throw new Error('Unknown kind of report.');
      state.reports.push({ id: uid('r_'), reporter: u.id, kind, target: String(target), label: clip(label, 200), reason, created: Date.now(), resolved: false });
      changed();
    },
    async reports() { needReviewer(); return state.reports.filter(r => !r.resolved).map(r => ({ ...r, reporterName: nameOf(r.reporter) })).sort((x, y) => y.created - x.created); },
    async resolveReport(id) { needReviewer(); const r = state.reports.find(x => x.id === id); if (r) { r.resolved = true; log('Resolved a report', r.label); changed(); } },

    async featured() { need(); return [...state.featured]; },
    async setFeatured(key, on) {
      needReviewer(); const set = new Set(state.featured); on ? set.add(key) : set.delete(key);
      state.featured = [...set]; log(on ? 'Featured an asset' : 'Stopped featuring an asset', key); changed();
    },
    async pinThread(id, on) {
      needReviewer(); const t = state.threads.find(x => x.id === id); if (!t) throw new Error('That discussion no longer exists.');
      t.pinned = !!on; log(on ? 'Pinned a discussion' : 'Unpinned a discussion', t.title); changed();
    },

    // ---- settings, downloads ----
    async publicSettings() { return { siteName: state.settings.siteName, signupsPaused: state.settings.signupsPaused }; },
    async settings() { need(); return { ...state.settings }; },
    async saveSettings(v) { needAdmin(); state.settings = cleanSettings(v); log('Changed site settings'); changed(); },
    async logDownload(keys) { const u = need(); for (const k of keys) state.downloads.push({ member: u.id, key: k, at: Date.now() }); save(); },

    // ---- administrator only ----
    async stats() {
      needAdmin();
      const now = Date.now(), win = (list, at) => ({ d7: list.filter(x => now - at(x) < 7 * 864e5).length, d30: list.filter(x => now - at(x) < 30 * 864e5).length, all: list.length });
      const counts = {}; for (const d of state.downloads) counts[d.key] = (counts[d.key] || 0) + 1;
      const posts = state.threads.flatMap(t => [t.created, ...t.posts.map(p => p.created)]);
      return { members: win(Object.values(state.users), u => u.created || 0), uploads: win(state.assets, a => a.created), downloads: win(state.downloads, d => d.at), posts: win(posts, x => x),
               top: Object.entries(counts).map(([key, n]) => ({ key, n })).sort((x, y) => y.n - x.n).slice(0, 10) };
    },
    async activity() { needReviewer(); return state.log.slice(-100).reverse().map(l => ({ ...l, actorName: l.actor ? nameOf(l.actor) : 'Someone' })); },
    async editMember(id, { name, role, year, college }) {
      needAdmin(); const m = state.users[id]; if (!m) throw new Error('That member no longer exists.');
      name = clip(name, 60); if (!name) throw new Error('A member needs a name.');
      if (!ROLES.includes(role)) throw new Error('Choose architect or student.');
      m.name = name; m.role = role; m.college = clip(college, 160); m.year = role === 'Architecture student' ? clip(year, 30) : '';
      log('Edited a member', name); changed();
    },
    async revokeInvites(id) {
      needAdmin(); const before = state.invites.length;
      state.invites = state.invites.filter(i => !(i.owner === id && !i.usedBy));
      const n = before - state.invites.length; log('Revoked unused invites', `${n} from ${nameOf(id)}`); changed(); return n;
    },
    async removeMember(id) {
      const a = needAdmin(), m = state.users[id]; if (!m) return;
      if (m.id === a.id) throw new Error('You cannot remove yourself.');
      if (m.admin) throw new Error('An administrator cannot be removed here.');
      for (const x of state.assets.filter(x => x.owner === id)) await idb('readwrite', s => s.delete(x.id));
      state.assets = state.assets.filter(x => x.owner !== id);
      state.threads = state.threads.filter(t => t.author !== id); for (const t of state.threads) t.posts = t.posts.filter(p => p.author !== id);
      state.invites = state.invites.filter(i => !(i.owner === id && !i.usedBy)); for (const i of state.invites) if (i.usedBy === id) i.usedBy = null;
      delete state.favs[id]; delete state.users[id];
      log('Removed a member', m.name); changed();
    },
    async collegeLocations() { needAdmin(); return new Map(Object.entries(state.collegeLocations || {})); },
    async placeCollege(key,city) { needAdmin(); (state.collegeLocations ||= {})[key] = city; save(); },
    async members() {
      needAdmin();
      return Object.values(state.users).map(m => ({
        legacyPractice:!m.collegeOnly && m.role !== 'Architecture student', id: m.id, name: m.name, email: m.email, role: m.role || '', year: m.year || '', college: m.college || '',
        joined: m.created || 0, invitedById: m.invitedBy || null, invitedBy: m.invitedBy ? (state.users[m.invitedBy] || {}).name || '' : '',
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
      log(moderator !== undefined ? (moderator ? 'Made a reviewer' : 'Removed a reviewer') : suspended !== undefined ? (suspended ? 'Suspended a member' : 'Restored a member') : 'Gave more invites', m.name);
      changed();
    },

    // Approved assets, plus your own, plus everything if you review.
    async assets() {
      const u = me();
      const out = [];
      for (const a of state.assets) {
        if (!(a.status === 'approved' || (u && (a.owner === u.id || canReview(u))))) continue;
        out.push({ ...a, reason: a.reason || '', ownerName: (state.users[a.owner] || {}).name || 'Someone', url: await urlFor(a.id) });
      }
      return out;
    },

    async submit({ name, cat, svg, w, h, hue, lum, hex }) {
      if (!need().admin && state.settings.uploadsPaused !== false) throw new Error('Uploads are closed for now.');
      const u = need();
      const a = { id: uid('c:'), owner: u.id, name: String(name).trim().slice(0, 80), cat: String(cat).trim().slice(0, 60),
                  status: 'pending', w, h, hue, lum, hex, bytes: new Blob([svg]).size, created: Date.now() };
      if (!a.name || !a.cat) throw new Error('Every asset needs a name and a category.');
      await idb('readwrite', s => s.put(svg, a.id));
      state.assets.push(a); changed(); return a.id;
    },

    async review(id, status, reason) {
      needReviewer();
      if (!['approved', 'rejected', 'pending'].includes(status)) throw new Error('Unknown status.');
      const a = state.assets.find(x => x.id === id); if (!a) throw new Error('That asset no longer exists.');
      a.status = status; a.reason = status === 'rejected' ? clip(reason, 300) : '';
      log(status === 'approved' ? 'Approved an upload' : status === 'rejected' ? 'Rejected an upload' : 'Returned an upload to the queue', a.name + (a.reason ? ': ' + a.reason : ''));
      changed();
    },
    async editAsset(id, { name, cat }) {
      needReviewer();
      const a = state.assets.find(x => x.id === id); if (!a) throw new Error('That asset no longer exists.');
      name = clip(name, 80); cat = clip(cat, 60); if (!name || !cat) throw new Error('Every asset needs a name and a category.');
      a.name = name; a.cat = cat; changed();
    },
    async renameCategory(from, to) {
      needReviewer(); to = clip(to, 60); if (!to) throw new Error('Give the category a name.');
      let n = 0; for (const a of state.assets) if (a.cat === from) { a.cat = to; n++; }
      log('Renamed a category', `${from} to ${to} (${n} assets)`); changed(); return n;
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
