import './style.css';
import './auto-backup.js';
import {createBackup,parseBackup,importedTranscript,MAX_BACKUP_BYTES,autoBackupPreferences} from './backup.js';
import {setupUpdates,restoreUpdateDraft} from './updates.js';
import {DEFAULT_VOCABULARY,parseVocabulary,suggestions,applyCorrection,formatSpeech,appendTranscript,wordCount,hasSpeech,downsample} from './text.js';
const $=id=>document.getElementById(id), BASE=new URL('./',document.baseURI).href;
const PREF='dictation.preferences.v1';
let prefs={model:'tiny',format:true,vocabulary:DEFAULT_VOCABULARY};try{prefs={...prefs,...JSON.parse(localStorage.getItem(PREF)||'{}')}}catch{}
const migrated=prefs.runtimeProfile!=='cpu-v1';
if(migrated||!['tiny','base','small'].includes(prefs.model))prefs.model='tiny';
prefs.runtimeProfile='cpu-v1';
try{localStorage.setItem(PREF,JSON.stringify(prefs))}catch{}
const modelName=()=>({tiny:'Tiny',base:'Base',small:'Small'}[prefs.model]);
let worker,seq=0,pending=new Map(),ready=false,busy=false,recording=false,audio,recordTimer,started=0,autoStopTimer,copyTimer,updates,transferring=false,importCandidate=null,workerModel=null;
const autoBackup=globalThis.AutoBackup.create({
  id:'dictation-iphone',name:'Dictation settings',
  read:()=>autoBackupPreferences(prefs),
  validate:autoBackupPreferences,
  canRestore:()=>!busy&&!recording&&!transferring,
  serialize:(data,entry)=>createBackup(data,undefined,false,new Date(entry.savedAt)),
  parse(text){
    const parsed=parseBackup(text);
    if(parsed.transcript!==undefined || parsed.legacy)throw Error('Use Move to another phone to import that backup.');
    return {...parsed.settings,vocabulary:parsed.vocabulary};
  },
  apply(data){
    if(busy||recording||transferring)throw Error('Finish recording or transferring first.');
    const next={...prefs,...data};
    localStorage.setItem(PREF,JSON.stringify(next));
    const modelChanged=prefs.model!==next.model;prefs=next;
    $('model').value=prefs.model;$('format').checked=prefs.format;$('vocabulary').value=prefs.vocabulary;
    sync();if(modelChanged)prepare(false);return true;
  },
});
$('openAutoBackup').onclick=()=>autoBackup.open();
function save(){try{localStorage.setItem(PREF,JSON.stringify(prefs));autoBackup.capture()}catch{$('notice').textContent='Settings could not be saved. Browser storage may be full.'}}
function status(text){$('status').textContent=text}
function sync(){updates?.refresh();const text=$('transcript').value;$('wordCount').textContent=`${wordCount(text)} words`;$('copy').disabled=busy||recording||!text.trim();$('clear').disabled=busy||recording||!text;$('mic').disabled=busy||!ready;$('mic').classList.toggle('recording',recording);$('mic').setAttribute('aria-label',recording?'Stop dictating':'Start dictating');$('mic').setAttribute('aria-pressed',String(recording));$('micLabel').textContent=recording?'Tap to stop':busy?'Working on your device…':ready?'Tap to dictate':'Prepare your model below';$('dot').className='dot '+(recording?'recording':ready?'ready':'');for(const id of ['model','download','setup','deleteModels','settingsOpen','exportBackup','shareBackup','importBackup','applyImport','openAutoBackup'])$(id).disabled=busy||recording||transferring;$('setup').hidden=ready;$('progress').hidden=!busy;for(const id of ['cancelWork','cancelSettings'])$(id).hidden=!busy||recording||pending.size===0;$('engineTest').disabled=busy||recording||!ready;$('suggestions').hidden=true;if(!busy&&!recording)renderSuggestions()}
function renderSuggestions(){const box=$('suggestions');box.replaceChildren();const matches=suggestions($('transcript').value,parseVocabulary(prefs.vocabulary));if(!matches.length)return;box.hidden=false;const label=document.createElement('div');label.textContent='Optional medical spelling suggestions · review before applying';box.append(label);for(const match of matches){const b=document.createElement('button');b.type='button';b.textContent=`${match.heard} → ${match.term}`;b.onclick=()=>{$('transcript').value=applyCorrection($('transcript').value,match);sync();status('Correction applied. Review the transcript before copying.')};box.append(b)}}
function resetEngine(message='Speech engine stopped. Prepare the model to try again.'){
  worker?.terminate();worker=null;workerModel=null;ready=false;
  for(const task of pending.values()){clearTimeout(task.timeout);task.reject(Error(message))}pending.clear();
}
function ensureWorker(){
  if(worker)return;
  worker=new Worker(new URL('./asr-worker.js',import.meta.url),{type:'module'});workerModel=prefs.model;
  worker.onmessage=({data})=>{
    if(data.type==='progress'){$('progress').value=data.progress||0;status(`${data.download?'Preparing':'Loading cached'} ${modelName()} · ${Math.round(data.progress||0)}% of current file`);return}
    const task=pending.get(data.id);if(task){clearTimeout(task.timeout);pending.delete(data.id);data.error?task.reject(Error(data.error)):task.resolve(data)}
  };
  worker.onerror=()=>{resetEngine();sync()};
  worker.onmessageerror=()=>{resetEngine('Could not communicate with the speech engine. Please prepare it again.');sync()};
}
function request(action,extra={}){
  ensureWorker();
  return new Promise((resolve,reject)=>{
    const id=++seq;
    const timeout=setTimeout(()=>resetEngine(action==='load'?'Model preparation timed out. Check your connection and retry.':'Transcription took too long. Try Tiny English and a 5–10 second recording.'),action==='load'?300000:120000);
    pending.set(id,{resolve,reject,timeout});$('cancelWork').hidden=false;$('cancelSettings').hidden=false;
    try{worker.postMessage({id,action,model:prefs.model,baseURL:BASE,...extra},extra.samples?[extra.samples.buffer]:[])}catch(error){clearTimeout(timeout);pending.delete(id);reject(error)}
  });
}
$('cancelWork').onclick=$('cancelSettings').onclick=()=>{resetEngine('Cancelled. Your existing transcript is unchanged.');status('Cancelled');sync()};
async function prepare(download=false){if(busy||recording)return;if(worker&&workerModel!==prefs.model)resetEngine();busy=true;ready=false;$('notice').textContent='';$('progress').value=0;status(download?'Preparing model download…':'Checking downloaded model…');sync();try{if(download){if(!('caches'in window))throw Error('This browser cannot store models. Use Safari outside Private Browsing.');await caches.open('transformers-cache');await navigator.storage?.persist?.().catch(()=>false)}await request('load',{download});ready=true;status(`${modelName()} English ready · on-device`);$('settingsStatus').textContent='Selected model is ready. Close Settings to dictate.'}catch(e){status('Model preparation needed');if(download)$('notice').textContent=e.message;$('settingsStatus').textContent=e.message}finally{busy=false;sync()}}
async function start(){if(busy||recording||!ready)return;busy=true;$('notice').textContent='';status('Opening microphone…');sync();let stream,ctx;try{if(!navigator.mediaDevices?.getUserMedia)throw Error('Microphone access requires Safari on HTTPS.');stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true}});ctx=new AudioContext();await ctx.resume();await ctx.audioWorklet.addModule(new URL('audio-worklet.js',BASE));const source=ctx.createMediaStreamSource(stream),node=new AudioWorkletNode(ctx,'capture'),mute=ctx.createGain();mute.gain.value=0;const session={stream,ctx,source,node,mute,chunks:[],samples:0,resolveFlush:null};node.port.onmessage=({data})=>{if(data.flushed){session.resolveFlush?.();return}const remaining=16000*30-session.samples;if(remaining<=0)return;const part=data.length<=remaining?data:data.slice(0,remaining);session.chunks.push(part);session.samples+=part.length;let peak=0;for(const value of part)peak=Math.max(peak,Math.abs(value));$('micLevel').value=Math.min(1,peak*4)};source.connect(node);node.connect(mute);mute.connect(ctx.destination);audio=session;recording=true;started=Date.now();$('timer').textContent='00:00';recordTimer=setInterval(()=>{const s=Math.floor((Date.now()-started)/1000);$('timer').textContent=`${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`},250);autoStopTimer=setTimeout(()=>{stop('Stopped at 30 seconds to limit memory use. Continue with another recording.')},30000);stream.getAudioTracks()[0].onended=()=>{if(recording)stop('Recording was interrupted. Review the captured text.')};ctx.onstatechange=()=>{if(ctx.state==='interrupted'&&recording)stop('Recording was interrupted.')};status('Listening · tap Stop to see text')}catch(e){stream?.getTracks().forEach(t=>t.stop());await ctx?.close().catch(()=>{});status('Microphone unavailable');$('notice').textContent=e.name==='NotAllowedError'?'Allow microphone access in Safari, then tap the microphone again.':e.message}finally{busy=false;sync()}}
async function stop(note=''){if(!recording||busy)return;recording=false;busy=true;clearInterval(recordTimer);clearTimeout(autoStopTimer);$('micLevel').value=0;const session=audio;audio=null;status('Transcribing on your phone…');sync();$('notice').textContent=note;let samples;try{session.stream.getTracks().forEach(t=>{t.onended=null;t.stop()});session.ctx.onstatechange=null;await new Promise(resolve=>{session.resolveFlush=resolve;session.node.port.postMessage('flush');setTimeout(resolve,400)});session.node.port.onmessage=null;session.source.disconnect();session.node.disconnect();session.mute.disconnect();await session.ctx.close();const input=new Float32Array(session.samples);let offset=0;for(const part of session.chunks){input.set(part,offset);offset+=part.length;part.fill(0)}session.chunks=[];samples=input;if(!hasSpeech(samples)){status('No clear speech captured. Tap to try again.');return}const result=await request('transcribe',{samples});const text=formatSpeech(result.text,prefs.format);if(text){$('transcript').value=appendTranscript($('transcript').value,text);status('Ready to review and copy')}else status('No speech recognized. Tap to try again.')}catch(e){status('Could not transcribe this recording');$('notice').textContent=e.message;session.stream.getTracks().forEach(t=>t.stop());await session.ctx.close().catch(()=>{})}finally{if(samples?.byteLength)samples.fill(0);session.chunks.forEach(p=>p.fill(0));session.chunks=[];busy=false;sync()}}
$('mic').onclick=()=>recording?stop():start();$('setup').onclick=()=>prepare(true);$('download').onclick=()=>prepare(true);
$('copy').onclick=async()=>{try{await navigator.clipboard.writeText($('transcript').value);status('Copied. Switch apps and paste.');$('copy').firstChild.textContent='Copied ✓ ';clearTimeout(copyTimer);copyTimer=setTimeout(()=>$('copy').firstChild.textContent='Copy transcript ',2500)}catch{$('transcript').focus();$('transcript').select();$('notice').textContent='Copy was blocked. Touch and hold the selected text and choose Copy.'}};
$('clear').onclick=()=>{if(confirm('Clear this transcript? It cannot be recovered.')){$('transcript').value='';$('notice').textContent='';status(ready?'Ready to dictate':'Download a model to get started');sync()}};
$('transcript').oninput=sync;$('settingsOpen').onclick=()=>$('settings').showModal();$('model').value=prefs.model;$('format').checked=prefs.format;$('vocabulary').value=prefs.vocabulary;
$('model').onchange=()=>{prefs.model=$('model').value;save();prepare(false)};$('format').onchange=()=>{prefs.format=$('format').checked;save()};$('saveVocabulary').onclick=()=>{prefs.vocabulary=parseVocabulary($('vocabulary').value).map(x=>x.term+(x.heard?' | '+x.heard:'')).join('\n');$('vocabulary').value=prefs.vocabulary;save();$('settingsStatus').textContent='Vocabulary saved on this device.';sync()};
function backupFile(){
  const text=createBackup({...prefs,vocabulary:$('vocabulary').value},$('transcript').value,$('includeTranscript').checked);
  return new File([text],`dictation-backup-${new Date().toISOString().slice(0,10)}.json`,{type:'application/json'});
}
function downloadBackup(file){const url=URL.createObjectURL(file),a=document.createElement('a');a.href=url;a.download=file.name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000)}
$('exportBackup').onclick=()=>{try{downloadBackup(backupFile());$('transferStatus').textContent='Backup file prepared. Save it in Files, then import it on your new phone.'}catch(e){$('transferStatus').textContent=e.message}};
$('shareBackup').hidden=!navigator.share;
$('shareBackup').onclick=async()=>{
  if(busy||recording||transferring)return;
  try{
    const file=backupFile();
    if(!navigator.canShare?.({files:[file]})){downloadBackup(file);$('transferStatus').textContent='File sharing is unavailable here. Save the downloaded backup instead.';return}
    transferring=true;sync();
    await navigator.share({files:[file],title:'Dictation backup'});
    $('transferStatus').textContent='Backup shared. Import the file in Dictation on your new phone.';
  }catch(e){$('transferStatus').textContent=e.name==='AbortError'?'Sharing cancelled.':e.message}
  finally{transferring=false;sync()}
};
$('importBackup').onchange=async event=>{
  const file=event.target.files[0];if(!file)return;
  transferring=true;importCandidate=null;$('importPreview').hidden=true;sync();
  try{
    if(file.size>MAX_BACKUP_BYTES)throw Error('Backup must be smaller than 1 MB.');
    importCandidate=parseBackup(await file.text());
    const terms=parseVocabulary(importCandidate.vocabulary).length;
    $('importSummary').textContent=importCandidate.legacy
      ? `Vocabulary-only backup: ${terms} entries. Replaces your vocabulary; other settings and text stay as they are.`
      : `${{tiny:'Tiny',base:'Base',small:'Small'}[importCandidate.settings.model]} English, formatting ${importCandidate.settings.format?'on':'off'}, ${terms} vocabulary entries. Replaces your saved settings and vocabulary.`;
    $('importDraftOptions').hidden=importCandidate.transcript===undefined;
    $('importDraftMode').value='append';
    $('importDraftSummary').textContent=importCandidate.transcript===undefined?'No transcript in this backup.':`Includes a transcript (${wordCount(importCandidate.transcript)} words).`;
    $('importPreview').hidden=false;$('transferStatus').textContent='Review the backup below, then tap Import backup to apply it.';
  }catch(e){$('transferStatus').textContent=e.message}
  finally{event.target.value='';transferring=false;sync()}
};
$('cancelImport').onclick=()=>{importCandidate=null;$('importPreview').hidden=true;$('transferStatus').textContent='Import cancelled. Nothing changed.'};
$('applyImport').onclick=()=>{
  if(!importCandidate||busy||recording||transferring)return;
  const candidate=importCandidate;
  const nextPrefs={...prefs,...candidate.settings,vocabulary:candidate.vocabulary};
  const nextText=importedTranscript($('transcript').value,candidate,$('importDraftMode').value);
  try{localStorage.setItem(PREF,JSON.stringify(nextPrefs))}catch{$('transferStatus').textContent='Could not save the imported settings. Free up browser storage and try again. Nothing changed.';return}
  const modelChanged=prefs.model!==nextPrefs.model;prefs=nextPrefs;autoBackup.capture();
  $('model').value=prefs.model;$('format').checked=prefs.format;$('vocabulary').value=prefs.vocabulary;$('transcript').value=nextText;
  importCandidate=null;$('importPreview').hidden=true;
  $('transferStatus').textContent='Backup imported. Copy any restored text before closing. Download the selected speech model on this phone if needed.';
  sync();if(modelChanged)prepare(false);
};
$('deleteModels').onclick=async()=>{if(!confirm('Remove downloaded speech models? You will need internet to download them again.'))return;busy=true;sync();try{await request('dispose');await caches.delete('transformers-cache');ready=false;status('Speech models removed');$('settingsStatus').textContent='Speech model cache removed. Your vocabulary is retained.'}catch(e){$('settingsStatus').textContent=e.message}finally{busy=false;sync()}};
document.addEventListener('visibilitychange',()=>{if(document.hidden&&recording)stop('Recording stopped when you left the app. Review the captured text.')});window.addEventListener('pagehide',()=>{audio?.stream.getTracks().forEach(t=>t.stop())});
try{const restored=restoreUpdateDraft(sessionStorage);if(restored!==null){$('transcript').value=restored;$('notice').textContent='App updated. Your draft was restored; review and copy when ready.'}}catch{$('notice').textContent='Temporary update storage is unavailable. Copy your draft before reloading.'}
$('appVersion').textContent=`Version ${__APP_VERSION__}`;
updates=setupUpdates({baseURL:BASE,entryURL:import.meta.url,getState:()=>({busy,recording,draft:$('transcript').value,dialogOpen:$('settings').open,unsavedSettings:$('vocabulary').value!==prefs.vocabulary,transferring}),banner:$('updateBanner'),message:$('updateMessage'),applyButton:$('applyUpdate'),checkButton:$('checkUpdate'),updateStatus:$('updateStatus'),offlineLabel:$('offlineLabel')});
$('settings').addEventListener('close',()=>updates.refresh());
if(migrated)$('notice').textContent='Updated for iPhone stability. Tiny English is now selected. Prepare it below; text appears after you tap Stop.';
sync();status('Tap Prepare to load Whisper when you are ready.');

$('engineTest').onclick=async()=>{
  if(busy||recording||!ready)return;
  busy=true;sync();$('engineTestResult').textContent='Loading public speech sample…';status('Testing speech recognition…');
  let ctx;
  try{
    const response=await fetch('https://huggingface.co/datasets/Xenova/transformers.js-docs/resolve/main/jfk.wav',{signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw Error('Sample download failed. Connect to the internet and retry.');
    ctx=new AudioContext();const decoded=await ctx.decodeAudioData(await response.arrayBuffer());
    const samples=downsample(decoded.getChannelData(0),decoded.sampleRate);await ctx.close();ctx=null;
    $('engineTestResult').textContent='Transcribing the public sample on your device…';
    const result=await request('transcribe',{samples});
    if(!result.text.trim())throw Error('The speech engine returned no text.');
    $('engineTestResult').textContent='Speech test completed: '+result.text;
    status('Speech test completed. Your draft is unchanged.');
  }catch(error){$('engineTestResult').textContent=error.message;status('Speech test did not complete')}
  finally{await ctx?.close().catch(()=>{});busy=false;sync()}
};
