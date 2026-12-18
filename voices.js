/* voices.js — voces para leer en voz alta.
   Usa las voces del navegador. En Microsoft Edge incluye las voces
   «Online (Natural)», que suenan mucho más naturales (necesitan internet).
   Depende de la app principal: pref, LANGS, el(), select no; solo pref, LANGS y el(). */
'use strict';

const langCode = v => (v.lang||'').replace('_','-');
/* Edge a veces devuelve voces rotas con «undefined» en el nombre */
const usable = v => v && v.name && !/undefined/i.test(v.name);
const isNatural = v => /natural/i.test(v.name);
const allVoices = () => (window.speechSynthesis?.getVoices()||[]).filter(usable);

/* voces de un idioma: primero las naturales, luego las demás */
function voicesFor(lang){
  return allVoices()
    .filter(v=>langCode(v).toLowerCase().startsWith(lang))
    .sort((a,b)=>isNatural(b)-isNatural(a) || a.name.localeCompare(b.name));
}
/* nombre corto: «Microsoft Elvira Online (Natural) - Spanish (Spain)» → «Elvira» */
function voiceLabel(v){
  const short = v.name.replace(/^Microsoft\s+/i,'').replace(/\s+Online.*$/i,'').replace(/\s+-\s+.*$/,'');
  return `${isNatural(v)?'★ ':''}${short} (${langCode(v)})${isNatural(v)?' · natural':''}`;
}
const chosenVoice = lang => voicesFor(lang).find(v=>v.voiceURI===pref.get('voice.'+lang,''));

/* la que se usa al leer: la elegida; si no, una natural del país de la app; si no, cualquiera */
function bestVoice(lang){
  const list = voicesFor(lang);
  return chosenVoice(lang)
    || list.find(v=>isNatural(v) && langCode(v)===LANGS[lang].voice)
    || list.find(v=>isNatural(v))
    || list.find(v=>langCode(v)===LANGS[lang].voice)
    || list[0];
}

/* selector para el panel de opciones */
function voicePicker(lang){
  const list = el('select',{ariaLabel:'Voz en '+LANGS[lang].name,onchange:()=>pref.set('voice.'+lang,list.value)});
  const hint = el('p',{className:'muted'});
  const fill = ()=>{
    const voices = voicesFor(lang), natural = voices.filter(isNatural).length;
    const edge = EdgeTTS.isEdge ? EdgeTTS.voices(lang) : [];
    list.replaceChildren(el('option',{value:'',textContent:natural?'Automática (natural)':'Voz automática'}),
      ...voices.map(v=>el('option',{value:v.voiceURI,textContent:voiceLabel(v)})),
      edge.length ? el('optgroup',{label:'Voces de Edge online (experimental)'},
        ...edge.map(v=>el('option',{value:'edge:'+v.name,textContent:EdgeTTS.label(v)}))) : '');
    const saved = pref.get('voice.'+lang,'');
    list.value = [...list.options].some(o=>o.value===saved) ? saved : '';
    hint.textContent = edge.length ? 'Las voces ★ Edge online necesitan internet. Si fallan, elige otra.' : natural
      ? `${natural} voz/voces naturales de Edge en ${LANGS[lang].name}. Necesitan internet.`
      : /\bEdg(e|A)\//.test(navigator.userAgent)
        ? 'Edge no mostró voces naturales para este idioma. Prueba a actualizar Edge.'
        : 'Las voces naturales solo aparecen en Microsoft Edge.';
  };
  fill();                                    /* las voces pueden tardar en cargar */
  if(window.speechSynthesis) speechSynthesis.onvoiceschanged = fill;
  EdgeTTS.load().then(fill);
  return el('div',{},list,hint);
}

function makeUtterance(text,lang){
  const u = new SpeechSynthesisUtterance(text), voice = bestVoice(lang);
  u.lang = voice ? langCode(voice) : LANGS[lang].voice;
  if(voice) u.voice = voice;
  u.rate = Number(pref.get('rate','0.85'));
  return u;
}
function testVoice(lang){
  if(!window.speechSynthesis && !EdgeTTS.chosen(lang)) return alert('Este navegador no puede leer en voz alta.');
  const sample = {es:'Había una vez un cuento.',en:'Once upon a time there was a story.',
    it:"C'era una volta una storia.",pt:'Era uma vez uma história.'}[lang];
  stopSpeaking();
  const edge = EdgeTTS.chosen(lang);
  if(edge) return EdgeTTS.read(edge,[{text:sample}],{error:msg=>alert('Voz Edge: '+msg)});
  speechSynthesis.speak(makeUtterance(sample,lang));
}
