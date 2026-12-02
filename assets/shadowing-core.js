/* Pure session scheduling; media and browser permissions belong to the UI. */
(()=>{
  'use strict';
  const validTiming=t=>!!t&&t.verified===true&&typeof t.start==='number'&&Number.isFinite(t.start)&&t.start>=0&&typeof t.end==='number'&&Number.isFinite(t.end)&&t.end>t.start;
  const playableTiming=(line,videoId)=>!!line&&Number.isFinite(line.start)&&Number.isFinite(line.end)&&line.start>=0&&line.end>line.start&&(!line.timingSourceVideoId||line.timingSourceVideoId===videoId)&&(line.timingVerified===true||line.timingKind==='caption-reference'&&!!videoId&&line.timingSourceVideoId===videoId);
  const lineAtTime=(lines,time,videoId)=>Number.isFinite(time)?lines.findIndex(line=>playableTiming(line,videoId)&&time>=line.start&&time<line.end):-1;
  const correctOrder=(order,length)=>Array.isArray(order)&&order.length===length&&order.every((v,i)=>v===i);
  class Session {
    constructor(count,settings,hooks){
      this.count=count;this.settings=settings;this.hooks=hooks;this.index=0;this.playing=false;this.generation=0;
    }
    pause(){
      this.generation++;this.playing=false;this.hooks.cancel();this.hooks.state({phase:'idle',index:this.index,iteration:0});
    }
    async start(index=this.index){
      this.pause();
      if(!this.count)return;
      const generation=this.generation;
      this.index=Math.min(this.count-1,Math.max(0,Number.isInteger(index)?index:0));
      this.playing=true;
      const current=()=>this.playing&&generation===this.generation;
      try{
        while(current()){
          const at=this.index;
          let iteration=0,duration=0;
          const repeats=Number(this.settings.repeat)===0?Infinity:Math.max(1,Number(this.settings.repeat)||1);
          while(current()&&iteration<repeats){
            iteration++;
            this.hooks.state({phase:'listening',index:at,iteration});
            duration=await this.hooks.listen(at);
            if(!current())return;
            if(iteration===1)this.hooks.practiced(at);
            if(iteration===repeats&&this.settings.record){
              this.hooks.state({phase:'recording',index:at,iteration});
              await this.hooks.record(Math.max(1,duration*(Number(this.settings.recordRatio)||2)));
            }else if(Number(this.settings.gap)>0){
              this.hooks.state({phase:'gap',index:at,iteration});
              await this.hooks.gap(Math.max(0,duration*Number(this.settings.gap)));
            }
          }
          if(!current())return;
          if(this.settings.after==='stop')break;
          if(at+1<this.count)this.index=at+1;
          else if(this.settings.after==='loop')this.index=0;
          else break;
        }
        if(current()){
          this.playing=false;this.hooks.cancel();
          this.hooks.state({phase:'idle',index:this.index,iteration:0});
        }
      }catch(error){
        if(generation!==this.generation)return;
        this.playing=false;this.hooks.cancel();
        this.hooks.state({phase:error?.name==='AbortError'?'idle':'error',index:this.index,iteration:0,error:error?.message||'無法播放，請手動重試。'});
      }
    }
  }
  globalThis.ShadowCore={Session,validTiming,playableTiming,lineAtTime,correctOrder};
})();
