// Public geography only. Membership and city corrections stay in the admin session.
const norm = s => s.toLowerCase().replace(/&/g,'and').replace(/[^a-z0-9]/g,'');
const sum = rows => rows.reduce((n,g)=>n+g.count,0);
const plural = (n,word) => n+' '+word+(n===1?'':'s');

export async function renderMap(el, groups, locations, save, members) {
  const response = await fetch('./india.json?v=1');
  if (!response.ok) throw Error('Could not load the India map. Reopen this tab to retry.');
  const {path,cities,schools} = await response.json();
  const byId = new Map(cities.map(([id,name,state,lat,lon])=>[id,{
    id,name,state,x:(lon-67)*20/640,y:(38.5-lat)*21.5/700
  }]));
  const directory = new Map();
  for (const [name,id] of schools) {
    const key = norm(name);
    if (key) directory.set(key,directory.has(key) && directory.get(key)!==id ? null : id);
  }
  // The university and its architecture school share the Phagwara campus.
  directory.set('lovelyprofessionaluniversity',1259827);
  const rows = groups.filter(g=>g.key!=='__missing__').map(g=>{
    const name = g.name;
    const suffix = g.name.split(/[,–]/).pop().trim();
    const candidates = suffix!==g.name && suffix.length>=4
      ? cities.filter(c=>norm(c[1])===norm(suffix)) : [];
    const auto = directory.get(norm(name)) || (g.students && candidates.length===1 ? candidates[0][0] : 0);
    return {...g,name,auto};
  });
  const cityOf = g=>byId.get(locations.get(g.key) ?? g.auto);
  const missing = groups.find(g=>g.key==='__missing__')?.count || 0;
  const button = (text,onclick,props={})=>el('button',{type:'button',class:'btn',onclick,...props},text);
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 640 700');
  svg.setAttribute('aria-hidden','true');
  const land = document.createElementNS(svg.namespaceURI,'path');
  land.setAttribute('d',path);
  svg.append(land);
  const pins = el('div',{class:'geo-pins'});
  const stage = el('div',{class:'geo-stage'},svg,pins);
  const viewport = el('div',{class:'geo-viewport'},stage);
  const summary = el('div',{class:'geo-summary'});
  const caption = el('div',{class:'geo-caption',role:'status'});
  const list = el('div',{class:'geo-list'});
  const search = el('input',{type:'text',placeholder:'Find a college, city or state','aria-label':'Search the map'});
  const mode = el('select',{'aria-label':'Map coverage'},
    el('option',{value:'all'},'All colleges'),el('option',{value:'missing'},'Needs location'),
    el('option',{value:'other'},'Other colleges or practices'));
  let selected = null, zoom = 1, x = 0, y = 0, drag;
  function position() {
    const clamp = v=>Math.min(0,Math.max(1-zoom,v));
    x=clamp(x); y=clamp(y);
    stage.style.transform='translate('+x*100+'%,'+y*100+'%) scale('+zoom+')';
    stage.style.setProperty('--pin-scale',1/zoom);
  }
  function scale(next,cx=.5,cy=.5) {
    const z=Math.min(12,Math.max(1,next));
    x=cx-(cx-x)*z/zoom; y=cy-(cy-y)*z/zoom;
    zoom=z; position();
  }
  viewport.onpointerdown=e=>{
    if (zoom===1 || e.target.closest('button') || !e.isPrimary) return;
    drag={x,y,sx:e.clientX,sy:e.clientY};
    viewport.setPointerCapture(e.pointerId);
  };
  viewport.onpointermove=e=>{
    if (!drag || !e.isPrimary) return;
    x=drag.x+(e.clientX-drag.sx)/viewport.clientWidth;
    y=drag.y+(e.clientY-drag.sy)/viewport.clientHeight;
    position();
  };
  viewport.onlostpointercapture=()=>{drag=null;};
  function reset() {
    selected=null; search.value=''; mode.value='all'; scale(1); render();
  }
  function selectCity(city) {
    selected=city.id;
    zoom=Math.max(zoom,2.5);
    x=.5-city.x*zoom; y=.5-city.y*zoom; position(); render();
  }
  const controls=el('div',{class:'geo-controls'},
    button('+',()=>scale(zoom*1.6),{'aria-label':'Zoom in'}),
    button('−',()=>scale(zoom/1.6),{'aria-label':'Zoom out'}),button('Reset',reset));
  function edit(g,container) {
    const query=el('input',{type:'text',placeholder:'Type a city or town',autocomplete:'off','aria-label':'Choose city for '+g.name});
    const options=el('div',{class:'geo-options'});
    const editor=el('div',{class:'geo-editor'},query,options);
    async function assign(id) {
      editor.replaceChildren('Saving…');
      try {
        await save(g.key,id);
        locations.set(g.key,id);
        reset();
        if (id) selectCity(byId.get(id));
      } catch { editor.replaceChildren('Could not save. ',button('Retry',()=>assign(id)),button('Cancel',render)); }
    }
    query.oninput=()=>{
      const q=norm(query.value);
      options.replaceChildren();
      if (q.length<2) return;
      const rank=c=>norm(c[1])===q?0:norm(c[1]).startsWith(q)?1:2;
      const matches=cities.filter(c=>norm(c[1]+' '+c[2]).includes(q))
        .sort((a,b)=>rank(a)-rank(b)).slice(0,8);
      for (const [id,name,state] of matches) options.append(button(name+', '+state,()=>assign(id)));
      if (!matches.length) options.append('No matches. Try a nearby town.');
    };
    editor.append(el('div',{class:'geo-tools'},cityOf(g)&&button('Remove pin',()=>assign(0)),button('Cancel',render)));
    container.append(editor);
    query.focus();
  }
  function render() {
    const colleges=rows.filter(g=>g.students || cityOf(g));
    const mapped=colleges.filter(cityOf);
    const q=search.value.toLowerCase().trim();
    const matches=(mode.value==='other'?rows.filter(g=>!g.students && !cityOf(g)):colleges)
      .filter(g=>mode.value!=='missing'||!cityOf(g))
      .filter(g=>[g.name,g.key.slice(5),cityOf(g)?.name,cityOf(g)?.state].join(' ').toLowerCase().includes(q));
    const markers=new Map();
    for (const g of matches) {
      const c=cityOf(g);
      if (c) markers.set(c.id,(markers.get(c.id)||0)+g.count);
    }
    const visible=selected?matches.filter(g=>cityOf(g)?.id===selected):matches;
    summary.replaceChildren(...[[mapped.length,'Mapped colleges'],[sum(mapped),'Mapped members'],[colleges.length-mapped.length,'Needs location']].map(
      ([n,title])=>el('div',{},el('strong',{},String(n)),title)));
    pins.replaceChildren();
    for (const [id,count] of markers) {
      const city=byId.get(id), title=city.name+', '+city.state+' · '+plural(count,'member');
      const pin=button(String(count),()=>selectCity(city),{class:'geo-pin',title,'aria-label':title,'aria-pressed':String(selected===id)});
      pin.style.left=100*city.x+'%'; pin.style.top=100*city.y+'%';
      const nearby=[...markers.keys()].some(other=>{
        const p=byId.get(other);
        return other!==id && Math.abs(p.x-city.x)*zoom<.23 && Math.abs(p.y-city.y)*zoom<.14;
      });
      if ((markers.size<=5 && !nearby) || selected===id) pin.append(el('span',{},city.name));
      pins.append(pin);
    }
    const current=byId.get(selected);
    caption.replaceChildren(el('strong',{},current?current.name+', '+current.state:mode.options[mode.selectedIndex].text),
      el('div',{},visible.length+' listed · '+plural(sum(visible),'member')));
    if (current) caption.append(button('Show all',reset));
    list.replaceChildren();
    if (!visible.length) list.append(el('p',{},'No matching entries.'));
    for (const g of visible) {
      const city=cityOf(g);
      const entry=el('div',{class:'geo-entry'});
      const title=button(g.name,()=>members(g.key),{class:'geo-name',title:'View members'});
      entry.append(el('div',{class:'geo-heading'},title,el('b',{},String(g.count))),
        el('div',{class:'geo-tools'},
          city ? button(city.name+', '+city.state,()=>selectCity(city),{class:'geo-city'}) : el('span',{},'Unplaced'),
          button(city?'Change city':'Set city',()=>edit(g,entry),{class:'geo-change'})));
      list.append(entry);
    }
    list.scrollTop=0;
  }
  search.oninput=mode.onchange=()=>{selected=null;scale(1);render();};
  render();
  const link=(text,href)=>el('a',{href,target:'_blank',rel:'noopener noreferrer'},text);
  return el('section',{class:'geo'},summary,
    el('div',{class:'geo-layout'},
      el('div',{},el('div',{class:'geo-frame'},viewport,controls),
        el('div',{class:'geo-help'},'Pins show members per city. Select a pin for colleges, or a college name for members. Zoom in to drag.')),
      el('div',{class:'geo-side'},search,mode,caption,list)),
    el('div',{class:'geo-help'},plural(missing,'member')+' without a college. Locations are approximate. Review non-student entries under Other colleges or practices.'),
    el('div',{class:'geo-source'},'College names and cities from ',link('NASA India','https://www.nasaindia.co/AssociatedCollegesList/List'),
      ' · Adapted city data from ',link('GeoNames','https://www.geonames.org/'),' (',link('CC BY 4.0','https://creativecommons.org/licenses/by/4.0/'),') · ',
      link('DataMeet outline','https://github.com/datameet/maps/tree/master/Country'),' (CC0)'));
}
