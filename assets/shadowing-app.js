/* Local-only shadowing UI. No audio, microphone data or progress is uploaded. */
(function () {
  'use strict';
  function validateBackup(value, lesson) {
    const fail = () => { throw new Error('備份格式、歌曲或內容不符，未匯入任何資料。'); };
    if (!value || value.schemaVersion !== 1 || value.lessonId !== lesson.id) fail();
    const ids = new Set(lesson.lines.map(l => String(l.id)));
    for (const name of ['practiced', 'stars', 'words']) {
      if (!Array.isArray(value[name]) || value[name].length > 10000 || value[name].some(x => typeof x !== 'string')) fail();
    }
    if (value.practiced.some(x => !ids.has(x)) || value.stars.some(x => !ids.has(x))) fail();
    for (const key of value.words) {
      const split = key.lastIndexOf(':');
      const line = lesson.lines.find(l => String(l.id) === key.slice(0, split));
      const n = Number(key.slice(split + 1));
      if (!line || !Number.isInteger(n) || n < 0 || n >= line.words.length || String(n) !== key.slice(split + 1)) fail();
    }
    if (!value.edits || typeof value.edits !== 'object' || Array.isArray(value.edits)) fail();
    const edits = {};
    for (const [id, edit] of Object.entries(value.edits)) {
      if (!ids.has(id) || !edit || typeof edit.zh !== 'string' || edit.zh.length > 10000 || typeof edit.timingVerified !== 'boolean') fail();
      const empty = edit.start === null && edit.end === null;
      if (!empty && !(Number.isFinite(edit.start) && Number.isFinite(edit.end) && edit.start >= 0 && edit.end > edit.start && edit.end <= 86400)) fail();
      if (empty && edit.timingVerified) fail();
      edits[id] = {zh:edit.zh,start:edit.start,end:edit.end,timingVerified:edit.timingVerified};
    }
    return {schemaVersion:1,lessonId:lesson.id,practiced:[...new Set(value.practiced)],stars:[...new Set(value.stars)],words:[...new Set(value.words)],edits};
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {validateBackup};
  if (typeof document === 'undefined') return;
  const $ = id => document.getElementById(id);
  const on = (id, event, fn) => { if ($(id)) $(id).addEventListener(event, fn); };
  const text = (id, value) => { if ($(id)) $(id).textContent = value == null ? '' : String(value); };
  const hide = (id, value) => { if ($(id)) $(id).hidden = !!value; };
  let data;
  try { data = JSON.parse($('lessonData').textContent); } catch (_) { text('lessonNotice','課程資料無法讀取，請重新開啟完整檔案。'); return; }
  if (!data.lines || !data.lines.length || !globalThis.ShadowCore) { text('lessonNotice','課程或播放引擎缺少資料。'); return; }
  const key = 'thai-shadowing:v1:' + data.id;
  const settings = {repeat:2,gap:1,after:'next',record:false,recordRatio:2};
  const prefs = {speed:1,thai:true,roman:true,zh:true,split:true,blind:false,reorder:false,theme:'light',fontSize:'36',captionColor:'default',fontFamily:'system',source:'voice',sourceModeVersion:0};
  let saved = {schemaVersion:1,lessonId:data.id,practiced:[],stars:[],words:[],edits:{}};
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null');
    if (raw) {
      saved = validateBackup(raw,data);
      if (raw.preferences && typeof raw.preferences === 'object') {
        if(raw.preferences.sourceModeVersion===2)prefs.sourceModeVersion=2;
        for (const k of ['thai','roman','zh','split','blind','reorder']) if (typeof raw.preferences[k] === 'boolean') prefs[k] = raw.preferences[k];
        for (const [k, allowed] of Object.entries({speed:[0.5,0.75,1,1.25],theme:['light','dark'],fontSize:['30','36','48'],captionColor:['default','blue','green'],fontFamily:['system','serif'],source:['voice','video']})) if (allowed.includes(raw.preferences[k])) prefs[k] = raw.preferences[k];
      }
    }
  } catch (_) { text('backupNotice','儲存空間不可用或舊備份無法讀取；本次仍可練習。'); }
  let current = 0, wordIndex = null, starsOnly = false, reorderAnswer = [], reorderRevealed = false, managedAudio = null, preserveAudio = null;
  let video = null, videoReady = false, videoLoading = null, videoLineActive = false, preserveVideo = false, recordingEnabled = false, nativeResumeTime = null;
  let videoWatch=null, passiveSeekTarget=null, passiveSeekUntil=0, pendingVideoPause=false;
  let recorder = null, micStream = null, recordUrl = null, recordSerial = 0, pendingMic = 0, manualRecording = false;
  let gamePool = [], gameQueue = [], gameCurrent = null, gameScore = 0, gameRound = 0, gameAnswered = false, gameLimit = 5;
  const cleanups = new Set();
  const abort = () => new DOMException('已停止','AbortError');
  const effective = index => {
    const original=data.lines[index],edit=saved.edits[String(original.id)],line={...original,...(edit||{})};
    if(edit){delete line.timingKind;delete line.timingSource;delete line.timingSourceVideoId;}
    return line;
  };
  const timingOK = line => ShadowCore.playableTiming ? ShadowCore.playableTiming(line,data.videoId) : !!line && Number.isFinite(line.start) && Number.isFinite(line.end) && line.start>=0 && line.end>line.start && (line.timingVerified===true || line.timingKind==='caption-reference' && line.timingSourceVideoId===data.videoId);
  const timedIndex = time => data.lines.findIndex((_,i)=>{const line=effective(i);return timingOK(line)&&time>=line.start&&time<line.end;});
  const firstTimedIndex = () => data.lines.findIndex((_,i)=>timingOK(effective(i)));
  if(prefs.sourceModeVersion!==2){prefs.source=firstTimedIndex()>=0?'video':'voice';prefs.sourceModeVersion=2;}
  const wordKey = (i,j) => String(data.lines[i].id) + ':' + j;
  const status = message => {text('audioStatus',message);text('syncStatus',message);};
  function pauseVideo(){if(videoReady&&video){try{if([1,3].includes(video.getPlayerState()))pendingVideoPause=true;video.pauseVideo();}catch(_){}}}
  function sourceInfo(){
    const line=effective(current);
    if(prefs.source==='voice')return '固定女聲 Premwadee；逐字聲調與原曲唱腔可能不同。';
    if(!timingOK(line))return '此句尚無原曲時間；請校正時間或選擇女聲。';
    return line.timingKind==='caption-reference'?'原曲依官方字幕語意參考對齊；尚未逐句確認泰文。':line.timingSource==='official-th-captions'?'原曲依官方泰文字幕逐句對齊；非逐字卡拉 OK。':'原曲依本機確認時間逐句播放。';
  }
  function renderSource(){
    if($('practiceSource'))$('practiceSource').value=prefs.source;
    for(const name of ['video','voice'])$('source'+(name==='video'?'Video':'Voice'))?.setAttribute('aria-pressed',String(prefs.source===name));
    text('activeSourceLabel',prefs.source==='video'?'目前音源：YouTube 原曲':'目前音源：Premwadee 女聲');
    text('sourceStatus',sourceInfo());text('syncStatus',sourceInfo());
  }
  function setSource(source){pause();prefs.source=source==='video'?'video':'voice';prefs.sourceModeVersion=2;persist();renderCurrent();if(prefs.source==='video')loadVideo().catch(error=>status(error.message));}
  function persist() {
    try { localStorage.setItem(key,JSON.stringify({...saved,preferences:prefs})); }
    catch (_) { text('backupNotice','無法寫入瀏覽器儲存空間；請匯出備份以保留本次練習。'); }
  }
  function download(content, type, filename) {
    const url = URL.createObjectURL(new Blob([content],{type}));
    const a = document.createElement('a'); a.href=url; a.download=filename; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  function cancelWork() {
    recordSerial++;
    for (const cleanup of [...cleanups]) cleanup();
    for (const id of ['practiceAudio','gameAudio','recordedAudio']) if ($(id) && $(id)!==preserveAudio) $(id).pause();
    if (!preserveVideo) pauseVideo();
    if (recorder && recorder.state !== 'inactive') stopCapture();
    if (micStream) { micStream.getTracks().forEach(t=>t.stop()); micStream=null; }
  }
  function wait(seconds) {
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>finish(),Math.max(0,seconds)*1000);
      const cleanup=()=>finish(abort());
      function finish(error) { clearTimeout(timer); cleanups.delete(cleanup); error ? reject(error) : resolve(); }
      cleanups.add(cleanup);
    });
  }
  function playAudio(audio, audioId, rate) {
    return new Promise((resolve,reject)=>{
      const src=data.audioBank && data.audioBank[audioId];
      if (!audio || typeof src !== 'string' || !src.startsWith('data:audio/')) { reject(new Error('此項目缺少內嵌語音。')); return; }
      audio.hidden=false;
      audio.preservesPitch=true;
      if('webkitPreservesPitch' in audio)audio.webkitPreservesPitch=true;
      let done=false;
      const cleanup=()=>finish(abort());
      const finish=error=>{
        if(done)return; done=true; clearTimeout(timeout); cleanups.delete(cleanup);
        audio.removeEventListener('ended',ended); audio.removeEventListener('error',failed); audio.removeEventListener('pause',paused);
        if(managedAudio===audio)managedAudio=null;
        if(error) audio.pause(); error ? reject(error) : resolve(Number.isFinite(audio.duration)?audio.duration/rate:2);
      };
      const ended=()=>{if(audio.ended)finish();};
      const failed=()=>finish(new Error('語音播放失敗。請再按一次播放，或換用支援 MP3 的瀏覽器。'));
      const paused=()=>{ if (audio.paused && !audio.ended) finish(abort()); };
      const timeout=setTimeout(()=>finish(new Error('語音載入逾時，請重試。')),120000);
      cleanups.add(cleanup);
      managedAudio=audio;audio.src=src; audio.playbackRate=rate; audio.currentTime=0;
      audio.addEventListener('ended',ended); audio.addEventListener('error',failed); audio.addEventListener('pause',paused);
      Promise.resolve(audio.play()).catch(error=>finish(new Error(error.name==='NotAllowedError'?'瀏覽器需要你再次點按播放。':error.message)));
    });
  }
  function onVideoState(event) {
    if(event.data===2&&pendingVideoPause){pendingVideoPause=false;return;}
    if(event.data===1&&!videoLineActive){
      // Native player controls adopt the same source/session as the main transport.
      const position=Number(video.getCurrentTime())||0;
      const at=timedIndex(position),first=firstTimedIndex();
      preserveVideo=true;pause();preserveVideo=false;
      prefs.source='video';prefs.sourceModeVersion=2;persist();
      if(first<0){renderSource();status('原曲獨立播放中；尚無時間標記，無法同步歌詞。');return;}
      const upcoming=data.lines.findIndex((_,i)=>timingOK(effective(i))&&effective(i).start>=position);
      current=at>=0?at:upcoming>=0?upcoming:first;
      nativeResumeTime=at>=0?position:null;
      start(current,true);
    }else if(event.data===2&&videoLineActive&&session.playing&&video.getPlayerState()===2){
      pause();status('原曲與跟讀已暫停。');
    }else if(event.data===0&&videoLineActive){
      // The line monitor resolves the final cue at the natural end of the video.
    }
  }
  async function loadVideo() {
    if (videoReady) return video;
    if (videoLoading) return videoLoading;
    if (!data.videoId || !/^[\w-]{11}$/.test(data.videoId)) throw new Error('此課程沒有可用的原曲影片識別碼。');
    status('正在準備 YouTube 原曲播放器；完成後請點按播放。');
    videoLoading=new Promise((resolve,reject)=>{
      let settled=false,previous=null,callback=null;
      const mountParent=$('videoMount')?.parentElement;
      const timeout=setTimeout(()=>fail(new Error('影片載入逾時，請重試或使用原曲連結。')),20000);
      function detach(){clearTimeout(timeout);if(callback&&globalThis.onYouTubeIframeAPIReady===callback)globalThis.onYouTubeIframeAPIReady=previous;}
      function resetPlayer(){
        pause();videoReady=false;videoLoading=null;
        if(video){try{video.destroy();}catch(_){}video=null;}
        if(!$('videoMount')&&mountParent){const mount=document.createElement('div');mount.id='videoMount';mountParent.append(mount);}
        hide('loadVideo',false);
      }
      function fail(error) {
        if(settled){resetPlayer();status(error.message);return;}
        settled=true;detach();resetPlayer();
        const failedScript=document.querySelector('script[data-shadow-youtube]');
        if(!(globalThis.YT&&YT.Player)&&failedScript)failedScript.remove();
        status(error.message);reject(error);
      }
      function create() {
        if (settled) return;
        try {
          $('videoMount').replaceChildren();
          video=new YT.Player('videoMount',{videoId:data.videoId,width:'100%',height:'100%',playerVars:{playsinline:1,rel:0},events:{
            onReady:()=>{if(settled)return;settled=true;detach();videoReady=true;hide('loadVideo',true);renderSource();resolve(video);},
            onStateChange:onVideoState,
            onAutoplayBlocked:()=>{pause();status('瀏覽器阻擋播放；請直接點影片播放鍵，或再次點「開始跟讀」。');},
            onError:event=>{const message=event.data===101||event.data===150?'此影片不允許嵌入，請使用原曲連結。':'YouTube 無法播放（'+event.data+'）；請重試或使用原曲連結。';fail(new Error(message));}
          }});
        } catch(error) { fail(error); }
      }
      if (globalThis.YT && YT.Player) create();
      else {
        previous=globalThis.onYouTubeIframeAPIReady;
        callback=()=>{if(typeof previous==='function')previous();create();};
        globalThis.onYouTubeIframeAPIReady=callback;
        if (!document.querySelector('script[data-shadow-youtube]')) {const script=document.createElement('script');script.src='https://www.youtube.com/iframe_api';script.dataset.shadowYoutube='true';script.onerror=()=>fail(new Error('無法連線 YouTube，請重試或使用原曲連結。'));document.head.append(script);}
      }
    });
    try{return await videoLoading;}catch(error){videoLoading=null;throw error;}
  }
  function playVideoLine(line) {
    if (!timingOK(line)) return Promise.reject(new Error('此句尚無可用原曲時間，請校正時間或選擇女聲。'));
    if (!videoReady) return Promise.reject(new Error('原曲尚未準備好，請稍候再點按播放。'));
    return new Promise((resolve,reject)=>{
      let entered=false,done=false;
      const startTime=Date.now(),resume=nativeResumeTime;
      entered=Number.isFinite(resume)&&resume>=line.start&&resume<line.end;
      let lastPosition=entered?resume:null,lastClock=Date.now();
      nativeResumeTime=null;
      const cleanup=()=>finish(abort());
      function finish(error) {if(done)return;done=true;videoLineActive=false;clearInterval(timer);cleanups.delete(cleanup);pauseVideo();error?reject(error):resolve((line.end-line.start)/prefs.speed);}
      cleanups.add(cleanup);
      const timer=setInterval(()=>{
        try {
          const state=video.getPlayerState(),position=video.getCurrentTime();
          const now=Date.now(),jumped=lastPosition!==null&&Math.abs(position-lastPosition)>Math.max(0.65,(now-lastClock)/1000*prefs.speed*2+0.2);
          lastPosition=position;lastClock=now;
          if(!entered&&state===1&&position>=line.start-0.25&&position<line.end-0.05)entered=true;
          if(entered&&state===1){
            let at=timedIndex(position);
            if(at<0&&jumped&&(position<line.start-0.8||position>line.end+0.8))at=data.lines.findIndex((_,i)=>timingOK(effective(i))&&effective(i).start>=position);
            // Only a jump well outside this cue is a scrub, not its natural boundary.
            if((jumped||position<line.start-0.8||position>line.end+1.2)&&at>=0&&at!==current){nativeResumeTime=position;start(at,true);return;}
          }
          if(entered&&position>=line.end-0.05)finish();
          else if(entered&&state===2)finish(abort());
          else if(!entered&&Date.now()-startTime>10000)finish(new Error('原曲未開始播放；請直接點影片播放鍵，或再次點「開始跟讀」。'));
          else if(Date.now()-startTime>Math.max(30000,(line.end-line.start)/prefs.speed*2000+10000))finish(new Error('原曲播放逾時，請重試。'));
        } catch(error) {finish(error);}
      },80);
      try {
        videoLineActive=true;video.setPlaybackRate(prefs.speed);
        if(!(Number.isFinite(resume)&&resume>=line.start&&resume<line.end))video.seekTo(line.start,true);
        video.playVideo();
      }catch(error){finish(error);}
    });
  }
  function recordingSupported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && globalThis.MediaRecorder); }
  async function capture(seconds) {
    if (!recordingEnabled) throw new Error('請先啟用麥克風錄音。');
    const serial=++recordSerial;
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if (serial!==recordSerial || !recordingEnabled) {stream.getTracks().forEach(t=>t.stop());throw abort();}
    micStream=stream;
    return new Promise((resolve,reject)=>{
      let chunks=[],done=false,timer=null,cancelled=false,activeRecorder=null;
      const mime=['audio/mp4','audio/webm;codecs=opus','audio/webm','audio/ogg;codecs=opus'].find(type=>MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(type));
      const cleanup=()=>{cancelled=true;recordSerial++;if(activeRecorder&&activeRecorder.state!=='inactive')try{activeRecorder.stop();}catch(_){}stream.getTracks().forEach(t=>t.stop());};
      function finish(error) {
        if(done)return;done=true;clearTimeout(timer);cleanups.delete(cleanup);
        stream.getTracks().forEach(t=>t.stop());if(micStream===stream)micStream=null;
        const ownsCapture=recorder===activeRecorder;
        if(recorder===activeRecorder){recorder=null;manualRecording=false;hide('stopRecording',true);if($('stopRecording'))$('stopRecording').disabled=true;if($('manualRecord'))$('manualRecord').disabled=!recordingEnabled;}
        if(!ownsCapture){reject(abort());return;}
        if(error){reject(error);return;}
        if(chunks.length){if(recordUrl)URL.revokeObjectURL(recordUrl);const blob=new Blob(chunks,{type:(chunks[0]&&chunks[0].type)||mime||'audio/webm'});recordUrl=URL.createObjectURL(blob);$('recordedAudio').src=recordUrl;hide('recordedAudio',false);if($('downloadRecording')){$('downloadRecording').href=recordUrl;$('downloadRecording').download='thai-practice.'+(blob.type.includes('mp4')?'m4a':blob.type.includes('ogg')?'ogg':'webm');hide('downloadRecording',false);}}
        text('recordingNote',cancelled?'錄音已停止；可在本機播放比較。':'錄音完成，可用播放器比較；不提供發音評分。');
        cancelled?reject(abort()):resolve();
      }
      try {
        recorder=mime?new MediaRecorder(stream,{mimeType:mime}):new MediaRecorder(stream);
        activeRecorder=recorder;
        recorder.ondataavailable=e=>{if(e.data&&e.data.size)chunks.push(e.data);};
        recorder.onerror=()=>finish(new Error('錄音失敗，請檢查麥克風或瀏覽器支援。'));
        recorder.onstop=()=>finish();
        recorder.start();cleanups.add(cleanup);hide('stopRecording',false);if($('stopRecording'))$('stopRecording').disabled=false;if($('manualRecord'))$('manualRecord').disabled=true;
        text('recordingNote','錄音中…聲音只保留在此裝置，停止後可播放比較。');
        if(Number.isFinite(seconds))timer=setTimeout(()=>stopCapture(),Math.max(0.5,seconds)*1000);
      }catch(error){finish(error);}
    });
  }
  function stopCapture() {recordSerial++;if(recorder&&recorder.state!=='inactive'){try{recorder.stop();}catch(_){}}if(micStream){micStream.getTracks().forEach(t=>t.stop());micStream=null;}}
  const session=new ShadowCore.Session(data.lines.length,settings,{
    listen:async index=>{const changed=current!==index;current=index;if(changed){wordIndex=null;renderCurrent();}renderList();status(prefs.source==='video'?'原曲片段播放中 · '+sourceInfo():'Premwadee 女聲示範中');return prefs.source==='video'?playVideoLine(effective(index)):playAudio($('practiceAudio'),effective(index).audioId,prefs.speed);},
    gap:seconds=>wait(seconds),record:seconds=>capture(seconds),cancel:cancelWork,
    state:state=>{
      const labels={listening:'示範播放',gap:'留白跟讀',recording:'錄下你的跟讀',idle:'準備練習',error:'播放中斷'};
      text('phaseLabel',(labels[state.phase]||state.phase)+(state.phase==='listening'?' · 第 '+state.iteration+' 次':''));
      text('playButton',session.playing?'Ⅱ 暫停':'▶ 開始跟讀');if($('playButton')){$('playButton').setAttribute('aria-pressed',String(session.playing));$('playButton').setAttribute('aria-label',session.playing?'暫停跟讀':'開始跟讀');}
      if($('phaseProgress')){$('phaseProgress').removeAttribute('value');if(state.phase==='idle'||state.phase==='error')$('phaseProgress').value=0;}
      if(state.error)status(state.error.message||state.error);
    },
    practiced:index=>{const id=String(data.lines[index].id);if(!saved.practiced.includes(id))saved.practiced.push(id);persist();renderProgress();renderList();}
  });
  function pause() {session.pause();cancelWork();text('playButton','▶ 開始跟讀');}
  function start(index=current,fromNative=false) {
    pendingMic++;
    if(!fromNative)nativeResumeTime=null;
    preserveVideo=fromNative;pause();preserveVideo=false;
    current=index;renderCurrent();renderList();
    if(prefs.source==='video'&&!videoReady){loadVideo().then(()=>status('原曲已準備好；請再次點按「開始跟讀」。')).catch(error=>status(error.message));return;}
    // Session.start cancels previous media before its first listen hook.
    preserveVideo=fromNative;
    session.start(index).catch(error=>{if(error.name!=='AbortError')status(error.message);});
    preserveVideo=false;
  }
  function choose(index,autoplay=session.playing) {
    pendingMic++;pause();nativeResumeTime=null;current=(index+data.lines.length)%data.lines.length;wordIndex=null;renderCurrent();renderList();
    if(autoplay)start();else if(prefs.source==='video'&&videoReady&&timingOK(effective(current))){try{passiveSeekTarget=effective(current).start;passiveSeekUntil=Date.now()+2000;video.seekTo(passiveSeekTarget,true);}catch(error){status(error.message);}}
  }
  function runSolo(task) {pendingMic++;pause();try{Promise.resolve(task()).catch(error=>{if(error.name!=='AbortError')status(error.message||'播放失敗');});}catch(error){status(error.message||'播放失敗');}}
  function renderProgress() {text('practiceCount',saved.practiced.length+' / '+data.lines.length+' 句已練習');if($('practiceProgress')){$('practiceProgress').max=data.lines.length;$('practiceProgress').value=saved.practiced.length;}}
  function renderList() {
    const holder=$('sentenceList');if(!holder)return;holder.replaceChildren();
    const query=($('sentenceSearch')?.value||'').trim().toLocaleLowerCase();
    data.lines.forEach((original,i)=>{
      const line=effective(i),id=String(line.id);
      if(starsOnly&&!saved.stars.includes(id))return;
      if(query&&![line.thai,line.roman,line.zh,line.section].join(' ').toLocaleLowerCase().includes(query))return;
      const button=document.createElement('button');button.type='button';button.className='sentence-item'+(current===i?' active':'');button.setAttribute('aria-current',String(current===i));
      const n=document.createElement('span');n.className='sentence-index';n.textContent=String(i+1).padStart(2,'0');
      const label=document.createElement('span');label.className='sentence-text';
      const thai=document.createElement('span');thai.className='sentence-thai';thai.lang='th';thai.textContent=prefs.blind||prefs.reorder?'句子 '+(i+1)+' · 答案已隱藏':line.thai;label.append(thai);
      if(prefs.zh&&!prefs.blind&&!prefs.reorder){const zh=document.createElement('small');zh.className='sentence-zh';zh.textContent=line.zh;label.append(zh);}
      const meta=document.createElement('small');meta.className='sentence-time';meta.textContent=(saved.stars.includes(id)?'★ ':'')+(saved.practiced.includes(id)?'已練習 · ':'')+(timingOK(line)?formatTime(line.start):'未對齊')+(!data.audioBank?.[line.audioId]?' · 女聲待補':'');
      button.append(n,label,meta);button.addEventListener('click',()=>choose(i));holder.append(button);
    });
    if(!holder.children.length){const empty=document.createElement('p');empty.textContent='沒有符合的句子。';holder.append(empty);}
    for(const id of ['listAll','listStars'])if($(id))$(id).setAttribute('aria-pressed',String(id==='listStars'?starsOnly:!starsOnly));
    text('listAll','全部 ('+data.lines.length+')');text('listStars','收藏 ('+saved.stars.length+')');
    const active=[...holder.children].find(child=>child.getAttribute?.('aria-current')==='true');
    if(active&&holder.getBoundingClientRect&&active.getBoundingClientRect&&!holder.hidden){
      const row=active.getBoundingClientRect(),list=holder.getBoundingClientRect();
      // Keep the sentence visible within its own scroll pane, without moving the page/video.
      if(row.top<list.top)holder.scrollTop+=row.top-list.top;
      else if(row.bottom>list.bottom)holder.scrollTop+=row.bottom-list.bottom;
    }
  }
  const formatTime=s=>Math.floor(s/60)+':'+String(Math.floor(s%60)).padStart(2,'0')+'.'+String(Math.round((s%1)*10));
  function renderCurrent() {
    const line=effective(current);reorderAnswer=[];reorderRevealed=false;
    text('sentenceNumber','第 '+(current+1)+' / '+data.lines.length+' 句'+(line.section?' · '+line.section:''));
    const holder=$('thaiWords');holder.replaceChildren();
    (line.words||[]).forEach((word,j)=>{
      const button=document.createElement('button');button.type='button';button.className='word-token';button.setAttribute('aria-label',word.thai+'，查看詞義與發音');
      const thai=document.createElement('span');thai.className='word-thai';thai.lang='th';thai.textContent=word.thai;
      const roman=document.createElement('span');roman.className='word-roman';roman.textContent=word.romanization||'';roman.hidden=!prefs.roman||!prefs.split;
      button.append(thai,roman);button.addEventListener('click',()=>showWord(j));holder.append(button);
    });
    if(!line.words?.length)holder.textContent=line.thai;
    holder.classList.toggle('joined',!prefs.split);
    text('sentenceRoman',line.roman);text('sentenceZh',line.zh);text('sentenceLiteral',line.literal);text('sentenceReason',line.explanation);text('sentenceNote',[line.note,!data.audioBank?.[line.audioId]?'本句女聲暫缺；可看原曲並使用已有的單字音訊。':''].filter(Boolean).join(' '));
    hide('thaiWords',!prefs.thai||prefs.blind||prefs.reorder);hide('sentenceRoman',!prefs.roman||prefs.blind||prefs.reorder||(prefs.thai&&prefs.split));hide('sentenceZh',!prefs.zh||prefs.blind||prefs.reorder);hide('sentenceNote',prefs.blind||prefs.reorder);hide('sentenceExplanation',prefs.blind||prefs.reorder);
    hide('wordDetail',true);text('starSentence',saved.stars.includes(String(line.id))?'★':'☆');if($('starSentence'))$('starSentence').setAttribute('aria-pressed',String(saved.stars.includes(String(line.id))));
    text('timingStatus',timingOK(line)?(line.timingKind==='caption-reference'?'字幕參考原曲 ':'已對齊原曲 ')+formatTime(line.start)+'–'+formatTime(line.end):'原曲時間未對齊；請校正時間或選擇女聲');
    renderSource();
    renderReorder();
  }
  function showWord(j) {
    if(prefs.blind||prefs.reorder)return;
    wordIndex=j;const word=effective(current).words[j];hide('wordDetail',false);text('wordTitle',word.thai);text('wordRoman',word.romanization);text('wordMeaning',word.meaning);text('wordRole',word.role||'—');text('wordBase',word.baseForm||word.thai);renderWordStar();
    runSolo(()=>playAudio($('practiceAudio'),word.audioId,prefs.speed));
  }
  function renderWordStar(){if(wordIndex===null)return;const yes=saved.words.includes(wordKey(current,wordIndex));text('favoriteWord',yes?'★ 已收藏詞語':'☆ 收藏詞語');$('favoriteWord')?.setAttribute('aria-pressed',String(yes));}
  function toggleCollection(collection,id) {const index=collection.indexOf(id);if(index<0)collection.push(id);else collection.splice(index,1);persist();}
  function shuffled(items) {const result=items.slice();for(let i=result.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[result[i],result[j]]=[result[j],result[i]];}return result;}
  function renderReorder() {
    hide('reorderPanel',!prefs.reorder);if(!prefs.reorder)return;
    const words=effective(current).words||[],choices=$('reorderChoices'),answer=$('reorderAnswer');if(!choices||!answer)return;choices.replaceChildren();answer.replaceChildren();text('reorderFeedback','');
    function token(index,undo){const button=document.createElement('button');button.type='button';button.textContent=words[index].thai;button.dataset.occurrence=String(index);button.setAttribute('aria-label',words[index].thai+(undo?'，移回選項':'，加入答案'));button.addEventListener('click',()=>{if(reorderRevealed)return;if(undo)reorderAnswer.splice(reorderAnswer.indexOf(index),1);else reorderAnswer.push(index);renderReorderKeep();});return button;}
    function renderReorderKeep(){const retained=reorderAnswer.slice();renderReorder();reorderAnswer=retained;paint();}
    function paint(){choices.replaceChildren();answer.replaceChildren();for(const i of reorderAnswer)answer.append(token(i,true));for(const i of shuffled(words.map((_,i)=>i).filter(i=>!reorderAnswer.includes(i))))choices.append(token(i,false));}
    paint();
  }
  function applyPreferences() {
    document.documentElement.dataset.theme=prefs.theme;
    const panel=$('studyPanel');if(panel){panel.style.setProperty('--caption-size',prefs.fontSize+'px');panel.style.setProperty('--thai-size',prefs.fontSize+'px');panel.style.setProperty('--caption-color',prefs.captionColor==='blue'?'#1455d9':prefs.captionColor==='green'?'#087b59':'var(--ink, #152a46)');panel.style.setProperty('--caption-font',prefs.fontFamily==='serif'?'Georgia, "Noto Serif Thai", serif':'"Noto Sans Thai", "Leelawadee UI", Tahoma, sans-serif');}
    for(const k of ['fontSize','captionColor','fontFamily'])if($(k))$(k).value=prefs[k];
    document.querySelectorAll('[data-setting]').forEach(button=>{const name=button.dataset.setting;button.setAttribute('aria-pressed',String(String(name==='speed'?prefs.speed:settings[name])===button.dataset.value));});
    document.querySelectorAll('[data-toggle]').forEach(button=>button.setAttribute('aria-pressed',String(prefs[button.dataset.toggle])));
    text('themeButton',prefs.theme==='dark'?'切換淺色':'切換深色');
  }
  function openEditor(){pause();const line=effective(current);$('editThai').value=line.thai;$('editZh').value=line.zh;$('editStart').value=Number.isFinite(line.start)?line.start:'';$('editEnd').value=Number.isFinite(line.end)?line.end:'';$('verifyTiming').checked=!!line.timingVerified;text('editError','');if($('editDialog').showModal)$('editDialog').showModal();else{$('editDialog').setAttribute('open','');$('editDialog').hidden=false;}}
  function closeEditor(){if($('editDialog').close)$('editDialog').close();else $('editDialog').removeAttribute('open');}
  function saveEditor(event){event.preventDefault();const start=$('editStart').value.trim(),end=$('editEnd').value.trim(),verified=$('verifyTiming').checked;const line=effective(current);const edit={zh:$('editZh').value,start:start===''?null:Number(start),end:end===''?null:Number(end),timingVerified:verified};try{validateBackup({...saved,edits:{...saved.edits,[String(line.id)]:edit}},data);}catch(_){text('editError','起訖時間須成對填入，結束須大於開始（秒）；沒有時間時請取消已確認。');return;}saved.edits[String(line.id)]=edit;persist();closeEditor();renderCurrent();renderList();}
  function offsetTiming(boundary,delta){const line=effective(current);if(!timingOK(line)){status('請先編輯並確認此句的原曲時間。');return;}if(boundary==='start'&&line.start+delta<0){status('開始時間不能小於零。');return;}pause();saved.edits[String(line.id)]={zh:line.zh,start:boundary==='start'?Math.round((line.start+delta)*100)/100:line.start,end:boundary==='end'?Math.round((line.end+delta)*100)/100:line.end,timingVerified:true};persist();renderCurrent();renderList();}
  function buildGamePool(){const range=$('gameRange')?.value||'all',query=($('gameSearch')?.value||'').trim().toLocaleLowerCase();const unique=new Map();data.lines.forEach((line,i)=>{if(range==='current'&&i!==current)return;(line.words||[]).forEach((word,j)=>{if(range==='favorites'&&!saved.words.includes(wordKey(i,j)))return;if(!word.audioId||!data.audioBank[word.audioId]||!word.romanization||!word.meaning)return;if(query&&![word.thai,word.romanization,word.meaning].join(' ').toLocaleLowerCase().includes(query))return;if(!unique.has(word.thai))unique.set(word.thai,{...word,lineIndex:i,wordIndex:j});});});return [...unique.values()];}
  function gameStart(){runSolo(()=>{gamePool=buildGamePool();gameQueue=shuffled(gamePool);gameScore=0;gameRound=0;gameLimit=Math.min(5,gamePool.length);gameCurrent=null;text('gameResult','');text('gameCount','');text('gameQuestion','');$('gameOptions').replaceChildren();for(const id of ['gameReplay','gameSlow','gameNext','gameBack'])hide(id,true);if(gamePool.length<2){text('gameFeedback','至少需要兩個有語音的不同詞語；可更換範圍或清空搜尋。');return;}nextQuestion();});}
  function nextQuestion(){if(!gamePool.length||gameRound>=gameLimit)return;pause();gameAnswered=false;gameCurrent=gameQueue[gameRound++];text('gameQuestion','聽聲音，選出對應的泰文詞語');text('gameCount','第 '+gameRound+' / '+gameLimit+' 題 · 答對 '+gameScore+' 題');text('gameFeedback','');hide('gameNext',true);hide('gameBack',true);hide('gameReplay',false);hide('gameSlow',false);const options=shuffled([gameCurrent,...shuffled(gamePool.filter(w=>w.thai!==gameCurrent.thai)).slice(0,3)]);$('gameOptions').replaceChildren();for(const item of options){const b=document.createElement('button');b.type='button';b.lang='th';b.textContent=item.thai;b.addEventListener('click',()=>answerGame(item));$('gameOptions').append(b);}playAudio($('gameAudio'),gameCurrent.audioId,prefs.speed).catch(error=>{if(error.name!=='AbortError')status(error.message);});}
  function answerGame(item){if(gameAnswered)return;gameAnswered=true;const correct=item.thai===gameCurrent.thai;if(correct)gameScore++;for(const b of $('gameOptions').children){b.disabled=true;if(b.textContent===gameCurrent.thai)b.classList.add('correct');else if(b.textContent===item.thai)b.classList.add('incorrect');}text('gameFeedback',(correct?'答對！':'正解是 '+gameCurrent.thai+'。')+' '+gameCurrent.romanization+' · '+gameCurrent.meaning+'（出自第 '+(gameCurrent.lineIndex+1)+' 句）');text('gameResult',(gameRound===gameLimit?'本輪完成！':'')+gameScore+' / '+gameRound+' 題答對'+(gameRound===gameLimit?'；可按「開始遊戲」再練一輪。':''));text('gameCount','第 '+gameRound+' / '+gameLimit+' 題 · 答對 '+gameScore+' 題');hide('gameNext',gameRound>=gameLimit);hide('gameBack',false);}
  text('lessonTitle',data.title);text('lessonSubtitle',data.subtitle||data.artist);text('timingNote',data.timingNote||'原曲時間未自動對齊；可於各句手動標記。');text('voiceNote','內嵌示範：Microsoft Premwadee 女聲。錄音與進度只保存在本機。');text('lessonNotice',data.sourceNote||data.sourceNote);
  if($('sourceLink')){try{const u=new URL(data.sourceUrl);if(['https:','http:'].includes(u.protocol))$('sourceLink').href=u.href;}catch(_){} }
  on('downloadNotes','click',()=>download(data.notes||'','text/markdown;charset=utf-8',data.id+'-notes.md'));
  on('downloadCsv','click',()=>download('\uFEFF'+(data.csv||''),'text/csv;charset=utf-8',data.id+'-anki.csv'));
  on('exportProgress','click',()=>download(JSON.stringify({...saved,preferences:prefs},null,2),'application/json',data.id+'-progress.json'));
  on('importProgressButton','click',()=>$('importProgress').click());
  on('importProgress','change',async event=>{const file=event.target.files[0];event.target.value='';if(!file)return;try{if(file.size>2000000)throw new Error('備份檔過大。');const next=validateBackup(JSON.parse(await file.text()),data);pause();saved=next;persist();renderCurrent();renderList();renderProgress();text('backupNotice','已匯入此歌曲的進度、收藏與本機校正。');}catch(error){text('backupNotice',error.message||'備份無法讀取，現有進度未變更。');}});
  on('loadVideo','click',()=>{pause();loadVideo().catch(error=>status(error.message));});
  on('practiceSource','change',event=>setSource(event.target.value));
  on('sourceVideo','click',()=>setSource('video'));on('sourceVoice','click',()=>setSource('voice'));
  on('playButton','click',()=>session.playing?pause():start());on('replayButton','click',()=>start());on('previousButton','click',()=>choose(current-1));on('nextButton','click',()=>choose(current+1));
  on('sentenceSearch','input',renderList);on('listAll','click',()=>{starsOnly=false;renderList();});on('listStars','click',()=>{starsOnly=true;renderList();});
  on('foldList','click',()=>{const folded=!$('sentenceList').hidden;hide('sentenceList',folded);$('foldList').setAttribute('aria-expanded',String(!folded));text('foldList',folded?'展開句子':'收合句子');});
  on('wordClose','click',()=>hide('wordDetail',true));on('wordPlay','click',()=>{if(wordIndex!==null)runSolo(()=>playAudio($('practiceAudio'),effective(current).words[wordIndex].audioId,prefs.speed));});
  on('favoriteWord','click',()=>{if(wordIndex!==null){toggleCollection(saved.words,wordKey(current,wordIndex));renderWordStar();}});
  on('starSentence','click',()=>{toggleCollection(saved.stars,String(effective(current).id));renderCurrent();renderList();});
  document.querySelectorAll('[data-setting]').forEach(button=>button.addEventListener('click',()=>{pause();const name=button.dataset.setting,value=button.dataset.value;if(name==='speed')prefs.speed=Number(value);else if(name in settings)settings[name]=name==='after'?value:Number(value);persist();applyPreferences();}));
  document.querySelectorAll('[data-toggle]').forEach(button=>button.addEventListener('click',()=>{const name=button.dataset.toggle;if(!(name in prefs))return;prefs[name]=!prefs[name];if(name==='reorder'&&prefs.reorder)prefs.blind=false;if(name==='blind'&&prefs.blind)prefs.reorder=false;persist();applyPreferences();renderCurrent();renderList();}));
  for(const id of ['fontSize','captionColor','fontFamily'])on(id,'change',event=>{prefs[id]=event.target.value;persist();applyPreferences();});
  on('themeButton','click',()=>{prefs.theme=prefs.theme==='dark'?'light':'dark';persist();applyPreferences();});
  on('resetAppearance','click',()=>{Object.assign(prefs,{theme:'light',fontSize:'36',captionColor:'default',fontFamily:'system',thai:true,roman:true,zh:true,split:true,blind:false,reorder:false});persist();applyPreferences();renderCurrent();renderList();});
  async function focus(){const workspace=$('workspace');if(document.fullscreenElement){try{await document.exitFullscreen();hide('exitFocus',true);return;}catch(_){}}if(workspace.classList.contains('focus-mode')){workspace.classList.remove('focus-mode');document.body.classList.remove('focus-active');hide('exitFocus',true);return;}try{if(!workspace.requestFullscreen)throw new Error('fallback');await workspace.requestFullscreen();hide('exitFocus',false);}catch(_){workspace.classList.add('focus-mode');document.body.classList.add('focus-active');hide('exitFocus',false);status('已進入專注模式；按 Esc 或「離開專注」返回。');}}
  document.addEventListener('fullscreenchange',()=>{hide('exitFocus',!document.fullscreenElement&&!$('workspace').classList.contains('focus-mode'));});
  on('fullscreenButton','click',focus);on('exitFocus','click',focus);on('editButton','click',openEditor);on('cancelEdit','click',closeEditor);on('editForm','submit',saveEditor);on('earlyButton','click',()=>offsetTiming('start',-0.3));on('lateButton','click',()=>offsetTiming('end',0.5));on('clearTiming','click',()=>{$('editStart').value='';$('editEnd').value='';$('verifyTiming').checked=false;});
  on('reorderCheck','click',()=>{if(reorderRevealed){text('reorderFeedback','已看過答案，本題不計分；可重設再試。');return;}const words=effective(current).words;const correct=ShadowCore.correctOrder(reorderAnswer,words.length)||(reorderAnswer.length===words.length&&new Set(reorderAnswer).size===words.length&&reorderAnswer.every((n,i)=>Number.isInteger(n)&&words[n]&&words[n].thai===words[i].thai));text('reorderFeedback',correct?'順序正確！':'再試一次：點選答案詞語可放回選項。');});
  on('reorderReset','click',()=>{reorderAnswer=[];reorderRevealed=false;renderReorder();});on('reorderReveal','click',()=>{reorderRevealed=true;const holder=$('reorderAnswer');holder.replaceChildren();for(const word of effective(current).words){const s=document.createElement('span');s.textContent=word.thai+' ';holder.append(s);}text('reorderFeedback','答案已揭曉（輔助練習，不計分）。');});
  on('enableRecording','click',async()=>{
    if(!recordingSupported()){text('recordingNote','此瀏覽器不支援錄音；可在 HTTPS 網址使用新版 Safari、Chrome 或 Edge。');return;}
    const ticket=++pendingMic;
    pause();text('recordingNote','請在瀏覽器提示中允許麥克風；聲音只保留在本機。');
    try{const stream=await navigator.mediaDevices.getUserMedia({audio:true});stream.getTracks().forEach(t=>t.stop());if(ticket!==pendingMic)return;recordingEnabled=true;settings.record=true;hide('enableRecording',true);hide('disableRecording',false);hide('recordLengthGroup',false);if($('manualRecord'))$('manualRecord').disabled=false;text('recordingNote','錄音已啟用；每句示範重複結束後自動錄音，也可手動開始。錄音不會上傳。');}catch(error){if(ticket===pendingMic)text('recordingNote',error.name==='NotAllowedError'?'麥克風未獲允許；仍可使用示範跟讀。':'無法取得麥克風：'+error.message);}
  });
  on('disableRecording','click',()=>{pendingMic++;pause();recordingEnabled=false;settings.record=false;hide('enableRecording',false);hide('disableRecording',true);hide('recordLengthGroup',true);if($('manualRecord'))$('manualRecord').disabled=true;text('recordingNote','錄音已關閉；已錄聲音仍可在本機播放。');});
  on('manualRecord','click',()=>{if(!recordingEnabled)return;pause();manualRecording=true;capture(Infinity).catch(error=>{if(error.name!=='AbortError')text('recordingNote','無法錄音：'+error.message);});});
  on('stopRecording','click',()=>{if(manualRecording)stopCapture();else pause();});
  for(const id of ['practiceAudio','gameAudio','recordedAudio'])on(id,'play',()=>{
    if($(id).paused)return;
    if(managedAudio!==$(id)){preserveAudio=$(id);pause();preserveAudio=null;}
    for(const other of ['practiceAudio','gameAudio','recordedAudio'])if(other!==id)$(other)?.pause();
    pauseVideo();
  });
  on('gameStart','click',gameStart);on('gameNext','click',nextQuestion);on('gameReplay','click',()=>{if(gameCurrent)runSolo(()=>playAudio($('gameAudio'),gameCurrent.audioId,prefs.speed));});on('gameSlow','click',()=>{if(gameCurrent)runSolo(()=>playAudio($('gameAudio'),gameCurrent.audioId,0.5));});on('gameBack','click',()=>{if(gameCurrent){choose(gameCurrent.lineIndex);$('studyPanel')?.scrollIntoView({behavior:'smooth',block:'start'});}});
  document.addEventListener('keydown',event=>{if(event.altKey||event.ctrlKey||event.metaKey||event.repeat)return;if(event.target.closest('input,textarea,select,button,a,audio,[contenteditable="true"],dialog[open]'))return;const k=event.key.toLowerCase();if(k===' '){event.preventDefault();session.playing?pause():start();}else if(k==='r'){event.preventDefault();start();}else if(k==='arrowright'){event.preventDefault();choose(current+1);}else if(k==='arrowleft'){event.preventDefault();choose(current-1);}else if(k==='f'){event.preventDefault();focus();}else if(k==='escape'&&$('workspace').classList.contains('focus-mode'))focus();});
  window.addEventListener('pagehide',()=>{pendingMic++;recordingEnabled=false;pause();stopCapture();if(videoWatch)clearInterval(videoWatch);if(recordUrl)URL.revokeObjectURL(recordUrl);});
  hide('stopRecording',true);hide('disableRecording',true);hide('recordLengthGroup',true);if($('manualRecord'))$('manualRecord').disabled=true;
  if(!recordingSupported())text('recordingNote','此環境未提供麥克風錄音；示範跟讀、收藏與備份仍可使用。');
  applyPreferences();renderCurrent();renderList();renderProgress();
  persist();
  // Prepare the iframe before the user's next gesture; never autoplay on load.
  if(data.videoId)loadVideo().catch(error=>status(error.message));
  let lastVideoPosition=null;
  videoWatch=setInterval(()=>{
    if(!videoReady||!video)return;
    try{
      const position=video.getCurrentTime();
      let changed=lastVideoPosition!==null&&Math.abs(position-lastVideoPosition)>0.5;
      lastVideoPosition=position;
      if(passiveSeekTarget!==null){
        if(Math.abs(position-passiveSeekTarget)<0.5)passiveSeekTarget=null;
        else if(Date.now()>passiveSeekUntil){passiveSeekTarget=null;changed=true;}
        else return;
      }
      if(!changed||session.playing||managedAudio||manualRecording||video.getPlayerState()!==2||prefs.source!=='video')return;
      const at=timedIndex(position);
      if(at>=0&&at!==current){current=at;wordIndex=null;renderCurrent();renderList();}
    }catch(_){}
  },150);
})();
