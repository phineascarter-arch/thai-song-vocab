const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const base=path.resolve(__dirname,'../assets');
function harness(preferences,options={}){
  class Element {
    constructor(){this.children=[];this.handlers={};this.dataset={};this.style={setProperty(){}};this.classList={toggle(){},contains(){return false;},add(){},remove(){}};this.value='';this.paused=true;this.textContent='';}
    addEventListener(n,f){(this.handlers[n]??=[]).push(f);} removeEventListener(){}
    emit(n,e={}){for(const f of this.handlers[n]||[])f({target:this,...e});}
    replaceChildren(...x){this.children=x;} append(...x){this.children.push(...x);} setAttribute(n,v){this[n]=v;} removeAttribute(n){delete this[n];} pause(){this.paused=true;} play(){this.paused=false;this.emit('play');return Promise.resolve();}
  }
  const nodes=new Map(),get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
  const lines=options.lines||[0,1].map(i=>({id:String(i),thai:'ไทย'+i,roman:'thai',zh:'中文',words:[],start:10+i*10,end:15+i*10,timingVerified:false,timingKind:'caption-reference',timingSourceVideoId:'abcdefghijk'}));
  get('lessonData').textContent=JSON.stringify({id:'test',videoId:'abcdefghijk',lines,audioBank:{}});
  const intervals=new Map(),pauseEvents=[];const gapButton=new Element();gapButton.dataset={setting:'gap',value:'0'};let timerId=0,player,storage=preferences?JSON.stringify({schemaVersion:1,lessonId:'test',practiced:[],stars:[],words:[],edits:{},preferences}):null;
  let clock=Date.now();class TestDate extends Date {static now(){return clock;}}
  const sandbox={console,DOMException,URL,Blob,Math,Date:TestDate,JSON,Number,Set,Promise,navigator:{},localStorage:{getItem:()=>storage,setItem:(k,v)=>storage=v},setTimeout:()=>++timerId,clearTimeout(){},setInterval:f=>{intervals.set(++timerId,f);return timerId;},clearInterval:i=>intervals.delete(i),document:{getElementById:get,createElement:()=>new Element(),querySelector:()=>null,querySelectorAll:q=>q==='[data-setting]'?[gapButton]:[],documentElement:new Element(),body:new Element(),head:new Element(),addEventListener(){}},window:{addEventListener(){}},YT:{Player:function(id,opts){player={position:0,state:-1,seeks:[],pauses:0,opts,setPlaybackRate(){},seekTo(t){this.seeks.push(t);},playVideo(){this.state=1;opts.events.onStateChange({data:1});},pauseVideo(){const was=this.state;this.state=2;this.pauses++;if(was===1||was===3){if(options.queuePause)pauseEvents.push(()=>opts.events.onStateChange({data:2}));else opts.events.onStateChange({data:2});}},getCurrentTime(){return this.position;},getPlayerState(){return this.state;},destroy(){}};if(!options.deferReady)queueMicrotask(()=>opts.events.onReady());return player;}}};
  const recorders=[];
  if(options.recording){
    sandbox.navigator.mediaDevices={getUserMedia:async()=>({getTracks:()=>[{stop(){}}]})};
    sandbox.MediaRecorder=class {
      static isTypeSupported(){return true;}
      constructor(){this.state='inactive';recorders.push(this);}
      start(){this.state='recording';}
      stop(){this.state='inactive';}
      finish(){this.ondataavailable?.({data:new Blob(['audio'],{type:'audio/mp4'})});this.onstop?.();}
    };
  }
  sandbox.globalThis=sandbox;vm.createContext(sandbox);vm.runInContext(fs.readFileSync(path.join(base,'shadowing-core.js'),'utf8'),sandbox);vm.runInContext(fs.readFileSync(path.join(base,'shadowing-app.js'),'utf8'),sandbox);
  return {advanceClock:ms=>clock+=ms,recorders,gapZero:()=>gapButton.emit('click'),deliverPause:()=>{for(const f of pauseEvents.splice(0))f();},get,player:()=>player,tick:()=>{for(const f of [...intervals.values()])f();},flush:()=>new Promise(r=>setImmediate(r)),prefs:()=>JSON.parse(storage).preferences};
}
(async()=>{
  const h=harness({source:'voice'});await h.flush();
  assert.ok(h.player(),'YouTube must preload without autoplay');
  assert.equal(h.get('practiceSource').value,'video','legacy voice default migrates to original mode');
  h.get('playButton').emit('click');await h.flush();
  assert.equal(h.player().seeks.at(-1),10,'main start uses YouTube with no MP3');
  h.player().position=24;h.tick();await h.flush();
  assert.equal(h.get('phaseLabel').textContent.includes('留白'),false,'stale pre-seek time must not complete clip');
  h.player().position=10.2;h.tick();h.player().position=15;h.tick();await h.flush();
  assert.ok(h.get('phaseLabel').textContent.includes('留白'),'clip completion starts shadowing gap');
  h.get('playButton').emit('click');h.player().position=20.2;h.player().playVideo();await h.flush();
  assert.equal(h.get('sentenceNumber').textContent.startsWith('第 2'),true,'native video play chooses current caption');
  h.player().position=10.2;h.tick();await h.flush();
  assert.equal(h.get('sentenceNumber').textContent.startsWith('第 1'),true,'scrubbing changes active lyric');
  h.player().pauseVideo();await h.flush();
  assert.equal(h.get('playButton')['aria-pressed'],'false','native pause stops session');
  h.tick();h.player().position=20.5;h.tick();await h.flush();
  assert.equal(h.get('sentenceNumber').textContent.startsWith('第 2'),true,'scrubbing while paused changes lyric without playback');
  h.get('sourceVoice').emit('click');
  assert.equal(h.get('practiceSource').value,'voice','source buttons synchronize advanced selector');
  h.get('playButton').emit('click');await h.flush();
  assert.ok(h.get('syncStatus').textContent.includes('缺少內嵌語音'),'missing voice error is visible in main transport');
  h.get('sourceVideo').emit('click');h.get('playButton').emit('click');await h.flush();
  h.player().opts.events.onAutoplayBlocked();await h.flush();
  assert.ok(h.get('syncStatus').textContent.includes('瀏覽器阻擋'),'autoplay refusal is visible');
  assert.equal(h.get('playButton')['aria-pressed'],'false','autoplay refusal clears playing state');
  const loading=harness(null,{deferReady:true});
  loading.get('playButton').emit('click');await loading.flush();
  assert.equal(loading.get('playButton')['aria-pressed'],'false','not-ready start cannot claim playback');
  loading.player().opts.events.onReady();await loading.flush();
  assert.ok(loading.get('syncStatus').textContent.includes('再次點按'),'ready after delayed load asks for new gesture');
  loading.get('playButton').emit('click');await loading.flush();
  assert.equal(loading.player().seeks.at(-1),10);
  const pendingSeek=harness();await pendingSeek.flush();pendingSeek.player().state=2;pendingSeek.player().position=10.2;pendingSeek.tick();
  pendingSeek.get('nextButton').emit('click');pendingSeek.tick();pendingSeek.player().position=10.5;pendingSeek.tick();
  pendingSeek.advanceClock(2100);pendingSeek.tick();await pendingSeek.flush();
  assert.ok(pendingSeek.get('sentenceNumber').textContent.startsWith('第 1'),'expired pending seek reconciles final paused position without another movement');
  const rapid=harness(null,{queuePause:true});await rapid.flush();rapid.gapZero();
  rapid.get('playButton').emit('click');await rapid.flush();rapid.player().position=10.1;rapid.tick();rapid.player().position=14.96;rapid.tick();await rapid.flush();
  assert.equal(rapid.player().seeks.length,2,'zero-gap repeat starts second clip');
  rapid.deliverPause();await rapid.flush();
  assert.equal(rapid.get('playButton')['aria-pressed'],'true','queued intentional pause cannot stop new repeat');
  const adjacentLines=[0,1].map(i=>({id:String(i),thai:'ไทย',words:[],start:10+i*10,end:20+i*10,timingVerified:true}));
  const scrub=harness(null,{lines:adjacentLines});await scrub.flush();scrub.player().position=19.4;scrub.player().playVideo();await scrub.flush();scrub.player().position=20.2;scrub.tick();await scrub.flush();
  assert.ok(scrub.get('sentenceNumber').textContent.startsWith('第 2'),'manual jump to adjacent cue follows even near boundary');
  const gap=harness();await gap.flush();gap.player().position=10.2;gap.player().playVideo();await gap.flush();gap.player().position=18;gap.tick();await gap.flush();
  assert.equal(gap.player().seeks.at(-1),20,'scrubbing into instrumental gap selects the upcoming cue');
  const recording=harness(null,{recording:true});await recording.flush();
  recording.get('enableRecording').emit('click');await recording.flush();
  recording.get('manualRecord').emit('click');await recording.flush();
  recording.get('manualRecord').emit('click');await recording.flush();
  assert.equal(recording.recorders.length,2);
  recording.recorders[0].finish();await recording.flush();
  assert.ok(recording.get('recordingNote').textContent.includes('錄音中'),'old recorder cannot replace current recording note');
  assert.equal(recording.get('recordedAudio').src,undefined,'old recorder cannot publish over current capture');
  recording.get('stopRecording').emit('click');recording.recorders[1].finish();await recording.flush();
  assert.ok(recording.get('recordedAudio').src.startsWith('blob:'),'current recording still publishes normally');
  URL.revokeObjectURL(recording.get('recordedAudio').src);
  const explicit=harness({source:'voice',sourceModeVersion:2});await explicit.flush();
  assert.equal(explicit.get('practiceSource').value,'voice','explicit v2 preference survives');
  console.log('YouTube source, seek race, native controls, scrub, readiness, autoplay, missing-audio and recorder ownership regressions passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
