/* audio-store.js — guarda en IndexedDB el audio de cada párrafo (con los tiempos
   de sus palabras) y permite exportar el cuento completo en MP3.
   Base de datos propia («mis-cuentos-audio»): no toca la de los cuentos. */
'use strict';

const AudioStore = (()=>{
  let opened = null;
  const open = ()=> opened ||= new Promise((ok,fail)=>{
    const r = indexedDB.open('mis-cuentos-audio',1);
    r.onupgradeneeded = ()=> r.result.createObjectStore('audio',{keyPath:'key'}).createIndex('story','storyId');
    r.onsuccess = ()=> ok(r.result);
    r.onerror = ()=> fail(r.error);
  });
  async function run(mode,fn){
    const db = await open();
    return new Promise((ok,fail)=>{
      const tx = db.transaction('audio',mode), req = fn(tx.objectStore('audio'));
      tx.oncomplete = ()=> ok(req && req.result);
      tx.onerror = tx.onabort = ()=> fail(tx.error);
    });
  }
  const hash = t => { let h = 5381; for(let i=0;i<t.length;i++) h = ((h<<5)+h+t.charCodeAt(i))|0; return (h>>>0).toString(36)+'.'+t.length.toString(36) };
  /* item: {storyId, blockId, lang, text, voice, rate} */
  const keyOf = it => [it.storyId,it.blockId,it.lang,it.voice,it.rate,hash(it.text)].join('|');

  const get = it => run('readonly',s=>s.get(keyOf(it)));
  async function put(it,data){
    const rec = {key:keyOf(it),storyId:it.storyId,blockId:it.blockId,lang:it.lang,voice:it.voice,rate:it.rate,
      hash:hash(it.text),audio:data.audio,words:data.words||[],savedAt:Date.now()};
    await run('readwrite',s=>s.put(rec));
    return rec;
  }
  const forStory = id => run('readonly',s=>s.index('story').getAll(id));
  async function removeStory(id){
    const keys = await run('readonly',s=>s.index('story').getAllKeys(id));
    if(keys.length) await run('readwrite',s=>{ keys.forEach(k=>s.delete(k)) });
  }
  const paragraphs = (story,lang) => story.blocks.filter(b=>b.type==='p' && b.t[lang]?.trim())
    .map(b=>({blockId:b.id,text:b.t[lang].trim()}));

  /* borra los audios de párrafos que ya no existen o cuyo texto cambió */
  async function prune(story){
    const valid = new Set();
    for(const b of story.blocks) if(b.type==='p') for(const lang in b.t) if(b.t[lang]?.trim()) valid.add(b.id+'|'+lang+'|'+hash(b.t[lang].trim()));
    const stale = (await forStory(story.id)).filter(r=>!valid.has(r.blockId+'|'+r.lang+'|'+r.hash)).map(r=>r.key);
    if(stale.length) await run('readwrite',s=>{ stale.forEach(k=>s.delete(k)) });
  }

  /* qué registro usar para cada párrafo: la voz (y velocidad) que cubra más; si falta, el más reciente de otra */
  async function plan(story,lang){
    const pars = paragraphs(story,lang), records = (await forStory(story.id)).filter(r=>r.lang===lang);
    const groups = new Map();
    const match = (r,p) => r.blockId===p.blockId && r.hash===hash(p.text);
    for(const r of records){
      if(!pars.some(p=>match(r,p))) continue;
      const g = r.voice+'|'+r.rate;
      groups.set(g,(groups.get(g)||0)+1);
    }
    const best = [...groups.entries()].sort((a,b)=>b[1]-a[1])[0]?.[0];
    const chosen = pars.map(p=>{
      const mine = records.filter(r=>match(r,p)).sort((a,b)=>b.savedAt-a.savedAt);
      return mine.find(r=>r.voice+'|'+r.rate===best) || mine[0] || null;
    });
    return {pars,chosen,mixed:new Set(chosen.filter(Boolean).map(r=>r.voice+'|'+r.rate)).size>1};
  }
  async function status(story,lang){
    const {pars,chosen,mixed} = await plan(story,lang);
    const saved = chosen.filter(Boolean).length;
    return {saved,total:pars.length,complete:pars.length>0 && saved===pars.length,mixed,
      missing:pars.filter((_,i)=>!chosen[i])};
  }
  async function exportMp3(story,lang){
    const {chosen,mixed} = await plan(story,lang);
    if(!chosen.length || chosen.some(r=>!r)) return null;
    return {blob:new Blob(chosen.map(r=>r.audio),{type:'audio/mpeg'}),mixed};
  }
  const safeName = t => (t||'cuento').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/[^a-z0-9]+/g,'-').replace(/(^-|-$)/g,'').slice(0,40) || 'cuento';
  function download(blob,name){
    const a = Object.assign(document.createElement('a'),{href:URL.createObjectURL(blob),download:name});
    document.body.append(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),4000);
  }
  return {get,put,keyOf,hash,forStory,removeStory,prune,status,exportMp3,paragraphs,safeName,download};
})();
