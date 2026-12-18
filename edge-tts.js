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
  /* parámetros de acceso del servicio nuevo */
  async function auth(extra = {}){
    return new URLSearchParams({...extra,'Ocp-Apim-Subscription-Key':CFG.key,
      'Sec-MS-GEC':await secMsGec(),'Sec-MS-GEC-Version':CFG.gecVersion});
  }
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(16).slice(2)+Date.now().toString(16)).replace(/-/g,'');
  const esc = t => t.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));

  /* ---- lista de voces ---- */
  function load(){
    if(!isEdge) return Promise.resolve(list);
    try{ const saved = JSON.parse(pref.get('edgeVoices','')); if(Array.isArray(saved) && saved.length) list = saved }catch{}
    return loading ||= auth().then(q=>fetch(`${CFG.voicesUrl}?${q}`)).then(r=>{ if(!r.ok) throw new Error(r.status); return r.json() })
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
  function once(text,voice){
    return new Promise(async (ok,fail)=>{
      const parts = []; let over = false, ws, timer;
      const finish = (fn,arg) => {
        if(over) return; over = true; clearTimeout(timer);
        try{ ws && ws.close() }catch{}
        fn(arg);
      };
      const arm = ()=>{ clearTimeout(timer); timer = setTimeout(()=>finish(fail,new Error('El servicio tardó demasiado en responder.')),30000) };
      try{
        const id = uuid();
        const params = await auth({ConnectionId:id});
        const pct = Math.round((Number(pref.get('rate','0.85'))-1)*100);
        const ts = new Date().toString();
        const locale = voice.split('-').slice(0,2).join('-');
        const config = `X-Timestamp: ${ts}\r\nContent-Type: application/json; charset=utf-8\r\nPath: speech.config\r\n\r\n`+
          JSON.stringify({context:{synthesis:{audio:{metadataoptions:{sentenceBoundaryEnabled:false,wordBoundaryEnabled:true},
            outputFormat:'audio-24khz-48kbitrate-mono-mp3'}}}});
        const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${locale}'>`+
          `<voice name='${voice}'><prosody pitch='+0Hz' rate='${pct>=0?'+':''}${pct}%' volume='+0%'>${esc(text)}</prosody></voice></speak>`;
        const ssmlMsg = `X-RequestId: ${id}\r\nContent-Type: application/ssml+xml\r\nX-Timestamp: ${ts}\r\nPath: ssml\r\n\r\n${ssml}`;
        ws = new WebSocket(`${CFG.wss}?${params}`);
        ws.binaryType = 'arraybuffer';
        arm();
        ws.onopen = ()=>{ ws.send(config); ws.send(ssmlMsg) };
        ws.onmessage = ev=>{
          arm();
          if(typeof ev.data==='string'){
            if(/Path:\s*turn\.end/.test(ev.data))
              parts.length ? finish(ok,new Blob(parts,{type:'audio/mpeg'})) : finish(fail,new Error('No llegó audio.'));
          }else{
            const size = new DataView(ev.data).getUint16(0);   /* los 2 primeros bytes: largo de la cabecera */
            if(ev.data.byteLength>size+2) parts.push(ev.data.slice(2+size));
          }
        };
        ws.onerror = ()=>finish(fail,new Error('El servicio rechazó la conexión. Si pasa siempre, avísame.'));
        ws.onclose = ()=>finish(fail,new Error('La conexión se cerró antes de recibir el audio.'));
      }catch(e){ finish(fail,e) }
    });
  }
  /* El servicio rechaza ráfagas: una conexión a la vez, pausa entre ellas y reintentos */
  const RETRIES = 4, MIN_GAP = 350;
  let lastStart = 0, busy = Promise.resolve();
  function synth(text,voice,cancelled){
    const task = async ()=>{
      let last;
      for(let n=0;n<=RETRIES;n++){
        if(cancelled()) throw new Error('cancelado');
        const wait = lastStart+MIN_GAP-Date.now();
        if(wait>0) await sleep(wait);
        lastStart = Date.now();
        try{ return await once(text,voice) }
        catch(e){ last = e; if(n<RETRIES) await sleep(800*2**n+Math.random()*300) }
      }
      throw last;
    };
    const result = busy.then(task);
    busy = result.catch(()=>{});
    return result;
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
    const queue = items.flatMap(item=>chunks(item.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,' ')).map((text,i,all)=>({item,text,last:i===all.length-1})));
    const jobs = [];
    const job = i => jobs[i] ||= (queue[i] ? synth(queue[i].text,voice,()=>mine!==run) : null);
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
      if(mine===run && err.message!=='cancelado') hooks.error?.(err.message||String(err));
    }
  }
  return {isEdge,load,voices,label,chosen,read,stop};
})();
