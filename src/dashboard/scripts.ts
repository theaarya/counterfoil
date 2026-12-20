// The little script each page carries. Everything here only makes a page nicer to use: without it every link, form and
// list still works by opening its own page.

// "Hide amounts" is remembered on this device only; the head script applies it before first paint.
const HIDE_KEY = "hide-amounts";
export const HIDE_EARLY = `try{if(localStorage.getItem("${HIDE_KEY}")==="1")document.documentElement.setAttribute("data-hide","")}catch(e){}`;
const HIDE_TOGGLE = `(()=>{const r=document.documentElement,b=document.querySelectorAll("[data-hide-toggle]");const set=on=>{r.toggleAttribute("data-hide",on);b.forEach(x=>{x.setAttribute("aria-pressed",String(on));x.setAttribute("aria-label",on?"Show amounts":"Hide amounts")});try{localStorage.setItem("${HIDE_KEY}",on?"1":"0")}catch(e){}};set(r.hasAttribute("data-hide"));b.forEach(x=>x.addEventListener("click",()=>set(!r.hasAttribute("data-hide"))))})();`;

// A link with data-swap="id" replaces only that part of the page: its address is asked for and the part put in place, so
// the scroll stays where it is. Anything unexpected (signed out, an error) falls back to following the link.
const SWAP = `document.addEventListener("click",async e=>{const a=e.target.closest&&e.target.closest("a[data-swap]");if(!a||e.button||e.metaKey||e.ctrlKey||e.shiftKey)return;const id=a.dataset.swap,old=document.getElementById(id);if(!old)return;e.preventDefault();old.setAttribute("aria-busy","true");try{const u=new URL(a.href);u.searchParams.set("part",id);const r=await fetch(u);const n=r.ok&&new DOMParser().parseFromString(await r.text(),"text/html").getElementById(id);if(!n)throw 0;old.replaceWith(n);history.replaceState(null,"",a.href);document.querySelectorAll(".who a").forEach(w=>{const to=new URL(a.href);to.searchParams.set("person",new URL(w.href).searchParams.get("person"));w.href=to.pathname+to.search});if(a.dataset.at)document.getElementById(a.dataset.at)?.scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"auto":"smooth"});else n.querySelector("[data-swap][aria-current]")?.focus({preventScroll:true})}catch(_){location.href=a.href}});`;

// A row with data-load opens under itself and asks for what is inside only then, once.
const LOAD = `addEventListener("toggle",async e=>{const d=e.target;if(!d.open||!d.dataset||!d.dataset.load)return;const box=d.querySelector("[data-into]"),url=d.dataset.load;delete d.dataset.load;try{const r=await fetch(url);if(!r.ok)throw 0;const n=new DOMParser().parseFromString(await r.text(),"text/html").querySelector("[data-part]");if(!n)throw 0;box.replaceWith(n)}catch(_){d.dataset.load=url;const p=box.querySelector("p");if(p)p.textContent="That didn't load."}},true);if(location.hash){const d=document.getElementById(location.hash.slice(1));if(d&&d.tagName==="DETAILS")d.open=true}`;

// A form with data-wait shows it is working: its button says so and can't be pressed twice, until the page is left or shown again.
const WAIT = `document.addEventListener("submit",e=>{const f=e.target;if(!f.dataset||!f.dataset.wait)return;if(f.hasAttribute("aria-busy")){e.preventDefault();return}f.setAttribute("aria-busy","true");const b=e.submitter;if(b){b.dataset.was=b.textContent;b.textContent=f.dataset.wait}});addEventListener("pageshow",e=>{if(e.persisted)document.querySelectorAll("form[data-wait][aria-busy]").forEach(f=>{f.removeAttribute("aria-busy");f.querySelectorAll("[data-was]").forEach(b=>{b.textContent=b.dataset.was})})});`;

