// Reading SVG files that members add: anything that could run or load from elsewhere is removed.
window.SVGFile = (() => {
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
  return { cleanSVG, colourOf };
})();
