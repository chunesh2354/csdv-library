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
  const MIN_PASSWORD = 8;
  const mail = v => { v = String(v || '').trim().toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error('That does not look like an email address.'); return v; };
  const friendly = m => /security purposes/i.test(m) ? 'An email was just sent to this address. Wait a minute before asking for another.'
                      : /rate limit/i.test(m) ? 'The library has sent as many emails as it can for now. Please try again in an hour.'
                      : /error sending/i.test(m) ? 'The email could not be sent. Please try again shortly.' : m;
  const uuid = id => String(id).replace(/^c:/, '');   // canvas ids carry a prefix so they never clash with built-in assets

  /* ---------- who is signed in ---------- */
  let me = null, hasLinkedIn = false;
  const listeners = new Set();
  async function loadMe() {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return (me = null);
    const { data } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    me = data && !data.suspended ? {
      id: data.id, email: session.user.email, name: data.name, role: data.role, year: data.year, college: data.college,
      moderator: data.is_moderator, admin: data.is_admin, bio: data.bio || '', link: data.link || '', linkedin: data.linkedin || '',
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
    preview: false,
    google: !!cfg.google,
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
      const name = clip(profile.name, 60), college = clip(profile.college, 80), year = clip(profile.year, 30), invite = clip(code, 20).toUpperCase();
      if (String(password || '').length < MIN_PASSWORD) throw new Error(`Choose a password of at least ${MIN_PASSWORD} characters.`);
      if (!invite) throw new Error('Enter your invite code.');
      if (!name) throw new Error('Tell us your name.');
      if (!ROLES.includes(profile.role)) throw new Error('Tell us whether you are an architect or a student.');
      if (profile.role === 'Architecture student' && (!college || !year)) throw new Error('Students: add your college and your year.');
      if (!ok(await sb.rpc('check_invite', { invite_code: invite }))) throw new Error('That invite code is not valid, or it has already been used.');
      const { data, error } = await sb.auth.signUp({ email, password, options: {
        emailRedirectTo: here(), data: { invite, name, role: profile.role, year: profile.role === 'Architecture student' ? year : '', college } } });
      if (error) {
        if (/database error/i.test(error.message)) throw new Error('That invite code is not valid, or it has already been used.');
        if (/already registered|already exists/i.test(error.message)) throw new Error('This email is already a member. Choose Sign in.');
        throw new Error(friendly(error.message));
      }
      // the service answers an already-used email with a blank stand-in rather than an error
      if (data.user && Array.isArray(data.user.identities) && !data.user.identities.length) throw new Error('This email is already a member. Choose Sign in.');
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
    async signOut() { await sb.auth.signOut(); },

    async updateProfile({ name, role, year, college, bio, link, linkedin }) {
      const u = await need(), next = { name: clip(name ?? u.name, 60), role: role ?? u.role, college: clip(college ?? u.college, 80),
                                   bio: clip(bio ?? u.bio, 600), link: safeLink(link ?? u.link) };
      next.year = next.role === 'Architecture student' ? clip(year ?? u.year, 30) : '';
      if (!next.name) throw new Error('Give yourself a name.');
      if (!ROLES.includes(next.role)) throw new Error('Choose architect or student.');
      if (next.role === 'Architecture student' && (!next.college || !next.year)) throw new Error('Students: add your college and your year.');
      if (hasLinkedIn) next.linkedin = safeLinkedIn(linkedin ?? u.linkedin);
      else if (linkedin) throw new Error('LinkedIn links are not switched on yet. The administrator needs to run the latest database script.');
      ok(await sb.from('profiles').update(next).eq('id', u.id));
      await notify(); return me;
    },

    async invites() {
      await need();
      return ok(await sb.rpc('my_invites')).map(i => ({ code: i.code, usedBy: i.used_by_name }));
    },

    // The database decides what you may see: approved assets, your own, and everything if you review.
    async assets() {
      await ready; if (!me) return [];
      const rows = ok(await sb.from('assets').select('*, by:profiles!assets_owner_fkey(name)').order('created_at'));
      const link = await linkFor(rows.map(r => r.path));
      return rows.map(r => ({
        id: 'c:' + r.id, owner: r.owner, ownerName: (r.by || {}).name || 'Someone', name: r.name, cat: r.category, status: r.status,
        w: r.width, h: r.height, bytes: r.bytes, hue: r.hue, lum: r.lum, hex: r.hex, created: Date.parse(r.created_at), url: link(r.path),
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
      await notify();
    },

    async review(id, status) {
      const u = await need();
      ok(await sb.from('assets').update({ status, reviewed_by: u.id, reviewed_at: new Date().toISOString() }).eq('id', uuid(id)));
      await notify();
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
                              joined: Date.parse(m.created_at), uploads: counts[m.id] || 0 }));
    },

    // ---- discussions ----
    topics: TOPICS,
    async threads() {
      await need();
      return ok(await sb.from('threads').select('id, title, topic, author, created_at, last_at, by:profiles!threads_author_fkey(name), replies(count)').order('last_at', { ascending: false }))
        .map(t => ({ id: t.id, title: t.title, topic: t.topic, author: t.author, authorName: (t.by || {}).name || 'Someone',
                     created: Date.parse(t.created_at), last: Date.parse(t.last_at), replies: ((t.replies || [])[0] || {}).count || 0 }));
    },
    async thread(id) {
      await need();
      const t = ok(await sb.from('threads').select('*, by:profiles!threads_author_fkey(name)').eq('id', id).maybeSingle());
      if (!t) throw new Error('That discussion no longer exists.');
      const posts = ok(await sb.from('replies').select('*, by:profiles!replies_author_fkey(name)').eq('thread', id).order('created_at'));
      return { id: t.id, title: t.title, topic: t.topic, body: t.body, author: t.author, authorName: (t.by || {}).name || 'Someone', created: Date.parse(t.created_at),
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

    // ---- administrator only (the database refuses these for anyone else) ----
    async members() {
      await need();
      return ok(await sb.rpc('admin_members')).map(m => ({
        id: m.id, name: m.name, email: m.email, role: m.role, year: m.year, college: m.college, joined: Date.parse(m.joined),
        invitedBy: m.invited_by_name || '', uploads: Number(m.uploads), invitesUsed: Number(m.invites_used), invitesTotal: Number(m.invites_total),
        moderator: m.is_moderator, admin: m.is_admin, suspended: m.suspended,
      }));
    },
    async setMember(id, { moderator, suspended, moreInvites }) {
      await need();
      ok(await sb.rpc('admin_set_member', { member: id, make_moderator: moderator ?? null, make_suspended: suspended ?? null, more_invites: moreInvites || 0 }));
      await notify();
    },
  };
})();