// A refused form comes back open and filled in: what was typed waits in this tab for the next page only, and goes nowhere else.
const REFILL = `document.addEventListener("submit",e=>{const f=e.target;if(f.method!=="post")return;try{sessionStorage.setItem("typed",JSON.stringify({a:f.getAttribute("action"),d:[...new FormData(f)].filter(x=>typeof x[1]==="string")}))}catch(x){}});(()=>{try{const s=sessionStorage.getItem("typed");sessionStorage.removeItem("typed");if(!s||!document.querySelector(".flash.error"))return;const t=JSON.parse(s),id=(t.d.find(x=>x[0]==="id")||[])[1];const f=[...document.forms].find(x=>x.method==="post"&&x.getAttribute("action")===t.a&&(id===undefined||(x.elements.id&&x.elements.id.value===id)));if(!f)return;for(const b of f.querySelectorAll("input[type=checkbox]"))b.checked=t.d.some(x=>x[0]===b.name&&x[1]===b.value);for(const [k,v] of t.d){const c=f.elements[k];if(c&&c.type&&c.type!=="checkbox"&&c.type!=="hidden")c.value=v}for(let d=f.closest("details");d;d=d.parentElement.closest("details"))d.open=true}catch(x){}})();`;

// A switch or a choice with data-save is kept as soon as it is made.
const SAVE = `document.addEventListener("change",e=>{const f=e.target.form;if(f&&f.dataset.save!==undefined)f.requestSubmit()});`;

// Ask Counterfoil: type at the foot of any page and the answer opens right above. Escape, the cross or a click elsewhere shuts it.
const ASK = `(()=>{const box=document.querySelector(".askbox");if(!box)return;const form=box.querySelector("form.q"),field=form.elements.question,talk=box.querySelector("[data-talk]"),thread=box.querySelector(".thread");
const open=on=>{box.classList.toggle("open",on);if(!on)field.blur()};const el=(t,c)=>Object.assign(document.createElement(t),{className:c});const down=()=>{thread.scrollTop=thread.scrollHeight};let busy=false;
const ask=async q=>{if(busy)return;busy=true;open(true);talk.querySelector(".fchips")?.remove();const said=el("p","bubq");said.textContent=q;const a=el("div","buba");a.setAttribute("role","status");a.innerHTML='<div class="wait" aria-label="Reading your figures"><i></i><i></i><i></i></div>';talk.append(said,a);down();
try{const r=await fetch("/ask",{method:"POST",headers:{"x-part":"answer"},body:new URLSearchParams({question:q})});const n=r.ok&&new DOMParser().parseFromString(await r.text(),"text/html");const got=n&&n.querySelector(".buba");if(!got)throw 0;a.replaceWith(got);const more=n.querySelector(".fchips");if(more)talk.append(more)}catch(_){a.textContent="That didn't go through. Check your connection and ask again."}busy=false;down();const up=said.getBoundingClientRect().top-thread.getBoundingClientRect().top-12;if(up<0)thread.scrollTop+=up};
field.addEventListener("focus",()=>open(true));form.addEventListener("submit",e=>{e.preventDefault();const q=field.value.trim();if(q.length<3){field.focus();return}field.value="";ask(q)});
document.addEventListener("click",e=>{const b=e.target.closest("[data-ask]");if(b){e.preventDefault();return ask(b.dataset.ask||b.value||b.textContent.trim())}if(e.target.closest("[data-shut]"))return open(false);if(!e.target.closest(".askbox")&&document.contains(e.target))open(false)});
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!document.querySelector(".pop"))open(false)});
let last=0;addEventListener("scroll",()=>{if(Math.abs(scrollY-last)<8)return;box.classList.toggle("away",scrollY>last&&scrollY>80);last=scrollY},{passive:true})})();`;

