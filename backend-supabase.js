// The real account service (Supabase). Exposes the same window.Backend as
// backend-local.js, so the rest of the page does not care which one is in use.
// The rules that matter (invites, pending uploads, who may review or administer)
// are enforced by the database in supabase/schema.sql, not by this file.
(() => {
  const cfg = window.ASSET_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseKey || !window.supabase) return;   // fall back to the preview stand-in

  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);
  const ROLES = ['Architect', 'Architecture student', 'Other'];
  const BUCKET = 'submissions';
  const here = () => location.origin + location.pathname;
  const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  const TOPICS = ['Ideas', 'Questions', 'Requests', 'Show your work'];
  const safeLink = v => { v = String(v || '').trim().slice(0, 200); if (!v) return ''; if (!/^https?:\/\//i.test(v)) v = 'https://' + v; if (!/^https?:\/\/[^\s\/]+\.[^\s]+$/i.test(v)) throw new Error('That link does not look like a web address.'); try { return new URL(v).href; } catch { throw new Error('That link does not look like a web address.'); } };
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
  // reviewers' and administrators' actions are recorded; a failed log entry never blocks the action itself
  const log = (action, detail = '') => sb.from('admin_log').insert({ action, detail: clip(detail, 400) }).then(() => {}, () => {});
  const MIN_PASSWORD = 8;
  const mail = v => { v = String(v || '').trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error('That does not look like an email address.'); return v; };
  const friendly = m => /security purposes/i.test(m) ? 'An email was just sent to this address. Wait a minute before asking for another.'
                      : /rate limit/i.test(m) ? 'The library has sent as many emails as it can for now. Please try again in an hour.'
                      : /error sending/i.test(m) ? 'The email could not be sent. Please try again shortly.' : m;
  const uuid = id => String(id).replace(/^c:/, '');   // canvas ids carry a prefix so they never clash with built-in assets

  /* ---------- who is signed in ---------- */
  // pending: someone who is signed in but is not (or no longer) a member: { email, name }, { suspended } or { offline }
  let me = null, pending = null, hasLinkedIn = false;
  const listeners = new Set();
  async function loadMe() {
    const { data: { session } } = await sb.auth.getSession();
    pending = null;
    if (!session) return (me = null);
    const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (error && me && me.id === session.user.id) return me;   // a dropped connection does not sign anyone out
    if (error) pending = { offline: true };
    else if (!data) {
      // a suspended member may not read their own profile either, so ask nothing more than "were you a member?"
      const google = (session.user.app_metadata?.providers || []).includes('google');
      const joinedBefore = !google || !!session.user.user_metadata?.csdv_member;
      pending = joinedBefore ? { suspended: true } : { email: session.user.email, name: clip(session.user.user_metadata?.full_name || session.user.user_metadata?.name, 60) };
    } else if (data.suspended) pending = { suspended: true };
    me = data && !data.suspended ? {
      id: data.id, email: session.user.email, studios: clip(session.user.user_metadata?.studios, 400), name: data.name, role: data.role, year: data.year, college: data.college,
      moderator: data.is_moderator, admin: data.is_admin, bio: data.bio || '', link: data.link || '', linkedin: data.linkedin || '',
      pic: data.pic || '', bg: data.bg || '', extras: 'pic' in data, joined: Date.parse(data.created_at), invitedBy: data.invited_by || null,
    } : null;
    hasLinkedIn = !!data && 'linkedin' in data;   // false until the database has the LinkedIn column
    return me;
  }
  let ready = loadMe();
  const notify = async () => { ready = loadMe(); await ready; listeners.forEach(fn => fn(me)); };
  // Supabase asks that no further calls are awaited inside this callback, hence the timeout.
  let recovering = /[#&]type=recovery/.test(location.hash);
  const recoveryListeners = new Set();
  sb.auth.onAuthStateChange(event => {
    if (event === 'PASSWORD_RECOVERY') { recovering = true; setTimeout(async () => { await notify(); recoveryListeners.forEach(fn => fn()); }, 0); }
    else if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') setTimeout(notify, 0);
  });
  const need = async () => { await ready; if (!me) throw new Error('Sign in first.'); return me; };

  /* ---------- file links: uploads sit in private storage, so each needs a short-lived link ---------- */
  const links = new Map();   // path -> { url, until }
  async function linkFor(paths) {
    const now = Date.now(), want = paths.filter(p => !(links.has(p) && links.get(p).until > now));
    if (want.length) {
      const { data } = await sb.storage.from(BUCKET).createSignedUrls(want, 3600);
      for (const d of data || []) if (d.signedUrl) links.set(d.path, { url: d.signedUrl, until: now + 50 * 60 * 1000 });
    }
    return p => (links.get(p) || {}).url || '';
  }

  window.Backend = {
    async universities(term, invitation) {
      return ok(await sb.rpc('university_suggestions', { term, invitation }));
    },
    async foundingAdmin(action = 'status') {
      return ok(await sb.rpc('founding_admin', { action }));
    },
    async foundingSeat() { return ok(await sb.rpc('my_founding_seat')); },
    async validateInvite(code) {
      if (/^personal:/i.test(code)) {
        const sender = ok(await sb.rpc('invite_sender', { link_id: code.slice(9) }));
        if (!sender?.code) throw new Error('This invitation is invalid or already used. Ask for a fresh link.');
        return sender;
      }
      if (/^group:/i.test(code)) {
        const state = ok(await sb.rpc('founding_status', { invite_code: code.slice(6) }));
        if (state === 'open') return ok(await sb.rpc('invite_sender', { link_id: code.slice(6) }));
        throw new Error(state === 'full' ? 'All 300 founding places are taken. Ask a member for a personal invite.'
          : state === 'paused' ? 'Founding access is paused. Try again later.' : 'This link is no longer valid. Ask for a new invitation.');
      }
      if (!ok(await sb.rpc('check_invite', { invite_code: code }))) throw new Error('This invitation is invalid or already used. Ask for a fresh link.');
    },
    preview: false,
    pending: () => pending,
    refresh: notify,
    // What the live project supports. Everything here appears by itself: pictures and events once
    // database script 12 has run, and Google once it is also switched on in the dashboard.
    async extras() {
      const [col, set] = await Promise.all([
        sb.from('profiles').select('pic').limit(1).then(r => !r.error, () => false),
        fetch(cfg.supabaseUrl + '/auth/v1/settings', { headers: { apikey: cfg.supabaseKey } }).then(r => r.json()).then(j => !!j.external?.google, () => false),
      ]);
      return { pictures: col, events: col, google: col && set };
    },
    roles: ROLES,
    invitesEach: 10,

    user: async () => { await ready; return me; },
    onChange: fn => { listeners.add(fn); },

    // ---- signing in ----
    // Passwords are checked and stored (scrambled) by the account service; this page never keeps them.
    minPassword: MIN_PASSWORD,

    async signIn(email, password) {
      email = mail(email); if (!password) throw new Error('Enter your password.');
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (!error) return;
      if (/not confirmed/i.test(error.message)) throw new Error('Confirm your email first: open the link we sent when you joined.');
      if (/invalid login/i.test(error.message)) throw new Error('That email and password do not match. If you never set a password, use "Email me a link instead".');
      throw new Error(friendly(error.message));
    },

    // Joining needs an unused invite code. The new member confirms their email once, by link.
    async join(email, password, code, profile) {
      email = mail(email); profile = profile || {};
      const name = clip(profile.name, 60), college = clip(profile.college, 160), year = clip(profile.year, 30), invite = clip(code, 64).toUpperCase();
      if (String(password || '').length < MIN_PASSWORD) throw new Error(`Choose a password of at least ${MIN_PASSWORD} characters.`);
      if (!invite) throw new Error('Enter your invite code.');
      if (!name) throw new Error('Tell us your name.');
      if (!ROLES.includes(profile.role)) throw new Error('Tell us whether you are an architect or a student.');
      if (!college) throw new Error('Enter your college or university.');
      if (profile.role === 'Architecture student' && !year) throw new Error('Students: add your college and your year.');
      const sender = await this.validateInvite(invite);
      const { data, error } = await sb.auth.signUp({ email, password, options: {
        emailRedirectTo: here(), data: { invite: sender?.code || invite, name, role: profile.role, year: profile.role === 'Architecture student' ? year : '', college, studios: clip(profile.studios, 400),
        pic: profile.pic || '', bg: profile.bg || '', link: safeLink(profile.link), linkedin: safeLinkedIn(profile.linkedin) } } });
      if (error) {
        if (/database error/i.test(error.message)) {
          await this.validateInvite(invite);
          throw new Error('Registration could not be completed. Please try again later.');
        }
        if (/already registered|already exists/i.test(error.message)) throw new Error('This email already has an account. Sign in instead, with Google if that is how you started.');
        throw new Error(friendly(error.message));
      }
      // the service answers an already-used email with a blank stand-in rather than an error
      if (data.user && Array.isArray(data.user.identities) && !data.user.identities.length) throw new Error('This email already has an account. Sign in instead, with Google if that is how you started.');
      return data.session ? {} : { confirm: true, email };
    },

    // A one-time sign-in link, for members who would rather not type a password.
    async sendLink(email) {
      email = mail(email);
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: here(), shouldCreateUser: false } });
      if (error) {
        if (/signups? not allowed|not found/i.test(error.message)) throw new Error('This email is not a member yet. Choose Join and enter your invite code.');
        throw new Error(friendly(error.message));
      }
      return { sent: true, email };
    },

    async resetPassword(email) {
      email = mail(email);
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: here() });
      if (error) throw new Error(friendly(error.message));
      return { sent: true, email };
    },
    async setPassword(password) {
      await need();
      if (String(password || '').length < MIN_PASSWORD) throw new Error(`Choose a password of at least ${MIN_PASSWORD} characters.`);
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw new Error(/different from the old/i.test(error.message) ? 'That is already your password. Choose a different one.' : friendly(error.message));
      recovering = false;
    },
    // Called when someone arrives from a "choose a new password" email.
    onRecovery: fn => { recoveryListeners.add(fn); if (recovering) fn(); },

    async signInGoogle() { ok(await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: here() } })); },
    // The last step after "Continue with Google": the same invite rules as everyone else, checked by the database.
    async finishJoining(code, p) {
      const sender = await this.validateInvite(clip(code, 64));
      const r = ok(await sb.rpc('finish_joining', { details: { invite: sender?.code || clip(code, 64), name: clip(p.name, 60), role: p.role,
        year: p.role === 'Architecture student' ? clip(p.year, 30) : '', college: clip(p.college, 160), pic: p.pic || '', bg: p.bg || '', link: safeLink(p.link), linkedin: safeLinkedIn(p.linkedin) } }));
      if (r !== 'joined') throw new Error('This invitation is invalid or already used. Ask for a fresh link.');
      await sb.auth.updateUser({ data: { csdv_member: true } }).catch(() => {});
      await notify();
    },
    async signOut() { await sb.auth.signOut(); await notify(); },

    async updateProfile({ name, role, year, college, studios, bio, link, linkedin, pic, bg }) {
      const u = await need(), next = { name: clip(name ?? u.name, 60), role: role ?? u.role, college: clip(college ?? u.college, 160),
                                   bio: clip(bio ?? u.bio, 600), link: safeLink(link ?? u.link) };
      next.year = next.role === 'Architecture student' ? clip(year ?? u.year, 30) : '';
      if (!next.name) throw new Error('Give yourself a name.');
      if (!ROLES.includes(next.role)) throw new Error('Choose architect or student.');
      if (!next.college) throw new Error('Enter your college or university.');
      if (next.role === 'Architecture student' && !next.year) throw new Error('Students: add your college and your year.');
      if (hasLinkedIn) next.linkedin = safeLinkedIn(linkedin ?? u.linkedin);
      else if (linkedin) throw new Error('LinkedIn links are not switched on yet. The administrator needs to run the latest database script.');
      if (u.extras) { if (pic !== undefined) next.pic = pic; if (bg !== undefined) next.bg = bg; }
      if (studios !== undefined && clip(studios,400) !== u.studios)
        ok(await sb.auth.updateUser({ data: { studios:clip(studios,400) } }));
      ok(await sb.from('profiles').update(next).eq('id', u.id));
      await notify(); return me;
    },

    async invites() {
      await need();
      return ok(await sb.rpc('my_share_links')).map(i => ({ code: 'personal:' + i.share_id, usedBy: i.used_by_name }));
    },

    // The database decides what you may see: approved assets, your own, and everything if you review.
    async assets() {
      await ready; if (!me) return [];
      const rows = ok(await sb.from('assets').select('*, by:profiles!assets_owner_fkey(name)').order('created_at'));
      const link = await linkFor(rows.map(r => r.path));
      return rows.map(r => ({
        id: 'c:' + r.id, owner: r.owner, ownerName: (r.by || {}).name || 'Someone', name: r.name, cat: r.category, status: r.status,
        w: r.width, h: r.height, bytes: r.bytes, hue: r.hue, lum: r.lum, hex: r.hex, created: Date.parse(r.created_at), url: link(r.path), reason: r.reject_reason || '',
      }));
    },

    async submit({ name, cat, svg, w, h, hue, lum, hex }) {
      const u = await need(), id = crypto.randomUUID(), path = `${u.id}/${id}.svg`;
      name = clip(name, 80); cat = clip(cat, 60);
      if (!name || !cat) throw new Error('Every asset needs a name and a category.');
      const file = new Blob([svg], { type: 'image/svg+xml' });
      ok(await sb.storage.from(BUCKET).upload(path, file, { contentType: 'image/svg+xml' }));
      const { error } = await sb.from('assets').insert({ id, name, category: cat, path, width: w, height: h, bytes: file.size, hue, lum, hex });
      if (error) { await sb.storage.from(BUCKET).remove([path]); throw new Error(error.message); }
      await notify(); return 'c:' + id;
    },

    async review(id, status, reason) {
      const u = await need(), change = { status, reviewed_by: u.id, reviewed_at: new Date().toISOString() };
      const why = status === 'rejected' ? clip(reason, 300) : '';
      let r = await sb.from('assets').update({ ...change, reject_reason: why }).eq('id', uuid(id)).select('name');
      if (r.error && /reject_reason/.test(r.error.message)) r = await sb.from('assets').update(change).eq('id', uuid(id)).select('name');   // database not yet updated
      const rows = ok(r);
      log(status === 'approved' ? 'Approved an upload' : status === 'rejected' ? 'Rejected an upload' : 'Returned an upload to the queue', ((rows[0] || {}).name || '') + (why ? ': ' + why : ''));
      await notify();
    },
    async editAsset(id, { name, cat }) {
      await need(); name = clip(name, 80); cat = clip(cat, 60);
      if (!name || !cat) throw new Error('Every asset needs a name and a category.');
      ok(await sb.from('assets').update({ name, category: cat }).eq('id', uuid(id)));
      await notify();
    },
    async renameCategory(from, to) {
      await need(); to = clip(to, 60); if (!to) throw new Error('Give the category a name.');
      const rows = ok(await sb.from('assets').update({ category: to }).eq('category', from).select('id'));
      log('Renamed a category', `${from} to ${to} (${rows.length} assets)`); await notify(); return rows.length;
    },

    async remove(id) {
      await need();
      const row = ok(await sb.from('assets').select('path').eq('id', uuid(id)).maybeSingle());
      ok(await sb.from('assets').delete().eq('id', uuid(id)));
      if (row) await sb.storage.from(BUCKET).remove([row.path]);
      await notify();
    },

    async favourites() {
      await ready; if (!me) return [];
      return ok(await sb.from('favourites').select('asset_key')).map(r => r.asset_key);
    },
    async setFavourite(ids, on) {
      const u = await need();
      if (on) ok(await sb.from('favourites').upsert(ids.map(asset_key => ({ member: u.id, asset_key })), { onConflict: 'member,asset_key', ignoreDuplicates: true }));
      else ok(await sb.from('favourites').delete().eq('member', u.id).in('asset_key', ids));
      await notify();
    },

    // ---- members and their intro boards ----
    async people() {
      await need();
      const rows = ok(await sb.from('profiles').select('*').eq('suspended', false).order('name'));
      const counts = {};
      for (const a of ok(await sb.from('assets').select('owner').eq('status', 'approved'))) counts[a.owner] = (counts[a.owner] || 0) + 1;
      return rows.map(m => ({ id: m.id, name: m.name, role: m.role, year: m.year, college: m.college, bio: m.bio || '', link: m.link || '', linkedin: m.linkedin || '',
                              pic: m.pic || '', bg: m.bg || '', invitedBy: m.invited_by || null, admin: m.is_admin, moderator: m.is_moderator,
                              joined: Date.parse(m.created_at), uploads: counts[m.id] || 0 }));
    },

    // ---- discussions ----
    topics: TOPICS,
    async threads() {
      await need();
      return ok(await sb.from('threads').select('*, by:profiles!threads_author_fkey(name), replies(author)').order('last_at', { ascending: false }))
        .map(t => ({ id: t.id, title: t.title, topic: t.topic, author: t.author, authorName: (t.by || {}).name || 'Someone', pinned: !!t.pinned,
                     created: Date.parse(t.created_at), last: Date.parse(t.last_at), body: t.body, replies: (t.replies || []).length, voices: (t.replies || []).map(r => r.author) }));
    },
    async thread(id) {
      await need();
      const t = ok(await sb.from('threads').select('*, by:profiles!threads_author_fkey(name)').eq('id', id).maybeSingle());
      if (!t) throw new Error('That discussion no longer exists.');
      const posts = ok(await sb.from('replies').select('*, by:profiles!replies_author_fkey(name)').eq('thread', id).order('created_at'));
      return { id: t.id, title: t.title, topic: t.topic, body: t.body, author: t.author, authorName: (t.by || {}).name || 'Someone', created: Date.parse(t.created_at), pinned: !!t.pinned,
               posts: posts.map(p => ({ id: p.id, author: p.author, authorName: (p.by || {}).name || 'Someone', body: p.body, created: Date.parse(p.created_at) })) };
    },
    async postThread({ title, topic, body }) {
      await need(); title = clip(title, 120); body = clip(body, 4000);
      if (!title) throw new Error('Give the discussion a title.');
      if (!body) throw new Error('Write something to start the discussion.');
      if (!TOPICS.includes(topic)) throw new Error('Choose a topic.');
      return ok(await sb.from('threads').insert({ title, topic, body }).select('id').single()).id;
    },
    async reply(threadId, body) {
      await need(); body = clip(body, 4000); if (!body) throw new Error('Write a reply first.');
      ok(await sb.from('replies').insert({ thread: threadId, body }));
    },
    async removeThread(id) { await need(); ok(await sb.from('threads').delete().eq('id', id)); },
    async removeReply(threadId, id) { await need(); ok(await sb.from('replies').delete().eq('id', id)); },

    // ---- events (database script 12) ----
    // The meeting link comes back only for the host, the administrator and people who are coming.
    async events() {
      await need();
      const [ev, go, li] = await Promise.all([sb.from('events').select('*').order('starts_at'), sb.from('event_going').select('event, member').order('at'), sb.from('event_links').select('event, url')]);
      const urls = new Map(ok(li).map(l => [l.event, l.url])), going = {};
      for (const g of ok(go)) (going[g.event] ||= []).push(g.member);
      return ok(ev).map(v => ({ id: v.id, title: v.title, about: v.about, host: v.host, at: v.starts_at ? Date.parse(v.starts_at) : 0, mins: v.mins, online: v.online, address: v.address,
        url: urls.get(v.id) || '', places: v.places || 0, bring: v.bring, bg: v.bg, state: v.state, recording: v.recording, files: v.files, going: going[v.id] || [] }));
    },
    async eventPosts(id) {
      await need();
      return ok(await sb.from('event_posts').select('*').eq('event', id).order('created_at')).map(p => ({ id: p.id, author: p.author, body: p.body, created: Date.parse(p.created_at) }));
    },
    async askEvent(id, body) { await need(); body = clip(body, 4000); if (!body) throw new Error('Write something first.'); ok(await sb.from('event_posts').insert({ event: id, body })); },
    async removeEventPost(id) { await need(); ok(await sb.from('event_posts').delete().eq('id', id)); },
    async joinEvent(id) { await need(); ok(await sb.rpc('event_join', { which: id })); },
    async leaveEvent(id) { await need(); ok(await sb.rpc('event_leave', { which: id })); },
    async suggestEvent({ title, about, at }) {
      await need(); title = clip(title, 80); about = clip(about, 4000); if (!title || !about) throw new Error('Give it a name and say what people will do.');
      return ok(await sb.rpc('event_suggest', { new_title: title, new_about: about, new_date: at ? new Date(at).toISOString() : null }));
    },
    async saveEvent(v) {
      await need();
      return ok(await sb.rpc('admin_save_event', { details: { id: v.id || '', host: v.host, title: clip(v.title, 80), about: clip(v.about, 4000), starts_at: new Date(v.at).toISOString(), mins: v.mins,
        online: v.online, address: v.online ? '' : clip(v.address, 200), url: v.online ? safeLink(v.url) : '', places: v.places || '', bring: clip(v.bring, 300), bg: v.bg, recording: safeLink(v.recording), files: safeLink(v.files) } }));
    },
    async setEventState(id, state) { await need(); ok(await sb.rpc('admin_event_state', { which: id, new_state: state })); },
    async dropFromEvent(id, member) { await need(); ok(await sb.rpc('admin_event_drop', { which: id, who: member })); },

    // ---- the built-in library, kept in private storage ----
    privateLibrary: !!cfg.privateLibrary,

    // The index of built-in assets, with a link for every file that works for a day.
    // Storage refuses all of this to anyone who is not a signed-in member.
    async library() {
      await need();
      const lib = sb.storage.from('library');
      const { data, error } = await lib.download('manifest.json');
      if (error) throw new Error('The library could not be loaded. ' + error.message);
      const items = JSON.parse(await data.text()).items;
      const paths = [...new Set(items.flatMap(i => [i.thumb, i.file]))], urls = new Map(), chunks = [];
      for (let i = 0; i < paths.length; i += 200) chunks.push(paths.slice(i, i + 200));
      await Promise.all(chunks.map(async c => {
        const r = await lib.createSignedUrls(c, 86400);
        if (r.error) throw new Error('The library could not be loaded. ' + r.error.message);
        for (const d of r.data) if (d.signedUrl) urls.set(d.path, d.signedUrl);
      }));
      return items.map(i => ({ ...i, saveAs: i.file.replace(/^assets\//, ''), thumb: urls.get(i.thumb) || '', file: urls.get(i.file) || '' }));
    },

    // Copies the built-in assets from the files next to this page into private storage.
    // Administrator only (storage enforces it). Safe to run again: it carries on where it stopped.
    async publishLibrary(onProgress = () => {}) {
      const u = await need(); if (!u.admin) throw new Error('Only the administrator can do that.');
      const text = await (await fetch('manifest.js', { cache: 'no-store' })).text();
      const manifest = JSON.parse(text.replace(/^\s*window\.MANIFEST\s*=\s*/, '').replace(/;\s*$/, ''));
      const files = [...new Set(manifest.items.flatMap(i => [i.thumb, i.file]))];
      const KEY = 'asset-library.published.' + manifest.built, lib = sb.storage.from('library');
      let done; try { done = new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch { done = new Set(); }
      const todo = files.filter(f => !done.has(f)), failed = [];
      const remember = () => { try { localStorage.setItem(KEY, JSON.stringify([...done])); } catch {} };
      onProgress(done.size, files.length);
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (todo.length) {
          const f = todo.shift();
          try {
            const r = await fetch(f); if (!r.ok) throw new Error('not found beside the page');
            // label the file ourselves: a simple local server may not know what a .webp is
            const type = f.endsWith('.webp') ? 'image/webp' : 'image/svg+xml';
            const { error } = await lib.upload(f, new Blob([await r.arrayBuffer()], { type }), { contentType: type, upsert: true });
            if (error) throw new Error(error.message);
            done.add(f); if (done.size % 25 === 0) remember();
          } catch (e) { failed.push(f + ': ' + e.message); }
          onProgress(done.size, files.length, failed.length);
        }
      }));
      remember();
      if (!failed.length) {
        const { error } = await lib.upload('manifest.json', new Blob([JSON.stringify(manifest)], { type: 'application/json' }), { contentType: 'application/json', upsert: true });
        if (error) failed.push('manifest.json: ' + error.message);
      }
      return { total: files.length, uploaded: done.size, failed };
    },

    // ---- reports, featuring, pinning ----
    async report({ kind, target, label, reason }) {
      await need(); reason = clip(reason, 500); if (!reason) throw new Error('Say what is wrong, so a reviewer knows what to look for.');
      ok(await sb.from('reports').insert({ kind, target: String(target), label: clip(label, 200), reason }));
    },
    async reports() {
      await need();
      return ok(await sb.from('reports').select('*, by:profiles!reports_reporter_fkey(name)').is('resolved_at', null).order('created_at', { ascending: false }))
        .map(r => ({ id: r.id, kind: r.kind, target: r.target, label: r.label, reason: r.reason, created: Date.parse(r.created_at), reporterName: (r.by || {}).name || 'Someone' }));
    },
    async resolveReport(id) {
      const u = await need();
      const rows = ok(await sb.from('reports').update({ resolved_at: new Date().toISOString(), resolved_by: u.id }).eq('id', id).select('label'));
      log('Resolved a report', (rows[0] || {}).label || ''); await notify();
    },
    async featured() { await ready; if (!me) return []; const r = await sb.from('featured').select('asset_key'); return r.error ? [] : r.data.map(x => x.asset_key); },
    async setFeatured(key, on) {
      await need();
      if (on) ok(await sb.from('featured').upsert({ asset_key: key }, { onConflict: 'asset_key', ignoreDuplicates: true }));
      else ok(await sb.from('featured').delete().eq('asset_key', key));
      log(on ? 'Featured an asset' : 'Stopped featuring an asset', key); await notify();
    },
    async pinThread(id, on) {
      await need();
      const rows = ok(await sb.from('threads').update({ pinned: !!on }).eq('id', id).select('title'));
      log(on ? 'Pinned a discussion' : 'Unpinned a discussion', (rows[0] || {}).title || ''); await notify();
    },

    // ---- settings, downloads ----
    async publicSettings() { const r = await sb.rpc('public_settings'); return r.error || !r.data ? {} : r.data; },
    async settings() {
      await need();
      const s = Object.fromEntries(ok(await sb.from('settings').select('key, value')).map(r => [r.key, r.value]));
      return { siteName: s.site_name ?? 'CSDV', invitesEach: s.invites_each ?? 10, maxUploadKb: s.max_upload_kb ?? 2048, signupsPaused: !!s.signups_paused, uploadsPaused: s.uploads_paused !== false, announcement: s.announcement ?? '' };
    },
    async saveSettings(v) {
      await need(); const c = cleanSettings(v);
      ok(await sb.rpc('admin_save_settings', { new_settings: { site_name: c.siteName, invites_each: c.invitesEach, max_upload_kb: c.maxUploadKb, signups_paused: c.signupsPaused, uploads_paused: c.uploadsPaused, announcement: c.announcement } }));
      await notify();
    },
    async logDownload(keys) { await ready; if (me && keys.length) await sb.from('downloads').insert(keys.slice(0, 500).map(asset_key => ({ asset_key }))); },

    // ---- administrator only (the database refuses these for anyone else) ----
    async stats() { await need(); return ok(await sb.rpc('admin_stats')); },
    async activity() {
      await need();
      return ok(await sb.from('admin_log').select('*, by:profiles!admin_log_actor_fkey(name)').order('at', { ascending: false }).limit(100))
        .map(l => ({ at: Date.parse(l.at), action: l.action, detail: l.detail, actorName: (l.by || {}).name || 'Someone' }));
    },
    async editMember(id, { name, role, year, college }) {
      await need(); name = clip(name, 60); if (!name) throw new Error('A member needs a name.');
      if (!ROLES.includes(role)) throw new Error('Choose architect or student.');
      if (role === 'Architecture student' && (!clip(college, 160) || !clip(year, 30))) throw new Error('Students need a college and a year.');
      ok(await sb.rpc('admin_edit_member', { member: id, new_name: name, new_role: role, new_year: clip(year, 30), new_college: clip(college, 160) }));
      await notify();
    },
    async revokeInvites(id) { await need(); const n = ok(await sb.rpc('admin_revoke_invites', { member: id })); await notify(); return n; },
    // Removes their stored files first, then the account; the database clears everything else they made.
    async removeMember(id) {
      await need();
      const paths = ok(await sb.from('assets').select('path').eq('owner', id)).map(r => r.path);
      if (paths.length) await sb.storage.from(BUCKET).remove(paths);
      ok(await sb.rpc('admin_remove_member', { member: id }));
      await notify();
    },
    async collegeLocations() {
      const locations = new Map();
      for (let start = 0; ; start += 500) {
        const page = ok(await sb.from('college_locations').select('college_key,city_id')
          .order('college_key').range(start,start+499));
        page.forEach(r=>locations.set(r.college_key,r.city_id));
        if (page.length < 500) return locations;
      }
    },
    async placeCollege(key,city) {
      ok(await sb.from('college_locations').upsert({college_key:key,city_id:city}).select('city_id').single());
    },
    async members() {
      await need();
      // Fetch beyond the API row cap in a stable order, including tied signup times.
      const rows = [];
      let total;
      do {
        const page = await sb.rpc('admin_members', {}, { count:'exact' })
          .order('joined', { ascending:false }).order('id').range(rows.length, rows.length + 999);
        const batch = ok(page);
        if (page.count == null || (!batch.length && rows.length < page.count))
          throw new Error('Could not load the complete member list. Please retry.');
        total = page.count;
        rows.push(...batch);
      } while (rows.length < total);
      const legacy = new Set(ok(await sb.rpc('legacy_practice_ids')));
      return rows.map(m => ({
        legacyPractice:legacy.has(m.id), id: m.id, name: m.name, email: m.email, role: m.role, year: m.year, college: m.college, joined: Date.parse(m.joined),
        invitedById: m.invited_by || null, invitedBy: m.invited_by_name || '', uploads: Number(m.uploads), invitesUsed: Number(m.invites_used), invitesTotal: Number(m.invites_total),
        moderator: m.is_moderator, admin: m.is_admin, suspended: m.suspended,
      }));
    },
    async setMember(id, { moderator, suspended, moreInvites }) {
      await need();
      ok(await sb.rpc('admin_set_member', { member: id, make_moderator: moderator ?? null, make_suspended: suspended ?? null, more_invites: moreInvites || 0 }));
      log(moderator !== undefined ? (moderator ? 'Made a reviewer' : 'Removed a reviewer') : suspended !== undefined ? (suspended ? 'Suspended a member' : 'Restored a member') : 'Gave more invites', '');
      await notify();
    },
  };
})();
