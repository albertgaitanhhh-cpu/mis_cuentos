/* edge-tts.js — voces neuronales de Microsoft Edge (EXPERIMENTAL).
   Se conecta por WebSocket al servicio de lectura de Edge. Necesita internet y,
   según el servicio, solo funciona en Microsoft Edge. Es un servicio no oficial
   y puede cambiar. Depende de la app solo en pref (preferencias) y LANGS no.   */
'use strict';

const EdgeTTS = (()=>{
  const CFG = {
    wss: 'wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1',
    voicesUrl: 'https://api.msedgeservices.com/tts/cognitiveservices/voices/list',
    key: '6A5AA1D4EAFF4E9FB37E23D68491D6F4',
    gecVersion: '1-143.0.3650.75'
  };
  const WIN_EPOCH = 11644473600n;
  const MAX_CHARS = 800;                        /* texto por petición */
  const isEdge = /Edg(A|iOS)?\//.test(navigator.userAgent);
  const WANTED = /^(es|en|it|pt)-/i;

  /* lista de respaldo por si no se puede descargar la oficial */
  const FALLBACK = ['es-BO-MarceloNeural','es-BO-SofiaNeural','es-ES-ElviraNeural','es-ES-AlvaroNeural',
    'es-MX-DaliaNeural','es-MX-JorgeNeural','es-AR-ElenaNeural','es-AR-TomasNeural',
    'en-US-AriaNeural','en-US-GuyNeural','en-US-JennyNeural','en-GB-SoniaNeural','en-GB-RyanNeural',
    'it-IT-ElsaNeural','it-IT-IsabellaNeural','it-IT-DiegoNeural',
    'pt-BR-FranciscaNeural','pt-BR-AntonioNeural','pt-PT-RaquelNeural','pt-PT-DuarteNeural']
    .map(name=>({name,locale:name.split('-').slice(0,2).join('-')}));

  let list = FALLBACK, loading = null;

  /* ---- código Sec-MS-GEC: SHA-256 de la hora de Windows (a 5 min) + clave ---- */
  async function secMsGec(skewSec = 0){
    let s = BigInt(Math.floor(Date.now()/1000)+skewSec) + WIN_EPOCH;
    s -= s % 300n;
    const data = new TextEncoder().encode(`${s*10000000n}${CFG.key}`);
    const hash = await crypto.subtle.digest('SHA-256',data);
    return [...new Uint8Array(hash)].map(b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();
  }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(16).slice(2)+Date.now().toString(16)).replace(/-/g,'');
  const esc = t => t.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));

  /* ---- lista de voces ---- */
  function load(){
    if(!isEdge) return Promise.resolve(list);
    try{ const saved = JSON.parse(pref.get('edgeVoices','')); if(Array.isArray(saved) && saved.length) list = saved }catch{}
    return loading ||= fetch(CFG.voicesUrl).then(r=>{ if(!r.ok) throw new Error(r.status); return r.json() })
      .then(data=>{
        const found = data.filter(v=>WANTED.test(v.Locale||'')).map(v=>({name:v.ShortName,locale:v.Locale,gender:v.Gender}));
        if(found.length){ list = found; pref.set('edgeVoices',JSON.stringify(found)) }
        return list;
      }).catch(()=>list);
  }
  const voices = lang => list.filter(v=>v.locale.toLowerCase().startsWith(lang+'-'))
    .sort((a,b)=>a.locale.localeCompare(b.locale) || a.name.localeCompare(b.name));
  const label = v => {
    const short = v.name.split('-').slice(2).join('-').replace(/Neural$/,'');
    return `★ ${short} (${v.locale})${v.gender?' · '+(v.gender==='Female'?'♀':'♂'):''} · Edge online`;
  };
  const chosen = lang => { const v = pref.get('voice.'+lang,''); return v.startsWith('edge:') ? v.slice(5) : '' };

  /* ---- una petición: texto → audio MP3 ---- */
  async function synth(text,voice){
    const gec = await secMsGec();
    const url = `${CFG.wss}?TrustedClientToken=${CFG.key}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${CFG.gecVersion}&ConnectionId=${uuid()}`;
    const pct = Math.round((Number(pref.get('rate','0.85'))-1)*100);
    const locale = voice.split('-').slice(0,2).join('-');
    const stamp = new Date().toISOString();
    const config = `X-Timestamp:${stamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n`+
      '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n';
    const ssml = `X-RequestId:${uuid()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp}\r\nPath:ssml\r\n\r\n`+
      `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${locale}'><voice name='${voice}'>`+
      `<prosody pitch='+0Hz' rate='${pct>=0?'+':''}${pct}%' volume='+0%'>${esc(text)}</prosody></voice></speak>`;
    return new Promise((ok,fail)=>{
      const parts = []; let ended = false, over = false;
      let ws;
      const finish = err => {
        if(over) return; over = true; clearTimeout(timer);
        try{ ws.close() }catch{}
        err ? fail(err) : ok(new Blob(parts,{type:'audio/mpeg'}));
      };
      const timer = setTimeout(()=>finish(new Error('El servicio tardó demasiado en responder.')),25000);
      try{ ws = new WebSocket(url) }catch(e){ return finish(new Error('No se pudo abrir la conexión.')) }
      ws.binaryType = 'arraybuffer';
      ws.onopen = ()=>{ ws.send(config); ws.send(ssml) };
      ws.onmessage = e=>{
        if(typeof e.data==='string'){ if(/Path:turn\.end/.test(e.data)){ ended = true; finish() } return }
        const size = new DataView(e.data).getUint16(0);              /* los 2 primeros bytes: largo de la cabecera */
        const head = new TextDecoder().decode(e.data.slice(2,2+size));
        if(/Path:audio/.test(head) && e.data.byteLength>2+size) parts.push(e.data.slice(2+size));
      };
      ws.onerror = ()=>finish(new Error('No se pudo conectar. Revisa internet y que la hora del teléfono sea automática.'));
      ws.onclose = ()=>{ if(!ended) finish(new Error('El servicio cerró la conexión (puede rechazar este navegador o el código).')) };
    });
  }

  /* ---- reproducción ---- */
  let audio = null, release = null, run = 0;
  function play(blob){
    return new Promise((ok,fail)=>{
      const url = URL.createObjectURL(blob);
      audio ||= new Audio();
      const clean = ()=>{ URL.revokeObjectURL(url); release = null };
      audio.onended = ()=>{ clean(); ok() };
      audio.onerror = ()=>{ clean(); fail(new Error('No se pudo reproducir el audio.')) };
      release = ()=>{ clean(); ok() };
      audio.src = url;
      audio.play().catch(e=>{ clean(); fail(e) });
    });
  }
  function stop(){
    run++;
    if(audio){ audio.onended = audio.onerror = null; audio.pause(); audio.removeAttribute('src') }
    release?.();
  }
  function chunks(text){
    const out = []; let cur = '';
    for(const s of text.match(/[^.!?…]+[.!?…]*\s*/g)||[text]){
      if(cur && (cur+s).length>MAX_CHARS){ out.push(cur); cur = '' }
      cur += s;
      while(cur.length>MAX_CHARS){ out.push(cur.slice(0,MAX_CHARS)); cur = cur.slice(MAX_CHARS) }
    }
    if(cur.trim()) out.push(cur);
    return out;
  }
  /* items: [{text, node?}] — hooks: start(item), end(item), done(), error(mensaje) */
  async function read(voice,items,hooks){
    stop();
    const mine = run;
    const queue = items.flatMap(item=>chunks(item.text).map((text,i,all)=>({item,text,last:i===all.length-1})));
    const jobs = [];
    const job = i => jobs[i] ||= (queue[i] ? synth(queue[i].text,voice) : null);
    try{
      for(let i=0;i<queue.length;i++){
        const blob = await job(i);
        if(mine!==run) return;
        const next = job(i+1); next?.catch(()=>{});          /* prepara el siguiente mientras suena este */
        if(i===0 || queue[i-1].last) hooks.start?.(queue[i].item);
        await play(blob);
        if(mine!==run) return;
        if(queue[i].last) hooks.end?.(queue[i].item);
      }
      hooks.done?.();
    }catch(err){
      if(mine===run) hooks.error?.(err.message||String(err));
    }
  }
  return {isEdge,load,voices,label,chosen,read,stop};
})();
