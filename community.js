// Accounts, uploads, review and favourites, layered over the canvas.
// Talks to window.Backend (the account service) and window.Library (the canvas).
(() => {
  const B = window.Backend, L = window.Library;
  const $ = id => document.getElementById(id);
  let canUpload = false;              // the administrator always can; members only while uploads are open in Settings
  let MAX_BYTES = 2 * 1024 * 1024;   // the administrator can lower this in Settings
  const MAX_FILES = 40;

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
    (body.querySelector('.geo') ? sheet.querySelector('header button') :
      body.querySelector('input:not([type=file]):not([type=checkbox])') || sheet.querySelector('header button')).focus({ preventScroll:true });
  }
  function closeSheet() { sheet.classList.remove('show'); body.replaceChildren(); }
  addEventListener('keydown', e => { if (e.key === 'Escape' && sheet.classList.contains('show')) { e.stopPropagation(); closeSheet(); } }, true);
  const fail = (box, err) => { box.textContent = err && err.message ? err.message : String(err); };

  /* ---------- the login page: nobody sees the library without signing in ---------- */
  // This page only hides the library on screen. On the live site the files themselves must also
  // be served only to signed-in members, or anyone with a direct link could still fetch them.
  const YEARS = ['1st year', '2nd year', '3rd year', '4th year', '5th year', 'Postgraduate'];
  // the "who are you" questions, used when joining and again on the account screen
  let collegeFieldId = 0;
  let directory;
  const collegeDirectory = () => directory ||= fetch('./colleges.json?v=1')
    .then(r => { if (!r.ok) throw Error(); return r.json(); })
    .catch(() => { directory = null; return []; });
  function universityField(input, label, invitation) {
    const id = 'university-' + ++collegeFieldId;
    const list = el('div', { id, role:'listbox', 'aria-label':'Matching universities', class:'universities', hidden:true });
    input.id = id + '-input';
    input.setAttribute('role','combobox');
    input.setAttribute('aria-autocomplete','list');
    input.setAttribute('aria-controls',id);
    let timer, revision = 0, active = -1;
    const close = () => {
      clearTimeout(timer);
      revision++;
      active = -1;
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute('aria-expanded','false');
      input.removeAttribute('aria-activedescendant');
    };
    const choose = text => { input.value = text; input.focus(); close(); };
    function search() {
      close();
      const term = input.value.trim().replace(/\s+/g,' ');
      const request = revision;
      timer = setTimeout(async () => {
        const [schools, existing] = await Promise.all([collegeDirectory(),
          term.length < 2 ? [] : B.universities(term, invitation()).catch(()=>[])]);
        const q = term.toLowerCase();
        const unique = new Map();
        for (const name of [...existing, ...schools]) {
          const key = name.toLowerCase();
          if (key.includes(q) || (q==='lpu' && key==='lovely professional university')) unique.set(key,name);
        }
        const names = [...unique.values()].sort((a,b) =>
          Number(b.toLowerCase().startsWith(q))-Number(a.toLowerCase().startsWith(q)));
        if (request !== revision || document.activeElement !== input || !names?.length) return;
        names.forEach((name, i) => list.append(el('div', {
          role:'option', id:id + '-' + i, 'aria-selected':'false',
          onmousedown:e => e.preventDefault(), onclick:() => choose(name)
        }, name)));
        list.hidden = false;
        input.setAttribute('aria-expanded','true');
      }, term ? 150 : 0);
    }
    input.addEventListener('input', search);
    input.addEventListener('focus', search);
    input.addEventListener('blur', close);
    input.addEventListener('click', () => { if (list.hidden) search(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        if (!list.hidden) { e.preventDefault(); e.stopPropagation(); }
        return close();
      }
      if (list.hidden) return;
      const items = list.children;
      if (e.key === 'Enter' && active >= 0) { e.preventDefault(); return choose(items[active].textContent); }
      if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      if (active >= 0) items[active].setAttribute('aria-selected','false');
      active = e.key === 'ArrowDown' ? (active+1)%items.length : (active <= 0 ? items.length-1 : active-1);
      items[active].setAttribute('aria-selected','true');
      input.setAttribute('aria-activedescendant',items[active].id);
      items[active].scrollIntoView({block:'nearest'});
    });
    close();
    return el('div',{class:'field'},el('label',{for:input.id},label),input,list);
  }
  function whoFields(v = {}, invitation = () => '', own = true) {
    const name = el('input', { type: 'text', name: 'name', autocomplete: 'name', maxlength: 60, value: v.name || '' });
    const role = el('select', { name: 'role' }, el('option', { value: '' }, 'Choose one'), B.roles.map(r => el('option', { value: r, selected: v.role === r }, r === 'Other' ? 'Something else' : r)));
    const year = el('select', { name: 'year' }, el('option', { value: '' }, 'Choose your year'), YEARS.map(y => el('option', { value: y, selected: v.year === y }, y)));
    const college = el('input', { type: 'text', name: 'college', autocomplete: 'off', maxlength: 160, required:true,
      placeholder:'Search or enter your college', value: v.college || '' });
    const studios = el('textarea', { name:'studios', rows:2, maxlength:400, placeholder:'One office or studio per line' }, v.studios || '');
    const yearRow = el('label', { class: 'field' }, el('span', {}, 'Which year are you in?'), year);
    const collegeLabel = el('span',{},'College or university (required)');
    const sync = () => { yearRow.hidden = role.value !== 'Architecture student'; };
    role.addEventListener('change', sync); sync();
    return { nodes: [
      el('label', { class: 'field' }, el('span', {}, 'Your name'), name),
      el('label', { class: 'field' }, el('span', {}, 'Are you an architect or an architecture student?'), role),
      yearRow,
      universityField(college, collegeLabel, invitation),
      own && el('label',{class:'field'},el('span',{},'Offices or studios where you’ve worked or interned (optional)'),studios,
        el('small',{},'Private to your account.'))],
      college, sync,
      read: () => ({ name: name.value, role: role.value, year: year.value, college: college.value.trim().replace(/\s+/g,' '),
        ...(own ? { studios:studios.value.trim() } : {}) }) };
  }

  // Keep invitations out of HTTP request URLs and email confirmation redirects.
  let incoming = new URLSearchParams(location.hash.slice(1)).get('join') || '';
  let senderName = '';
  window.addEventListener('hashchange', () => {
    if (location.hash.startsWith('#join=')) location.reload();
  });
  if (incoming) history.replaceState(null, '', location.pathname + location.search);
  const gEmail = el('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, placeholder: 'you@example.com' });
  const gPass = el('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
  const gPassLabel = el('span');
  const gCode = el('input', { type: 'text', name: 'invite', autocomplete: 'off', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', maxlength: 64 });
  const gErr = el('p', { class: 'error', role: 'alert' }), gNote = el('p', { class: 'notice', role: 'status' });
  const gWho = whoFields({}, () => incoming || gCode.value);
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
    gWho.college.disabled = !on;
    gWho.sync();
    joining = on; gJoinOnly.hidden = !on; gAlt.hidden = on; gErr.textContent = '';
    tabIn.setAttribute('aria-pressed', !on); tabJoin.setAttribute('aria-pressed', on);
    gIntro.textContent = on ? 'Joining is by invitation. Enter the code a member gave you and tell us a little about yourself.' : 'This library is for members. Sign in with your email and password.';
    gPassLabel.textContent = on ? `Choose a password, ${B.minPassword} characters or more` : 'Password';
    gPass.setAttribute('autocomplete', on ? 'new-password' : 'current-password');
    gSubmit.textContent = on ? 'Join' : 'Sign in';
    gCode.parentElement.hidden = !!incoming;
    if (on && incoming) {
      gIntro.replaceChildren(el('strong', {}, senderName ? senderName + ' invited you to join CSDV.' : 'You’re invited to CSDV.'),
        ' ', /^group:/i.test(incoming)
        ? 'The first 300 registrations through this link receive founding membership and 10 personal invites each.'
        : 'Create your account to explore the library and meet other members.');
    }
  }
  const gForm = el('form', { onsubmit: e => {
    e.preventDefault();
    attempt(async () => {
      if (!joining) return B.signIn(gEmail.value, gPass.value);
      const r = await B.join(gEmail.value, gPass.value, incoming || gCode.value, gWho.read());
      incoming = '';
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
  setJoining(!!incoming);
  if (incoming && B.validateInvite) {
    const original = incoming;
    B.validateInvite(original).then(sender => {
      if (original !== incoming || !sender?.name) return;
      senderName = sender.name;
      if (joining) setJoining(true);
    }).catch(error => {
      if (original !== incoming) return;
      incoming = '';
      if (joining) { setJoining(false); fail(gErr, error); }
    });
  }
  document.body.insertBefore(gate, note.isConnected ? note : null);
  function showGate(on) {
    if (gate.classList.contains('show') === on) return;
    gate.classList.toggle('show', on);
    if (on) { closeSheet(); if (!incoming) gEmail.focus(); } else { incoming = ''; gForm.reset(); setJoining(false); gNote.textContent = ''; }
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
    const seat = B.foundingSeat && await B.foundingSeat().catch(() => null);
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
      seat && el('p', {}, 'Founding member #' + String(seat).padStart(3,'0')),
      el('p', { class: 'quiet' }, [u.email, about(u)].filter(Boolean).join(' · ')),
      el('div', { class: 'row' },
        canUpload && el('button', { class: 'btn solid', onclick: uploadScreen }, 'Upload assets'),
        u.admin && el('button', { class: 'btn', onclick: adminScreen }, 'Admin panel'),
        reviewer && el('button', { class: 'btn', onclick: reviewScreen }, `Review uploads (${waiting})`),
        el('button', { class: 'btn', disabled: !favs.length, onclick: () => { closeSheet(); L.setScope({ label: 'in your favourites', test: it => favSet.has(it.id) }); } }, `Show my favourites (${favs.length})`),
        el('button', { class: 'btn', onclick: () => B.signOut() }, 'Sign out')),
      el('h3', {}, 'Your invites', el('small', {}, `${left} of ${invites.length} left`)),
      el('p', {}, 'Each link works once. Send a different link to each person. Links stay available until someone joins.'),
      el('div', { class: 'invites' }, invites.map((i, index) => {
        return el('div', { class: 'invite' + (i.usedBy ? ' used' : '') }, el('strong', {}, 'Invite ' + (index + 1)),
          i.usedBy ? el('span', {}, `Used by ${i.usedBy}`) : shareInvite(i.code, u.name));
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
      (canUpload || mine.length > 0) && el('h3', {}, 'Your uploads', el('small', {}, String(mine.length))),
      mine.length
        ? el('div', { class: 'cards' }, mine.map(a => card(a,
            el('span', { class: 'status ' + a.status }, statusWord[a.status]),
            a.status === 'rejected' && a.reason && el('span', { class: 'why' }, `Reviewer’s note: ${a.reason}`),
            el('div', { class: 'row' }, el('button', { class: 'btn', onclick: async () => { await B.remove(a.id); accountScreen(); } }, 'Remove')))))
        : canUpload && el('p', { class: 'quiet' }, 'Nothing yet. Upload an SVG and it joins the library once a reviewer approves it.'),
      B.preview && [el('h3', {}, 'Preview controls'), el('div', { class: 'row' }, erase)]);
  }

  /* ---------- admin panel ---------- */
  const twoClick = (label, sure, run) => {   // destructive buttons ask once more before acting
    let armed = false;
    const b = el('button', { class: 'btn', onclick: async () => { if (!armed) { armed = true; b.textContent = sure; return; } b.disabled = true; await run(); } }, label);
    return b;
  };
  const saveFile = (text, name, type) => { const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  const ADMIN_TABS = ['Overview', 'Colleges', 'India map', 'Members', 'Content', 'Settings', 'Activity'];

  async function adminScreen(tab, filters = {}) {
    tab = ADMIN_TABS.includes(tab) ? tab : 'Overview';
    const u = await B.user(); if (!u || !u.admin) return accountScreen();
    const tabs = el('div', { class: 'tabs' }, ADMIN_TABS.map(t => el('button', { 'aria-pressed': String(t === tab), onclick: () => adminScreen(t) }, t)));
    const back = el('div', { class: 'row', style: 'margin-top:34px' }, el('button', { class: 'btn', onclick: () => accountScreen() }, 'Back to my account'));
    const err = el('p', { class: 'error', role: 'alert' });
    const guard = fn => async (...a) => { try { await fn(...a); } catch (x) { fail(err, x); err.scrollIntoView({ block: 'center' }); } };
    let parts;
    try { parts = await ({ Overview: adminOverview, Colleges: adminColleges, 'India map':adminMap, Members: adminMembers, Content: adminContent, Settings: adminSettings, Activity: adminActivity })[tab](u, guard, filters); }
    catch (x) { parts = [el('p', { class: 'error' }, /function|relation|column|schema cache/i.test(x.message) ? 'This part needs the latest database script (schema-5-admin-controls.sql) to be run in Supabase first.' : x.message)]; }
    openSheet('Admin', tabs, err, parts, back);
  }

  async function adminOverview() {
    const st = await B.stats(), all = await B.assets();
    const waiting = all.filter(a => a.status === 'pending').length;
    let reports = 0; try { reports = (await B.reports()).length; } catch {}
    const row = (label, v) => el('tr', {}, el('td', {}, label), el('td', {}, String(v.d7)), el('td', {}, String(v.d30)), el('td', {}, String(v.all)));
    const byKey = new Map(L.items.map(i => [i.id, i]));
    return [
      el('div', { class: 'row' },
        el('button', { class: 'btn solid', onclick: reviewScreen }, `Review uploads (${waiting})`),
        el('button', { class: 'btn', onclick: reviewScreen }, `Open reports (${reports})`)),
      el('h3', {}, 'Activity'),
      el('div', { class: 'table' }, el('table', { class: 'numbers' },
        el('thead', {}, el('tr', {}, ['', 'Last 7 days', 'Last 30 days', 'All time'].map(h => el('th', {}, h)))),
        el('tbody', {}, row('New members', st.members), row('Uploads', st.uploads), row('Downloads', st.downloads), row('Posts and replies', st.posts)))),
      el('h3', {}, 'Most downloaded'),
      st.top.length
        ? el('ol', { class: 'ranked' }, st.top.map(t => { const it = byKey.get(t.key); return el('li', {}, el('b', {}, it ? it.name : t.key), it && el('span', { class: 'quiet' }, ` ${it.cat}, ${it.col}`), el('span', { class: 'n' }, `${t.n} ${t.n === 1 ? 'download' : 'downloads'}`)); }))
        : el('p', { class: 'quiet' }, 'No downloads recorded yet.')];
  }

  const cleanCollege = value => (value || '').trim().replace(/\s+/g, ' ');
  const collegeName = m => /^l\.?p\.?u\.?$/i.test(cleanCollege(m.college)) ? 'Lovely Professional University' : cleanCollege(m.college);
  const collegeKey = m => collegeName(m) ? 'name:' + collegeName(m).toLowerCase() : '__missing__';
  function collegeGroups(members) {
    const groups = new Map(), since = Date.now() - 30 * 86400000;
    for (const m of members) {
      const key = collegeKey(m);
      if (!groups.has(key)) groups.set(key, {key, name:collegeName(m) || 'Not provided', count:0, recent:0, hasCollege:false});
      const group = groups.get(key);
      const label = collegeName(m);
      if (label && label < group.name) group.name = label;
      group.count++;
      if (m.joined >= since) group.recent++;
      if (!m.legacyPractice && label) group.hasCollege = true;
    }
    return [...groups.values()].sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  async function adminMap() {
    const [{renderMap}, members, locations] = await Promise.all([
      import('./college-map.js?v=2'), B.members(), B.collegeLocations()
    ]);
    return [await renderMap(el, collegeGroups(members), locations,
      (key,city)=>B.placeCollege(key,city), college=>adminScreen('Members',{college}))];
  }

  async function adminColleges() {
    const members = await B.members(), groups = collegeGroups(members);
    const colleges = groups.filter(g => g.hasCollege && g.key !== '__missing__');
    const other = groups.filter(g => !g.hasCollege && g.key !== '__missing__');
    const missing = groups.find(g => g.key === '__missing__');
    const find = el('input', {type:'text', placeholder:'Search colleges or practices', 'aria-label':'Search colleges or practices'});
    const results = el('div', {class:'college-results'});
    function render() {
      const term = cleanCollege(find.value).toLowerCase();
      results.replaceChildren();
      for (const [title,items] of [['Colleges and universities',colleges],['Other colleges or practices',other],['No college listed',missing ? [missing] : []]]) {
        const matches = items.filter(g => g.name.toLowerCase().includes(term));
        if (!matches.length) continue;
        const max = items[0].count;
        results.append(el('h3', {}, title),
          el('div', {class:'college-line quiet'}, el('span',{},'Name'), el('span',{},'Last 30 days'), el('span',{},'Total')),
          ...matches.map(g => el('button', {class:'college-line', onclick:()=>adminScreen('Members',{college:g.key})},
            el('span', {}, g.name, el('i',{style:'width:' + (100*g.count/max) + '%'})),
            el('span', {}, String(g.recent)), el('strong', {}, String(g.count)))));
      }
      if (!results.childElementCount) results.append(el('p',{},'No matching colleges or practices.'));
    }
    find.addEventListener('input',render);
    render();
    return [
      el('div', {class:'stats'},
        el('div',{},el('b',{},String(colleges.length)),'colleges represented'),
        el('div',{},el('b',{},String(members.length)),'total members'),
        el('div',{},el('b',{},String(missing?.count || 0)),'no college listed')),
      el('p',{class:'quiet'},'Select a name to see its members. Counts use current profiles, including suspended accounts. Older entries that may refer to a practice are listed separately.'),
      el('label',{class:'field'},find), results];
  }

  async function adminMembers(u, guard, filters) {
    const members = await B.members();
    const groups = collegeGroups(members).sort((a,b)=>a.name.localeCompare(b.name));
    const college = el('select', {'aria-label':'Filter by college'},
      el('option',{value:''},'All members'),
      groups.map(g=>el('option',{value:g.key, selected:g.key===filters.college},g.name + ' (' + g.count + ')')));
    const current = () => ({college:college.value, query:find.value});
    const redo = () => adminScreen('Members',current());
    const set = (m, change) => guard(async () => { await B.setMember(m.id, change); redo(); });
    const cell = (...kids) => el('td', {}, kids);
    const find = el('input', { type: 'text', placeholder: 'Find a member by name, email or college', 'aria-label': 'Find a member' });
    const rows = members.map(m => {
      const tr = el('tr', { class: m.suspended ? 'suspended' : '' },
        cell(nameLink(m.id, m.name), el('div', { class: 'quiet' }, m.email)),
        cell(m.role === 'Other' ? 'Something else' : m.role, (m.year || m.college) && el('div', { class: 'quiet' }, [m.year, m.college].filter(Boolean).join(', '))),
        cell(when(m.joined), el('div', { class: 'quiet' }, m.invitedBy ? `Invited by ${m.invitedBy}` : 'Founder')),
        cell(`${m.uploads} ${m.uploads === 1 ? 'upload' : 'uploads'}`, el('div', { class: 'quiet' }, `${m.invitesUsed} of ${m.invitesTotal} invites used`)),
        cell(el('div', { class: 'row' },
          m.admin ? el('span', { class: 'status approved' }, 'Administrator')
                  : el('button', { class: 'btn', onclick: set(m, { moderator: !m.moderator }) }, m.moderator ? 'Remove as reviewer' : 'Make reviewer'),
          el('button', { class: 'btn', onclick: () => editMemberScreen(m, redo) }, 'Edit'),
          el('button', { class: 'btn', onclick: set(m, { moreInvites: 10 }) }, '10 more invites'),
          m.invitesTotal > m.invitesUsed && twoClick('Revoke unused invites', `Revoke ${m.invitesTotal - m.invitesUsed} codes?`, guard(async () => { await B.revokeInvites(m.id); redo(); })),
          !m.admin && el('button', { class: 'btn', onclick: set(m, { suspended: !m.suspended }) }, m.suspended ? 'Restore' : 'Suspend'),
          !m.admin && twoClick('Remove', 'Delete account and all their content?', guard(async () => { await B.removeMember(m.id); redo(); })))));
      tr.dataset.find = `${m.name} ${m.email} ${m.college} ${m.role} ${m.year}`.toLowerCase();
      return tr;
    });
    find.value = filters.query || '';
    const count = el('p',{class:'quiet',role:'status'});
    const visible = () => members.filter((m,i)=>!rows[i].hidden);

    // who invited whom
    const kids = new Map(); for (const m of members) { const k = m.invitedById || ''; (kids.get(k) || kids.set(k, []).get(k)).push(m); }
    const known = new Set(members.map(m => m.id));
    const branch = m => el('li', { class: m.suspended ? 'suspended' : '' }, nameLink(m.id, m.name), el('span', { class: 'quiet' }, ` ${when(m.joined)}`),
      kids.has(m.id) && el('ul', {}, kids.get(m.id).map(branch)));
    const roots = members.filter(m => !m.invitedById || !known.has(m.invitedById));

    const csv = () => {
      const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
      const head = ['Name', 'Email', 'Role', 'Year', 'College', 'Joined', 'Invited by', 'Uploads', 'Invites used', 'Invites total', 'Reviewer', 'Administrator', 'Suspended'];
      const lines = visible().map(m => [m.name, m.email, m.role, m.year, m.college, m.joined ? new Date(m.joined).toISOString().slice(0, 10) : '', m.invitedBy, m.uploads, m.invitesUsed, m.invitesTotal, m.moderator ? 'yes' : '', m.admin ? 'yes' : '', m.suspended ? 'yes' : ''].map(q).join(','));
      saveFile('\ufeff' + [head.map(q).join(','), ...lines].join('\r\n'), 'members.csv', 'text/csv');
    };
    let emails = [];
    const download = el('button',{class:'btn',onclick:csv},'Export results');
    const copy = el('button', { class:'btn', onclick:async () => {
      try { await navigator.clipboard.writeText(emails.join(', ')); copy.textContent='Copied'; }
      catch { copy.textContent='Could not copy'; }
      setTimeout(()=>{copy.textContent='Copy emails';},1400);
    } }, 'Copy emails');
    const email = el('a',{class:'btn'},'Email results');
    const reset = el('button',{class:'btn',onclick:()=>{college.value=''; find.value=''; apply();}},'Clear filters');
    const tree = el('div',{},el('h3',{},'Who invited whom'),el('ul',{class:'tree'},roots.map(branch)));
    function apply() {
      const term = cleanCollege(find.value).toLowerCase();
      rows.forEach((r,i) => {
        r.hidden = (!!college.value && collegeKey(members[i]) !== college.value) || !cleanCollege(r.dataset.find).includes(term);
      });
      const matches = visible();
      count.textContent = matches.length + ' of ' + members.length + ' members shown';
      emails = matches.filter(m=>!m.suspended && m.email).map(m=>m.email);
      download.disabled = !matches.length;
      copy.disabled = !emails.length;
      email.hidden = !emails.length;
      email.href = 'mailto:?bcc=' + encodeURIComponent(emails.join(','));
      tree.hidden = !!(college.value || term);
      reset.disabled = !tree.hidden;
    }
    college.addEventListener('change',apply);
    find.addEventListener('input',apply);
    apply();

    return [
      el('div', { class: 'stats' },
        el('div', {}, el('b', {}, String(members.length)), 'members'),
        el('div', {}, el('b', {}, String(members.filter(m => m.role === 'Architect').length)), 'architects'),
        el('div', {}, el('b', {}, String(members.filter(m => m.role === 'Architecture student').length)), 'students')),
      el('div',{class:'member-filters'},
        el('label',{class:'field'},el('span',{},'College or practice'),college),
        el('label',{class:'field'},el('span',{},'Search within results'),find),reset),
      count, el('div',{class:'row'},download,copy,email),
      el('p',{class:'quiet'},'Export includes the members shown. Email actions exclude suspended accounts and use Bcc in your email app.'),
      el('div', { class: 'table' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Member', 'Who they are', 'Joined', 'Activity', ''].map(h => el('th', {}, h)))),
        el('tbody', {}, rows))),
      tree];
  }

  function editMemberScreen(m, back) {
    const who = whoFields(m, undefined, false), err = el('p', { class: 'error', role: 'alert' });
    openSheet(m.name,
      el('p', { class: 'quiet' }, m.email),
      el('form', { onsubmit: async e => { e.preventDefault(); try { await B.editMember(m.id, who.read()); back(); } catch (x) { fail(err, x); } } },
        who.nodes, err,
        el('div', { class: 'row' }, el('button', { class: 'btn solid', type: 'submit' }, 'Save'), el('button', { class: 'btn', type: 'button', onclick: back }, 'Cancel'))));
  }

  async function adminContent(u, guard) {
    const all = await B.assets(), waiting = all.filter(a => a.status === 'pending').length;
    let reports = 0; try { reports = (await B.reports()).length; } catch {}
    const cats = new Map(); for (const a of all) cats.set(a.cat, (cats.get(a.cat) || 0) + 1);
    const feat = await B.featured(), byKey = new Map(L.items.map(i => [i.id, i]));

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

    return [
      el('div', { class: 'row' },
        el('button', { class: 'btn solid', onclick: reviewScreen }, `Review uploads (${waiting})`),
        el('button', { class: 'btn', onclick: reviewScreen }, `Open reports (${reports})`)),
      el('h3', {}, 'Community categories', el('small', {}, String(cats.size))),
      el('p', {}, 'Rename a category, or type the name of another one to merge the two. The built-in libraries keep their own categories.'),
      cats.size ? el('div', { class: 'files' }, [...cats].sort().map(([cat, n]) => {
        const to = el('input', { type: 'text', value: cat, maxlength: 60, 'aria-label': `New name for ${cat}` });
        return el('div', { class: 'file slim' }, el('div', {}, el('b', {}, cat), el('div', { class: 'note' }, `${n} ${n === 1 ? 'asset' : 'assets'}`)), to,
          el('button', { class: 'btn', onclick: guard(async () => { if (to.value.trim() && to.value.trim() !== cat) { await B.renameCategory(cat, to.value); adminScreen('Content'); } }) }, 'Rename'));
      })) : el('p', { class: 'quiet' }, 'No community uploads yet.'),
      el('h3', {}, 'Featured assets', el('small', {}, String(feat.length))),
      el('p', {}, 'To feature an asset, select it on the canvas and press Feature. Members find them under Featured.'),
      feat.length ? el('div', { class: 'files' }, feat.map(k => { const it = byKey.get(k); return el('div', { class: 'file slim' },
        el('div', {}, el('b', {}, it ? it.name : k), it && el('div', { class: 'note' }, `${it.cat}, ${it.col}`)), el('span'),
        el('button', { class: 'btn', onclick: guard(async () => { await B.setFeatured(k, false); adminScreen('Content'); }) }, 'Stop featuring')); }))
        : el('p', { class: 'quiet' }, 'Nothing is featured yet.'),
      ...(canPublish ? [
        el('h3', {}, 'Private library'),
        el('p', {}, B.privateLibrary
          ? 'Members are being served the built-in assets from private storage. Publish again after adding or changing assets.'
          : 'Copy the built-in assets into private storage, so that only signed-in members can download them.'),
        el('div', { class: 'row' }, publish), pubNote] : [])];
  }

  function shareInvite(code, name) {
    const url = location.origin + location.pathname + '#join=' + encodeURIComponent(code);
    const message = name + ' invited you to join CSDV, a private architecture community with 800+ assets. ' + (code.startsWith('group:')
      ? 'The first 300 members through this link get 10 personal invites each. Please keep this link in the group.'
      : 'This personal link works once.');
    const copy = el('button', { type:'button', class:'btn', onclick:async () => {
      try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; }
      catch { window.prompt('Copy your invite link',url); }
      setTimeout(() => { copy.textContent = 'Copy link'; },1800);
    } }, 'Copy link');
    const wa = el('button', { type:'button', class:'btn solid', onclick:() =>
      window.open('https://wa.me/?text=' + encodeURIComponent(message + '\n' + url), '_blank', 'noopener,noreferrer')
    }, 'WhatsApp');
    return el('div', { class:'share-invite' }, wa, copy);
  }
  function foundingPanel(name) {
    const panel = el('section', { class:'founding-panel' }, 'Checking founding access…');
    async function update(action) {
      panel.replaceChildren('Checking founding access…');
      try {
        const a = await B.foundingAdmin(action);
        const full = a.claimed >= 300;
        panel.replaceChildren(el('h3', {}, 'Founding access'),
          el('p', {}, a.claimed + ' of 300 places claimed · ' + (full ? 'Full' : a.enabled ? 'Enabled' : 'Paused')),
          el('p', {class:'quiet'}, 'Each registration gets 10 invites. Anyone with the group link can use it. Replacing it keeps the current count. Pausing all signups also pauses this link.'));
        if (full) return;
        if (a.enabled) panel.append(shareInvite('group:' + a.token, name));
        panel.append(el('div',{class:'row'},
          el('button',{type:'button',class:'btn',onclick:()=>update(a.enabled?'pause':'resume')}, a.enabled?'Pause link':'Resume link'),
          el('button',{type:'button',class:'btn',onclick:()=>{
            if (confirm('Invalidate the existing group link and create a new one?')) update('rotate');
          }},'Replace link')));
      } catch { panel.replaceChildren('Could not load founding access. Reopen Settings to retry.'); }
    }
    update('status');
    return panel;
  }
  async function adminSettings(u, guard) {
    const s = await B.settings();
    const name = el('input', { type: 'text', value: s.siteName, maxlength: 40 });
    const each = el('input', { type: 'text', inputmode: 'numeric', value: s.invitesEach });
    const size = el('input', { type: 'text', inputmode: 'numeric', value: s.maxUploadKb });
    const paused = el('input', { type: 'checkbox', checked: s.signupsPaused });
    const uploads = el('input', { type: 'checkbox', checked: !s.uploadsPaused });
    const news = el('textarea', { rows: 3, maxlength: 300, placeholder: 'Leave empty for no banner' }, s.announcement);
    const done = el('p', { class: 'notice', role: 'status' });
    return [
      ...(u.admin && B.foundingAdmin ? [foundingPanel(u.name)] : []),
      el('form', { onsubmit: guard(async e => {
        e.preventDefault(); done.textContent = '';
        await B.saveSettings({ siteName: name.value, invitesEach: each.value, maxUploadKb: size.value, signupsPaused: paused.checked, uploadsPaused: !uploads.checked, announcement: news.value });
        done.textContent = 'Saved.';
      }) },
        el('h3', { style: 'margin-top:0' }, 'The site'),
        el('label', { class: 'field' }, el('span', {}, 'Name, shown on the login page and at the top of the library'), name),
        el('label', { class: 'field wide' }, el('span', {}, 'Announcement, shown to every member as a banner until they close it'), news),
        el('h3', {}, 'Joining'),
        el('label', { class: 'field' }, el('span', {}, 'Invite codes given to each new member (0 to 100)'), each),
        el('label', { class: 'check' }, paused, el('span', {}, 'Pause joining. Existing members can still sign in, but invite codes stop working until you switch this off.')),
        el('h3', {}, 'Uploads'),
        el('label', { class: 'check' }, uploads, el('span', {}, 'Let members upload. While this is off, only you can add assets. Assets already in the library stay.')),
        el('label', { class: 'field' }, el('span', {}, 'Largest SVG a member can upload, in KB (50 to 2048)'), size),
        done,
        el('div', { class: 'row' }, el('button', { class: 'btn solid', type: 'submit' }, 'Save settings'))),
      !B.preview && el('p', { class: 'quiet' }, 'The name on sign-in emails is set separately, in Supabase under Authentication, Emails, SMTP Settings.')];
  }

  async function adminActivity() {
    const log = await B.activity();
    return [
      el('p', {}, 'Every action taken by you and your reviewers, newest first. Entries cannot be edited or deleted.'),
      log.length ? el('div', { class: 'threads' }, log.map(l => el('div', { class: 'thread plain' },
        el('b', {}, l.action), el('span', { class: 'quiet' }, [l.detail, l.actorName, new Date(l.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(' · ')))))
        : el('p', { class: 'quiet' }, 'Nothing recorded yet.')];
  }

  /* ---------- upload ---------- */
  let draft = [];   // files chosen but not yet sent
  let lastCat = '';

  async function addFiles(files) {
    if (!canUpload) return draft;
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
    if (!canUpload) return openSheet('Upload', el('p', {}, 'Uploads are closed for now.'));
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

  /* ---------- review: uploads and reports ---------- */
  async function reviewScreen() {
    const u = await B.user(); if (!u || !(u.moderator || u.admin)) return accountScreen();
    const all = await B.assets(), waiting = all.filter(a => a.status === 'pending'), live = all.filter(a => a.status === 'approved');
    let reports = []; try { reports = await B.reports(); } catch {}
    const err = el('p', { class: 'error', role: 'alert' });
    const guard = fn => async () => { try { await fn(); reviewScreen(); } catch (x) { fail(err, x); err.scrollIntoView({ block: 'center' }); } };
    const cats = el('datalist', { id: 'cat-list' }, L.categories().map(c => el('option', { value: c })));

    const pendingCard = a => {
      const name = el('input', { type: 'text', value: a.name, maxlength: 80, 'aria-label': 'Name' });
      const cat = el('input', { type: 'text', value: a.cat, maxlength: 60, list: 'cat-list', 'aria-label': 'Category' });
      const why = el('input', { type: 'text', maxlength: 300, placeholder: 'Reason, if rejecting', 'aria-label': 'Reason for rejecting' });
      return el('div', { class: 'card' },
        el('img', { src: a.url, alt: '', loading: 'lazy' }),
        name, cat, el('span', {}, `From ${a.ownerName}, ${kb(a.bytes)}`), why,
        el('div', { class: 'row' },
          el('button', { class: 'btn solid', onclick: guard(async () => { if (name.value.trim() !== a.name || cat.value.trim() !== a.cat) await B.editAsset(a.id, { name: name.value, cat: cat.value }); await B.review(a.id, 'approved'); }) }, 'Approve'),
          el('button', { class: 'btn', onclick: guard(() => B.review(a.id, 'rejected', why.value)) }, 'Reject')));
    };
    const liveCard = a => {
      const why = el('input', { type: 'text', maxlength: 300, placeholder: 'Reason, if taking down', 'aria-label': 'Reason for taking down' });
      return card(a, el('span', {}, `From ${a.ownerName}`), why,
        el('div', { class: 'row' }, el('button', { class: 'btn', onclick: guard(() => B.review(a.id, 'rejected', why.value)) }, 'Take down')));
    };
    const open = r => () => {
      if (r.kind === 'asset') { closeSheet(); L.setScope({ label: 'reported asset', test: it => it.id === r.target }); }
      else threadScreen(r.kind === 'reply' ? r.target.split('/')[0] : r.target);
    };

    openSheet('Review', cats, err,
      el('h3', { style: 'margin-top:0' }, 'Reports', el('small', {}, String(reports.length))),
      reports.length
        ? el('div', { class: 'threads' }, reports.map(r => el('div', { class: 'thread plain' },
            el('b', {}, r.label || r.target),
            el('span', { class: 'quiet' }, `${r.kind === 'asset' ? 'Asset' : r.kind === 'thread' ? 'Discussion' : 'Reply'} · reported by ${r.reporterName} · ${when(r.created)}`),
            el('p', { class: 'intro' }, r.reason),
            el('div', { class: 'row' }, el('button', { class: 'btn', onclick: open(r) }, 'Open it'), el('button', { class: 'btn', onclick: guard(() => B.resolveReport(r.id)) }, 'Mark as dealt with')))))
        : el('p', { class: 'quiet' }, 'No open reports.'),
      el('h3', {}, 'Waiting', el('small', {}, String(waiting.length))),
      waiting.length ? el('div', { class: 'cards edit' }, waiting.map(pendingCard)) : el('p', { class: 'quiet' }, 'Nothing is waiting for review.'),
      el('h3', {}, 'In the library', el('small', {}, String(live.length))),
      live.length ? el('div', { class: 'cards edit' }, live.map(liveCard)) : el('p', { class: 'quiet' }, 'No community assets are in the library yet.'),
      el('div', { class: 'row', style: 'margin-top:34px' }, u.admin && el('button', { class: 'btn', onclick: () => adminScreen() }, 'Admin panel'), el('button', { class: 'btn', onclick: () => accountScreen() }, 'Back to my account')));
  }

  // a member telling the reviewers that something is wrong
  function reportScreen(what, back) {
    const text = el('textarea', { rows: 4, maxlength: 500, placeholder: 'For example: this is not their own work, or it is offensive.' });
    const err = el('p', { class: 'error', role: 'alert' });
    openSheet('Report',
      el('p', {}, 'You are reporting: ', el('b', {}, what.label)),
      el('form', { onsubmit: async e => { e.preventDefault(); try { await B.report({ ...what, reason: text.value }); openSheet('Report', el('p', {}, 'Thank you. A reviewer will take a look.'), el('div', { class: 'row' }, el('button', { class: 'btn', onclick: back }, 'Done'))); } catch (x) { fail(err, x); } } },
        el('label', { class: 'field wide' }, el('span', {}, 'What is wrong with it?'), text), err,
        el('div', { class: 'row' }, el('button', { class: 'btn solid', type: 'submit' }, 'Send report'), el('button', { class: 'btn', type: 'button', onclick: back }, 'Cancel'))));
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
    el('span', { class: 'quiet' }, `${t.pinned ? 'Pinned · ' : ''}${t.topic} · ${t.authorName} · ${when(t.last)} · ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}`));

  async function discussScreen(topic) {
    const all = (await B.threads()).sort((x, y) => (y.pinned - x.pinned) || (y.last - x.last)), list = topic ? all.filter(t => t.topic === topic) : all;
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
    const reviewer = u && (u.moderator || u.admin);
    const post = (p, remove, what) => el('div', { class: 'post' },
      el('div', { class: 'quiet' }, nameLink(p.author, p.authorName), ` · ${when(p.created)}`,
        mine(p.author) && el('button', { class: 'name', onclick: remove }, 'Remove'),
        u && p.author !== u.id && el('button', { class: 'name', onclick: () => reportScreen(what, () => threadScreen(id)) }, 'Report')),
      el('p', { class: 'intro' }, p.body));
    openSheet(t.title,
      el('p', { class: 'quiet' }, t.pinned ? `Pinned · ${t.topic}` : t.topic),
      reviewer && el('div', { class: 'row' }, el('button', { class: 'btn', onclick: async () => { try { await B.pinThread(t.id, !t.pinned); threadScreen(id); } catch (x) { fail(err, x); } } }, t.pinned ? 'Unpin' : 'Pin to the top')),
      post(t, async () => { await B.removeThread(t.id); discussScreen(); }, { kind: 'thread', target: t.id, label: t.title }),
      el('h3', {}, 'Replies', el('small', {}, String(t.posts.length))),
      t.posts.map(p => post(p, async () => { await B.removeReply(t.id, p.id); threadScreen(id); }, { kind: 'reply', target: `${t.id}/${p.id}`, label: `Reply by ${p.authorName} in “${t.title}”` })),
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
  let favSet = new Set(), current = [], user = null;
  const featSet = new Set();
  const byBtn = $('by'), favBtn = $('fav'), featBtn = $('feature'), reportBtn = $('report');
  function paintTray() {
    const one = current.length === 1 && current[0].by ? current[0] : null;
    byBtn.hidden = !one; if (one) byBtn.textContent = `By ${one.byName}`;
    const saved = current.length > 0 && current.every(it => favSet.has(it.id));
    favBtn.textContent = saved ? 'Saved' : 'Save'; favBtn.setAttribute('aria-pressed', saved);
    const only = current.length === 1 ? current[0] : null, reviewer = user && (user.moderator || user.admin);
    featBtn.hidden = !(only && reviewer); if (only) featBtn.textContent = featSet.has(only.id) ? 'Stop featuring' : 'Feature';
    reportBtn.hidden = !(one && user && one.by !== user.id);
  }
  featBtn.onclick = async () => { const it = current[0]; if (it) await B.setFeatured(it.id, !featSet.has(it.id)).catch(x => alert(x.message)); };
  reportBtn.onclick = () => { const it = current[0]; if (it) reportScreen({ kind: 'asset', target: it.id, label: `${it.name}, shared by ${it.byName}` }, closeSheet); };
  $('open-featured').onclick = () => L.setScope({ label: 'featured', test: it => featSet.has(it.id) });
  document.addEventListener('library:download', e => { B.logDownload(e.detail.map(it => it.id)).catch(() => {}); });

  /* ---------- site settings and the announcement banner ---------- */
  const banner = el('div', { id: 'banner', role: 'status', hidden: true }, el('span'), el('button', { 'aria-label': 'Close announcement', onclick: () => { try { localStorage.setItem('asset-library.announcement-closed', banner.firstChild.textContent); } catch {} banner.hidden = true; } }, '✕'));
  document.body.append(banner);
  function applySettings(s, signedIn) {
    canUpload = !!signedIn && (!!signedIn.admin || s.uploadsPaused === false);   // signedIn is the member, or null
    $('upload').hidden = !canUpload;
    const name = s.siteName || 'Asset library';
    document.title = name; document.querySelector('#brand h1').textContent = name; gate.querySelector('h1').textContent = name;
    if (s.maxUploadKb) MAX_BYTES = s.maxUploadKb * 1024;
    tabJoin.textContent = s.signupsPaused ? 'Joining is paused' : 'Join with an invite'; tabJoin.disabled = !!s.signupsPaused;
    if (s.signupsPaused && joining) setJoining(false);
    let closed = ''; try { closed = localStorage.getItem('asset-library.announcement-closed') || ''; } catch {}
    const text = signedIn ? (s.announcement || '') : '';
    banner.firstChild.textContent = text; banner.hidden = !text || text === closed;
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
    const u = user = await B.user();
    showGate(!u);
    // the name, limits and banner; older databases without settings simply keep the defaults
    try { applySettings(u ? await B.settings() : await B.publicSettings(), u); } catch { applySettings({}, u); }
    try { const f = await B.featured(); featSet.clear(); f.forEach(k => featSet.add(k)); } catch {}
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

  window.Community = { addFiles, cleanSVG, uploadScreen, accountScreen, reviewScreen, adminScreen, peopleScreen, personScreen, discussScreen, threadScreen, reportScreen };
})();