// A payment's tag, changed in its own row: the list opens at the tag, a pick is saved at once, and the row then offers the
// same payee's other payments and a way back. What the server says is what the row shows.
const TAGS = `(()=>{const data=document.getElementById("tags");if(!data)return;const all=JSON.parse(data.textContent);let pop=null;
const recent=()=>{try{return JSON.parse(localStorage.getItem("tags")||"[]")}catch(_){return[]}};
const shut=focus=>{if(!pop)return;const{el,scrim,from}=pop;pop=null;el.remove();scrim.remove();if(focus)from.focus()};
const icon=n=>{const s=document.createElementNS("http://www.w3.org/2000/svg","svg");s.setAttribute("class","ico");s.setAttribute("aria-hidden","true");const u=document.createElementNS("http://www.w3.org/2000/svg","use");u.setAttribute("href","#i-"+n);s.append(u);return s};
const post=async(path,form)=>{const r=await fetch(path,{method:"POST",headers:{accept:"application/json"},body:new URLSearchParams(form)});if(!r.ok)throw 0;return r.json()};
const paint=t=>{const p=document.querySelector('a.pill[data-tag="'+t.id+'"]');if(!p)return;p.className=t.name?"pill":"pill none";p.style.setProperty("--c",t.colour);p.setAttribute("aria-label",t.name?"Tag: "+t.name+". Change it":"Add tag");const w=document.createElement("span");w.textContent=t.name||"Add tag";p.replaceChildren(icon(t.icon),w)};
const say=(row,text,acts,bad)=>{document.querySelectorAll(".offer").forEach(x=>x.remove());const o=document.createElement("div");o.className=bad?"offer bad":"offer";o.setAttribute("role","status");const p=document.createElement("p");p.textContent=text;o.append(p);for(const[label,run]of acts){const b=document.createElement("button");b.type="button";b.textContent=label;b.onclick=async()=>{o.querySelectorAll("button").forEach(x=>{x.disabled=true});await run()};o.append(b)}row.after(o)};
const fail="That didn't go through. Nothing was changed; try again.";
const fresh=async()=>{if(!document.getElementById("where"))return;try{const u=new URL(location.href);u.searchParams.set("part","spending");const r=await fetch(u);if(!r.ok)return;const n=new DOMParser().parseFromString(await r.text(),"text/html");for(const id of["sofar","where"]){const now=document.getElementById(id),next=n.getElementById(id);if(now&&next)now.replaceWith(next)}}catch(_){}};
const undo=(row,pill)=>["Undo",async()=>{try{const a=await post("/cash/tag/undo",{id:pill.dataset.tag});if(a.error)return say(row,a.error,[],true);a.rows.forEach(paint);fresh();say(row,a.undone===0?"It was changed again since, so it stays as it is.":a.undone===1?"Back as it was.":a.undone+" payments are back as they were.",[])}catch(_){say(row,fail,[],true)}}];
const pick=async(pill,tag)=>{const row=pill.closest("details.tx"),id=pill.dataset.tag;shut();pill.setAttribute("aria-busy","true");try{const a=await post("/cash/tag/"+id,{categoryId:tag.id});pill.removeAttribute("aria-busy");if(a.error)return say(row,a.error,[],true);a.rows.forEach(paint);fresh();try{localStorage.setItem("tags",JSON.stringify([tag.name,...recent().filter(n=>n!==tag.name)].slice(0,3)))}catch(_){}
const acts=[undo(row,pill)];if(a.others>0)acts.unshift(["Yes, all",async()=>{try{const b=await post("/cash/tag/"+id,{categoryId:tag.id,all:"1",was:a.was});if(b.error)return say(row,b.error,[undo(row,pill)],true);b.rows.forEach(paint);fresh();say(row,b.saved+" more "+(b.saved===1?"payment is":"payments are")+" tagged "+tag.name+".",[undo(row,pill)])}catch(_){say(row,fail,[undo(row,pill)],true)}}]);
say(row,a.others>0?"Tag "+a.others+" other payment"+(a.others===1?"":"s")+" to "+a.payee+" as "+tag.name+" too?":"Saved as "+tag.name+".",acts)}catch(_){pill.removeAttribute("aria-busy");say(row,fail,[],true)}};
const show=pill=>{shut();const el=document.createElement("div"),scrim=document.createElement("div");el.className="pop";scrim.className="scrim";el.setAttribute("role","dialog");el.setAttribute("aria-label","Choose a tag");const find=document.createElement("input"),list=document.createElement("ul");find.placeholder="Search tags";find.setAttribute("aria-label","Search tags");find.autocomplete="off";el.append(find,list);document.body.append(scrim,el);pop={el,scrim,from:pill};scrim.onclick=()=>shut(true);
const mine=all.filter(t=>t.dir.includes(pill.dataset.dir)),r=recent();let at=0,shown=[];const mark=()=>{const bs=[...list.querySelectorAll("button")],b=bs[at];bs.forEach(x=>x.classList.toggle("hi",x===b));if(b){const y=b.offsetTop-list.offsetTop;list.scrollTop=Math.min(y,Math.max(list.scrollTop,y+b.offsetHeight-list.clientHeight))}};
const fill=()=>{const q=find.value.trim().toLowerCase();shown=[...r.flatMap(n=>mine.filter(t=>t.name===n)),...mine.filter(t=>!r.includes(t.name))].filter(t=>t.name.toLowerCase().includes(q));at=0;list.replaceChildren(...shown.map((t,i)=>{const li=document.createElement("li"),b=document.createElement("button"),s=document.createElement("span");b.type="button";b.style.setProperty("--c",t.colour);s.className="tile";s.append(icon(t.icon));b.append(s,t.name);if(!q&&i<r.length){const m=document.createElement("small");m.textContent="recent";b.append(m)}b.onclick=()=>pick(pill,t);li.append(b);return li}));if(shown.length===0){const li=document.createElement("li");li.className="empty";li.textContent="No tag like that";list.append(li)}mark()};
find.oninput=fill;find.onkeydown=e=>{if(e.key==="Enter"&&shown[at]){e.preventDefault();pick(pill,shown[at])}else if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();at=Math.max(0,Math.min(shown.length-1,at+(e.key==="ArrowDown"?1:-1)));mark()}};fill();
if(innerWidth>860){const b=pill.getBoundingClientRect(),top=b.bottom+372>innerHeight?Math.max(8,b.top-368):b.bottom+6;el.style.top=top+scrollY+"px";el.style.left=Math.max(8,Math.min(b.left,innerWidth-316))+"px";find.focus({preventScroll:true})}};
document.addEventListener("click",e=>{const pill=e.target.closest&&e.target.closest("a.pill[data-tag]");if(pill){if(e.metaKey||e.ctrlKey||e.shiftKey)return;e.preventDefault();e.stopPropagation();return pop&&pop.from===pill?shut():show(pill)}if(pop&&!e.target.closest(".pop"))shut()},true);
document.addEventListener("keydown",e=>{if(e.key==="Escape")shut(true)})})();`;

