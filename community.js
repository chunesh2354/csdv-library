// Accounts, uploads, review and favourites, layered over the canvas.
// Talks to window.Backend (the account service) and window.Library (the canvas).
(() => {
  const B = window.Backend, L = window.Library;
  const $ = id => document.getElementById(id);
  const MAX_BYTES = 2 * 1024 * 1024, MAX_FILES = 40;

  // el('button', { class: 'btn', onclick: fn }, 'Label') — text is always set as text, never as markup
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v === true) n.setAttribute(k, '');
      else if (v !== false && v != null) n.setAttribute(k, v);
    }
    n.append(...kids.flat().filter(x => x != null && x !== false));
    return n;
  };
  const kb = b => b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
  const titleOf = file => { const t = file.replace(/\.svg$/i, '').replace(/^\d+[-_ ]+/, '').replace(/[-_]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
  const slug = s => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'asset';

  /* ---------- making an uploaded SVG safe ---------- */
  // An SVG can carry scripts and links to other sites. Everything not on these lists is removed.
  // The account service must run the same cleaning again on its side: a browser check alone can be bypassed.
  const SVG_NS = 'http://www.w3.org/2000/svg', XLINK = 'http://www.w3.org/1999/xlink';
  const OK_TAGS = new Set(('svg g path rect circle ellipse line polyline polygon text tspan textPath defs clipPath mask pattern ' +
    'linearGradient radialGradient stop use symbol title desc image style marker filter feBlend feColorMatrix feComponentTransfer ' +
    'feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR ' +
    'feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence').split(' '));
  const cleanCss = css => css.replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, '(').replace(/url\(\s*['"]?\s*(?!#)[^)]*\)/gi, 'none');

  function cleanSVG(text) {
    if (/<!ENTITY/i.test(text)) throw new Error('This file defines custom entities, which are not allowed.');
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const root = doc.documentElement;
    if (doc.querySelector('parsererror') || !root || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) throw new Error('This is not a readable SVG file.');
    let removed = 0;
    const walk = node => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 3 || child.nodeType === 4) continue;                       // text
        if (child.nodeType !== 1) { child.remove(); continue; }                             // comments, processing instructions
        if (child.namespaceURI !== SVG_NS || !OK_TAGS.has(child.localName)) { child.remove(); removed++; continue; }
        scrub(child); walk(child);
      }
    };
    const scrub = node => {
      for (const a of [...node.attributes]) {
        const name = a.localName.toLowerCase(), value = a.value.trim();
        const drop = () => { node.removeAttributeNode(a); removed++; };
        if (a.prefix === 'xmlns' || a.name === 'xmlns') continue;
        if (a.namespaceURI && a.namespaceURI !== XLINK && a.namespaceURI !== 'http://www.w3.org/XML/1998/namespace') { node.removeAttributeNode(a); continue; } // editor metadata
        if (name.startsWith('on')) { drop(); continue; }
        if (name === 'href') {
          const ok = value.startsWith('#') || (node.localName === 'image' && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value));
          if (!ok) drop();
          continue;
        }
        if (/javascript:|data:text\/html|vbscript:/i.test(value.replace(/\s+/g, ''))) { drop(); continue; }
        if (name === 'style') { const c = cleanCss(value); if (c !== value) { a.value = c; removed++; } continue; }
        if (/url\(/i.test(value) && !/^url\(\s*['"]?#[^)]*\)/i.test(value)) drop();
      }
      if (node.localName === 'style') { const c = cleanCss(node.textContent); if (c !== node.textContent) { node.textContent = c; removed++; } }
    };
    scrub(root); walk(root);

    // a size the canvas can rely on
    const num = v => { const n = parseFloat(v); return n > 0 && !/%$/.test(String(v).trim()) ? n : 0; };
    const vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    let w = num(root.getAttribute('width')), h = num(root.getAttribute('height'));
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) { w = w || vb[2]; h = h || vb[3]; }
    else if (w && h) root.setAttribute('viewBox', `0 0 ${w} ${h}`);
    if (!w || !h) throw new Error('This file does not say how big it is (no width, height or viewBox).');
    root.setAttribute('width', w); root.setAttribute('height', h);
    return { svg: new XMLSerializer().serializeToString(root), w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100, removed };
  }

  // Same reading as the build script, so uploads sit correctly in the Colour arrangement.
  async function colourOf(url) {
    const grey = { hue: -1, lum: 50, hex: '#888888' };
    try {
      // never wait forever on a picture: a browser can stall decoding while the tab is in the background
      const img = new Image();
      await new Promise((ok, no) => { img.onload = ok; img.onerror = no; setTimeout(no, 4000); img.src = url; });
      const c = document.createElement('canvas'); c.width = c.height = 32;
      const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0, 32, 32);
      const data = ctx.getImageData(0, 0, 32, 32).data;
      let A = 0, R = 0, G = 0, Bl = 0, hx = 0, hy = 0;
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3] / 255; if (a < 0.05) continue;
        const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), ch = mx - mn;
        A += a; R += r * a; G += g * a; Bl += b * a;
        if (ch > 0.08) {
          let h = mx === r ? ((g - b) / ch) % 6 : mx === g ? (b - r) / ch + 2 : (r - g) / ch + 4;
          h *= Math.PI / 3; hx += Math.cos(h) * ch * a; hy += Math.sin(h) * ch * a;
        }
      }
      if (!A) return { hue: -1, lum: 100, hex: '#ffffff' };
      const r = R / A, g = G / A, b = Bl / A, chroma = Math.hypot(hx, hy) / A;
      return {
        hex: '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join(''),
        lum: Math.round((0.299 * r + 0.587 * g + 0.114 * b) * 100),
        hue: chroma < 0.06 ? -1 : Math.round((Math.atan2(hy, hx) * 180 / Math.PI + 360) % 360),
      };
    } catch { return grey; }
  }

  /* ---------- one full-screen sheet for every account screen ---------- */
  const sheet = el('div', { id: 'sheet', class: 'sheet', role: 'dialog' },
    el('header', {}, el('h2'), el('button', { class: 'btn', onclick: () => closeSheet() }, 'Close')),
    el('div', { class: 'sheet-body' }));
  const note = el('p', { class: 'preview-note' }, 'Preview. Accounts, uploads and favourites on these screens are kept only in this browser. No email is sent and nothing is checked.');
  document.body.append(sheet, ...(B.preview ? [note] : []));
  const body = sheet.querySelector('.sheet-body');
  function openSheet(title, ...nodes) {
    sheet.querySelector('h2').textContent = title; sheet.setAttribute('aria-label', title);
    sheet.classList.toggle('long', title.length > 22);
    body.replaceChildren(...nodes.flat().filter(Boolean));
    sheet.classList.add('show'); sheet.scrollTop = 0;
    (body.querySelector('input:not([type=file]):not([type=checkbox])') || sheet.querySelector('header button')).focus();
  }
  function closeSheet() { sheet.classList.remove('show'); body.replaceChildren(); }
  addEventListener('keydown', e => { if (e.key === 'Escape' && sheet.classList.contains('show')) { e.stopPropagation(); closeSheet(); } }, true);
  const fail = (box, err) => { box.textContent = err && err.message ? err.message : String(err); };

  /* ---------- the login page: nobody sees the library without signing in ---------- */
  // This page only hides the library on screen. On the live site the files themselves must also
  // be served only to signed-in members, or anyone with a direct link could still fetch them.
  const YEARS = ['1st year', '2nd year', '3rd year', '4th year', '5th year', 'Postgraduate'];
  // the "who are you" questions, used when joining and again on the account screen
  function whoFields(v = {}) {
    const name = el('input', { type: 'text', name: 'name', autocomplete: 'name', maxlength: 60, value: v.name || '' });
    const role = el('select', { name: 'role' }, el('option', { value: '' }, 'Choose one'), B.roles.map(r => el('option', { value: r, selected: v.role === r }, r === 'Other' ? 'Something else' : r)));
    const year = el('select', { name: 'year' }, el('option', { value: '' }, 'Choose your year'), YEARS.map(y => el('option', { value: y, selected: v.year === y }, y)));
    const college = el('input', { type: 'text', name: 'college', autocomplete: 'organization', maxlength: 80, value: v.college || '' });
    const yearRow = el('label', { class: 'field' }, el('span', {}, 'Which year are you in?'), year);
    const collegeLabel = el('span');
    const sync = () => { const st = role.value === 'Architecture student'; yearRow.hidden = !st; collegeLabel.textContent = st ? 'Your college' : 'College you studied at, or your practice (optional)'; };
    role.addEventListener('change', sync); sync();
    return { nodes: [
      el('label', { class: 'field' }, el('span', {}, 'Your name'), name),
      el('label', { class: 'field' }, el('span', {}, 'Are you an architect or an architecture student?'), role),
      yearRow,
      el('label', { class: 'field' }, collegeLabel, college)],
      read: () => ({ name: name.value, role: role.value, year: year.value, college: college.value }) };
  }

  const gEmail = el('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, placeholder: 'you@example.com' });
  const gPass = el('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const gPassLabel = el('span');
  const gCode = el('input', { type: 'text', name: 'invite', autocomplete: 'off', spellcheck: 'false', placeholder: 'XXXX-XXXX', maxlength: 20 });
  const gErr = el('p', { class: 'error', role: 'alert' }), gNote = el('p', { class: 'notice', role: 'status' });
  const gWho = whoFields();
  const gJoinOnly = el('div', { hidden: true }, el('label', { class: 'field' }, el('span', {}, 'Invite code'), gCode), gWho.nodes);
  const gSubmit = el('button', { class: 'btn solid', type: 'submit' });
  const gIntro = el('p');
  let joining = false;
  const tabIn = el('button', { type: 'button', onclick: () => setJoining(false) }, 'Sign in');
  const tabJoin = el('button', { type: 'button', onclick: () => setJoining(true) }, 'Join with an invite');
  // one request at a time, with the outcome shown under the form
  const attempt = async fn => {
    gErr.textContent = ''; gNote.textContent = ''; gSubmit.disabled = true;
    try { await fn(); } catch (x) { fail(gErr, x); } finally { gSubmit.disabled = false; }
  };
  const gAlt = el('div', { class: 'alt' },
    el('button', { type: 'button', class: 'name', onclick: () => attempt(async () => {
      const r = await B.resetPassword(gEmail.value);
      if (!r.preview) gNote.textContent = `If ${r.email} is a member, a link to choose a new password is on its way.`;
    }) }, 'Forgot password?'),
    el('button', { type: 'button', class: 'name', onclick: () => attempt(async () => {
      const r = await B.sendLink(gEmail.value);
      if (r && r.sent) gNote.textContent = `We sent a sign-in link to ${r.email}. Open it in this browser.`;
    }) }, 'Email me a link instead'));
  function setJoining(on) {
    joining = on; gJoinOnly.hidden = !on; gAlt.hidden = on; gErr.textContent = '';
    tabIn.setAttribute('aria-pressed', !on); tabJoin.setAttribute('aria-pressed', on);
    gIntro.textContent = on ? 'Joining is by invitation. Enter the code a member gave you and tell us a little about yourself.' : 'This library is for members. Sign in with your email and password.';
    gPassLabel.textContent = on ? `Choose a password, ${B.minPassword} characters or more` : 'Password';
    gPass.setAttribute('autocomplete', on ? 'new-password' : 'current-password');
    gSubmit.textContent = on ? 'Join' : 'Sign in';
  }
  const gForm = el('form', { onsubmit: e => {
    e.preventDefault();
    attempt(async () => {
      if (!joining) return B.signIn(gEmail.value, gPass.value);
      const r = await B.join(gEmail.value, gPass.value, gCode.value, gWho.read());
      if (r && r.confirm) { gForm.reset(); setJoining(false); gNote.textContent = `Almost there. We sent a confirmation link to ${r.email}. Open it and you are in.`; }
    });
  } },
    el('label', { class: 'field' }, el('span', {}, 'Email'), gEmail),
    el('label', { class: 'field' }, gPassLabel, gPass),
    gJoinOnly, gErr, gNote,
    el('div', { class: 'row' }, gSubmit,
      B.google && el('button', { class: 'btn', type: 'button', onclick: () => B.signInGoogle().catch(x => fail(gErr, x)) }, 'Continue with Google')),
    gAlt);
  const gate = el('div', { id: 'gate', class: 'gate', role: 'dialog', 'aria-label': 'Sign in' },
    el('h1', {}, 'Asset library'),
    el('div', { class: 'gate-form' },
      el('div', { class: 'tabs' }, tabIn, tabJoin),
      gIntro, gForm,
      B.preview && el('p', { class: 'quiet' }, `Preview: to create the first member (the administrator), choose Join and use the invite code ${B.previewCode}.`)));
  setJoining(false);
  document.body.insertBefore(gate, note.isConnected ? note : null);
  function showGate(on) {
    if (gate.classList.contains('show') === on) return;
    gate.classList.toggle('show', on);
    if (on) { closeSheet(); gEmail.focus(); } else { gForm.reset(); setJoining(false); gNote.textContent = ''; }
  }

  /* ---------- choosing a password ---------- */
  function passwordScreen(fromEmail) {
    const pass = el('input', { type: 'password', autocomplete: 'new-password', required: true });
    const err = el('p', { class: 'error', role: 'alert' });
    openSheet('New password',
      el('p', {}, fromEmail ? 'Choose a new password for your account.' : 'Set a password so you can sign in without waiting for an email.'),
      el('form', { onsubmit: async e => { e.preventDefault(); try { await B.setPassword(pass.value); accountScreen('Password saved.'); } catch (x) { fail(err, x); } } },
        el('label', { class: 'field' }, el('span', {}, `New password, ${B.minPassword} characters or more`), pass), err,
        el('div', { class: 'row' }, el('button', { class: 'btn solid', type: 'submit' }, 'Save password'),
          !fromEmail && el('button', { class: 'btn', type: 'button', onclick: () => accountScreen() }, 'Cancel'))));
  }
  B.onRecovery(() => passwordScreen(true));

  /* ---------- account ---------- */
  const statusWord = { pending: 'Waiting for review', approved: 'In the library', rejected: 'Not accepted' };
  const card = (a, ...actions) => el('div', { class: 'card' },
    el('img', { src: a.url, alt: '', loading: 'lazy' }),   // uploads are only ever shown through <img>, never opened as a page
    el('b', {}, a.name), el('span', {}, a.cat),
    actions);
  const about = m => [m.role === 'Other' ? '' : m.role, m.year, m.college].filter(Boolean).join(', ');

  async function accountScreen(message) {
    const u = await B.user(); if (!u) return;
    const reviewer = u.moderator || u.admin;
    const invites = await B.invites(), left = invites.filter(i => !i.usedBy).length;
    const all = await B.assets(), mine = all.filter(a => a.owner === u.id), waiting = all.filter(a => a.status === 'pending').length;
    const favs = await B.favourites();
    const who = whoFields(u);
    const bio = el('textarea', { rows: 5, maxlength: 600, placeholder: 'What you work on, what you are interested in, what you would like help with.' }, u.bio || '');
    const link = el('input', { type: 'text', value: u.link || '', maxlength: 200, placeholder: 'yourportfolio.com', autocomplete: 'url' });
    const linkedin = el('input', { type: 'text', value: (u.linkedin || '').replace(/^https?:\/\/(www\.)?/, ''), maxlength: 200, placeholder: 'linkedin.com/in/yourname', autocomplete: 'off' });
    const err = el('p', { class: 'error', role: 'alert' });
    let armed = false;
    const erase = el('button', { class: 'btn', onclick: () => { if (armed) return B.wipe(); armed = true; erase.textContent = 'Click again to erase everything'; } }, 'Erase preview data');

    openSheet(u.name,
      message && el('p', {}, message),
      el('p', { class: 'quiet' }, [u.email, about(u)].filter(Boolean).join(' · ')),
      el('div', { class: 'row' },
        el('button', { class: 'btn solid', onclick: uploadScreen }, 'Upload assets'),
        u.admin && el('button', { class: 'btn', onclick: adminScreen }, 'Admin panel'),
        reviewer && el('button', { class: 'btn', onclick: reviewScreen }, `Review uploads (${waiting})`),
        el('button', { class: 'btn', disabled: !favs.length, onclick: () => { closeSheet(); L.setScope({ label: 'in your favourites', test: it => favSet.has(it.id) }); } }, `Show my favourites (${favs.length})`),
        el('button', { class: 'btn', onclick: () => B.signOut() }, 'Sign out')),
      el('h3', {}, 'Your invites', el('small', {}, `${left} of ${invites.length} left`)),
      el('p', {}, 'Each code lets one person join. Send one to someone whose work you would like to see here.'),
      el('div', { class: 'invites' }, invites.map(i => {
        const copy = el('button', { class: 'btn', onclick: async () => {
          try { await navigator.clipboard.writeText(i.code); copy.textContent = 'Copied'; } catch { copy.textContent = 'Could not copy'; }
          setTimeout(() => { copy.textContent = 'Copy'; }, 1400);
        } }, 'Copy');
        return el('div', { class: 'invite' + (i.usedBy ? ' used' : '') }, el('code', {}, i.code),
          i.usedBy ? el('span', {}, `Used by ${i.usedBy}`) : copy);
      })),
      el('h3', {}, 'Your intro board'),
      el('p', {}, 'This is what other members see when they open your name.'),
      el('form', { onsubmit: async e => { e.preventDefault(); try { await B.updateProfile({ ...who.read(), bio: bio.value, link: link.value, linkedin: linkedin.value }); accountScreen('Saved.'); } catch (x) { fail(err, x); } } },
        who.nodes,
        el('label', { class: 'field wide' }, el('span', {}, 'Introduce yourself'), bio),
        el('label', { class: 'field' }, el('span', {}, 'Portfolio or website (optional)'), link),
        el('label', { class: 'field' }, el('span', {}, 'LinkedIn (optional)'), linkedin),
        err, el('div', { class: 'row' }, el('button', { class: 'btn', type: 'submit' }, 'Save'), el('button', { class: 'btn', type: 'button', onclick: () => personScreen(u.id) }, 'See my intro board'))),
      el('h3', {}, 'Password'),
      el('div', { class: 'row' }, el('button', { class: 'btn', onclick: () => passwordScreen(false) }, 'Set or change my password')),
      el('h3', {}, 'Your uploads', el('small', {}, String(mine.length))),
      mine.length
        ? el('div', { class: 'cards' }, mine.map(a => card(a,
            el('span', { class: 'status ' + a.status }, statusWord[a.status]),
            el('div', { class: 'row' }, el('button', { class: 'btn', onclick: async () => { await B.remove(a.id); accountScreen(); } }, 'Remove')))))
        : el('p', { class: 'quiet' }, 'Nothing yet. Upload an SVG and it joins the library once a reviewer approves it.'),
      B.preview && [el('h3', {}, 'Preview controls'), el('div', { class: 'row' }, erase)]);
  }

  /* ---------- admin panel: every member and every upload ---------- */
  async function adminScreen() {
    const u = await B.user(); if (!u || !u.admin) return accountScreen();
    const members = await B.members(), all = await B.assets();
    const waiting = all.filter(a => a.status === 'pending').length, live = all.filter(a => a.status === 'approved').length;
    const count = fn => members.filter(fn).length;
    const set = (m, change) => async () => { try { await B.setMember(m.id, change); adminScreen(); } catch (x) { alert(x.message); } };
    const day = t => t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const cell = (...kids) => el('td', {}, kids);
    const find = el('input', { type: 'text', placeholder: 'Find a member by name, email or college', 'aria-label': 'Find a member' });
    const rows = members.map(m => {
      const tr = el('tr', { class: m.suspended ? 'suspended' : '' },
        cell(el('b', {}, m.name), el('div', { class: 'quiet' }, m.email)),
        cell(m.role === 'Other' ? 'Something else' : m.role, (m.year || m.college) && el('div', { class: 'quiet' }, [m.year, m.college].filter(Boolean).join(', '))),
        cell(day(m.joined), el('div', { class: 'quiet' }, m.invitedBy ? `Invited by ${m.invitedBy}` : 'Founder')),
        cell(`${m.uploads} ${m.uploads === 1 ? 'upload' : 'uploads'}`, el('div', { class: 'quiet' }, `${m.invitesUsed} of ${m.invitesTotal} invites used`)),
        cell(el('div', { class: 'row' },
          m.admin ? el('span', { class: 'status approved' }, 'Administrator')
                  : el('button', { class: 'btn', onclick: set(m, { moderator: !m.moderator }) }, m.moderator ? 'Remove as reviewer' : 'Make reviewer'),
          el('button', { class: 'btn', onclick: set(m, { moreInvites: 10 }) }, 'Give 10 more invites'),
          !m.admin && el('button', { class: 'btn', onclick: set(m, { suspended: !m.suspended }) }, m.suspended ? 'Restore' : 'Suspend'))));
      tr.dataset.find = `${m.name} ${m.email} ${m.college} ${m.role} ${m.year}`.toLowerCase();
      return tr;
    });
    find.addEventListener('input', () => { const t = find.value.trim().toLowerCase(); for (const r of rows) r.hidden = !!t && !r.dataset.find.includes(t); });

    // Publishing reads the asset files that sit beside the page, so it only makes sense on the computer that has them.
    const canPublish = !!B.publishLibrary && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
    const pubNote = el('p', { class: 'quiet', role: 'status' });
    const publish = el('button', { class: 'btn', onclick: async () => {
      publish.disabled = true;
      try {
        const r = await B.publishLibrary((n, total, bad) => { pubNote.textContent = `Copying ${n} of ${total} files` + (bad ? `, ${bad} failed` : '') + '. Keep this tab open.'; });
        pubNote.textContent = r.failed.length
          ? `${r.uploaded} of ${r.total} files copied. ${r.failed.length} failed, first: ${r.failed[0]}. Press the button to try the rest again.`
          : `All ${r.total} files are in private storage.`;
      } catch (x) { pubNote.textContent = x.message; }
      publish.disabled = false;
    } }, 'Publish built-in assets to private storage');

    openSheet('Admin',
      el('div', { class: 'stats' },
        el('div', {}, el('b', {}, String(members.length)), 'members'),
        el('div', {}, el('b', {}, String(count(m => m.role === 'Architect'))), 'architects'),
        el('div', {}, el('b', {}, String(count(m => m.role === 'Architecture student'))), 'students'),
        el('div', {}, el('b', {}, String(waiting)), 'uploads waiting'),
        el('div', {}, el('b', {}, String(live)), 'community assets live')),
      el('div', { class: 'row' },
        el('button', { class: 'btn solid', onclick: reviewScreen }, `Review uploads (${waiting})`),
        el('button', { class: 'btn', onclick: () => accountScreen() }, 'Back to my account')),
      canPublish && [
        el('h3', {}, 'Private library'),
        el('p', {}, B.privateLibrary
          ? 'Members are being served the built-in assets from private storage. Publish again after adding or changing assets.'
          : 'Copy the built-in assets into private storage, so that only signed-in members can download them.'),
        el('div', { class: 'row' }, publish), pubNote],
      el('h3', {}, 'Members', el('small', {}, String(members.length))),
      el('label', { class: 'field' }, find),
      el('div', { class: 'table' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Member', 'Who they are', 'Joined', 'Activity', ''].map(h => el('th', {}, h)))),
        el('tbody', {}, rows))));
  }

  /* ---------- upload ---------- */
  let draft = [];   // files chosen but not yet sent
  let lastCat = '';

  async function addFiles(files) {
    for (const f of [...files]) {
      if (draft.filter(d => !d.error).length >= MAX_FILES) { draft.push({ file: f.name, error: `Only ${MAX_FILES} files can be sent at once.` }); break; }
      try {
        if (!/\.svg$/i.test(f.name)) throw new Error('Only SVG files can be uploaded.');
        if (f.size > MAX_BYTES) throw new Error(`This file is ${kb(f.size)}. The limit is ${kb(MAX_BYTES)}.`);
        const { svg, w, h, removed } = cleanSVG(await f.text());
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        draft.push({ file: f.name, name: titleOf(f.name), cat: lastCat, svg, w, h, removed, url, bytes: new Blob([svg]).size, ...(await colourOf(url)) });
      } catch (x) { draft.push({ file: f.name, error: x.message }); }
    }
    if (sheet.classList.contains('show')) uploadScreen();
    return draft;
  }

  function uploadScreen() {
    const good = () => draft.filter(d => !d.error);
    const consent = el('input', { type: 'checkbox' });
    const err = el('p', { class: 'error', role: 'alert' });
    const send = el('button', { class: 'btn solid', disabled: true, onclick: async () => {
      try {
        const rows = good();
        if (rows.some(d => !d.name.trim() || !d.cat.trim())) throw new Error('Give every asset a name and a category.');
        for (const d of rows) await B.submit(d);
        const n = rows.length; draft = [];
        accountScreen(`${n} ${n === 1 ? 'asset' : 'assets'} sent for review. ${n === 1 ? 'It joins' : 'They join'} the library once a reviewer approves ${n === 1 ? 'it' : 'them'}.`);
      } catch (x) { fail(err, x); }
    } });
    const ready = () => { const n = good().length; send.textContent = n ? `Send ${n} for review` : 'Send for review'; send.disabled = !(n && consent.checked); };
    consent.addEventListener('change', ready);

    const picker = el('input', { type: 'file', accept: '.svg,image/svg+xml', multiple: true, onchange: () => addFiles(picker.files) });
    const drop = el('label', { class: 'drop',
      ondragover: e => { e.preventDefault(); drop.classList.add('over'); },
      ondragleave: () => drop.classList.remove('over'),
      ondrop: e => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); } },
      picker, 'Drop SVG files here, or click to choose them', el('small', {}, `Up to ${MAX_FILES} files, ${kb(MAX_BYTES)} each`));

    const cats = el('datalist', { id: 'cat-list' }, L.categories().map(c => el('option', { value: c })));
    const rows = draft.map(d => {
      const x = el('button', { class: 'x', 'aria-label': `Remove ${d.file}`, onclick: () => { draft = draft.filter(o => o !== d); uploadScreen(); } }, '✕');
      if (d.error) return el('div', { class: 'file bad' }, el('div', {}, el('b', {}, d.file), el('div', { class: 'note' }, d.error)), x);
      const name = el('input', { type: 'text', value: d.name, maxlength: 80, 'aria-label': 'Name', oninput: () => { d.name = name.value; } });
      const cat = el('input', { class: 'cat', type: 'text', value: d.cat, maxlength: 60, list: 'cat-list', placeholder: 'Category, such as Trees', 'aria-label': 'Category',
        oninput: () => { d.cat = cat.value; lastCat = cat.value; } });
      return el('div', { class: 'file' },
        el('img', { src: d.url, alt: '' }), name, cat,
        el('div', { class: 'note' }, kb(d.bytes), d.removed ? el('div', {}, `${d.removed} unsafe ${d.removed === 1 ? 'part' : 'parts'} removed`) : null), x);
    });

    openSheet('Upload',
      el('p', {}, 'Share SVG assets you made. A reviewer checks each one before it appears in the library, credited to you.'),
      drop, cats,
      rows.length ? el('div', { class: 'files' }, rows) : null,
      el('label', { class: 'check' }, consent, el('span', {}, 'I made these myself, or I have the right to share them, and I agree to them being used by others under the library’s licence. (The licence is still to be chosen before launch.)')),
      err,
      el('div', { class: 'row' }, send, el('button', { class: 'btn', onclick: () => accountScreen() }, 'Back to my account')));
    ready();
  }

  /* ---------- review ---------- */
  async function reviewScreen() {
    const u = await B.user(); if (!u || !(u.moderator || u.admin)) return accountScreen();
    const all = await B.assets(), waiting = all.filter(a => a.status === 'pending'), live = all.filter(a => a.status === 'approved');
    const act = (a, status) => async () => { await B.review(a.id, status); reviewScreen(); };
    openSheet('Review',
      el('h3', { style: 'margin-top:0' }, 'Waiting', el('small', {}, String(waiting.length))),
      waiting.length
        ? el('div', { class: 'cards' }, waiting.map(a => card(a, el('span', {}, `From ${a.ownerName}, ${kb(a.bytes)}`),
            el('div', { class: 'row' }, el('button', { class: 'btn solid', onclick: act(a, 'approved') }, 'Approve'), el('button', { class: 'btn', onclick: act(a, 'rejected') }, 'Reject')))))
        : el('p', { class: 'quiet' }, 'Nothing is waiting for review.'),
      el('h3', {}, 'In the library', el('small', {}, String(live.length))),
      live.length
        ? el('div', { class: 'cards' }, live.map(a => card(a, el('span', {}, `From ${a.ownerName}`),
            el('div', { class: 'row' }, el('button', { class: 'btn', onclick: act(a, 'rejected') }, 'Take down')))))
        : el('p', { class: 'quiet' }, 'No community assets are in the library yet.'),
      el('div', { class: 'row', style: 'margin-top:34px' }, u.admin && el('button', { class: 'btn', onclick: adminScreen }, 'Admin panel'), el('button', { class: 'btn', onclick: () => accountScreen() }, 'Back to my account')));
  }

  /* ---------- members directory and intro boards ---------- */
  const when = t => t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const nameLink = (id, name) => el('button', { class: 'name', onclick: e => { e.stopPropagation(); personScreen(id); } }, name);

  async function peopleScreen() {
    const people = await B.people();
    const find = el('input', { type: 'text', placeholder: 'Find someone by name, college or interest', 'aria-label': 'Find a member' });
    const cards = people.map(m => {
      const c = el('button', { class: 'person', onclick: () => personScreen(m.id) },
        el('b', {}, m.name), el('span', { class: 'quiet' }, about(m) || 'Member'),
        m.bio && el('span', { class: 'bio' }, m.bio),
        el('span', { class: 'quiet' }, `${m.uploads} shared ${m.uploads === 1 ? 'asset' : 'assets'}`));
      c.dataset.find = `${m.name} ${m.role} ${m.year} ${m.college} ${m.bio}`.toLowerCase();
      return c;
    });
    find.addEventListener('input', () => { const t = find.value.trim().toLowerCase(); for (const c of cards) c.hidden = !!t && !c.dataset.find.includes(t); });
    openSheet('Members', el('label', { class: 'field' }, find), el('div', { class: 'people' }, cards));
  }

  async function personScreen(id) {
    const u = await B.user(), m = (await B.people()).find(p => p.id === id);
    if (!m) return peopleScreen();
    const shared = (await B.assets()).filter(a => a.owner === id && a.status === 'approved');
    const threads = (await B.threads()).filter(t => t.author === id);
    openSheet(m.name,
      el('p', { class: 'quiet' }, [about(m), m.joined && `joined ${when(m.joined)}`].filter(Boolean).join(' · ')),
      m.bio ? el('p', { class: 'intro' }, m.bio) : el('p', { class: 'quiet' }, u && u.id === id ? 'You have not written an intro yet.' : `${m.name.split(' ')[0]} has not written an intro yet.`),
      (m.link || m.linkedin) && el('p', { class: 'links' },
        m.link && el('a', { href: m.link, target: '_blank', rel: 'noopener noreferrer' }, m.link.replace(/^https?:\/\//, '').replace(/\/$/, '')),
        m.linkedin && el('a', { href: m.linkedin, target: '_blank', rel: 'noopener noreferrer' }, 'LinkedIn')),
      el('div', { class: 'row' },
        u && u.id === id && el('button', { class: 'btn solid', onclick: () => accountScreen() }, 'Edit my intro'),
        shared.length > 0 && el('button', { class: 'btn', onclick: () => { closeSheet(); L.setScope({ label: `shared by ${m.name}`, test: x => x.by === id }); } }, 'Show their assets on the canvas'),
        el('button', { class: 'btn', onclick: peopleScreen }, 'All members')),
      el('h3', {}, 'Shared assets', el('small', {}, String(shared.length))),
      shared.length ? el('div', { class: 'cards' }, shared.map(a => card(a))) : el('p', { class: 'quiet' }, 'Nothing shared yet.'),
      el('h3', {}, 'Discussions started', el('small', {}, String(threads.length))),
      threads.length ? el('div', { class: 'threads' }, threads.map(threadRow)) : el('p', { class: 'quiet' }, 'None yet.'));
  }

  /* ---------- discussions ---------- */
  const threadRow = t => el('button', { class: 'thread', onclick: () => threadScreen(t.id) },
    el('b', {}, t.title),
    el('span', { class: 'quiet' }, `${t.topic} · ${t.authorName} · ${when(t.last)} · ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}`));

  async function discussScreen(topic) {
    const all = await B.threads(), list = topic ? all.filter(t => t.topic === topic) : all;
    const tab = (label, value) => el('button', { 'aria-pressed': String((topic || '') === value), onclick: () => discussScreen(value) }, label);
    openSheet('Discuss',
      el('p', {}, 'Share ideas, ask for feedback, request assets you need, or show what you are working on.'),
      el('div', { class: 'row' }, el('button', { class: 'btn solid', onclick: () => newThreadScreen(topic) }, 'Start a discussion')),
      el('div', { class: 'tabs' }, tab('Everything', ''), B.topics.map(t => tab(t, t))),
      list.length ? el('div', { class: 'threads' }, list.map(threadRow))
                  : el('p', { class: 'quiet' }, topic ? `Nothing under ${topic} yet. Be the first.` : 'No discussions yet. Start the first one.'));
  }

  function newThreadScreen(topic) {
    const title = el('input', { type: 'text', maxlength: 120, placeholder: 'What is it about?' });
    const pick = el('select', {}, B.topics.map(t => el('option', { value: t, selected: t === topic }, t)));
    const text = el('textarea', { rows: 8, maxlength: 4000 });
    const err = el('p', { class: 'error', role: 'alert' });
    openSheet('New discussion',
      el('form', { onsubmit: async e => { e.preventDefault(); try { threadScreen(await B.postThread({ title: title.value, topic: pick.value, body: text.value })); } catch (x) { fail(err, x); } } },
        el('label', { class: 'field wide' }, el('span', {}, 'Title'), title),
        el('label', { class: 'field' }, el('span', {}, 'Topic'), pick),
        el('label', { class: 'field wide' }, el('span', {}, 'What would you like to say?'), text),
        err,
        el('div', { class: 'row' }, el('button', { class: 'btn solid', type: 'submit' }, 'Post'), el('button', { class: 'btn', type: 'button', onclick: () => discussScreen() }, 'Cancel'))));
  }

  async function threadScreen(id) {
    const u = await B.user(); let t;
    try { t = await B.thread(id); } catch { return discussScreen(); }
    const mine = a => u && (a === u.id || u.moderator || u.admin);
    const text = el('textarea', { rows: 4, maxlength: 4000, placeholder: 'Add to the discussion' });
    const err = el('p', { class: 'error', role: 'alert' });
    const post = (p, remove) => el('div', { class: 'post' },
      el('div', { class: 'quiet' }, nameLink(p.author, p.authorName), ` · ${when(p.created)}`,
        mine(p.author) && el('button', { class: 'name', onclick: remove }, 'Remove')),
      el('p', { class: 'intro' }, p.body));
    openSheet(t.title,
      el('p', { class: 'quiet' }, t.topic),
      post(t, async () => { await B.removeThread(t.id); discussScreen(); }),
      el('h3', {}, 'Replies', el('small', {}, String(t.posts.length))),
      t.posts.map(p => post(p, async () => { await B.removeReply(t.id, p.id); threadScreen(id); })),
      el('form', { onsubmit: async e => { e.preventDefault(); try { await B.reply(t.id, text.value); threadScreen(id); } catch (x) { fail(err, x); } } },
        el('label', { class: 'field wide' }, text), err,
        el('div', { class: 'row' }, el('button', { class: 'btn solid', type: 'submit' }, 'Reply'), el('button', { class: 'btn', type: 'button', onclick: () => discussScreen() }, 'All discussions'))));
  }

  $('open-people').onclick = () => peopleScreen();
  $('open-discuss').onclick = () => discussScreen();

  /* ---------- approved uploads join the canvas ---------- */
  const onCanvas = new Set();
  async function syncCanvas() {
    const approved = new Map((await B.assets()).filter(a => a.status === 'approved' && a.url).map(a => [a.id, a]));
    let changed = false;
    for (const id of onCanvas) changed = L.setGone(id, !approved.has(id)) || changed;
    for (const it of L.items) if (it.by && approved.has(it.id)) it.byName = approved.get(it.id).ownerName;
    const fresh = [...approved.values()].filter(a => !onCanvas.has(a.id)).map(a => {
      onCanvas.add(a.id);
      return { id: a.id, lib: 'Community', variant: '', cat: a.cat, name: a.name, file: a.url, thumb: a.url, w: a.w, h: a.h, bytes: a.bytes,
               hue: a.hue, lum: a.lum, hex: a.hex, by: a.owner, byName: a.ownerName, saveAs: `Community/${slug(a.cat)}/${slug(a.name)}.svg` };
    });
    if (fresh.length) L.add(fresh); else if (changed) L.refresh();
  }

  /* ---------- tray: credit and favourites ---------- */
  let favSet = new Set(), current = [];
  const byBtn = $('by'), favBtn = $('fav');
  function paintTray() {
    const one = current.length === 1 && current[0].by ? current[0] : null;
    byBtn.hidden = !one; if (one) byBtn.textContent = `By ${one.byName}`;
    const saved = current.length > 0 && current.every(it => favSet.has(it.id));
    favBtn.textContent = saved ? 'Saved' : 'Save'; favBtn.setAttribute('aria-pressed', saved);
  }
  document.addEventListener('library:selection', e => { current = e.detail; paintTray(); });
  byBtn.onclick = () => { const it = current[0]; if (it && it.by) personScreen(it.by); };
  favBtn.onclick = async () => {
    const ids = current.map(it => it.id); if (!ids.length) return;
    await B.setFavourite(ids, !ids.every(id => favSet.has(id)));
  };

  /* ---------- top bar ---------- */
  $('account').onclick = () => accountScreen();
  $('upload').onclick = () => uploadScreen();
  let libraryLoaded = false;
  async function refresh() {
    const u = await B.user();
    showGate(!u);
    // With a private library the built-in assets arrive only after sign-in, and leave with you.
    if (B.privateLibrary) {
      if (!u && libraryLoaded) return location.reload();
      if (u && !libraryLoaded) {
        libraryLoaded = true; $('count').textContent = 'Opening the library…';
        try { L.add(await B.library()); } catch (x) { libraryLoaded = false; $('count').textContent = x.message; }
      }
    }
    $('account').textContent = u ? u.name.split(' ')[0].slice(0, 14) : 'Account';
    const next = new Set(await B.favourites());
    favSet.clear(); next.forEach(id => favSet.add(id));   // keep the same Set: the favourites filter holds on to it
    await syncCanvas(); paintTray();
    document.documentElement.classList.remove('locked');   // the page stays blank until it knows whether you are a member
  }
  B.onChange(refresh);
  refresh();

  window.Community = { addFiles, cleanSVG, uploadScreen, accountScreen, reviewScreen, adminScreen, peopleScreen, personScreen, discussScreen, threadScreen };
})();
