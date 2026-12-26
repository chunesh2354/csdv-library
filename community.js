// CSDV community UI. Talks to window.Backend. Drawings come from the private library after sign-in.
(() => {
  const B = window.Backend;
  const app = document.getElementById('app');
  const dlg = document.getElementById('look');
  const toastEl = document.getElementById('toast');
  const YEARS = ['1st year', '2nd year', '3rd year', '4th year', '5th year', 'Postgraduate'];
  const PICS = [
    ['525', 'a person sketching on the floor'], ['436', 'a person walking with a phone'], ['487', 'an architect pointing'],
    ['451', 'a person reading'], ['447', 'a student with books'], ['526', 'a dancer'], ['591', 'a person cycling'],
    ['531', 'a person using a wheelchair'], ['460', 'an older person using a wheelchair'], ['449', 'a person carrying a guitar'],
    ['539', 'a person talking with their hands'],
  ];
  const COLOURS = [['redline', 'Red'], ['eraser', 'Pink'], ['blueprint', 'Blue'], ['concrete', 'Grey']];
  const CLS = { redline: 'red', blueprint: 'blue', eraser: 'pink', concrete: 'grey' };
  const PATH = { c: 'M99 40H52A10 10 0 0 0 52 60H99A50 50 0 1 1 99 40Z', s: 'M100 0H31A31 31 0 0 0 31 62H0V100H69A31 31 0 0 0 69 38H100Z', d: 'M0 0H50A50 50 0 0 1 50 100H0Z', v: 'M0 0H100L50 100Z' };
  const GROUPS = ['Everything', 'People', 'Trees and plants', 'Buildings and streets', 'Silhouettes', 'Climate diagrams', 'Textures and skies', 'Diagram pieces', 'Community'];
  const TOPIC_CHIP = { Questions: 'Questions', Requests: 'Requests', 'Show your work': 'Show your work', Ideas: 'Ideas' };

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    n.append(...kids.flat().filter(x => x != null && x !== false));
    return n;
  };
  const svgShape = (letter, cls = '') => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 100 100'); s.setAttribute('aria-hidden', 'true'); if (cls) s.setAttribute('class', cls);
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', PATH[letter]); s.append(p); return s;
  };
  const logo = () => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 424 100'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'CSDV');
    [...'csdv'].forEach((l, i) => { const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', PATH[l]); p.setAttribute('transform', `translate(${i * 108})`); s.append(p); });
    return s;
  };
  const hashOf = id => { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  const lookKey = id => 'csdv.look.' + id;
  const lookOf = id => { try { return JSON.parse(localStorage.getItem(lookKey(id)) || 'null'); } catch { return null; } };
  const saveLook = (id, look) => { try { localStorage.setItem(lookKey(id), JSON.stringify(look)); } catch {} };
  const faceFor = m => {
    const saved = m && lookOf(m.id);
    const pic = (saved && saved.pic) || PICS[hashOf(m && m.id) % PICS.length][0];
    const bg = (saved && saved.bg) || COLOURS[hashOf((m && m.id) + 'bg') % COLOURS.length][0];
    return { pic, bg, alt: (PICS.find(p => p[0] === pic) || PICS[0])[1] };
  };
  const first = name => String(name || 'there').split(' ')[0];
  const about = m => [m.role === 'Other' ? '' : m.role, m.year, m.college].filter(Boolean).join(', ');
  const when = t => t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  const countWord = (k, one, many = one + 's') => `${k.toLocaleString('en-IN')} ${k === 1 ? one : many}`;
  const groupOf = i => i.lib === 'Community' ? 'Community' : i.variant === 'Silhouettes' ? 'Silhouettes' : (i.lib || '').startsWith('Indian') || i.cat === 'People' ? 'People' : (i.lib || '').startsWith('Climate') ? 'Climate diagrams' : /Tree|Plant|plant|foliage|Shrub|Climber/.test(i.cat || '') ? 'Trees and plants' : /Architecture|Public realm|Mobility|Furniture|Objects/.test(i.cat || '') ? 'Buildings and streets' : /Materials|Shadows|Skies/.test(i.cat || '') ? 'Textures and skies' : 'Diagram pieces';

  let toastTimer = 0;
  const toast = m => { toastEl.textContent = m; toastEl.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200); };
  const go = h => { if (location.hash === '#' + h) render(); else location.hash = h; };
  const route = () => {
    const raw = location.hash.slice(1);
    if (raw.startsWith('join=')) return ['join', decodeURIComponent(raw.slice(5))];
    const [p, ...rest] = raw.split('/');
    return [p || '', rest.map(decodeURIComponent).join('/')];
  };

  /* SVG cleaning, kept from the previous app */
  const SVG_NS = 'http://www.w3.org/2000/svg', XLINK = 'http://www.w3.org/1999/xlink';
  const OK_TAGS = new Set(('svg g path rect circle ellipse line polyline polygon text tspan textPath defs clipPath mask pattern linearGradient radialGradient stop use symbol title desc image style marker filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence').split(' '));
  const cleanCss = css => css.replace(/@import[^;]*;?/gi, '').replace(/expression\s*\(/gi, '(').replace(/url\(\s*['"]?\s*(?!#)[^)]*\)/gi, 'none');
  function cleanSVG(text) {
    if (/<!ENTITY/i.test(text)) throw new Error('This file defines custom entities, which are not allowed.');
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    const root = doc.documentElement;
    if (doc.querySelector('parsererror') || !root || root.localName !== 'svg' || root.namespaceURI !== SVG_NS) throw new Error('This is not a readable SVG file.');
    const walk = node => { for (const child of [...node.childNodes]) { if (child.nodeType === 3 || child.nodeType === 4) continue; if (child.nodeType !== 1) { child.remove(); continue; } if (child.namespaceURI !== SVG_NS || !OK_TAGS.has(child.localName)) { child.remove(); continue; } scrub(child); walk(child); } };
    const scrub = node => { for (const a of [...node.attributes]) { const name = a.localName.toLowerCase(), value = a.value.trim(); if (a.prefix === 'xmlns' || a.name === 'xmlns') continue; if (a.namespaceURI && a.namespaceURI !== XLINK && a.namespaceURI !== 'http://www.w3.org/XML/1998/namespace') { node.removeAttributeNode(a); continue; } if (name.startsWith('on')) { node.removeAttributeNode(a); continue; } if (name === 'href') { const ok = value.startsWith('#') || (node.localName === 'image' && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(value)); if (!ok) node.removeAttributeNode(a); continue; } if (/javascript:|data:text\/html|vbscript:/i.test(value.replace(/\s+/g, ''))) { node.removeAttributeNode(a); continue; } if (name === 'style') a.value = cleanCss(value); else if (/url\(/i.test(value) && !/^url\(\s*['"]?#[^)]*\)/i.test(value)) node.removeAttributeNode(a); } if (node.localName === 'style') node.textContent = cleanCss(node.textContent); };
    scrub(root); walk(root);
    const num = v => { const n = parseFloat(v); return n > 0 && !/%$/.test(String(v).trim()) ? n : 0; };
    const vb = (root.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    let w = num(root.getAttribute('width')), h = num(root.getAttribute('height'));
    if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) { w = w || vb[2]; h = h || vb[3]; }
    else if (w && h) root.setAttribute('viewBox', `0 0 ${w} ${h}`);
    if (!w || !h) throw new Error('This file does not say how big it is (no width, height or viewBox).');
    root.setAttribute('width', w); root.setAttribute('height', h);
    return { svg: new XMLSerializer().serializeToString(root), w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 };
  }
  async function colourOf(url) {
    const grey = { hue: -1, lum: 50, hex: '#888888' };
    try {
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
        if (ch > 0.08) { let h = mx === r ? ((g - b) / ch) % 6 : mx === g ? (b - r) / ch + 2 : (r - g) / ch + 4; h *= Math.PI / 3; hx += Math.cos(h) * ch * a; hy += Math.sin(h) * ch * a; }
      }
      if (!A) return { hue: -1, lum: 100, hex: '#ffffff' };
      const r = R / A, g = G / A, b = Bl / A, chroma = Math.hypot(hx, hy) / A;
      return { hex: '#' + [r, g, b].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join(''), lum: Math.round((0.299 * r + 0.587 * g + 0.114 * b) * 100), hue: chroma < 0.06 ? -1 : Math.round((Math.atan2(hy, hx) * 180 / Math.PI + 360) % 360) };
    } catch { return grey; }
  }

  const state = {
    user: null, settings: {}, people: [], threads: [], items: [], favs: new Set(), featured: new Set(),
    q: '', group: 'Everything', size: 'M', order: 'set', topic: '', who: '', picks: new Set(),
    join: { step: 0, code: '', email: '', password: '', name: '', role: 'Architecture student', year: '1st year', college: '', pic: '531', bg: 'eraser' },
    draft: '', libraryReady: false, libraryError: '', shown: 0, list: [],
  };
  let colleges = [];
  fetch('colleges.json').then(r => r.ok ? r.json() : []).then(list => { colleges = list; }).catch(() => {});

  const nightOn = () => document.documentElement.hasAttribute('data-night');
  const setNight = on => { document.documentElement.toggleAttribute('data-night', on); try { localStorage.setItem('csdv.night', on ? '1' : ''); } catch {} };
  try { if (localStorage.getItem('csdv.night')) setNight(true); } catch {}

  function publicLinks() {
    return el('nav', { class: 'public-links', 'aria-label': 'CSDV public pages' },
      el('a', { href: '/about/' }, 'About CSDV'),
      el('a', { href: '/faq/' }, 'CSDV FAQ'),
      el('a', { href: '/free-architecture-assets/' }, 'CSDV assets'),
      el('a', { href: '/request-invite/' }, 'How to join CSDV'));
  }
  function face(member) {
    const look = faceFor(member || {});
    return el('span', { class: 'face ' + CLS[look.bg] }, el('img', { src: 'people/' + look.pic + '.webp', alt: '' }));
  }
  function personCard(m) {
    const look = faceFor(m);
    return el('a', { class: 'person ' + CLS[look.bg], href: '#person/' + m.id },
      el('h3', {}, m.name), el('p', { class: 'small' }, about(m) || 'Member'),
      el('img', { src: 'people/' + look.pic + '.webp', alt: 'Drawing of ' + look.alt }));
  }
  function talkRow(t) {
    const author = state.people.find(p => p.id === t.author) || { id: t.author, name: t.authorName };
    return el('a', { class: 'talk', href: '#talk/' + t.id }, face(author),
      el('div', {}, el('h3', {}, t.title), el('p', { class: 'small' }, `${t.pinned ? 'Pinned · ' : ''}${t.topic} from ${first(t.authorName)}, ${when(t.last)}`)),
      el('b', {}, String(t.replies), el('span', {}, t.replies === 1 ? 'reply' : 'replies')));
  }

  async function loadLibrary() {
    state.libraryError = '';
    try {
      const built = B.library ? await B.library() : [];
      const uploads = (await B.assets()).filter(a => a.status === 'approved' && a.url).map(a => ({
        id: a.id, lib: 'Community', variant: '', cat: a.cat, name: a.name, file: a.url, thumb: a.url, w: a.w, h: a.h, bytes: a.bytes, hue: a.hue, lum: a.lum, hex: a.hex, by: a.owner, byName: a.ownerName,
      }));
      state.items = [...built.map(i => ({ ...i, group: groupOf(i) })), ...uploads.map(i => ({ ...i, group: 'Community' }))];
      state.libraryReady = true;
    } catch (x) { state.libraryError = x.message || 'The drawings could not be loaded.'; state.items = []; state.libraryReady = true; }
  }

  function filtered() {
    const q = state.q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    let list = state.items.filter(i => q.length ? q.every(w => `${i.name} ${i.cat} ${i.lib}`.toLowerCase().includes(w)) : state.group === 'Everything' || i.group === state.group);
    if (state.order === 'colour') list = [...list].sort((a, b) => (a.hue < 0) - (b.hue < 0) || a.hue - b.hue || a.lum - b.lum);
    return list;
  }
  function drawingButton(item, extra = {}) {
    const r = Math.min(3, Math.max(.55, (item.w || 1) / (item.h || 1)));
    const b = el('button', { type: 'button', 'data-open': item.id, 'aria-pressed': String(state.picks.has(item.id)), title: item.name, style: `--r:${r};flex:${extra.flex || `${r} 1 calc(var(--h)*${r * .82})`}` });
    const img = el('img', { alt: item.name, loading: 'lazy', decoding: 'async' });
    img.src = item.thumb || item.file;
    b.append(img);
    return b;
  }
  function fillWall(reset) {
    const wall = document.getElementById('wall');
    if (!wall) return;
    if (reset) { state.list = filtered(); state.shown = 0; wall.replaceChildren(); }
    if (!state.list.length) {
      wall.append(el('div', {}, el('h2', {}, state.q ? `Nothing matches “${state.q}”.` : 'No drawings to show yet.'), el('p', {}, state.libraryError || 'The library opens after you sign in.')));
      return;
    }
    let cat = state.shown ? state.list[state.shown - 1].cat + state.list[state.shown - 1].lib : '';
    for (const item of state.list.slice(state.shown, state.shown + 60)) {
      if (state.order === 'set' && !state.q && item.cat + item.lib !== cat) { cat = item.cat + item.lib; wall.append(el('h2', {}, item.cat)); }
      wall.append(drawingButton(item));
    }
    state.shown = Math.min(state.list.length, state.shown + 60);
    const count = document.getElementById('count');
    if (count) count.textContent = state.q ? countWord(state.list.length, 'match', 'matches') : countWord(state.list.length, 'drawing');
  }

  async function downloadItems(items) {
    if (!items.length) return;
    try {
      const save = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); };
      if (items.length === 1) {
        const r = await fetch(items[0].file); if (!r.ok) throw new Error('download');
        save(await r.blob(), (items[0].name || 'drawing').replace(/[^\w.-]+/g, '-') + '.svg');
      } else {
        const zip = new JSZip();
        for (const item of items) { const r = await fetch(item.file); if (!r.ok) throw new Error(item.name); zip.file((item.name || item.id).replace(/[^\w.-]+/g, '-') + '.svg', await r.arrayBuffer()); }
        save(await zip.generateAsync({ type: 'blob' }), `csdv-drawings-${items.length}.zip`);
      }
      B.logDownload(items.map(i => i.id)).catch(() => {});
      toast(items.length === 1 ? 'Downloaded.' : `Downloaded ${items.length} drawings.`);
    } catch { toast('The download could not be prepared.'); }
  }
  async function copyItem(item) {
    try { await navigator.clipboard.writeText(await (await fetch(item.file)).text()); toast('SVG copied.'); }
    catch { toast('Could not copy the SVG.'); }
  }
  async function toggleSave(ids, on) {
    await B.setFavourite(ids, on);
    const next = new Set(await B.favourites()); state.favs = next;
  }

  function openDrawing(id) {
    const item = state.items.find(i => i.id === id); if (!item) return;
    const like = state.items.filter(x => x.cat === item.cat && x.id !== item.id).slice(0, 4);
    dlg.replaceChildren(
      el('div', { class: 'look' }, el('img', { src: item.file || item.thumb, alt: item.name })),
      el('button', { class: 'btn shut', type: 'button', onclick: () => dlg.close() }, 'Close'),
      el('div', { class: 'info' },
        el('div', {}, el('h2', {}, item.name), el('p', { class: 'small', style: 'margin-top:8px' }, [item.cat, item.lib].filter(Boolean).join(', '))),
        el('div', { class: 'btns' },
          el('button', { class: 'btn full', type: 'button', onclick: () => downloadItems([item]) }, 'Download SVG'),
          el('button', { class: 'btn', type: 'button', onclick: () => copyItem(item) }, 'Copy'),
          el('button', { class: 'btn', type: 'button', onclick: async () => { await toggleSave([item.id], !state.favs.has(item.id)); openDrawing(id); } }, state.favs.has(item.id) ? 'Saved' : 'Save'),
          el('button', { class: 'btn', type: 'button', onclick: () => { state.picks.has(item.id) ? state.picks.delete(item.id) : state.picks.add(item.id); dlg.close(); render(true); } }, state.picks.has(item.id) ? 'Unpick' : 'Pick')),
        like.length ? el('div', {}, el('h3', { style: 'margin-bottom:12px' }, 'More like this'), el('div', { class: 'like' }, like.map(x => el('button', { type: 'button', onclick: () => openDrawing(x.id) }, el('img', { src: x.thumb || x.file, alt: x.name, loading: 'lazy' }))))) : null));
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
  }

  function shell(main, current) {
    const night = nightOn() ? 'Day' : 'Night';
    const places = [['home', 'c', 'Home', 'h'], ['discuss', 's', 'Discuss', 'd'], ['people', 'd', 'People', 'p'], ['drawings', 'v', 'Drawings', 'l']];
    app.classList.add('in-site');
    app.replaceChildren(
      el('header', { class: 'top' }, el('a', { class: 'home', href: '#home', 'aria-label': 'CSDV home' }, logo()), el('button', { type: 'button', onclick: () => { setNight(!nightOn()); render(true); } }, night), el('a', { class: 't', href: '#you' }, 'You')),
      el('aside', { class: 'rail' },
        el('nav', { 'aria-label': 'Main' }, places.map(([k, letter, label, cls]) => el('a', { class: 'place ' + cls, href: '#' + k, 'aria-current': current === k ? 'page' : null }, svgShape(letter), label))),
        el('div', { class: 'foot' }, el('a', { href: '#you', 'aria-current': current === 'you' || current === 'admin' ? 'page' : null }, 'You'), el('button', { type: 'button', onclick: () => { setNight(!nightOn()); render(true); } }, night))),
      el('main', {}, state.settings.announcement ? el('p', { id: 'banner', role: 'status' }, state.settings.announcement) : null, main));
    if (state.picks.size && current === 'drawings') {
      app.append(el('div', { class: 'picks', id: 'picks' }, el('strong', {}, countWord(state.picks.size, 'drawing') + ' picked'),
        el('button', { class: 'btn', type: 'button', onclick: async () => { await toggleSave([...state.picks], true); toast('Saved. Find them under You.'); } }, 'Save'),
        el('button', { class: 'btn full', type: 'button', onclick: () => downloadItems(state.items.filter(i => state.picks.has(i.id))) }, 'Download'),
        el('button', { class: 'btn', type: 'button', onclick: () => { state.picks.clear(); render(true); } }, 'Clear')));
    }
  }

  function homePage() {
    const left = state.invitesLeft;
    const talks = state.threads.slice(0, 4);
    const newcomers = [...state.people].sort((a, b) => (b.joined || 0) - (a.joined || 0)).slice(0, 6);
    const featured = state.items.filter(i => state.featured.has(i.id)).slice(0, 8);
    const show = featured.length ? featured : state.items.slice(0, 6);
    const ask = el('form', { class: 'ask', onsubmit: e => { e.preventDefault(); state.draft = ask.q.value; go('discuss/new'); } },
      el('input', { name: 'q', id: 'ask-q', 'aria-label': 'Ask the community', placeholder: 'What are you stuck on?', autocomplete: 'off', value: state.draft }),
      el('button', { type: 'submit' }, 'Ask'));
    const featuredWall = el('div', { class: 'wall', id: 'featured', style: 'padding:0' }, show.map(i => drawingButton(i, { flex: `${Math.max(.55, (i.w || 1) / (i.h || 1))} 1 90px` })));
    const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    mark.setAttribute('class', 'c'); mark.setAttribute('viewBox', '0 0 100 100'); mark.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', PATH.c); path.setAttribute('fill', '#f6b9c4'); mark.append(path);
    return el('div', {},
      el('section', { class: 'hero red' }, mark, el('div', { class: 'say' }, el('h1', {}, 'Come in, ' + first(state.user.name) + '.'), ask)),
      el('div', { class: 'two' },
        el('section', { class: 'pad' }, el('div', { class: 'head' }, el('h2', {}, 'Being talked about'), el('a', { href: '#discuss' }, 'See all')), talks.length ? talks.map(talkRow) : el('p', {}, 'No discussions yet.')),
        el('section', { class: 'pad pink bring' }, el('h2', {}, left ? `You can bring ${countWord(left, 'more person', 'more people')}.` : 'All your invites are used.'), el('img', { src: 'people/539.webp', alt: 'A person talking with their hands', style: 'height:220px;object-fit:contain;justify-self:center' }), el('a', { class: 'btn full', href: '#you' }, 'Share an invite'))),
      el('section', { 'aria-label': 'New members' }, el('div', { class: 'strip' }, newcomers.map(personCard))),
      el('section', { class: 'pad' }, el('div', { class: 'head' }, el('h2', {}, 'From the drawing library'), el('a', { href: '#drawings' }, state.libraryReady ? 'See all ' + state.items.length : 'See drawings')), featuredWall));
  }

  function discussPage() {
    const list = state.threads.filter(t => !state.topic || t.topic === state.topic).sort((a, b) => (b.pinned - a.pinned) || (b.last - a.last));
    return el('div', {},
      el('section', { class: 'bar blue' }, el('div', { class: 'barrow' }, el('h1', {}, 'Discuss'), el('a', { class: 'btn full', href: '#discuss/new' }, 'Start a discussion')),
        el('div', { class: 'chips slide' }, ['', ...B.topics].map(k => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.topic === k), onclick: () => { state.topic = k; render(true); } }, k ? TOPIC_CHIP[k] || k : 'Everything')))),
      el('section', { class: 'talks' }, list.length ? list.map(talkRow) : el('p', { class: 'pad' }, 'Nothing here yet. Start the first one.')));
  }

  function newTalkPage() {
    let topic = B.topics[0];
    const title = el('input', { class: 'in', name: 'title', required: true, maxlength: 120, value: state.draft });
    const body = el('textarea', { class: 'reply-box', name: 'body', required: true, maxlength: 4000 });
    const err = el('p', { class: 'err', role: 'alert' });
    const chips = el('div', { class: 'chips' }, B.topics.map((k, i) => el('button', { type: 'button', class: 'chip', 'aria-pressed': String(i === 0), onclick: ev => { topic = k; chips.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b === ev.currentTarget))); } }, k)));
    return el('section', { class: 'pad blue', style: 'min-height:100%' }, el('a', { class: 'back', href: '#discuss' }, 'Back to discussions'), el('h1', { style: 'margin:10px 0 36px;font-size:clamp(48px,7vw,104px)' }, 'Ask away.'),
      el('form', { class: 'form', onsubmit: async e => { e.preventDefault(); err.textContent = ''; try { const id = await B.postThread({ title: title.value, topic, body: body.value }); state.draft = ''; go('talk/' + id); } catch (x) { err.textContent = x.message; } } },
        el('p', {}, 'What is it?'), chips, el('label', {}, 'Say it in one line', title), el('label', {}, 'Tell people a little more', body), err, el('button', { class: 'btn full', type: 'submit' }, 'Post it')));
  }

  async function talkPage(id) {
    let t;
    try { t = await B.thread(id); } catch { return discussPage(); }
    const author = state.people.find(p => p.id === t.author) || { id: t.author, name: t.authorName };
    const look = faceFor(author);
    const reply = el('textarea', { class: 'reply-box', required: true, maxlength: 4000, placeholder: 'Write a reply' });
    const err = el('p', { class: 'err', role: 'alert' });
    return el('div', {},
      el('section', { class: 'big blue' }, el('div', { class: 'q' }, el('a', { class: 'back', href: '#discuss' }, 'Back to discussions'), el('h1', {}, t.title), el('p', {}, t.body), el('p', { class: 'small' }, el('a', { href: '#person/' + t.author }, t.authorName), ', ', when(t.created))), el('img', { src: 'people/' + look.pic + '.webp', alt: 'Drawing of ' + look.alt })),
      el('section', { class: 'pad' }, el('h2', { style: 'margin-bottom:12px' }, t.posts.length ? countWord(t.posts.length, 'reply', 'replies') : 'No replies yet'),
        t.posts.map(p => { const who = state.people.find(x => x.id === p.author) || { id: p.author, name: p.authorName }; return el('article', { class: 'reply' }, face(who), el('div', {}, el('p', { class: 'small' }, el('a', { href: '#person/' + p.author }, p.authorName), ', ', when(p.created)), el('p', { class: 't' }, p.body))); }),
        el('form', { class: 'form', onsubmit: async e => { e.preventDefault(); err.textContent = ''; try { await B.reply(t.id, reply.value); render(); } catch (x) { err.textContent = x.message; } } }, el('label', {}, 'Your reply', reply), err, el('button', { class: 'btn full', type: 'submit', style: 'justify-self:start' }, 'Reply'))));
  }

  function peoplePage() {
    const q = state.who.toLowerCase();
    const list = state.people.filter(m => `${m.name} ${m.college} ${m.role} ${m.bio}`.toLowerCase().includes(q));
    const input = el('input', { class: 'in', id: 'who', value: state.who, autocomplete: 'off', oninput: e => { state.who = e.target.value; const at = e.target.selectionStart; render(true); const again = document.getElementById('who'); if (again) { again.focus(); again.setSelectionRange(at, at); } } });
    return el('div', {},
      el('section', { class: 'bar pink' }, el('div', { class: 'barrow' }, el('h1', {}, 'People'), el('p', { style: 'font-size:20px' }, countWord(state.people.length, 'member') + ', sharing one studio.')), el('label', { style: 'max-width:520px' }, 'Find someone by name, college or role', input)),
      el('section', { class: 'people' }, list.length ? list.map(personCard) : el('p', { class: 'pad' }, 'Nobody matches that.')));
  }

  function personPage(id) {
    const m = state.people.find(p => p.id === id); if (!m) return peoplePage();
    const look = faceFor(m);
    const talks = state.threads.filter(t => t.author === id);
    return el('div', {},
      el('section', { class: 'door ' + CLS[look.bg] }, el('div', { class: 'txt' }, el('a', { class: 'back', href: '#people' }, 'Back to people'), el('h1', {}, m.name), el('p', {}, about(m) || 'Member'), m.bio ? el('p', {}, m.bio) : null, state.user.id === id ? el('a', { class: 'btn full', href: '#you' }, 'Change this') : null), el('div', { class: 'arch' }, el('img', { src: 'people/' + look.pic + '.webp', alt: 'Drawing of ' + look.alt }))),
      el('section', { class: 'pad' }, el('h2', { style: 'margin-bottom:18px' }, talks.length ? 'In these discussions' : first(m.name) + ' hasn’t posted yet.'), talks.map(talkRow)));
  }

  function drawingsPage() {
    const search = el('input', { class: 'word', id: 'q', 'aria-label': 'Search drawings', placeholder: 'Search', value: state.q, autocomplete: 'off', spellcheck: 'false', oninput: e => { state.q = e.target.value; fillWall(true); document.querySelectorAll('[data-group]').forEach(b => b.setAttribute('aria-pressed', String(!state.q && b.dataset.group === state.group))); } });
    const page = el('div', {},
      el('section', { class: 'find' }, search,
        el('div', { class: 'chips slide' }, GROUPS.map(g => el('button', { class: 'chip', type: 'button', 'data-group': g, 'aria-pressed': String(!state.q && state.group === g), onclick: () => { state.group = g; state.q = ''; render(true); } }, g))),
        el('div', { class: 'barrow', style: 'align-items:center' }, el('strong', { id: 'count', role: 'status' }, state.libraryReady ? countWord(filtered().length, 'drawing') : 'Opening the library'),
          el('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.order === 'colour'), onclick: () => { state.order = state.order === 'colour' ? 'set' : 'colour'; render(true); } }, 'Sort by colour'),
          state.user.admin || state.canUpload ? el('a', { class: 'chip', href: '#admin/drawings', style: 'display:grid;place-items:center;text-decoration:none' }, 'Add drawings') : null,
          el('div', { class: 'sizes', role: 'group', 'aria-label': 'Drawing size' }, [['S', 'Small'], ['M', 'Medium'], ['L', 'Large']].map(([k, label]) => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(state.size === k), onclick: () => { state.size = k; render(true); } }, label))))),
      el('section', { class: 'wall', id: 'wall' }), el('div', { id: 'end', style: 'height:1px' }));
    queueMicrotask(() => {
      const wall = document.getElementById('wall');
      if (wall) wall.style.setProperty('--h', { S: 'clamp(70px,8vw,110px)', M: 'clamp(120px,14vw,190px)', L: 'clamp(210px,24vw,340px)' }[state.size]);
      fillWall(true);
      const end = document.getElementById('end');
      if (end) { wallObserver.disconnect(); wallObserver.observe(end); }
    });
    return page;
  }
  const wallObserver = new IntersectionObserver(entries => { if (entries[0].isIntersecting && state.shown < state.list.length) fillWall(false); }, { rootMargin: '900px' });

  function youPage() {
    const u = state.user, look = faceFor(u);
    const name = el('input', { class: 'in', name: 'name', required: true, value: u.name });
    const role = el('select', { class: 'in', name: 'role' }, B.roles.map(r => el('option', { value: r, selected: r === u.role }, r)));
    const year = el('select', { class: 'in', name: 'year' }, YEARS.map(y => el('option', { value: y, selected: y === u.year }, y)));
    const college = el('input', { class: 'in', name: 'college', required: true, value: u.college || '', list: 'college-list' });
    const bio = el('textarea', { class: 'reply-box', name: 'bio', maxlength: 600 }, u.bio || '');
    const err = el('p', { class: 'err', role: 'alert' });
    const saved = state.items.filter(i => state.favs.has(i.id));
    return el('div', { class: 'you-page' },
      el('datalist', { id: 'college-list' }, colleges.slice(0, 400).map(c => el('option', { value: c }))),
      el('section', { class: 'door ' + CLS[look.bg], style: 'min-height:min(66vh,620px)' }, el('div', { class: 'txt' }, el('h1', {}, first(u.name)), el('p', {}, about(u) || 'Member'), el('div', { class: 'btns' }, u.admin || u.moderator ? el('a', { class: 'btn full', href: '#admin' }, 'Run the community') : el('a', { class: 'btn full', href: '#person/' + u.id }, 'See your page'), el('button', { class: 'btn', type: 'button', onclick: () => B.signOut() }, 'Sign out'))), el('div', { class: 'arch' }, el('img', { src: 'people/' + look.pic + '.webp', alt: 'Drawing of ' + look.alt }))),
      el('section', { class: 'pad' }, el('h2', {}, 'Your invites'), el('p', { style: 'margin:10px 0 22px;max-width:36em' }, 'Each link works once. Send a different link to each person.'),
        el('div', { class: 'tickets' }, state.invites.map((inv, k) => el('button', { class: 'ticket', type: 'button', disabled: !!inv.usedBy, onclick: () => shareInvite(inv.code) }, svgShape('csdv'[k % 4]), el('span', {}, inv.usedBy ? inv.usedBy + ' came in' : 'Share invite ' + (k + 1)))))),
      el('section', { class: 'pad', style: 'padding-top:0' }, el('h2', { style: 'margin-bottom:20px' }, 'How people see you'),
        el('div', { class: 'form', style: 'max-width:820px' },
          el('p', {}, 'Your drawing'), el('div', { class: 'pickers' }, PICS.map(([id, alt]) => el('button', { type: 'button', 'aria-pressed': String(look.pic === id), onclick: () => { saveLook(u.id, { pic: id, bg: look.bg }); render(true); } }, el('img', { src: 'people/' + id + '.webp', alt })))),
          el('p', {}, 'Your colour'), el('div', { class: 'dots' }, COLOURS.map(([k, label]) => el('button', { type: 'button', class: CLS[k], 'aria-label': label, 'aria-pressed': String(look.bg === k), onclick: () => { saveLook(u.id, { pic: look.pic, bg: k }); render(true); } }))),
          el('form', { class: 'form', onsubmit: async e => { e.preventDefault(); err.textContent = ''; try { await B.updateProfile({ name: name.value, role: role.value, year: year.value, college: college.value, bio: bio.value }); toast('Saved.'); await refreshData(); render(true); } catch (x) { err.textContent = x.message; } } },
            el('label', {}, 'Name', name), el('label', {}, 'I am', role), el('label', {}, 'Year', year), el('label', {}, 'College', college), el('label', {}, 'A line about you', bio), err, el('button', { class: 'btn full', type: 'submit', style: 'justify-self:start' }, 'Save changes')))),
      el('section', { class: 'pad', style: 'padding-top:0' }, el('h2', { style: 'margin-bottom:20px' }, 'Drawings you saved'), saved.length ? el('div', { class: 'wall', style: 'padding:0;--h:130px' }, saved.map(i => drawingButton(i, { flex: '0 1 130px' }))) : el('p', {}, 'Nothing saved yet. Open a drawing and choose Save.')));
  }

  function shareInvite(code) {
    const url = location.origin + location.pathname + '#join=' + encodeURIComponent(code);
    const message = state.user.name + ' invited you to join CSDV, a private architecture community with 800+ assets. ' + (String(code).startsWith('group:') ? 'The first 300 members through this link get 10 personal invites each.' : 'This personal link works once.');
    if (navigator.share) navigator.share({ text: message + '\n' + url }).catch(() => {});
    else navigator.clipboard.writeText(url).then(() => toast('Invite link copied.'), () => window.prompt('Copy your invite link', url));
    window.open('https://wa.me/?text=' + encodeURIComponent(message + '\n' + url), '_blank', 'noopener,noreferrer');
  }

  async function adminPage(tab) {
    if (!state.user.admin && !state.user.moderator) return homePage();
    tab = tab || 'todo';
    const tabs = { todo: 'To do', members: 'Members', colleges: 'Cities', drawings: 'Drawings', settings: 'Settings', activity: 'Activity' };
    let body;
    try { body = await ({ todo: adminTodo, members: adminMembers, colleges: adminColleges, drawings: adminDrawings, settings: adminSettings, activity: adminActivity }[tab] || adminTodo)(); }
    catch (x) { body = el('p', { class: 'err' }, x.message); }
    return el('div', {}, el('section', { class: 'bar' }, el('h1', { style: 'font-size:clamp(48px,7vw,104px)' }, 'Run the community'), el('div', { class: 'chips slide' }, Object.entries(tabs).map(([k, label]) => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(tab === k), onclick: () => go('admin/' + k) }, label)))), el('section', { style: 'padding:0 var(--edge) 72px' }, body));
  }
  async function adminTodo() {
    const assets = await B.assets();
    const waiting = assets.filter(a => a.status === 'pending');
    let reports = []; try { reports = await B.reports(); } catch {}
    const members = state.user.admin ? await B.members() : state.people;
    return el('div', {},
      el('div', { class: 'sum' }, el('a', { class: 'red', href: '#people' }, el('b', {}, String(members.length)), 'members'), el('a', { class: 'blue', href: '#discuss' }, el('b', {}, String(state.threads.length)), 'discussions'), el('a', { class: 'pink', href: '#drawings' }, el('b', {}, String(state.items.length)), 'drawings'), el('div', { class: 'grey' }, el('b', {}, String(waiting.length + reports.length)), 'waiting for you')),
      el('h2', { style: 'margin:48px 0 10px' }, waiting.length || reports.length ? 'Waiting for you' : 'Nothing is waiting for you.'),
      el('div', { class: 'rows' },
        waiting.map(a => el('div', {}, el('p', {}, el('strong', {}, 'Upload'), el('br'), `${a.name}, ${a.cat}, from ${a.ownerName}`), el('div', { class: 'btns' }, el('button', { class: 'btn full', type: 'button', onclick: async () => { await B.review(a.id, 'approved'); await loadLibrary(); render(); } }, 'Add it'), el('button', { class: 'btn', type: 'button', onclick: async () => { const reason = prompt('Why turn it down?') || ''; await B.review(a.id, 'rejected', reason); render(); } }, 'Turn it down')))),
        reports.map(r => el('div', {}, el('p', {}, el('strong', {}, 'Report'), el('br'), `${r.label}: ${r.reason}`), el('button', { class: 'btn', type: 'button', onclick: async () => { await B.resolveReport(r.id); render(); } }, 'Done')))));
  }
  async function adminMembers() {
    if (!state.user.admin) return el('p', {}, 'Only the administrator can manage members.');
    const members = await B.members();
    return el('div', { class: 'rows' }, members.map(m => el('div', {}, el('div', {}, el('h3', {}, el('a', { href: '#person/' + m.id }, m.name)), el('p', { class: 'small' }, [about(m), m.email, m.suspended ? 'Suspended' : ''].filter(Boolean).join(' · '))),
      m.admin ? el('p', {}, 'Runs CSDV') : el('div', { class: 'btns' }, el('button', { class: 'btn', type: 'button', onclick: async () => { await B.setMember(m.id, { suspended: !m.suspended }); render(); } }, m.suspended ? 'Let back in' : 'Suspend'), el('button', { class: 'btn', type: 'button', onclick: async () => { await B.setMember(m.id, { moderator: !m.moderator }); render(); } }, m.moderator ? 'Remove reviewer' : 'Make reviewer')))));
  }
  async function adminColleges() {
    const members = state.user.admin ? await B.members() : state.people;
    const groups = new Map();
    for (const m of members) { const name = (m.college || '').trim() || 'Not provided'; groups.set(name, (groups.get(name) || 0) + 1); }
    const rows = [...groups.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const max = Math.max(1, ...rows.map(r => r[1]));
    return el('div', { style: 'display:grid;gap:22px;max-width:760px' }, rows.map(([name, n]) => el('div', {}, el('h3', {}, `${name}, ${countWord(n, 'member')}`), el('div', { class: 'meter', style: `width:${(n / max) * 100}%` }))));
  }
  async function adminDrawings() {
    const input = el('input', { class: 'in', type: 'file', accept: '.svg,image/svg+xml', multiple: true });
    const cat = el('input', { class: 'in', value: 'Community', maxlength: 60 });
    const note = el('p', { class: 'small' });
    const err = el('p', { class: 'err', role: 'alert' });
    input.addEventListener('change', () => { note.textContent = countWord(input.files.length, 'file') + ' chosen.'; });
    return el('div', { class: 'form' }, el('p', {}, state.user.admin ? 'Add SVG files to the library. A reviewer still approves member uploads; your own uploads can be approved from To do.' : 'Share SVG drawings. A reviewer checks each one before it appears.'),
      el('label', {}, 'Category', cat), el('label', {}, 'Choose SVG files', input), note, err,
      el('button', { class: 'btn full', type: 'button', onclick: async () => {
        err.textContent = '';
        try {
          for (const file of input.files) {
            if (!/\.svg$/i.test(file.name)) throw new Error('Only SVG files can be uploaded.');
            const cleaned = cleanSVG(await file.text());
            const url = URL.createObjectURL(new Blob([cleaned.svg], { type: 'image/svg+xml' }));
            const colour = await colourOf(url); URL.revokeObjectURL(url);
            const name = file.name.replace(/\.svg$/i, '').replace(/[-_]+/g, ' ');
            await B.submit({ name, cat: cat.value, svg: cleaned.svg, w: cleaned.w, h: cleaned.h, ...colour });
          }
          toast('Sent for review.'); render();
        } catch (x) { err.textContent = x.message; }
      } }, 'Upload drawings'));
  }
  async function adminSettings() {
    if (!state.user.admin) return el('p', {}, 'Only the administrator can change settings.');
    const s = await B.settings();
    const name = el('input', { class: 'in', value: s.siteName, maxlength: 40 });
    const news = el('textarea', { class: 'reply-box', maxlength: 300 }, s.announcement || '');
    const err = el('p', { class: 'err' });
    const sw = (on, label, hint, flip) => el('div', {}, el('div', {}, el('h3', {}, label), el('p', { class: 'small' }, hint)), el('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': label, onclick: flip }));
    let joining = !s.signupsPaused, uploads = s.uploadsPaused === false;
    const box = el('div', { class: 'rows', style: 'max-width:760px' });
    const paint = () => box.replaceChildren(
      sw(joining, 'Let new people join', 'Turn this off to pause every invite.', async () => { joining = !joining; await B.saveSettings({ ...s, siteName: name.value, announcement: news.value, signupsPaused: !joining, uploadsPaused: !uploads }); toast('Saved.'); paint(); }),
      sw(uploads, 'Let members upload', 'Only you can add drawings while this is off.', async () => { uploads = !uploads; await B.saveSettings({ ...s, siteName: name.value, announcement: news.value, signupsPaused: !joining, uploadsPaused: !uploads }); toast('Saved.'); paint(); }));
    paint();
    const founding = el('div', {});
    if (B.foundingAdmin) {
      founding.append('Checking founding access…');
      B.foundingAdmin('status').then(a => {
        founding.replaceChildren(el('h2', { style: 'margin:28px 0 10px' }, 'Founding access'), el('p', {}, `${a.claimed} of 300 places claimed. ${a.enabled ? 'The group link is on.' : 'The group link is paused.'}`),
          a.enabled && ! (a.claimed >= 300) ? el('button', { class: 'btn', type: 'button', onclick: () => shareInvite('group:' + a.token) }, 'Share founding link') : null,
          el('div', { class: 'btns', style: 'margin-top:12px' }, el('button', { class: 'btn', type: 'button', onclick: async () => { await B.foundingAdmin(a.enabled ? 'pause' : 'resume'); render(); } }, a.enabled ? 'Pause link' : 'Resume link')));
      }).catch(() => founding.replaceChildren('Could not load founding access.'));
    }
    return el('div', {}, box, el('form', { class: 'form', style: 'margin-top:28px', onsubmit: async e => { e.preventDefault(); try { await B.saveSettings({ ...s, siteName: name.value, announcement: news.value, signupsPaused: !joining, uploadsPaused: !uploads }); toast('Saved.'); } catch (x) { err.textContent = x.message; } } }, el('label', {}, 'Site name', name), el('label', {}, 'Announcement', news), err, el('button', { class: 'btn full', type: 'submit' }, 'Save settings')), founding);
  }
  async function adminActivity() {
    const log = await B.activity();
    return el('div', { class: 'rows' }, log.length ? log.map(l => el('div', {}, el('p', {}, `${l.actorName}: ${l.action}${l.detail ? ' · ' + l.detail : ''}`), el('p', { class: 'small' }, when(l.at)))) : el('p', {}, 'Nothing recorded yet.'));
  }

  function gate(inner, pics, colour) {
    app.classList.remove('in-site');
    app.replaceChildren(el('main', { class: 'gate' },
      el('div', { class: 'pic ' + colour }, el('div', { class: 'arch' }, pics.map(p => el('img', { src: 'people/' + p + '.webp', alt: '' })))),
      el('div', { class: 'steps' }, inner)));
  }
  function signinPage() {
    const email = el('input', { class: 'in', type: 'email', required: true, autocomplete: 'username', placeholder: 'you@example.com' });
    const pass = el('input', { class: 'in', type: 'password', required: true, autocomplete: 'current-password' });
    const err = el('p', { class: 'err', role: 'alert' });
    const note = el('p', { class: 'small', role: 'status' });
    gate([
      el('h1', {}, 'Come in.'),
      el('p', { style: 'font-size:20px;max-width:28em' }, 'CSDV: Context. Space. Design. Vision. A private community where India\'s architecture students make better work together.'),
      el('p', {}, 'CSDV is an invite-only architecture community for architecture students in India. You need an invite to join.'),
      el('form', { class: 'form', onsubmit: async e => { e.preventDefault(); err.textContent = ''; try { await B.signIn(email.value, pass.value); } catch (x) { err.textContent = x.message; } } },
        el('label', {}, 'Email', email), el('label', {}, 'Password', pass), err, note,
        el('div', { class: 'btns' }, el('button', { class: 'btn full', type: 'submit' }, 'Sign in'), el('a', { class: 'btn', href: '#join' }, state.settings.signupsPaused ? 'Joining is paused' : 'Join with an invite'))),
      el('div', { class: 'btns' },
        el('button', { class: 'btn', type: 'button', onclick: async () => { try { const r = await B.resetPassword(email.value); note.textContent = r.preview ? 'Preview: you are signed in to set a password.' : 'If that email is a member, a reset link is on its way.'; } catch (x) { err.textContent = x.message; } } }, 'Forgot password?'),
        el('button', { class: 'btn', type: 'button', onclick: async () => { try { const r = await B.sendLink(email.value); note.textContent = r && r.sent ? 'We sent a sign-in link.' : 'Signed in.'; } catch (x) { err.textContent = x.message; } } }, 'Email me a link instead')),
      publicLinks(),
      B.preview ? el('p', { class: 'small' }, 'Preview: choose Join and use the invite code FOUNDER-PREVIEW to create the first member.') : null,
    ], ['539', '447'], 'red');
  }

  function joinPage(inviteCode) {
    if (inviteCode) state.join.code = inviteCode;
    const j = state.join, step = j.step;
    const prog = el('div', { class: 'prog', role: 'img', 'aria-label': 'Step ' + (step + 1) + ' of 4' }, [...'csdv'].map((l, i) => svgShape(l, i <= step ? 'on' : '')));
    const err = el('p', { class: 'err', role: 'alert' });
    let body;
    if (step === 0) {
      const code = el('input', { class: 'in', required: true, value: j.code, placeholder: 'Invite code' });
      body = el('form', { class: 'form', onsubmit: async e => { e.preventDefault(); err.textContent = ''; try { if (B.validateInvite) await B.validateInvite(code.value.trim()); j.code = code.value.trim(); j.step = 1; render(); } catch (x) { err.textContent = x.message; } } },
        el('h1', {}, 'Got an invite?'), el('label', {}, 'Your code', code), el('p', { class: 'small' }, B.preview ? 'Preview: use FOUNDER-PREVIEW for the first member.' : 'Ask the person who invited you, or email contact@csdv.in.'), err,
        el('div', { class: 'btns' }, el('button', { class: 'btn full', type: 'submit' }, 'Next'), el('a', { class: 'btn', href: '#signin' }, 'I’m already in')), publicLinks());
    } else if (step === 1) {
      const email = el('input', { class: 'in', type: 'email', required: true, value: j.email });
      const password = el('input', { class: 'in', type: 'password', required: true, minlength: B.minPassword, value: j.password });
      const name = el('input', { class: 'in', required: true, value: j.name });
      const role = el('select', { class: 'in' }, B.roles.map(r => el('option', { value: r, selected: r === j.role }, r)));
      const year = el('select', { class: 'in' }, YEARS.map(y => el('option', { value: y, selected: y === j.year }, y)));
      const college = el('input', { class: 'in', required: true, value: j.college, list: 'join-colleges' });
      body = el('form', { class: 'form', onsubmit: e => { e.preventDefault(); Object.assign(j, { email: email.value, password: password.value, name: name.value, role: role.value, year: year.value, college: college.value, step: 2 }); render(); } },
        el('h1', {}, 'Who are you?'), el('datalist', { id: 'join-colleges' }, colleges.map(c => el('option', { value: c }))),
        el('label', {}, 'Email', email), el('label', {}, 'Password', password), el('label', {}, 'Name', name), el('label', {}, 'I am', role), el('label', {}, 'Year, if you are a student', year), el('label', {}, 'College', college),
        el('div', { class: 'btns' }, el('button', { class: 'btn full', type: 'submit' }, 'Next'), el('button', { class: 'btn', type: 'button', onclick: () => { j.step = 0; render(); } }, 'Back')));
    } else if (step === 2) {
      body = el('div', { class: 'form' }, el('h1', {}, 'Pick your person.'), el('p', {}, 'This drawing stands in for you, so nobody needs a photo.'),
        el('div', { class: 'pickers' }, PICS.map(([id, alt]) => el('button', { type: 'button', 'aria-pressed': String(j.pic === id), onclick: () => { j.pic = id; render(true); } }, el('img', { src: 'people/' + id + '.webp', alt })))),
        el('div', { class: 'dots' }, COLOURS.map(([k, label]) => el('button', { type: 'button', class: CLS[k], 'aria-label': label, 'aria-pressed': String(j.bg === k), onclick: () => { j.bg = k; render(true); } }))),
        err,
        el('div', { class: 'btns' }, el('button', { class: 'btn full', type: 'button', onclick: async () => {
          err.textContent = '';
          try {
            j.step = 3;
            const r = await B.join(j.email, j.password, j.code, { name: j.name, role: j.role, year: j.year, college: j.college });
            j.confirm = !!(r && r.confirm); render();
          } catch (x) { j.step = 2; err.textContent = x.message; }
        } }, 'Join'), el('button', { class: 'btn', type: 'button', onclick: () => { j.step = 1; render(); } }, 'Back')));
    } else {
      body = el('div', { class: 'form' }, el('h1', {}, j.confirm ? 'Check your email.' : 'There’s room for you.'),
        el('p', { style: 'font-size:20px' }, j.confirm ? `Almost there. We sent a confirmation link to ${j.email}. Open it and you are in.` : `You’re in, ${first(j.name)}. Say hello, or have a look around first.`),
        el('div', { class: 'btns' }, j.confirm ? el('a', { class: 'btn full', href: '#signin' }, 'Back to sign in') : el('button', { class: 'btn full', type: 'button', onclick: () => { state.draft = 'Hello, I’m new here'; go('discuss/new'); } }, 'Say hello'), el('button', { class: 'btn', type: 'button', onclick: () => go(j.confirm ? 'signin' : 'home') }, 'Look around')));
    }
    gate([prog, body], step < 2 ? ['539', '447'] : [j.pic], step < 2 ? 'blue' : CLS[j.bg]);
  }

  async function refreshData() {
    state.user = await B.user();
    if (!state.user) return;
    state.settings = await B.settings().catch(() => ({}));
    state.canUpload = !!(state.user.admin || state.settings.uploadsPaused === false);
    const invites = await B.invites().catch(() => []);
    state.invites = invites;
    state.invitesLeft = invites.filter(i => !i.usedBy).length;
    state.people = await B.people().catch(() => []);
    state.threads = await B.threads().catch(() => []);
    state.favs = new Set(await B.favourites().catch(() => []));
    state.featured = new Set(await B.featured().catch(() => []));
    if (!state.libraryReady) await loadLibrary();
  }

  let rendering = false;
  async function render(keep) {
    if (rendering) return;
    rendering = true;
    try {
      const y = scrollY;
      let [page, arg] = route();
      if ((page === 'join' || location.hash.startsWith('#join=')) && (!state.user || state.join.step === 3)) {
        if (!state.user && state.join.step === 3 && !state.join.confirm) state.join.step = 0;
        joinPage(location.hash.startsWith('#join=') ? decodeURIComponent(location.hash.slice(6)) : state.join.code);
        document.documentElement.classList.remove('locked'); rendering = false; return;
      }
      if (!state.user) {
        if (page !== 'join') signinPage();
        else joinPage(arg);
        document.documentElement.classList.remove('locked');
        rendering = false; return;
      }
      if (page === 'signin' || page === 'join' || !page) page = 'home';
      if (page === 'discuss' && arg === 'new') page = 'newtalk';
      const current = { newtalk: 'discuss', talk: 'discuss', person: 'people', admin: 'admin' }[page] || page;
      let view;
      if (page === 'home') view = homePage();
      else if (page === 'discuss') view = discussPage();
      else if (page === 'newtalk') view = newTalkPage();
      else if (page === 'talk') view = await talkPage(arg);
      else if (page === 'people') view = peoplePage();
      else if (page === 'person') view = personPage(arg);
      else if (page === 'drawings') view = drawingsPage();
      else if (page === 'you') view = youPage();
      else if (page === 'admin') view = await adminPage(arg);
      else view = homePage();
      shell(view, current);
      document.documentElement.classList.remove('locked');
      if (keep === true) scrollTo(0, y); else scrollTo(0, 0);
    } finally { rendering = false; }
  }

  app.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) openDrawing(b.dataset.open); });
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  addEventListener('hashchange', () => { if (dlg.open) dlg.close(); render(); });
  B.onChange(async () => {
    const was = state.user && state.user.id;
    state.libraryReady = false;
    await refreshData();
    if (was && !state.user) state.join = { step: 0, code: '', email: '', password: '', name: '', role: 'Architecture student', year: '1st year', college: '', pic: '531', bg: 'eraser' };
    render();
  });
  B.onRecovery(() => { const pass = prompt('Choose a new password'); if (pass) B.setPassword(pass).then(() => toast('Password saved.')).catch(x => toast(x.message)); });

  if (location.hash.startsWith('#join=')) {
    state.join.code = decodeURIComponent(location.hash.slice(6));
    history.replaceState(null, '', location.pathname + location.search + '#join');
  }
  if (B.preview) document.body.prepend(el('p', { class: 'preview-note' }, 'Preview. Accounts stay in this browser. Built-in drawings need a real member sign-in.'));

  (async () => {
    try { state.settings = await B.publicSettings(); } catch { state.settings = {}; }
    await refreshData();
    if (!location.hash) location.hash = state.user ? 'home' : (state.join.code ? 'join' : 'signin');
    else await render();
  })();
})();
