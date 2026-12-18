/* listen.js — reproducción con voces de Edge: por párrafo, oración o palabra,
   seguimiento palabra por palabra, y panel para guardar/exportar el audio.
   El audio de cada párrafo se genera una vez, se guarda (audio-store.js) y las
   oraciones y palabras se reproducen cortando ese mismo audio con los tiempos.
   Usa de la app: pref, LANGS, el().                                          */
'use strict';

const Listen = (()=>{
  const audio = new Audio();
  let run = 0, raf = 0, loadedKey = '', urlNow = null, endCurrent = null, active = null;
  const pending = new Map();

  /* ---- texto: palabras y oraciones ---- */
  const tokens = text => text.match(/\S+/g) || [];
  const norm = s => String(s||'').toLowerCase().replace(/[^\p{L}\p{N}'’-]/gu,'');
  function sentenceRanges(toks){
    const out = []; let from = 0;
    toks.forEach((t,i)=>{
      if(/[.!?…]+["'”’»)\]]*$/.test(t) || i===toks.length-1){ out.push({from,to:i}); from = i+1 }
    });
    return out;
  }
  const sentenceOf = (toks,i) => sentenceRanges(toks).find(r=>i>=r.from && i<=r.to) || {from:i,to:i};

  /* Une las palabras que devuelve el servicio con las del texto. Devuelve, por palabra,
     {s,e} en segundos (las que no coinciden se estiman entre sus vecinas), o null. */
  function align(toks,words){
    const nt = toks.map(norm), times = new Array(toks.length).fill(null);
    let k = 0, used = 0, hits = 0;
    while(k<nt.length && !nt[k]) k++;
    for(const w of words){
      const nb = norm(w.text); if(!nb || k>=nt.length) continue;
      let found = -1;
      for(let j=k;j<Math.min(nt.length,k+4);j++){
        const rest = j===k ? nt[j].slice(used) : nt[j];
        if(rest && (rest.startsWith(nb) || nb.startsWith(rest))){ found = j; break }
      }
      if(found<0) continue;
      if(found!==k){ k = found; used = 0 }
      const s = w.offset/1e7, e = (w.offset+w.duration)/1e7;
      times[k] = times[k] ? {s:times[k].s,e} : {s,e}; hits++;
      used += nb.length;
      if(used>=nt[k].length){ k++; used = 0; while(k<nt.length && !nt[k]) k++ }
    }
    if(!hits) return null;
    let last = 0;
    for(let i=0;i<times.length;i++){
      if(times[i]){ last = times[i].e; continue }
      const next = times.slice(i+1).find(Boolean);
      times[i] = {s:last,e:next?next.s:last};
    }
    return times;
  }

  /* ---- resaltado de la palabra que suena ---- */
  function mark(item,i){
    item.spans ||= item.node ? [...item.node.querySelectorAll('.w')] : [];
    if(active && active.item===item && active.i===i) return;
    active?.el?.classList.remove('active');
    const el = item.spans[i]; el?.classList.add('active');
    active = {item,i,el};
  }
  const unmark = ()=>{ active?.el?.classList.remove('active'); active = null };

  /* ---- reproducir un tramo del audio ---- */
  function play(rec,from,to,mine,item,times){
    return new Promise((ok,fail)=>{
      let cur = Math.max(0,times ? times.findIndex(x=>x.s>=from-0.01) : 0);
      const done = ()=>{ cancelAnimationFrame(raf); audio.onended = audio.onerror = null; audio.pause(); endCurrent = null; ok() };
      endCurrent = done;
      const tick = ()=>{
        if(mine!==run) return;
        const t = audio.currentTime;
        if(to!=null && t>=to) return done();
        if(times && item){
          while(cur+1<times.length && t>=times[cur+1].s) cur++;
          if(t>=times[cur].s-0.02) mark(item,cur);
        }
        raf = requestAnimationFrame(tick);
      };
      const go = ()=>{
        audio.onended = done;
        audio.onerror = ()=>{ cancelAnimationFrame(raf); endCurrent = null; fail(new Error('No se pudo reproducir el audio.')) };
        audio.currentTime = from;
        audio.play().then(tick).catch(e=>{ endCurrent = null; fail(e) });
      };
      if(loadedKey===rec.key) return go();
      if(urlNow) URL.revokeObjectURL(urlNow);
      urlNow = URL.createObjectURL(new Blob([rec.audio],{type:'audio/mpeg'}));
      loadedKey = rec.key;
      audio.onloadedmetadata = ()=>{ audio.onloadedmetadata = null; go() };
      audio.src = urlNow;
    });
  }
  function stop(){
    run++; cancelAnimationFrame(raf);
    endCurrent?.(); endCurrent = null;
    try{ audio.pause() }catch{}
    unmark();
  }

  /* ---- audio de un párrafo: de la base de datos o del servicio ---- */
  async function ensure(item,voice){
    const base = {storyId:item.storyId,blockId:item.blockId,lang:item.lang,text:item.text,voice,rate:pref.get('rate','0.85')};
    try{ const hit = await AudioStore.get(base); if(hit) return hit }catch{}
    const key = AudioStore.keyOf(base);
    if(!pending.has(key)) pending.set(key,(async()=>{
      try{
        const data = await EdgeTTS.synthText(item.text,voice);
        let rec; try{ rec = await AudioStore.put(base,data) }catch{ rec = {key,...data} }   /* sin espacio: se oye igual */
        document.dispatchEvent(new CustomEvent('audio-saved',{detail:{storyId:item.storyId}}));
        return rec;
      }finally{ pending.delete(key) }
    })());
    return pending.get(key);
  }
  /* avisa «generando…» solo si tarda */
  async function withBusy(promise,hooks){
    const t = setTimeout(()=>hooks.busy?.(true),250);
    try{ return await promise } finally{ clearTimeout(t); hooks.busy?.(false) }
  }

  /* items: [{storyId, blockId, lang, text, node?}] — párrafos seguidos */
  async function readItems(voice,items,hooks = {}){
    stop(); const mine = run;
    try{
      for(let i=0;i<items.length;i++){
        const rec = await withBusy(ensure(items[i],voice),hooks);
        if(mine!==run) return;
        if(i+1<items.length) ensure(items[i+1],voice).catch(()=>{});     /* prepara el siguiente */
        hooks.start?.(items[i]);
        await play(rec,0,null,mine,items[i],align(tokens(items[i].text),rec.words));
        if(mine!==run) return;
        hooks.end?.(items[i]);
      }
      hooks.done?.();
    }catch(e){ if(mine===run) hooks.error?.(e.message||String(e)) }
  }
  /* una oración ('sen') o una palabra ('word') del párrafo */
  async function playPart(voice,item,kind,index,hooks = {}){
    stop(); const mine = run;
    try{
      const rec = await withBusy(ensure(item,voice),hooks);
      if(mine!==run) return;
      const toks = tokens(item.text), times = align(toks,rec.words);
      let from = 0, to = null;
      if(times){
        const r = kind==='word' ? {from:index,to:index} : sentenceOf(toks,index);
        from = Math.max(0,times[r.from].s-0.03);
        to = times[r.to].e + (kind==='word' ? 0.06 : 0.12);
      }
      await play(rec,from,to,mine,item,times);
      if(mine===run) hooks.done?.();
    }catch(e){ if(mine===run) hooks.error?.(e.message||String(e)) }
  }
  /* frase de prueba, sin guardar */
  async function sample(voice,text){
    stop(); const mine = run;
    const data = await EdgeTTS.synthText(text,voice);
    if(mine!==run) return;
    await play({key:'sample'+Date.now(),audio:data.audio},0,null,mine,null,null);
  }

  /* ---- panel «Audio guardado» ---- */
  function panel(story,lang){
    let voice = EdgeTTS.chosen(lang);
    const info = el('p',{className:'muted'});
    const exportBtn = el('button',{textContent:'⬇ Exportar MP3',disabled:true});
    const genBtn = el('button',{textContent:'⏬ Generar el audio que falta',disabled:true});
    const delBtn = el('button',{className:'danger',textContent:'🗑 Borrar audio guardado',disabled:true});
    const box = el('div',{className:'audiobox'},info,exportBtn,genBtn,delBtn);
    let generating = false, stopGen = false;
    async function refresh(){
      voice = EdgeTTS.chosen(lang);
      try{
        const st = await AudioStore.status(story,lang), any = (await AudioStore.forStory(story.id)).length;
        info.textContent = `Audio guardado: ${st.saved} de ${st.total} párrafos en ${LANGS[lang].name}.`+
          (st.mixed ? ' Hay voces mezcladas.' : '')+(voice ? '' : ' Elige una voz ★ de Edge para guardar audio.');
        exportBtn.disabled = !st.complete;
        genBtn.disabled = !voice || (st.complete && !generating);
        delBtn.disabled = !any;
      }catch{ info.textContent = 'No se pudo leer el audio guardado.' }
    }
    const onSaved = e=>{
      if(!box.isConnected) return document.removeEventListener('audio-saved',onSaved);
      if(e.detail.storyId===story.id) refresh();
    };
    document.addEventListener('audio-saved',onSaved);
    const onChange = ()=>{ if(!box.isConnected) return document.removeEventListener('change',onChange); refresh() };
    document.addEventListener('change',onChange);
    exportBtn.onclick = async()=>{
      const r = await AudioStore.exportMp3(story,lang);
      if(!r) return alert('Todavía faltan párrafos. Usa «Generar el audio que falta».');
      AudioStore.download(r.blob,`${AudioStore.safeName(story.titles[lang]||story.titles.es)}-${lang}.mp3`);
      if(r.mixed) alert('Aviso: algunos párrafos se grabaron con otra voz o velocidad, y se unieron igual.');
    };
    genBtn.onclick = async()=>{
      if(generating){ stopGen = true; genBtn.textContent = 'Deteniendo…'; return }
      generating = true; stopGen = false;
      try{
        const st = await AudioStore.status(story,lang); let n = 0;
        for(const p of st.missing){
          if(stopGen) break;
          genBtn.textContent = `⏹ Generando ${++n} de ${st.missing.length}… (toca para detener)`;
          await ensure({storyId:story.id,blockId:p.blockId,lang,text:p.text},voice);
        }
      }catch(e){ alert('Voz Edge: '+(e.message||e)) }
      generating = false; genBtn.textContent = '⏬ Generar el audio que falta'; refresh();
    };
    delBtn.onclick = async()=>{
      if(!confirm('¿Borrar el audio guardado de este cuento (todos los idiomas)? Podrás generarlo otra vez.')) return;
      await AudioStore.removeStory(story.id);
      document.dispatchEvent(new CustomEvent('audio-saved',{detail:{storyId:story.id}})); refresh();
    };
    Promise.resolve().then(refresh);
    return box;
  }

  return {tokens,sentenceRanges,sentenceOf,align,readItems,playPart,sample,stop,panel};
})();