// A page starts loading as the mouse rests on its link or a finger touches it, so most of the wait is over by the time it is
// opened. Left alone: whose money (its address changes what this device looks at), asking (it costs), and files.
const AHEAD = `(()=>{const at={};let t;const go=a=>{const now=Date.now();if(now-(at[a.href]||0)<3e3)return;at[a.href]=now;const l=document.createElement("link");l.rel="prefetch";l.href=a.href;l.onload=l.onerror=()=>l.remove();document.head.append(l)};
const link=e=>{const a=e.target.closest&&e.target.closest("a[href]");return a&&a.origin===location.origin&&!a.hash&&!a.dataset.swap&&!a.dataset.tag&&a.href!==location.href&&/^\\/((cash|wealth|markets|tax|settings|accounts)(\\/[a-z0-9/-]*)?)?$/.test(a.pathname)&&!/[?&](person|part)=/.test(a.search)?a:null};
document.addEventListener("mouseover",e=>{clearTimeout(t);const a=link(e);if(a)t=setTimeout(go,60,a)},{passive:true});document.addEventListener("pointerdown",e=>{const a=link(e);if(a&&!e.button)go(a)},{passive:true})})();`;

// A link to a section that has a page of its own now goes on to it: the part after # never reaches the server.
const MOVED_TO: Record<string, Record<string, string>> = {
  "/": { todo: "/#needs", money: "/cash", doing: "/wealth" },
  "/cash": { bank: "/cash/bank", "coming-up": "/cash/coming", months: "/cash/months", "by-month": "/cash/months#by-month", recent: "/cash#payments", money: "/cash" },
  "/wealth": {
    assets: "/wealth/assets", add: "/wealth/assets#add", policies: "/wealth/insurance", mix: "/wealth/mix", look: "/#needs", returns: "/wealth/returns",
    overlap: "/wealth/inside", "look-through": "/wealth/inside", scorecard: "/wealth/funds",
  },
  "/wealth/returns": { invested: "/wealth/sips" },
  "/markets": { mood: "/markets/mood", valuation: "/markets/value", signals: "/markets/signals" },
  "/tax": { people: "/tax?person=all#people", entries: "/tax/typed" },
  "/settings": { prices: "/settings/data#prices", pushbox: "/settings#alerts" },
};
const MOVED = `(()=>{const h=location.hash.slice(1);if(!h||document.getElementById(h))return;const to=h.startsWith("src-")&&location.pathname==="/settings"?"/settings/data#"+h:(${JSON.stringify(MOVED_TO)}[location.pathname]||{})[h];if(to)location.replace(to)})();`;

/** One file for every page; the part for tags does nothing on a page without any. */
export const PAGE_SCRIPT = MOVED + HIDE_TOGGLE + SWAP + LOAD + WAIT + REFILL + SAVE + ASK + AHEAD + TAGS;
