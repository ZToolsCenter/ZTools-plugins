(function(){
 'use strict';
 const C=window.EnglishCore,$=id=>document.getElementById(id),node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n};
 let api=window.englishApi,lessons=[],lesson=null,p={seconds:0,index:0,mode:'dictation',results:{}},settings={voice:'andrew',preload:true,rate:1,autoPlay:true,autoAnalysis:true,online:{},allowOnline:true,revealAfter:3,showPhonetics:true,showChinese:true,showImages:false,nextPreview:true,celebrate:true,showWave:true,toolbarStyle:'normal',shortcutHints:true},initialized,active=false,paused=false,typed=[],chosen=[],order=[],checked=false,passed=false,helped=false,loadToken=0,audioToken=0,waiting=false,draft=null,materialSession=null,aiBusy=false,loopTimer,saveTimer;
 const connection=window.AIConnection;let aiState=connection?.get()||{ok:true},materialReading=false;
 function updateAIGate(){for(const id of ['enAI','enResumeAI']){$(id).disabled=aiBusy||materialReading||!aiState.ok;$(id).title=aiState.ok?'':aiState.message}$('enAIState').textContent=aiState.message||'';$('enAIState').dataset.state=aiState.state||'';const badge=$('enAIAvailability');badge.textContent=aiState.ok?'可使用':aiState.state==='checking'?'检测中':'当前不可用';badge.dataset.available=String(!!aiState.ok);$('enAIRetry').disabled=aiBusy||aiState.state==='checking'}
 connection?.subscribe(value=>{aiState=value;updateAIGate()});$('enAIRetry').onclick=()=>connection?.refresh(true);
 let materialAppearances={},courseAppearancePicker=null;
 let extras=null,preparedTexts=new Set(),wrongAttempts=0,celebrationTimer,playState='idle',autoPlaying=false;
 const hasPrepared=text=>settings.voice==='andrew'&&preparedTexts.has(text);
 async function primePrepared(sentences){preparedTexts=new Set(api.preparedAudioAvailable?await api.preparedAudioAvailable(sentences.map(s=>s.en),'andrew'):[])}
 let hubSection='builtin',progressById={},collection=null,timeAccounted=0,saveQueue=Promise.resolve(),lastInput=null,uiScreen='hub';
 const pendingProgress=new Map();let savingProgress=false;
 let favoriteDialog=null,community=null;const hubPanes={builtin:'available',custom:'custom',words:'available',community:'library'};
 let noticeTimer,activitySentences={},activityWords={},activityAckTotals={},activityTotals={},activityState,activitySent='',activityQueue=Promise.resolve(),activitySelected='',activityPage=0;const activitySession=crypto.randomUUID();
 let pendingActivity=null,savingActivity=false,activityInFlight='',activityChartsDirty=false;
 let pointerInside=document.documentElement.matches(':hover'),windowFocused=document.hasFocus(),timedProgress=null,timerTick=performance.now();
 const timerActive=()=>active&&!!lesson&&uiScreen==='practice'&&!courseRewardDialog&&!badgeGalleryDialog&&!paused&&!document.hidden&&windowFocused&&document.hasFocus()&&pointerInside;
 function syncStudyTime(){const now=performance.now();if(timedProgress){const delta=Math.max(0,Math.min((now-timerTick)/1000,2));timedProgress.seconds=(Number(timedProgress.seconds)||0)+delta;recordActivity(delta)}timerTick=now;timedProgress=timerActive()?p:null;stats()}
 const audio=new Audio();let playerURL='',systemUtterance=null,recorder=null,recordToken=0,recordURL='',previousRecordURL='',recordingSince=0;
 const sounds=window.EnglishSounds?.create();
 function soundBusy(){return !!recorder||$('enRecord').disabled||(!settings.sounds?.duringSpeech&&(!!extras?.isPronouncing()||!audio.paused||waiting||!!window.speechSynthesis?.speaking||!$('enRecorded').paused||!$('enPreviousRecorded').paused))}
 function sound(kind){if(active&&['practice','wordPractice'].includes(uiScreen)&&!document.hidden&&!soundBusy())sounds?.play(kind)}
 function soundSettings(){settings.sounds=sounds?.configure(settings.sounds)||{enabled:true,typing:true,feedback:true,duringSpeech:true,volume:30,...settings.sounds};const v=settings.sounds;$('enSoundsEnabled').checked=v.enabled;$('enTypingSound').checked=v.typing;$('enFeedbackSound').checked=v.feedback;$('enSoundsDuringSpeech').checked=v.duringSpeech!==false;$('enKeySound').value=v.keySound||'soft';$('enKeySound').disabled=!v.enabled||!v.typing;$('enSoundVolume').value=v.volume;$('enSoundVolumeValue').textContent=v.volume+'%';for(const id of ['enTypingSound','enFeedbackSound','enSoundsDuringSpeech','enSoundVolume','enTestKey','enTestCorrect','enTestIncorrect'])$(id).disabled=!v.enabled;$('enTestKey').disabled=!v.enabled||!v.typing;for(const id of ['enTestCorrect','enTestIncorrect'])$(id).disabled=!v.enabled||!v.feedback}
 const clock=seconds=>`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(Math.floor(seconds%60)).padStart(2,'0')}`;
 const sentence=()=>lesson.sentences[p.index];
 function message(text,type='',{toast=false}={}){
  clearTimeout(noticeTimer);const n=$('enNotice');
  if(n.hasAttribute('popover')){n.hidePopover?.();n.removeAttribute('popover')}
  if(n.classList.contains('en-share-toast'))$('view-english').insertBefore(n,$('enCreate'));
  n.replaceChildren();n.className='status'+(type?' status--'+type:'');if(!text)return;
  const body=node('span',text),close=node('button','×','text-button');close.setAttribute('aria-label','关闭提示');close.onclick=()=>message('');n.append(body,close);
  // Keep the toast inside the active modal so it also escapes modal inertness.
  if(toast){document.querySelector('dialog[open]')?.append(n);n.classList.add('en-share-toast');n.setAttribute('popover','manual');n.showPopover?.()}
  if(type!=='error')noticeTimer=setTimeout(()=>message(''),type==='success'?3500:6000);
  if(type==='error'&&uiScreen==='create')requestAnimationFrame(()=>{if(uiScreen==='create'){const r=n.getBoundingClientRect();if(r.top<0||r.bottom>innerHeight)n.scrollIntoView?.({block:'nearest'})}})
 }
 const activityDay=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');
 let goalFlushPending=false;
 function recordActivity(seconds){if(!api?.activity||!seconds)return;const end=new Date(),start=new Date(end.getTime()-seconds*1000),midnight=new Date(end);midnight.setHours(0,0,0,0);const add=(date,value)=>{const key=activityDay(date);activityTotals[key]=(activityTotals[key]||0)+value};if(activityDay(start)!==activityDay(end)){add(start,(midnight-start)/1000);add(end,(end-midnight)/1000)}else add(end,seconds);if(activityState&&!activityState.checkedToday&&todaySeconds()>=(activityState.goalMinutes||30)*60&&!goalFlushPending){goalFlushPending=true;flushActivity().finally(()=>{goalFlushPending=false})}}
 function todaySeconds(){const day=activityDay(new Date());return (activityState?.today===day?activityState.todaySeconds:0)+Math.max(0,(activityTotals[day]||0)-(activityAckTotals[day]||0))}
 function recordWord(term){const day=activityDay(new Date());activityWords[day]=[...new Set([...(activityWords[day]||[]),term])];flushActivity().then(()=>{if(uiScreen==='wordPractice')showPendingAchievement()})}
 const studyDuration=n=>{n=Math.floor(Number(n)||0);return n>=3600?Math.floor(n/3600)+' 小时 '+Math.floor(n%3600/60)+' 分钟':n>=60?Math.floor(n/60)+' 分钟':n+' 秒'};
 function renderActivityDay(){
  const data=activityState;if(!data)return;const entry=data.history.find(x=>x.date===activitySelected),box=$('enActivityHistory');
  for(const button of $('enActivityWeek').querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.date===activitySelected));
  box.dataset.empty=String(!activitySelected);if(!activitySelected){box.replaceChildren(node('span','选择日期查看学习记录','help-text'));box.dataset.checked='false';return}
  const date=new Date(activitySelected+'T12:00:00'),heading=node('div'),duration=node('strong');
  heading.append(node('b',date.getMonth()+1+' 月 '+date.getDate()+' 日'),node('small',(entry?.checked?'已打卡':entry?.seconds?'已练习':'暂无学习记录')+(' · '+(entry?.sentences||0)+' 句 · '+(entry?.words||0)+' 词')));
  const sec=Math.floor(entry?.seconds||0);duration.textContent=studyDuration(sec)+(sec>=60&&sec%60?' '+sec%60+' 秒':'');
  box.replaceChildren(heading,duration);box.dataset.checked=String(!!entry?.checked);
 }
 function renderActivity(data){
  if(!data)return;const justChecked=activityState?.today===data.today&&!activityState.checkedToday&&data.checkedToday;const first=!activityState;activityState=data;if(first)activitySelected=data.today;
  $('enTodayTime').textContent=studyDuration(data.todaySeconds);$('enTodaySentences').textContent=(data.todaySentences||0)+' 句';
  $('enAttendanceDays').textContent=data.days+' 天';$('enAttendanceTime').textContent=studyDuration(data.totalSeconds);$('enAttendanceStreak').textContent=data.streak+' 天';$('enAttendanceToday').textContent='今日有效学习 '+studyDuration(data.todaySeconds);$('enCheckIn').disabled=!data.checkedToday;$('enCheckIn').classList.toggle('is-checked',data.checkedToday);$('enCheckIn').textContent=data.checkedToday?'✓ 今日已打卡':'尚未达标';$('enGoalSettings').hidden=false;const minutes=data.goalMinutes||30;if(document.activeElement!==$('enGoalMinutes'))$('enGoalMinutes').value=minutes;$('enGoalProgressLabel').textContent='今日有效学习 '+studyDuration(data.todaySeconds)+' / '+minutes+' 分钟';$('enGoalRemaining').textContent=data.checkedToday?'✓ 今日已打卡':'还需 '+studyDuration(Math.max(0,minutes*60-data.todaySeconds));const ratio=Math.min(100,data.todaySeconds/(minutes*60)*100);$('enGoalFill').style.width=ratio+'%';$('enGoalProgress').setAttribute('aria-valuemin','0');$('enGoalProgress').setAttribute('aria-valuemax',String(minutes*60));$('enGoalProgress').setAttribute('aria-valuenow',String(Math.min(data.todaySeconds,minutes*60)));$('enCheckinCard').hidden=!data.checkedToday;
  $('enActivityNote').textContent='';$('enLearnedSentences').textContent=data.totalSentences||0;$('enLearnedWords').textContent=data.totalWords||0;$('enLearningToday').textContent='今日 · '+(data.todaySentences||0)+' 句 / '+(data.todayWords||0)+' 词';
  activityChartsDirty=true;
  if(justChecked&&active){if(settings.celebrate&&!courseRewardDialog)showCheckinReward();else message('今日目标已达成，已自动打卡。','success')}
  if(uiScreen!=='hub'||hubSection!=='settings'||$('enPrefPane-activity').hidden)return;
  const today=new Date(data.today+'T12:00:00'),start=new Date(today.getFullYear(),today.getMonth()-activityPage,1,12),end=new Date(start.getFullYear(),start.getMonth()+1,0,12);
  const dates=Array.from({length:end.getDate()},(_,i)=>new Date(start.getFullYear(),start.getMonth(),i+1,12));
  if(activitySelected&&!dates.some(d=>activityDay(d)===activitySelected))activitySelected='';
  $('enActivityRange').textContent=start.getFullYear()+' 年 '+(start.getMonth()+1)+' 月';
  $('enActivityNext').disabled=activityPage===0;
  const week=$('enActivityWeek');week.replaceChildren();
  for(const label of ['日','一','二','三','四','五','六'])week.append(node('small',label));
  for(let i=0;i<start.getDay();i++){const blank=node('span',null,'en-calendar-blank');blank.setAttribute('aria-hidden','true');week.append(blank)}
  for(const d of dates){const key=activityDay(d),entry=data.history.find(x=>x.date===key),item=node('button',String(d.getDate()),entry?.checked?'is-checked':'');item.type='button';item.dataset.date=key;item.setAttribute('aria-label',key+' · '+(entry?.checked?'已打卡':key>data.today?'尚未到来':entry?.seconds?'未打卡 · 有学习记录':'未打卡 · 暂无学习记录'));if(key>data.today)item.classList.add('is-future');if(key===data.today)item.setAttribute('aria-current','date');if(entry?.checked)item.append(node('small','✓'));if(key>data.today)item.disabled=true;item.title=key;item.onclick=()=>{activitySelected=key;renderActivityDay()};week.append(item)}
  renderActivityDay();renderActivityCharts(data,start);activityChartsDirty=false;
 }
 function renderActivityCharts(data,month){
  const chart=$('enWeeklyChart'),today=new Date(data.today+'T12:00:00'),days=Array.from({length:7},(_,i)=>{const date=new Date(today);date.setDate(date.getDate()-6+i);const key=activityDay(date);return {...(data.history.find(h=>h.date===key)||{seconds:0}),date,key}}),max=Math.max(60,...days.map(x=>x.seconds));chart.replaceChildren();$('enWeeklyTime').textContent=studyDuration(days.reduce((n,x)=>n+x.seconds,0));
  for(const day of days){const column=node('button',null,'en-chart-column');column.type='button';column.setAttribute('aria-label',day.key+' · '+studyDuration(day.seconds));const track=node('span',null,'en-chart-track'),bar=node('span',null,'en-chart-bar');bar.style.height=(day.seconds?Math.max(3,day.seconds/max*100):0)+'%';track.append(bar);column.append(node('b',day.seconds?String(Math.round(day.seconds/60*10)/10):'0'),track,node('small',day.date.getMonth()+1+'/'+day.date.getDate()));column.onclick=()=>{activityPage=0;activitySelected=day.key;activityPage=(today.getFullYear()-day.date.getFullYear())*12+today.getMonth()-day.date.getMonth();renderActivity(activityState)};chart.append(column)}
  const key=activityDay(month).slice(0,7),history=new Map(data.history.filter(d=>d.date.startsWith(key)&&d.date<=data.today).map(d=>[d.date,d])),length=new Date(month.getFullYear(),month.getMonth()+1,0,12).getDate(),monthDays=Array.from({length},(_,i)=>{const date=new Date(month.getFullYear(),month.getMonth(),i+1,12),key=activityDay(date);return {...(history.get(key)||{}),date,key}}),mix=$('enPracticeMix');$('enMonthPractice').textContent=month.getMonth()+1+' 月';mix.replaceChildren();
  for(const [kind,label,unit]of [['sentences','句子练习','句'],['words','单词练习','词']]){
   const values=monthDays.map(day=>Math.max(0,Number(day[kind])||0)),total=values.reduce((n,v)=>n+v,0),peak=Math.max(0,...values),section=node('section',null,'en-month-practice'),heading=node('header'),scale=node('small','每日 0–'+peak+' '+unit,'en-month-practice-scale'),bars=node('div',null,'en-month-practice-bars'),axis=node('div',null,'en-month-practice-dates');section.dataset.kind=kind;section.dataset.max=String(peak);section.setAttribute('aria-label',label+'，每日独立刻度 0 到 '+peak+' '+unit);
   heading.append(node('strong',label),node('span',total+' '+unit,'en-month-practice-total'));section.append(heading,scale);
   for(const [i,day]of monthDays.entries()){
    const column=node('button',null,'en-month-day'),bar=node('span'),future=day.key>data.today;column.type='button';column.dataset.date=day.key;column.dataset.value=String(values[i]);column.setAttribute('aria-label',day.key+' · '+(future?'尚未到来':values[i]+' '+unit));column.title=column.getAttribute('aria-label');column.disabled=future;bar.style.height=(peak?values[i]/peak*100:0)+'%';column.append(bar);column.onclick=()=>{activitySelected=day.key;renderActivityDay()};bars.append(column);
   }
   for(const day of [1,Math.ceil(length/2),length])axis.append(node('span',day+' 日'));
   section.append(bars,axis);if(!total)section.append(node('span','暂无'+(kind==='sentences'?'句子':'单词')+'练习','en-month-practice-empty'));mix.append(section);
  }
 }
 $('enFilterToggle').onclick=()=>{const expanded=$('enFilters').classList.toggle('is-expanded');$('enFilterToggle').setAttribute('aria-expanded',String(expanded));$('enFilterToggle').textContent=expanded?'收起筛选':'筛选'};
 $('enActivityPrev').onclick=()=>{activityPage++;activitySelected='';renderActivity(activityState)};
 $('enActivityNext').onclick=()=>{activityPage=Math.max(0,activityPage-1);activitySelected='';renderActivity(activityState)};
 $('enActivityRecent').onclick=()=>{activityPage=0;activitySelected=activityState?.today||'';renderActivity(activityState)};
 function flushActivity(){
  if(!api?.activity)return Promise.resolve();
  const totals={...activityTotals},sentences=JSON.parse(JSON.stringify(activitySentences)),words=JSON.parse(JSON.stringify(activityWords)),signature=JSON.stringify({totals,sentences,words});
  if(!Object.keys(totals).length&&!Object.keys(sentences).length&&!Object.keys(words).length||signature===activitySent||savingActivity&&(signature===activityInFlight||signature===pendingActivity?.signature))return activityQueue;
  pendingActivity={totals,sentences,words,signature};
  if(!savingActivity){savingActivity=true;activityQueue=activityQueue.then(async()=>{
   while(pendingActivity){const snapshot=pendingActivity;pendingActivity=null;activityInFlight=snapshot.signature;
    let data;try{data=await api.activity('record',{session:activitySession,totals:snapshot.totals,sentences:snapshot.sentences,words:snapshot.words})}catch(error){pendingActivity||=snapshot;throw error}
    activityAckTotals=snapshot.totals;activitySent=snapshot.signature;renderActivity(data);await refreshBadges({notify:true});
   }
  }).catch(e=>{$('enActivityNote').textContent='打卡未保存：'+e.message}).finally(()=>{activityInFlight='';savingActivity=false})}
  return activityQueue;
 }
 $('enCheckIn').onclick=$('enCheckinCard').onclick=showCheckinReward;
 $('enGoalForm').onsubmit=async e=>{e.preventDefault();const button=$('enGoalForm').querySelector('button'),minutes=Number($('enGoalMinutes').value);if(!Number.isInteger(minutes)||minutes<1||minutes>1440){$('enGoalStatus').textContent='请输入 1–1440 的整数分钟';return}button.disabled=true;try{await flushActivity();renderActivity(await api.activity('goal',{minutes}));$('enGoalStatus').textContent='目标已保存：每天 '+minutes+' 分钟。'}catch(error){$('enGoalStatus').textContent='保存失败：'+error.message}finally{button.disabled=false}};


 function result(){return p.results[p.index]||(p.results[p.index]={favorite:false,notes:'',modes:{}})}
 function modeResult(){const r=result();r.modes||={};return r.modes[p.mode]||(r.modes[p.mode]={complete:false,attempts:0,errors:0})}
 function origin(){return collection?collection.parts.get(collection.refs[p.index].id).lesson:lesson}
 function recordingKey(){const ref=collection?.refs[p.index];return 'record:'+(ref?ref.id+':'+ref.index:lesson.id+':'+p.index)}
 function save({draft=false}={}){
  clearTimeout(saveTimer);syncStudyTime();if(!draft)flushActivity();
  if(!lesson)return saveQueue;
  const index=p.index,ref=collection?.refs[index],part=ref&&collection.parts.get(ref.id);
  function queue(id,state,rows){
   const previous=pendingProgress.get(id);
   pendingProgress.set(id,{index:state.index,mode:state.mode,seconds:state.seconds,results:{...previous?.results,...rows}});
  }
  // Only this sentence can have changed since the previous save. Each queued
  // row is detached before navigation or more typing can mutate it.
  const row=p.results[index],rows=row?{[ref?.index??index]:JSON.parse(JSON.stringify(row))}:{};
  if(part){
   Object.assign(part.progress.results,rows);
   part.progress.seconds+=Math.max(0,p.seconds-timeAccounted);
   part.progress.index=ref.index;part.progress.mode=p.mode;timeAccounted=p.seconds;
   queue(ref.id,part.progress,rows);
   queue(lesson.id,p,{});
  }else queue(lesson.id,p,rows);
  if(!savingProgress){
   savingProgress=true;
   saveQueue=Promise.resolve().then(async()=>{
    try{
     while(pendingProgress.size){
      const [id,value]=pendingProgress.entries().next().value;
      await api.saveProgress(id,value,true);
      if(pendingProgress.get(id)===value)pendingProgress.delete(id);
     }
     return true;
    }catch(e){message('学习记录保存失败：'+e.message,'error');return false}
    finally{savingProgress=false}
   });
  }
  return saveQueue;
 }
 function scheduleSave(draft){clearTimeout(saveTimer);saveTimer=setTimeout(()=>save({draft}),400)}
 function persist(){modeResult().draft={typed:[...typed],chosen:[...chosen],helped};scheduleSave(true)}
 async function saveSettings(){try{await api.settings(settings)}catch(e){message('设置未保存：'+e.message,'error')}}
 let mediaDatabase;
 function db(){if(!mediaDatabase)mediaDatabase=new Promise((resolve,reject)=>{const q=indexedDB.open('micro-tools-english-media',1);q.onupgradeneeded=()=>q.result.createObjectStore('media');q.onsuccess=()=>{const d=q.result;d.onversionchange=()=>{d.close();mediaDatabase=null};resolve(d)};q.onerror=()=>{mediaDatabase=null;reject(q.error)}});return mediaDatabase}
 async function preparePurge(id){
  clearTimeout(saveTimer);await save();lesson=null;collection=null;stopAudio();syncStudyTime();
  if(!window.indexedDB)return;
  const database=await db();await new Promise((resolve,reject)=>{const tx=database.transaction('media','readwrite'),cursor=tx.objectStore('media').openCursor();cursor.onsuccess=()=>{const row=cursor.result;if(!row)return;if((String(row.key).startsWith('record:'+id+':')||String(row.key).startsWith('previous:record:'+id+':')))row.delete();row.continue()};tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('录音清理未完成'))})
 }
 async function blobGet(key){const d=await db();return new Promise((resolve,reject)=>{const t=d.transaction('media'),q=t.objectStore('media').get(key);let value;q.onsuccess=()=>{value=q.result};t.oncomplete=()=>resolve(value);t.onerror=t.onabort=()=>reject(t.error||q.error)})}
 async function blobPut(key,value){const d=await db();return new Promise((resolve,reject)=>{const t=d.transaction('media','readwrite');t.objectStore('media').put(value,key);t.oncomplete=()=>resolve();t.onerror=t.onabort=()=>reject(t.error)})}
 async function playbackCache(remove=false){
  if(!window.indexedDB)throw Error('当前环境无法打开本机朗读缓存');
  if(remove)cache.discardPending();
  const database=await db(),prefix=window.LessonAudioCache.prefix;
  return new Promise((resolve,reject)=>{
   const tx=database.transaction('media',remove?'readwrite':'readonly');
   const range=IDBKeyRange.bound(prefix,prefix+'\uffff');
   const cursor=tx.objectStore('media').openCursor(range);
   let count=0,bytes=0;
   cursor.onsuccess=()=>{
    const row=cursor.result;if(!row)return;
    count++;bytes+=row.value?.size||0;
    if(remove)row.delete();
    row.continue();
   };
   tx.oncomplete=()=>resolve({count,bytes});
   tx.onabort=tx.onerror=()=>reject(tx.error||Error('朗读缓存操作未完成'));
  });
 }
 const cache=new window.LessonAudioCache({read:blobGet,write:blobPut,request:async (text,voice,options)=>{let base64=await api.preparedAudio?.(text,voice);if(!base64){if(!cloudForText(text))throw Error('在线语音已关闭且本句尚无缓存。请在设置开启在线语音并允许本课，或选择附带 Andrew 音频的课程');if(!api.speech)throw Error('请在 ZTools 中使用微软在线语音。');base64=await api.speech(text,voice,options);}return new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:'audio/mpeg'})},onProgress:s=>{
  // A pending cache read can finish after the user has left practice.
  if(!lesson || uiScreen!=='practice')return;
  $('enCacheProgress').max=Math.max(s.total,1);$('enCacheProgress').value=s.ready;$('enCacheText').textContent=settings.voice==='google'?'Google 兼容发音按需播放':settings.voice==='system'?'系统声音按需播放':!allowCloud()&&!hasPrepared(sentence()?.en)?'在线生成已关闭 · 可播放缓存或配套音频':microsoftUnavailable()?'微软在线语音请用电脑上的 Edge 或 ZTools 插件版 · 已有音频可播放'+(settings.browserFallback!==false?' · 缺少音频时使用本机声音':' · 可切换 Edge 或本机声音'):`${s.ready} / ${s.total} 句已准备${s.failed?' · '+s.failed+' 句失败':''}${!s.enabled?' · 后台暂停':s.ready+s.failed<s.total?' · 后台准备中':''}${s.storageWarning?' · 浏览器缓存空间不足':''}${s.rateLimited?' · 微软限流，请一分钟后重试':''}${s.lastError?' · '+s.lastError:''}`;$('enRetryAudio').hidden=!s.failed;
 }});
 function allowCloud(target=lesson&&origin()){return !!target&&settings.allowOnline!==false&&(settings.online?.[target.id]??true)}
 function cloudForText(text){return !!lesson&&lesson.sentences.some((s,i)=>s.en===text&&allowCloud(collection?collection.parts.get(collection.refs[i].id).lesson:lesson))}
 function microsoftUnavailable(){return api.platform==='browser'&&(api.speechCapabilities?.available??api.speechCapabilities?.direct)===false}
 function warm(){if(!lesson)return;const indices=lesson.sentences.map((_,i)=>i);const texts=[...indices.slice(p.index),...indices.slice(0,p.index)].filter(i=>hasPrepared(lesson.sentences[i].en)||!microsoftUnavailable()&&allowCloud(collection?collection.parts.get(collection.refs[i].id).lesson:lesson)).map(i=>lesson.sentences[i].en);cache.set(texts,settings.voice,active&&uiScreen==='practice'&&Object.hasOwn(C.voices,settings.voice)&&settings.preload)}
 function playbackState(state){playState=state;$('enWave').hidden=state!=='playing'||!settings.showWave;$('enPlay').setAttribute('aria-busy',String(state==='loading'));$('enPlay').setAttribute('aria-pressed',String(state==='playing'))}
 function stopAudio(){autoPlaying=false;extras?.stopPronunciation();sounds?.stop();playbackState('idle');audioToken++;waiting=false;audio.pause();audio.onended=null;audio.onerror=null;audio.onpause=null;clearTimeout(loopTimer);if(systemUtterance){systemUtterance=null;window.speechSynthesis?.cancel()}$('enPlay').textContent='▶ 听一句';$('enVoicePreview').textContent='▶ 试听声音'}
 async function previewVoice(){
  stopAudio();const token=audioToken,voice=settings.voice,text='We compare microbial communities across different environments.';
  $('enVoicePreview').textContent='正在测试连接…';$('enVoiceStatus').textContent='';
  try{
   if(voice==='system'){if(!window.speechSynthesis)throw Error('当前浏览器没有系统语音支持');const v=await systemVoice(true);if(token!==audioToken)return;const u=new SpeechSynthesisUtterance(text);u.voice=v;u.lang=v.lang;u.onend=u.onerror=()=>{if(token===audioToken){systemUtterance=null;$('enVoicePreview').textContent='▶ 试听声音'}};systemUtterance=u;window.speechSynthesis.speak(u);$('enVoicePreview').textContent='播放中…';$('enVoiceStatus').textContent='本机英语声音 · 不使用网络';return}
   if(settings.allowOnline===false)throw Error('在线语音已关闭，请先开启再试听。');
   let source;
   if(voice==='google')source=pronunciationSource(await api.pronounce({text,accent:'en-US',engine:'google'}));
   else{if(!api.speech)throw Error('当前环境没有在线语音服务');const base64=await api.speech(text,voice,{fresh:true});if(token!==audioToken)return;if(playerURL)URL.revokeObjectURL(playerURL);playerURL=URL.createObjectURL(new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:'audio/mpeg'}));source=playerURL}
   if(token!==audioToken)return;audio.src=source;audio.playbackRate=1;
   audio.onended=()=>{if(token===audioToken)$('enVoicePreview').textContent='▶ 试听声音'};
   audio.onerror=()=>{if(token===audioToken){$('enVoicePreview').textContent='▶ 试听声音';$('enVoiceStatus').textContent='在线试听未返回可播放的音频，请检查网络或语音服务。'}};
   await audio.play();if(token!==audioToken)return;$('enVoicePreview').textContent='播放中…';
   $('enVoiceStatus').textContent=voice==='google'?'Google 兼容发音 · 在线试听':C.voices[voice].label+' · 实时连接成功'+(api.speechLastStatus?.message?' · '+api.speechLastStatus.message:'');
  }catch(e){if(token!==audioToken)return;$('enVoicePreview').textContent='▶ 试听声音';$('enVoiceStatus').textContent=playbackError(e)}
 }
 async function systemVoice(localOnly=false){
  const synth=window.speechSynthesis;if(!synth)throw Error('当前浏览器不支持系统朗读，请选择 Google 兼容发音或配套音频。');
  const available=()=>synth.getVoices().filter(v=>/^en[-_]/i.test(v.lang)&&(!localOnly||v.localService===true));
  let voices=available();if(!voices.length)voices=await new Promise(resolve=>{let timer;const finish=()=>{const value=available();if(value.length){clearTimeout(timer);synth.removeEventListener?.('voiceschanged',finish);resolve(value)}};timer=setTimeout(()=>{synth.removeEventListener?.('voiceschanged',finish);resolve(available())},1800);synth.addEventListener?.('voiceschanged',finish);finish()});
  if(!voices.length)throw Error('未找到本机英语声音，请在声音设置选择「Google 兼容发音」，或安装系统英语语音后重试。');
  return voices.find(v=>v.localService&&/Samantha|Daniel|Natural/.test(v.name))||voices.find(v=>v.localService)||voices[0];
 }
 async function playSystem(token,{fallback=false}={}){
  const voice=await systemVoice(true);if(token!==audioToken)return;
  const u=new SpeechSynthesisUtterance(sentence().en);u.voice=voice;u.lang=voice.lang;u.rate=settings.rate;
  let started=false;const timer=setTimeout(()=>{if(token===audioToken&&!started){stopAudio();$('enAudioStatus').textContent='系统朗读未启动，请点击重试或在声音设置选择 Google 兼容发音。'}},7000);
  u.onstart=()=>{clearTimeout(timer);if(token!==audioToken)return;started=true;waiting=false;playbackState('playing');$('enPlay').textContent='■ 停止';$('enAudioStatus').textContent=(fallback?'已改用本机声音 · ':'浏览器声音 · ')+voice.name;};
  u.onend=()=>{clearTimeout(timer);if(systemUtterance===u)systemUtterance=null;ended(token)};u.onerror=()=>{clearTimeout(timer);if(token===audioToken){stopAudio();$('enAudioStatus').textContent='系统朗读失败，请在声音设置选择 Google 兼容发音或检查系统语音。'}};systemUtterance=u;window.speechSynthesis.speak(u);
 }
 function pronunciationSource(value){if(value.url)return value.url;if(!value.base64)throw Error('发音服务没有返回音频。');if(playerURL)URL.revokeObjectURL(playerURL);playerURL=URL.createObjectURL(new Blob([Uint8Array.from(atob(value.base64),c=>c.charCodeAt(0))],{type:value.mime||'audio/mpeg'}));return playerURL}
 function playbackError(e){return e.name==='NotSupportedError'?'在线发音未返回可播放的音频。请配置语音服务、检查网络，或选择本机声音。':e.message}
 async function playGoogle(token){
  if(!allowCloud())throw Error('在线语音已关闭。启用后才会将本句发送给 Google。');
  const parts=[];let part='';for(const word of sentence().en.split(/\s+/)){if(part.length+word.length+1>120){if(part)parts.push(part);part=''}if(word.length>120){for(let i=0;i<word.length;i+=120)parts.push(word.slice(i,i+120));}else part+=(part?' ':'')+word;}if(part)parts.push(part);
  let index=0;async function next(){if(token!==audioToken)return;try{const value=await api.pronounce({text:parts[index++],accent:'en-US',engine:'google'});if(token!==audioToken)return;audio.src=pronunciationSource(value);audio.playbackRate=settings.rate;audio.onended=()=>{if(index<parts.length)next();else ended(token)};audio.onerror=()=>{if(token===audioToken){stopAudio();$('enAudioStatus').textContent='Google 发音未能连接，请检查网络或选择本机声音。'}};await audio.play();if(token!==audioToken)return;waiting=false;playbackState('playing');$('enPlay').textContent='■ 停止';$('enAudioStatus').textContent='Google 兼容发音 · 在线播放';}catch(e){if(token===audioToken){stopAudio();$('enAudioStatus').textContent=e.name==='NotAllowedError'?'请再次点击播放以允许声音。':playbackError(e)}}}await next();
 }
 async function play({automatic=false}={}){if(!lesson)return;if(recorder||$('enRecord').disabled){$('enAudioStatus').textContent='请先结束录音再播放示范。';return}if(!settings.sounds?.duringSpeech)sounds?.stop();if(!audio.paused||waiting||window.speechSynthesis?.speaking){stopAudio();return}autoPlaying=automatic;const token=++audioToken;waiting=true;playbackState('loading');$('enPlay').textContent='准备声音…';try{
  if(settings.voice==='system'){await playSystem(token);return}if(settings.voice==='google'){await playGoogle(token);return}
  const blob=await cache.get(sentence().en,settings.voice);if(token!==audioToken)return;if(playerURL)URL.revokeObjectURL(playerURL);playerURL=URL.createObjectURL(blob);audio.src=playerURL;audio.playbackRate=settings.rate;audio.onended=()=>ended(token);audio.onerror=()=>{if(token===audioToken){stopAudio();$('enAudioStatus').textContent='音频播放失败，请重试。'}};audio.onpause=()=>{if(token===audioToken)playbackState('idle')};await audio.play();if(token!==audioToken)return;waiting=false;playbackState('playing');$('enPlay').textContent='■ 停止';$('enAudioStatus').textContent='Microsoft '+C.voices[settings.voice].label+(hasPrepared(sentence().en)?' · 附带音频':'');
 }catch(e){if(token!==audioToken)return;if(settings.browserFallback!==false&&Object.hasOwn(C.voices,settings.voice)&&e.name!=='NotAllowedError'){try{await playSystem(token,{fallback:true});return}catch(fallbackError){if(token!==audioToken)return;e=fallbackError}}waiting=false;playbackState('idle');$('enPlay').textContent='▶ 听一句';$('enAudioStatus').textContent=e.name==='NotAllowedError'?'自动播放被浏览器阻止，点击「听一句」即可播放。':e.message}}
 function ended(token){if(token!==audioToken)return;waiting=false;playbackState('idle');$('enPlay').textContent='▶ 听一句';if($('enLoop').checked)loopTimer=setTimeout(()=>{if(token===audioToken)play()},1200)}
 async function initialize(){if(initialized)return initialized;initialized=(async()=>{
  if(!api&&(window.ztools||window.utools||/\bElectron\//.test(navigator.userAgent)))throw Error('科研英语本机服务未能初始化，当前无法读取原有课程与记录。');
  if(!api){const seed=await fetch('assets/data/english-seed.json').then(r=>r.json()),key='micro-tools-english-preview-v1';const read=()=>JSON.parse(localStorage.getItem(key)||'[]');api={list:()=>[...seed,...read()].map(x=>({...x,count:x.sentences.length})),get:id=>[...seed,...read()].find(x=>x.id===id),save:raw=>{const c=C.clean(raw),id='english-preview-'+Date.now().toString(36);const record={...c,id,createdAt:new Date().toISOString()};localStorage.setItem(key,JSON.stringify([...read(),record]));return {id,lesson:record}},progress:id=>JSON.parse(localStorage.getItem(id)||'null'),saveProgress:(id,v,patch)=>localStorage.setItem(id,JSON.stringify(patch?{...v,results:{...JSON.parse(localStorage.getItem(id))?.results,...v.results}}:v)),settings:v=>{if(v)localStorage.setItem(key+'-settings',JSON.stringify(v));return JSON.parse(localStorage.getItem(key+'-settings')||'{}')}};message('浏览器预览 · 课程保存在当前浏览器；AI 与 MCP 请在 ZTools 插件内使用。')}
  if(window.EnglishExtras&&api.vocabulary)extras=await window.EnglishExtras({api,refresh,message,load,onShare:async c=>{const content=await api.get(c.id);hubPanes.community='contribute';await showHub('community');await community?.prepare(content)},onSound:sound,stopSound:()=>sounds?.stop(),beforePurge:preparePurge,getTodaySeconds:todaySeconds,onWordStudied:recordWord,openMaterials:()=>{selectPreference('materials');return showHub('settings')},onMetadataSaved:values=>rememberCategories(values,{}),onPracticeChange:enter=>{if(enter){screen('wordPractice');message('')}else return showHub('words')},onStudyTime:seconds=>{if(seconds)recordActivity(seconds);else flushActivity()},beforePronunciation:()=>{if(recorder||$('enRecord').disabled)throw Error('请先结束录音再播放单词发音。');stopAudio();$('enRecorded').pause();$('enPreviousRecorded').pause()},context:()=>lesson?{en:sentence().en,zh:sentence().zh,vocabulary:sentence().vocabulary,phonetics:sentence().phonetics,title:origin().title}:{}});settings={...settings,...await api.settings()};settings.reviewLibraries=cleanReviewLibraries(settings.reviewLibraries);settings.online||={};if(settings.voice!=='system'&&!(settings.voice==='google')&&!Object.hasOwn(C.voices,settings.voice))settings.voice='andrew';$('enVoice').replaceChildren(...Object.entries(C.voices).map(([key,v])=>{const o=node('option','Microsoft '+v.label);o.value=key;return o}),Object.assign(node('option','本机浏览器英语声音'),{value:'system'}));$('enVoice').append(Object.assign(node('option','Google 兼容发音（联网）'),{value:'google'}));$('enBrowserFallback').hidden=false;$('enFallbackSpeech').checked=settings.browserFallback!==false;$('enVoice').value=settings.voice;$('enPracticeVoice').replaceChildren(...[...$('enVoice').options].map(o=>o.cloneNode(true)));$('enPracticeVoice').value=settings.voice;$('enRate').value=String(settings.rate);$('enPreload').checked=settings.preload;$('enAutoAnalysis').checked=!!settings.autoAnalysis;soundSettings();practiceSettings();applyTheme();community=window.EnglishCommunity?.({api,host:$('enCommunity'),message,refresh,openLibrary:type=>{const section=type==='wordbook'?'words':'builtin';hubPanes[section]='available';if(section==='words')extras?.resetWords();return showHub(section)}});await refresh();
 })();try{return await initialized}catch(e){initialized=null;message(e.message,'error');throw e}}
 function hasMistake(r){return Object.values(r?.modes||{}).some(m=>m.errors>0&&!m.corrected)}
 function countProgress(id,kind){const r=Object.values(progressById[id]?.results||{});return r.filter(x=>kind==='favorite'?x.favorite:kind==='mistake'?hasMistake(x):Object.values(x.modes||{}).some(m=>m.complete)).length}
 async function refresh(){if(api.materialAppearance)materialAppearances=await api.materialAppearance();$('enActivityUnavailable').hidden=!!api.activity;$('enAttendance').hidden=!api.activity;if(api.activity){await flushActivity();try{renderActivity(await api.activity())}catch(e){$('enActivityNote').textContent=e.message}}else{$('enAttendance').hidden=true;$('enGoalSettings').hidden=true;}lessons=await api.list();const entries=await Promise.all(lessons.map(async l=>[l.id,C.progress(await api.progress(l.id)||{})]));progressById=Object.fromEntries(entries);try{await refreshBadges()}catch(e){message('徽章读取失败：'+e.message,'error')}refreshCategories();renderLibrary()}
 function setStudySession(enabled){
  api?.setStudySession?.(enabled)?.catch(e=>message('学习统计初始化失败：'+e.message,'error'));
 }
 function screen(value){if(value==='practice'||value==='wordPractice')sounds?.prepare?.();if((uiScreen==='practice')!==(value==='practice'))setStudySession(value==='practice');$('enRecorded').pause();$('enPreviousRecorded').pause();closeCourseReward();closeBadgeGallery();if(value!=='create'&&$('enPdfDialog').open)$('enPdfDialog').close();document.querySelector('.en-review-editor')?.remove();closeFavoriteDialog();closeQuickSettings();$('enShortcutOverlay').hidden=true;clearCelebration();extras?.hide();uiScreen=value;const notice=$('enNotice');if(value==='create')$('enCreateNoticeSlot').append(notice);else $('view-english').insertBefore(notice,$('enCreate'));$('enHub').hidden=value!=='hub';$('enCreate').hidden=value!=='create';$('enPractice').hidden=value!=='practice';$('enWordPractice').hidden=value!=='wordPractice';$('view-english').classList.toggle('is-practicing',['practice','wordPractice'].includes(value));if($('backBtn'))$('backBtn').hidden=['practice','wordPractice'].includes(value);$('settingsBtn')?.classList.add('en-hidden-fab');closePanels();syncStudyTime();}
 async function showHub(section=hubSection){loadToken++;stopAudio();stopRecording();cache.enabled=false;await Promise.all([save(),activityQueue,sendStudyEvents()]);screen('hub');lesson=null;collection=null;lastInput=null;hubSection=section;message('');await refresh();showPendingAchievement()}
 const isLibraryBuiltin=c=>c.library==='builtin'||c.builtin===true;
 const isCustom=c=>!isLibraryBuiltin(c);
 function card(title,tag,desc,stats,action,{id='',count=0,complete=0,started=false,review=false}={}){
  const b=node('button',null,'en-course');b.type='button';if(id)b.dataset.lessonId=id;
  const head=node('span',null,'en-course-top');head.append(node('span',tag,'en-tag'));if(count)head.append(node('span',count+' 句','en-course-count'));
  const foot=node('span',null,'en-card-progress'),line=node('span',null,'en-card-status');line.append(node('span',stats),node('span',(review?'开始复习':complete>=count&&count?'再次练习':started?'继续学习':'开始学习')+' →','en-card-cta'));foot.append(line);
  if(count&&!review){const progress=node('span',null,'en-course-meter');progress.setAttribute('aria-hidden','true');const fill=node('span');fill.style.width=Math.min(100,complete/count*100)+'%';progress.append(fill);foot.append(progress)}
  b.append(head,node('strong',title),node('small',desc,'en-course-description'),foot);b.onclick=action;return b;
 }
 function materialOrigin(c){return c.builtin?'builtin':!isLibraryBuiltin(c)?'custom':c.catalog?.sourceUrl?.startsWith('https://asa-english-community.netlify.app/')?'community':'downloaded'}
 // Filter and sort the same material records that users see, including the grouped starter.
 function availableMaterials(){
  const seed=lessons.filter(c=>c.builtin),others=lessons.filter(c=>!c.builtin);
  return seed.length?[{id:'english-collection-builtin',builtin:true,group:seed,title:'科研英语 · 基础表达',domain:'基础入门',level:'B2',description:'微生物研究、分析方法、论文阅读与学术交流',count:seed.reduce((n,c)=>n+c.count,0)},...others]:others;
 }
 function materialCompleted(c){return c.group?c.group.reduce((n,x)=>n+countProgress(x.id,'complete'),0):countProgress(c.id,'complete')}
 function materialOpened(c){const value=Number(settings.materialOpenedAt?.[c.id]);return Number.isFinite(value)&&value>0?value:0}
 let materialStateFilter='all';const expandedMaterialGroups=new Set();let earnedBadges=[],badgeCatalog=[],achievementQueue=Promise.resolve(),practiceId=crypto.randomUUID();const courseRewards=new Set(),seenAchievements=new Set(),pendingAchievements=[];let badgesLoaded=false;
 const researchEnglishBrand={name:'科研英语',logo:'assets/images/logo.png',project:'https://github.com/Asa12138/micro-tools'};
 let courseRewardDialog=null,courseRewardTimer,courseRewardCountdown;
 function courseMascot(){return '🏅'}
 function stopCourseRewardCountdown(){clearTimeout(courseRewardTimer);clearInterval(courseRewardCountdown)}
 function closeCourseReward(){stopCourseRewardCountdown();const dialog=courseRewardDialog;courseRewardDialog=null;if(dialog){dialog.close();dialog.remove();syncStudyTime()}}
 async function courseRewardImage(data){
  const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1080;const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('当前环境无法生成图片');
  ctx.fillStyle='#eef4ff';ctx.fillRect(0,0,1080,1080);ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(60,60,960,960,48);ctx.fill();ctx.textAlign='center';
  const logo=new Image();logo.src=new URL(researchEnglishBrand.logo,document.baseURI).href;await logo.decode();ctx.drawImage(logo,110,102,48,48);
  ctx.textAlign='left';ctx.fillStyle='#243149';ctx.font='bold 32px sans-serif';ctx.fillText(researchEnglishBrand.name,174,137);
  ctx.textAlign='right';ctx.fillStyle='#526174';ctx.font='23px sans-serif';ctx.fillText(new Date(data.date).toLocaleDateString('zh-CN'),960,136);
  ctx.textAlign='center';ctx.font='150px "Apple Color Emoji","Segoe UI Emoji",sans-serif';ctx.fillText(data.emoji,540,300);
  ctx.fillStyle='#334155';ctx.font='26px sans-serif';ctx.fillText(data.label,540,390);
  ctx.fillStyle='#243149';ctx.font='bold 54px sans-serif';ctx.fillText(data.heading,540,490);
  ctx.font='32px sans-serif';const lines=[];let line='';for(const ch of data.title){if(ctx.measureText(line+ch).width>780){lines.push(line);line=ch}else line+=ch}if(line)lines.push(line);
  lines.slice(0,3).forEach((text,i)=>ctx.fillText(i===2&&lines.length>3?text.slice(0,-1)+'…':text,540,580+i*48));
  ctx.fillStyle='#526174';ctx.font='28px sans-serif';ctx.fillText(data.detail,540,790,840);ctx.fillText('每一份坚持，都值得被看见。',540,845);
  ctx.fillStyle='#e2e8f0';ctx.fillRect(120,905,840,2);ctx.fillStyle='#526174';ctx.font='23px sans-serif';ctx.fillText('项目地址 · '+researchEnglishBrand.project,540,961);
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error('图片生成失败')),'image/png'));
 }
 function showAchievementCard(data){
  closeCourseReward();const dialog=node('dialog',null,'en-course-reward-card');courseRewardDialog=dialog;
  dialog.setAttribute('aria-labelledby','enCourseRewardTitle');dialog.setAttribute('aria-describedby','enCourseRewardDescription');
  const close=node('button','×','en-reward-close'),brand=node('div',null,'en-reward-brand'),logo=node('img'),project=node('a',researchEnglishBrand.project,'en-reward-project'),icon=node('div',data.emoji,'en-reward-mascot'),heading=node('h3',data.heading),description=node('p',data.detail+'。\n每一份坚持，都值得被看见。'),actions=node('div',null,'en-reward-actions'),copy=node('button','复制卡片','primary'),next=node('button','继续学习','secondary'),status=node('p',null,'en-reward-share-status'),timeout=node('small',null,'en-reward-countdown');
  logo.src=researchEnglishBrand.logo;logo.alt='';brand.append(logo,node('strong',researchEnglishBrand.name));project.href=researchEnglishBrand.project;project.target='_blank';project.rel='noopener noreferrer';project.setAttribute('aria-label','科研英语项目地址：'+researchEnglishBrand.project);
  const startCountdown=()=>{stopCourseRewardCountdown();const deadline=performance.now()+8000,update=()=>{timeout.textContent=Math.max(0,Math.ceil((deadline-performance.now())/1000))+' 秒后自动收起 · 可在学习足迹中再次查看'};update();courseRewardCountdown=setInterval(update,250);courseRewardTimer=setTimeout(closeCourseReward,8000)};
  heading.id='enCourseRewardTitle';description.id='enCourseRewardDescription';icon.setAttribute('aria-hidden','true');status.setAttribute('role','status');close.type=copy.type=next.type='button';close.setAttribute('aria-label','关闭完成卡片');close.autofocus=true;close.onclick=next.onclick=closeCourseReward;
  dialog.addEventListener('cancel',e=>{e.preventDefault();closeCourseReward()});dialog.addEventListener('click',e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeCourseReward()}});
  copy.onclick=async()=>{stopCourseRewardCountdown();copy.disabled=true;status.textContent='正在复制…';timeout.textContent='复制期间暂停自动收起';try{
   if(api.copyCardImage){const blob=await courseRewardImage(data);await api.copyCardImage(new Uint8Array(await blob.arrayBuffer()))}
   else if(navigator.clipboard?.write&&window.ClipboardItem){await navigator.clipboard.write([new ClipboardItem({'image/png':courseRewardImage(data)})])}
   else throw Error('当前环境不支持复制图片，请在 ZTools 或 HTTPS / 本机网页中使用');
   if(courseRewardDialog===dialog)closeCourseReward();message('卡片已复制，可以直接粘贴分享。','success',{toast:true});
  }catch(e){status.textContent='复制未成功：'+e.message+'。请允许剪贴板权限后重试。'}finally{copy.disabled=false;if(courseRewardDialog===dialog)startCountdown()}};
  actions.append(copy,next);dialog.append(close,brand,icon,node('span',data.label,'en-reward-label'),heading,node('p',data.title,'en-reward-course'),description);
  if(data.kind==='badge')dialog.append(node('p','动物园已遇见 '+earnedBadges.length+' / 24 位伙伴 · 可在学习足迹中查看','en-reward-collection'));
  dialog.append(project,actions,status,timeout);$('view-english').append(dialog);dialog.showModal();syncStudyTime();startCountdown();
 }
 function showCourseReward(){showAchievementCard({kind:'course',emoji:'🏅',label:'课程已完成',heading:'又完成一门，真棒！',title:lesson.title,detail:lesson.sentences.length+' 句已全部练习',date:new Date().toISOString()})}
 function showBadgeReward(b){showAchievementCard({kind:'badge',emoji:b.emoji,label:b.animal+' · '+(b.kind==='secret'?'隐藏彩蛋':'学习成就'),heading:b.name,title:b.courseTitle||'科研英语动物园',detail:(b.message?b.message+' · ':'')+b.reason,date:b.date})}
 function applyAchievements(data,{notify=false}={}){badgeCatalog=data.catalog||[];earnedBadges=data.earned||[];for(const b of earnedBadges){if(badgesLoaded&&notify&&settings.celebrate&&!seenAchievements.has(b.id))pendingAchievements.push(b.id);seenAchievements.add(b.id)}badgesLoaded=true;if(uiScreen==='hub'||badgeGalleryDialog)renderBadges()}
 function showPendingAchievement(){if(!active||!settings.celebrate||courseRewardDialog||badgeGalleryDialog||recorder)return false;const id=pendingAchievements.shift(),b=earnedBadges.find(x=>x.id===id);if(!b)return false;showBadgeReward(b);return true}
 function achievementRef(){const ref=collection?.refs[p.index];return {courseId:ref?.id||lesson?.id,index:ref?.index??p.index}}
 const unsavedEvents=new Map(),sendingEvents=new Set();
 function sendStudyEvents(){
  const requests=[];
  for(const [id,event]of unsavedEvents){
   if(sendingEvents.has(id))continue;
   sendingEvents.add(id);
   // Enqueue in keyboard order, before the corresponding progress patch,
   // even when the previous reply is still travelling back from storage.
   requests.push(Promise.resolve().then(()=>api.achievements('event',event)).then(data=>{
    unsavedEvents.delete(id);applyAchievements(data,{notify:true});
   }).catch(e=>message('徽章记录未保存：'+e.message,'error')).finally(()=>sendingEvents.delete(id)));
  }
  if(requests.length)achievementQueue=Promise.all([achievementQueue,...requests]).then(()=>undefined);
  return achievementQueue;
 }
 function trackAchievement(type,payload={},ref=achievementRef()){
  if(!api.achievements||!ref.courseId)return Promise.resolve();
  const event={...payload,...ref,type,id:crypto.randomUUID()};
  unsavedEvents.set(event.id,event);
  return sendStudyEvents();
 }

 function showCheckinReward(){if(!activityState?.checkedToday)return;showAchievementCard({kind:'checkin',emoji:'✓',label:'今日学习目标已达成',heading:'今日打卡完成！',title:'有效学习 '+studyDuration(activityState.todaySeconds),detail:'连续打卡 '+activityState.streak+' 天'+(activityState.checkedGoalMinutes?' · 达成目标 '+activityState.checkedGoalMinutes+' 分钟':''),date:activityState.today+'T12:00:00'})}
 let badgeGalleryDialog=null;
 function closeBadgeGallery(){if(badgeGalleryDialog){if(badgeGalleryDialog.contains($('enNotice')))message('');badgeGalleryDialog.close();badgeGalleryDialog.remove();badgeGalleryDialog=null}}
 function openBadgeGallery(){
  closeBadgeGallery();const dialog=node('dialog',null,'en-badge-gallery'),heading=node('div',null,'list-heading'),close=node('button','×','text-button'),body=node('div',null,'en-badge-gallery-grid'),pager=node('div',null,'en-badge-pager');let page=0;
  badgeGalleryDialog=dialog;dialog.setAttribute('aria-label','科研英语动物园');close.setAttribute('aria-label','关闭徽章收藏');close.onclick=closeBadgeGallery;heading.append(node('h3','科研英语动物园'),close);dialog.append(heading,node('p','已遇见 '+earnedBadges.length+' / 24 位伙伴 · 点击已获得的徽章，重温获得它的那一刻。','help-text'),body,pager);
  const render=()=>{const entries=badgeCatalog.length?badgeCatalog:[...earnedBadges].reverse(),pages=Math.max(1,Math.ceil(entries.length/12));body.replaceChildren(...entries.slice(page*12,(page+1)*12).map(b=>badgeButton(b,true)));pager.replaceChildren();if(pages>1){const prev=node('button','上一页','secondary'),next=node('button','下一页','secondary');prev.disabled=page===0;next.disabled=page===pages-1;prev.onclick=()=>{page--;render()};next.onclick=()=>{page++;render()};pager.append(prev,node('span',(page+1)+' / '+pages),next)}};
  dialog.addEventListener('cancel',e=>{e.preventDefault();closeBadgeGallery()});$('view-english').append(dialog);render();dialog.showModal();
 }
 function badgeButton(b,full=false){const button=node('button',null,'en-earned-badge'+(!b.earned?' is-locked':''));button.type='button';button.dataset.badgeId=b.id;button.setAttribute('aria-label',b.name+(b.earned?'，查看成就卡片':'，'+(b.condition||b.hint)));const icon=node('span',b.emoji);icon.setAttribute('aria-hidden','true');button.append(icon,node('strong',b.name));if(full){button.append(node('small',b.condition||b.hint,'en-badge-condition'));if(b.earned)button.append(node('small',new Date(b.date).toLocaleDateString('zh-CN'),'en-badge-progress'));else if(b.kind!=='secret')button.append(node('small',b.current+' / '+b.target+' '+b.unit,'en-badge-progress'))}button.disabled=!b.earned;if(b.earned)button.onclick=()=>showBadgeReward(b);return button}
 function renderBadges(){
  const supported=!!(api.achievements||api.courseBadges),count=earnedBadges.length,summary=$('enBadgeSummary');summary.hidden=!supported||hubSection!=='builtin';summary.textContent='动物园 '+count+' / 24';summary.classList.toggle('is-empty',!count);summary.onclick=openBadgeGallery;
  $('enBadgeCollection').hidden=!supported;$('enBadgeCount').textContent='已解锁 '+count+' / 24';$('enBadgeHint').textContent=count?'最近遇见的动物伙伴':'完成练习、订正错句，也许就会遇见一位新朋友。';
  $('enEarnedBadges').replaceChildren(...[...earnedBadges].reverse().slice(0,12).map(b=>badgeButton(b)));if(!count)$('enEarnedBadges').append(node('p','成长成就有迹可循，隐藏彩蛋等你发现。','help-text'));
  $('enBadgeMore').hidden=false;$('enBadgeRemaining').textContent='16 枚成长与练习成就 · 8 枚隐藏彩蛋';$('enBadgeViewAll').textContent='探索动物园 →';$('enBadgeViewAll').onclick=openBadgeGallery;
 }
 async function refreshBadges({notify=false}={}){if(api.achievements)applyAchievements(await api.achievements(),{notify});else{if(api.courseBadges)earnedBadges=await api.courseBadges();renderBadges()}}
 // Keep practice shortcuts out of the completion card; Escape always dismisses it.
 document.addEventListener('keydown',e=>{if(!courseRewardDialog)return;if(e.key==='Escape'){e.preventDefault();closeCourseReward()}e.stopPropagation()},true);
 const materialStateLabels={learning:'学习中',new:'未开始',done:'已完成'};
 function materialStarted(c){return (c.group||[c]).some(x=>progressById[x.id]?.seconds||Object.keys(progressById[x.id]?.results||{}).length)}
 function materialState(c){return c.count>0&&materialCompleted(c)>=c.count?'done':materialStarted(c)?'learning':'new'}
 function openMaterial(c){return c.group?loadCollection('builtin'):load(c.id)}
 function availableCard(c){
  const complete=materialCompleted(c),state=materialState(c),item=c.group?card(c.title,C.domainLabel(c.domain)+' · '+C.levelLabel(c.level),c.description,complete+' / '+c.count+' 句已练',()=>openMaterial(c),{id:c.id,count:c.count,complete,started:materialStarted(c)}):courseCard(c),button=item.matches('button')?item:item.querySelector('.en-course');
  button.querySelector(':scope > .en-material-cover')?.remove();button.dataset.learningState=state;
  const badge=node('span',(state==='done'?'✓ ':state==='learning'?'◐ ':'○ ')+materialStateLabels[state],'en-learning-badge');
  button.querySelector('strong').before(badge);
  if(c.group){const source=node('span','系统自带','en-course-identity');button.querySelector('strong').after(source)}
  if(state==='done'){const seal=node('span',null,'en-completion-seal'),mascot=node('span',courseMascot(c.id));mascot.setAttribute('aria-hidden','true');seal.append(mascot,node('span','课程已完成'));button.querySelector('.en-card-progress').prepend(seal)}
  const desc=button.querySelector('.en-course-description');desc.title=desc.textContent;
  const info=node('span',null,'en-course-info'),progress=button.querySelector('.en-card-progress'),cta=button.querySelector('.en-card-cta');if(state==='done')progress.querySelector('.en-card-status').firstChild.hidden=true;else progress.querySelector('.en-card-status').append(node('span',Math.round(complete/c.count*100)+'%','en-card-percent'));for(const child of [...button.children])if(child!==progress)info.append(child);button.replaceChildren(info,progress,cta);if(window.CommunityDomains)button.prepend(CommunityDomains.cover(C.domainLabel(c.domain),isCustom(c)&&!c.group,materialAppearances[c.id]));
  return item;
 }
 function renderAvailable(items){
  const box=$('enCourses'),controls=$('enMaterialStates');controls.replaceChildren();$('enMaterialResume').hidden=true;const grouped=materialStateFilter==='all';box.classList.toggle('is-grouped',grouped);box.classList.toggle('is-list',!grouped);
  for(const [key,label]of [['all','全部'],...Object.entries(materialStateLabels)]){
   const count=key==='all'?items.length:items.filter(c=>materialState(c)===key).length,b=node('button',null,'en-state-filter');b.type='button';b.dataset.state=key;b.setAttribute('aria-pressed',String(materialStateFilter===key));b.append(node('span',label),node('span',String(count),'en-state-count'));b.onclick=()=>{materialStateFilter=key;renderLibrary();$('enMaterialStates').querySelector('[data-state="'+key+'"]').focus()};controls.append(b);
  }
  const visible=items.filter(c=>grouped||materialState(c)===materialStateFilter),filtered=['enSearch','enDomain','enKindFilter','enLevelFilter'].some(id=>$(id).value.trim());
  $('enLibraryCount').textContent=visible.length+' 门 · '+visible.reduce((n,c)=>n+c.count,0)+' 句';
  if(grouped){for(const [state,label]of Object.entries(materialStateLabels)){
   const courses=visible.filter(c=>materialState(c)===state);if(!courses.length)continue;
   const section=node('section',null,'en-material-group'),head=node('header',null,'en-material-group-heading'),title=node('h4'),icon=node('span',null,'en-state-icon'),grid=node('div',null,'en-material-grid');section.dataset.state=state;
   icon.innerHTML=state==='learning'?'<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 4a8 8 0 0 1 8 8h-8Z" fill="currentColor"/></svg>':state==='done'?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10" fill="none" stroke="currentColor" stroke-width="2"/></svg>':'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 9 6-9 6Z" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
   title.append(icon,node('span',label),node('small',courses.length+' 门'));head.append(title);const expanded=expandedMaterialGroups.has(state),limit=filtered||expanded?courses.length:4;
   const toggle=()=>{if(expanded)expandedMaterialGroups.delete(state);else expandedMaterialGroups.add(state);renderLibrary();$('enCourses').querySelector('[data-state="'+state+'"]')?.scrollIntoView?.({block:'nearest'})};
   if(courses.length>4&&!filtered){const button=node('button',expanded?'收起':'展开全部','secondary');button.type='button';button.setAttribute('aria-expanded',String(expanded));button.onclick=toggle;head.append(button)}
   grid.append(...courses.slice(0,limit).map(availableCard));section.append(head,grid);
   if(courses.length>4&&!filtered){const footer=node('div',null,'en-group-more'),button=node('button',expanded?'收起 ↑':'展开其余 '+(courses.length-4)+' 门 ↓','secondary');button.type='button';button.setAttribute('aria-expanded',String(expanded));button.onclick=toggle;footer.append(node('span','已显示 '+Math.min(limit,courses.length)+' / '+courses.length+' 门'),button);section.append(footer)}box.append(section);
  }}else box.append(...visible.map(availableCard));
  if(!visible.length){const empty=node('div',null,'en-empty'),reset=node('button','清除筛选','secondary');reset.type='button';reset.onclick=()=>{materialStateFilter='all';for(const id of ['enSearch','enDomain','enKindFilter','enLevelFilter'])$(id).value='';renderLibrary()};empty.append(node('p','没有符合条件的课程，试试其他状态或筛选条件。'),reset);box.append(empty)}
 }
 function sortMaterials(items){
  const order=settings.materialSort||'recent',ratio=c=>c.count?materialCompleted(c)/c.count:0;
  return items.slice().sort((a,b)=>(order==='completion-asc'?ratio(a)-ratio(b):order==='completion-desc'?ratio(b)-ratio(a):order==='title'?a.title.localeCompare(b.title,'zh-CN'):0)||materialOpened(b)-materialOpened(a));
 }
 async function rememberOpened(id){settings.materialOpenedAt={...settings.materialOpenedAt,[id]:Date.now()};await saveSettings()}
 const originLabels={system:'系统自带',community:'素材广场',custom:'自建素材'};
 function courseCard(c){
  const complete=countProgress(c.id,'complete'),saved=progressById[c.id],started=!!(saved?.seconds||Object.keys(saved?.results||{}).length),b=card(c.title,C.domainLabel(c.domain)+' · '+C.levelLabel(c.level),c.description||c.source?.title||'自己的论文与学习素材',complete+' / '+c.count+' 句已练',()=>load(c.id),{id:c.id,count:c.count,complete,started});
  if(window.CommunityDomains){b.classList.add('en-decorated-card');b.prepend(CommunityDomains.cover(C.domainLabel(c.domain),isCustom(c),materialAppearances[c.id]))}
  if(c.builtin)return b;
  const identity=node('span',null,'en-course-identity'),revision=c.revision,label=revision?.kind==='derived'?'自建修订 · v'+revision.number:revision?'自建 · v'+revision.number:isLibraryBuiltin(c)?(materialOrigin(c)==='community'?'素材广场':'系统自带'):'自建 · v1';identity.append(node('span',label,'en-version-badge'));
  if(revision?.sourceTitle)identity.append(node('span','基于「'+revision.sourceTitle+'」','en-version-source'));b.querySelector('strong').after(identity);
  const wrap=node('article',null,'en-course-shell'),manage=node('button','管理','en-course-manage'),hint=node('span','点击学习 · 管理中可编辑、导出或删除；也可使用右键。','en-course-hint');wrap.dataset.lessonId=c.id;hint.id='enHint-'+c.id;hint.setAttribute('role','tooltip');b.setAttribute('aria-describedby',hint.id);manage.type='button';manage.setAttribute('aria-label','管理：'+c.title);manage.setAttribute('aria-haspopup','menu');manage.onclick=e=>{e.stopPropagation();const r=manage.getBoundingClientRect();extras?.contextCard({preventDefault(){},clientX:r.left,clientY:r.bottom+6},c)};wrap.append(b,manage,hint);wrap.onclick=e=>{if(e.target===wrap)b.click()};
  b.oncontextmenu=e=>{if(extras&&!window.getSelection()?.toString())extras.contextCard(e,c)};b.onkeydown=e=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){const r=b.getBoundingClientRect();extras?.contextCard({preventDefault:()=>e.preventDefault(),clientX:r.left+20,clientY:r.top+20},c)}};return wrap;
 }
 function renderHubNav(){
  const groups={builtin:[],custom:[['custom','自建课程'],['mistake','错题'],['favorite','收藏'],['deleted','最近删除的集合']],words:[],community:[['library','挑选素材'],['contribute','上传素材'],['cloud','我的投稿']]};
  const nav=$('enHubNav');nav.replaceChildren();nav.hidden=['settings','builtin','words'].includes(hubSection);$('enHubWorkspace').classList.toggle('is-settings',hubSection==='settings');$('enHubWorkspace').classList.toggle('is-course-library',['builtin','words'].includes(hubSection));
  for(const [key,label]of groups[hubSection]||[]){const b=node('button',label);b.type='button';b.dataset.pane=key;b.setAttribute('aria-current',hubPanes[hubSection]===key?'page':'false');b.setAttribute('aria-selected',String(hubPanes[hubSection]===key));b.onclick=()=>{hubPanes[hubSection]=key;if(hubSection==='words')extras?.resetWords();renderLibrary()};nav.append(b)}
 }
 const reviewAppearanceId=(kind,folder='default')=>'review-'+kind+'-'+folder;
 const reviewAppearanceDefault=kind=>kind==='mistake'?{palette:'coral',icon:'target'}:{palette:'lemon',icon:'bookmark'};
 function reviewKey(kind,folder='default'){return kind==='mistake'?'mistake':'favorite:'+folder}
 function reviewMeta(kind,folder){return settings.reviewLibraries?.[reviewKey(kind,folder)]||{}}
 function reviewIncluded(kind,folder,id,index){return !(reviewMeta(kind,folder).excluded||[]).includes(id+':'+index)}
 function reviewCount(kind,folder){return lessons.reduce((n,c)=>n+Object.entries(progressById[c.id]?.results||{}).filter(([i,r])=>(kind==='mistake'?hasMistake(r):r.favorite&&(r.favoriteFolder||'default')===folder)&&reviewIncluded(kind,folder,c.id,i)).length,0)}
 async function saveReview(kind,folder,value){const next={...settings,reviewLibraries:{...settings.reviewLibraries,[reviewKey(kind,folder)]:value}};await api.settings(next);settings=next;renderLibrary()}
 async function reviewItems(kind,folder){const rows=[];for(const c of lessons){const full=await api.get(c.id);full.sentences.forEach((sentence,index)=>{const r=progressById[c.id]?.results?.[index];if(kind==='mistake'?hasMistake(r):r?.favorite&&(r.favoriteFolder||'default')===folder)rows.push({key:c.id+':'+index,sentence,course:c.title})})}return rows}
 async function editReview(kind,folder,title){
  const rows=await reviewItems(kind,folder),meta=reviewMeta(kind,folder),dialog=node('dialog',null,'panel en-editor en-review-editor'),head=node('div',null,'list-heading'),name=node('input'),body=node('div',null,'en-editor-sentences'),status=node('p',null,'status'),save=node('button','保存集合','primary'),close=node('button','取消','secondary');dialog.setAttribute('aria-label','编辑复习集合');name.value=title;name.maxLength=60;name.setAttribute('aria-label','集合名称');const choices=[];
  for(const row of rows){const label=node('label',null,'en-review-choice'),check=node('input');check.type='checkbox';check.checked=!(meta.excluded||[]).includes(row.key);check.dataset.ref=row.key;const text=node('span');text.append(node('strong',row.sentence.en),node('small',row.sentence.zh||row.course));label.append(check,text);body.append(label);choices.push(check)}
  if(!rows.length)body.append(node('p','还没有句子，可以先修改集合名称。','help-text'));const dismiss=()=>{dialog.close();dialog.remove()};close.onclick=dismiss;dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss()});save.onclick=async()=>{try{if(!name.value.trim())throw Error('请输入集合名称');save.disabled=true;const present=new Set(rows.map(r=>r.key)),excluded=[...(meta.excluded||[]).filter(k=>!present.has(k)),...choices.filter(x=>!x.checked).map(x=>x.dataset.ref)];await saveReview(kind,folder,{...meta,title:name.value.trim(),excluded});dismiss();message('集合已保存，原课程和学习记录保留。','success')}catch(e){status.textContent=e.message}finally{save.disabled=false}};head.append(node('h3','编辑复习集合'),close,save);dialog.append(head,node('p','修改名称，勾选要保留在集合中的句子。取消勾选只移出此集合。','help-text'),name,body,status);$('view-english').append(dialog);dialog.showModal();name.focus();
 }
 async function exportReview(kind,folder,title){const rows=(await reviewItems(kind,folder)).filter(r=>!(reviewMeta(kind,folder).excluded||[]).includes(r.key));if(!rows.length)throw Error('这个集合暂时没有可导出的句子');const courses=[];for(let i=0;i<rows.length;i+=120)courses.push(C.exportCourse({title:title+(rows.length>120?' · '+(courses.length+1):''),domain:'other',level:'B2',source:{title:'复习集合'},sentences:rows.slice(i,i+120).map(r=>r.sentence)}));download(title+'.json',courses.length===1?courses[0]:{format:'research-english-backup-v1',lessons:courses});message('已导出 '+rows.length+' 句。','success')}
 function reviewCard(kind,folder,title,id){
  const meta=reviewMeta(kind,folder);title=meta.title||title;
  const count=reviewCount(kind,folder),styleId=reviewAppearanceId(kind,folder),domain=kind==='mistake'?'错题复习':'句子收藏',b=card(title,kind==='mistake'?'错题集合':'句子收藏夹',kind==='mistake'?'错题自动收录，独立答对后移出。':'收藏练习中的句子，按需整理与导出。',count+' 句',()=>loadCollection(kind,folder),{count,review:true}),wrap=node('article',null,'en-course-shell'),manage=node('button','管理','en-course-manage');
  if(id)b.id=id;if(folder!=='default')b.dataset.folderId=folder;b.dataset.appearanceId=styleId;b.classList.add('en-decorated-card');
  if(window.CommunityDomains)b.prepend(CommunityDomains.cover(domain,false,materialAppearances[styleId]||reviewAppearanceDefault(kind)));
  b.querySelector('.en-card-cta').textContent=count?'开始复习 →':'暂无句子';manage.type='button';manage.setAttribute('aria-label','管理：'+title);manage.setAttribute('aria-haspopup','menu');
  const menu=e=>{e.preventDefault();const r=manage.getBoundingClientRect();extras?.showMenu(e.type==='contextmenu'?e.clientX:r.left,e.type==='contextmenu'?e.clientY:r.bottom+6,[
   ...(api.materialAppearance&&window.CommunityDomains?[['卡片外观',()=>CommunityDomains.editCardStyle({api,id:styleId,domain,defaultStyle:reviewAppearanceDefault(kind),onSaved:refresh})]]:[]),
   ['编辑集合',()=>editReview(kind,folder,title)],['导出课程 JSON',()=>exportReview(kind,folder,title)],['删除（可恢复）',async()=>{await saveReview(kind,folder,{...meta,deleted:true});message('已移到「自建素材与复习 → 最近删除的集合」。','success')}]
  ])};
  manage.onclick=menu;b.oncontextmenu=menu;b.onkeydown=e=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')menu(e)};wrap.append(b,manage);return wrap;
 }
 function renderLibrary(){
  if(hubSection==='builtin')hubPanes.builtin='available';
  renderHubNav();renderBadges();const pane=hubPanes[hubSection],total=kind=>lessons.reduce((n,c)=>n+countProgress(c.id,kind),0),seed=lessons.filter(c=>c.builtin),downloaded=lessons.filter(c=>isLibraryBuiltin(c)&&!c.builtin),own=lessons.filter(isCustom),builtinCount=(seed.length?1:0)+downloaded.length,isAvailable=hubSection==='builtin'&&pane==='available',isOwn=hubSection==='custom'&&pane==='custom',isReview=hubSection==='custom'&&['favorite','mistake'].includes(pane);
  $('enReviewActions').hidden=!(isReview&&pane==='favorite');$('enBuiltinCount').textContent=builtinCount+own.length;$('enCustomCount').textContent=own.length;
  $('enHubSummary').textContent=(builtinCount+own.length)+' 门已加入 · '+lessons.reduce((n,c)=>n+c.count,0)+' 句可练 · '+total('complete')+' 句已完成';
  for(const [id,key]of Object.entries({enLibraryTab:'builtin',enCustomTab:'custom',enCommunityTab:'community',enSettingsTab:'settings',enWordsTab:'words'})){const on=hubSection===key;$(id).classList.toggle('is-on',on);if(on)$(id).setAttribute('aria-current','page');else $(id).removeAttribute('aria-current')}
  $('enLibrary').hidden=!['builtin','custom'].includes(hubSection);$('enWordbook').hidden=hubSection!=='words';$('enCommunity').hidden=hubSection!=='community';$('enCatalog').hidden=true;$('enCourseDiscover').hidden=!isAvailable||materialStateFilter!=='all';$('enPreferences').hidden=hubSection!=='settings';$('enFilters').hidden=!isAvailable;$('enLibraryActions').hidden=!isOwn;if(!isOwn)$('enImportPanel').hidden=true;
  $('enLibraryTitle').textContent=hubSection==='builtin'?'我的课程':{custom:'自建课程',favorite:'收藏',mistake:'错题',deleted:'最近删除的集合'}[pane]||'';
  $('enLibraryCaption').textContent=hubSection==='builtin'?'已经加入的课程，随时开始或继续学习。':isOwn?'自建和导入的素材也会同步显示在「我的课程」，共用练习记录。':isReview?'点击卡片复习；在管理中编辑集合、导出或删除。':'恢复已删除的集合，原课程和练习记录保留。';
  const box=$('enCourses');box.replaceChildren();box.hidden=hubSection==='builtin'&&pane==='catalog';box.classList.toggle('en-available',isAvailable);box.classList.toggle('en-custom-cards',hubSection==='custom');$('enMaterialStates').hidden=!isAvailable;$('enFilterToggle').hidden=!isAvailable;$('enMaterialResume').hidden=true;$('enLibraryCount').textContent='';
  if(hubSection==='community'){community?.show(pane);return}if(hubSection==='settings'){extras?.renderSettings().catch(e=>message(e.message,'error'));return}if(hubSection==='words'){extras?.renderWords().catch(e=>message(e.message,'error'));return}
  if(hubSection==='builtin'){
   const q=$('enSearch').value.trim().toLowerCase(),domain=$('enDomain').value,origin=$('enKindFilter').value,level=$('enLevelFilter').value;
   const filtered=sortMaterials(availableMaterials().filter(c=>(!domain||c.domain===domain)&&(!origin||(origin==='system'?['builtin','downloaded'].includes(materialOrigin(c)):materialOrigin(c)===origin))&&(!level||(C.levelStars(c.level)||c.level)===level)&&[c.title,c.description,c.source?.title,...(c.tags||[])].join(' ').toLowerCase().includes(q)));
   renderAvailable(filtered);const showCatalog=materialStateFilter==='all'&&!q&&!domain&&!origin&&!level;$('enCatalog').hidden=!showCatalog;if(showCatalog){if(extras)extras.renderCatalog();else $('enCatalogStatus').textContent='源码预览未连接课程下载服务，请在 ZTools 插件中下载课程。'}return;
  }
  if(isReview||pane==='deleted'){
   const groups=[{kind:'mistake',folder:'default',title:'我的错题',id:'enMistakesTab'},{kind:'favorite',folder:'default',title:'我的收藏',id:'enFavoritesTab'},...favoriteFolders().map(f=>({kind:'favorite',folder:f.id,title:f.title}))];
   for(const c of groups){const meta=reviewMeta(c.kind,c.folder);if(pane==='deleted'){if(!meta.deleted)continue;const row=node('div',null,'en-collection-deleted'),restore=node('button','恢复集合','secondary');restore.onclick=()=>saveReview(c.kind,c.folder,{...meta,deleted:false}).catch(e=>message(e.message,'error'));row.append(node('strong',meta.title||c.title),restore);box.append(row)}else if(c.kind===pane&&!meta.deleted)box.append(reviewCard(c.kind,c.folder,c.title,c.id))}
   if(!box.children.length)box.append(node('p',pane==='deleted'?'暂无已删除的集合。':'暂无集合，可从左侧「最近删除的集合」恢复。','en-empty'));return;
  }
  if(isOwn){$('enLibraryCount').textContent=own.length+' 门 · '+own.reduce((n,c)=>n+c.count,0)+' 句';own.forEach(c=>box.append(courseCard(c)));if(!own.length)box.append(node('p','还没有自建素材，可以新建或导入 JSON 题库。','en-empty'));return}
  const link=node('button','查看我的课程 →','secondary');link.type='button';link.onclick=()=>{hubPanes.builtin='available';for(const id of ['enSearch','enDomain','enKindFilter','enLevelFilter'])$(id).value='';showHub('builtin')};box.append(link);
 }
 function cleanReviewLibraries(raw){const result={};if(!raw||typeof raw!=='object'||Array.isArray(raw))return result;for(const [key,item]of Object.entries(raw)){if(!/^(mistake|favorite:(default|folder-[a-z0-9-]{1,60}))$/.test(key)||!item||typeof item!=='object')continue;result[key]={title:typeof item.title==='string'?item.title.trim().slice(0,60):'',deleted:item.deleted===true,excluded:[...new Set((Array.isArray(item.excluded)?item.excluded:[]).filter(k=>typeof k==='string'&&/^english-[a-z0-9-]+:[0-9]{1,3}$/.test(k)))].slice(0,60000)}}return result}
 function cleanFolders(raw){const seen=new Set();return (Array.isArray(raw)?raw:[]).filter(f=>f&&/^folder-[a-z0-9-]{1,60}$/.test(f.id||'')&&typeof f.title==='string'&&f.title.trim()&&!seen.has(f.id)&&seen.add(f.id)).slice(0,100).map(f=>({id:f.id,title:f.title.trim().slice(0,60)}))}
 function favoriteFolders(){const folders=cleanFolders(settings.favoriteFolders),seen=new Set(folders.map(f=>f.id));for(const progress of Object.values(progressById))for(const r of Object.values(progress.results||{}))if(r.favorite&&r.favoriteFolder&&!seen.has(r.favoriteFolder)){seen.add(r.favoriteFolder);folders.push({id:r.favoriteFolder,title:'恢复的收藏夹 '+(folders.length+1)})}return folders}
 function favoriteCount(id){return lessons.reduce((n,c)=>n+Object.values(progressById[c.id]?.results||{}).filter(r=>r.favorite&&(r.favoriteFolder||'default')===id).length,0)}
 function syncFavorite(){const r=result();$('enFavorite').textContent=r.favorite?'★ 已收藏':'☆ 收藏';$('enFavorite').setAttribute('aria-pressed',String(r.favorite));$('enFavoriteFolder').textContent=r.favorite?(favoriteFolders().find(f=>f.id===r.favoriteFolder)?.title||'我的收藏')+' ▾':'收藏到…'}
 function closeFavoriteDialog(){if(!favoriteDialog)return;favoriteDialog.close();favoriteDialog.remove();favoriteDialog=null}
 function openFavoriteDialog(assign){
  closeFavoriteDialog();const dialog=node('dialog',null,'en-folder-dialog');favoriteDialog=dialog;dialog.setAttribute('aria-label',assign?'选择句子收藏夹':'新建收藏夹');const heading=node('div',null,'list-heading'),close=node('button','×','text-button');close.setAttribute('aria-label','关闭收藏夹');close.onclick=closeFavoriteDialog;heading.append(node('h3',assign?'收藏到':'新建收藏夹'),close);dialog.append(heading);
  const select=async id=>{const r=result();r.favorite=true;trackAchievement('favorite',{value:true});if(id==='default')delete r.favoriteFolder;else r.favoriteFolder=id;syncFavorite();outline();await save();closeFavoriteDialog()};
  if(assign){const list=node('div',null,'en-folder-options');for(const f of [{id:'default',title:'我的收藏'},...favoriteFolders()]){const b=node('button',f.title,'secondary');b.type='button';b.onclick=()=>select(f.id);b.setAttribute('aria-pressed',String(result().favorite&&(result().favoriteFolder||'default')===f.id));list.append(b)}dialog.append(list)}
  const form=node('form',null,'en-folder-form'),label=node('label','新收藏夹名称'),input=node('input'),create=node('button',assign?'新建并收藏':'创建收藏夹','primary'),error=node('p',null,'status');input.id='enFolderName';label.htmlFor=input.id;input.maxLength=60;input.required=true;input.placeholder='例如：论文写作、组会表达';create.type='submit';error.setAttribute('role','status');const folderAppearancePicker=window.CommunityDomains?.picker(reviewAppearanceDefault('favorite'),'句子收藏');form.append(label,input,...(folderAppearancePicker?[folderAppearancePicker.element]:[]),create,error);form.onsubmit=async e=>{e.preventDefault();const title=input.value.trim(),folders=favoriteFolders();if(!title){error.textContent='请输入收藏夹名称';return}if(['我的收藏','我的错题',...folders.map(f=>f.title)].includes(title)){error.textContent='这个名称已存在，请换一个名称';return}if(folders.length>=100){error.textContent='最多创建 100 个收藏夹';return}create.disabled=true;const folder={id:'folder-'+crypto.randomUUID(),title};try{const next={...settings,favoriteFolders:[...folders,folder]};await api.settings(next);settings=next;if(folderAppearancePicker&&api.materialAppearance){await api.materialAppearance('set',{id:reviewAppearanceId('favorite',folder.id),...folderAppearancePicker.value()});materialAppearances=await api.materialAppearance()}if(assign)await select(folder.id);else{closeFavoriteDialog();renderLibrary()}}catch(e){error.textContent='创建失败：'+e.message;create.disabled=false}};
  dialog.append(form);dialog.addEventListener('cancel',e=>{e.preventDefault();closeFavoriteDialog()});$('view-english').append(dialog);dialog.showModal();if(!assign)input.focus();
 }
 const completedByMode=new Map();
 let completedSentences=0;
 function countCompletions(){
  completedByMode.clear();completedSentences=0;
  for(const [index,row]of Object.entries(p.results)){
   if(Number(index)>=lesson.sentences.length)continue;
   const completed=Object.entries(row.modes||{}).filter(([,m])=>m.complete);
   if(completed.length)completedSentences++;
   for(const [mode]of completed)completedByMode.set(mode,(completedByMode.get(mode)||0)+1);
  }
 }
 function markComplete(value){
  const row=result(),m=modeResult();
  if(!!m.complete===value)return;
  const delta=value?1:-1;
  if(!Object.entries(row.modes).some(([mode,r])=>mode!==p.mode&&r.complete))completedSentences+=delta;
  completedByMode.set(p.mode,(completedByMode.get(p.mode)||0)+delta);
  m.complete=value;
 }
 function enterPractice(){countCompletions();p.index=Math.max(0,Math.min(Number(p.index)||0,lesson.sentences.length-1));paused=false;timeAccounted=p.seconds;screen('practice');$('enCourseTitle').textContent=lesson.title;$('enCourseMeta').textContent=collection?'跨课程保存进度':C.domainLabel(lesson.domain)+' · '+C.levelLabel(lesson.level);$('enMode').value=p.mode;$('enFilter').value='all';message('');renderSentence();warm()}
 async function load(id){const token=++loadToken;stopAudio();stopRecording();await save();try{const next=await api.get(id),progress=await api.progress(id);if(token!==loadToken)return;await primePrepared(next.sentences);if(token!==loadToken)return;lesson=next;collection=null;p=C.progress(progress||{});enterPractice();await rememberOpened(next.builtin?'english-collection-builtin':id)}catch(e){message(e.message,'error')}}
 async function loadCollection(kind,folderId='default'){const token=++loadToken;stopAudio();stopRecording();await save();try{
  const selected=lessons.filter(c=>kind!=='builtin'||c.builtin),parts=new Map(),refs=[],sentences=[],results={};
  const excluded=new Set(kind==='builtin'?[]:reviewMeta(kind,folderId).excluded||[]);
  const include=(id,index,row)=>!excluded.has(id+':'+index)&&(kind==='builtin'||(kind==='mistake'?hasMistake(row):row?.favorite&&(row.favoriteFolder||'default')===folderId));
  const candidates=await Promise.all(selected.map(async course=>({id:course.id,progress:C.progress(await api.progress(course.id)||{})})));
  if(token!==loadToken)return;
  const participating=candidates.filter(({id,progress})=>kind==='builtin'||Object.entries(progress.results).some(([i,r])=>include(id,i,r)));
  const ids=participating.map(c=>c.id),courses=api.getMany?await api.getMany(ids):await Promise.all(ids.map(id=>api.get(id)));
  for(const [n,full]of courses.entries()){
   const {id,progress}=participating[n],start=refs.length;
   full.sentences.forEach((s,index)=>{
    const row=progress.results[index];
    if(!include(id,index,row))return;
    if(row)results[refs.length]=row;
    refs.push({id,index});sentences.push(s);
   });
   if(refs.length>start)parts.set(id,{lesson:full,progress});
  }
  if(token!==loadToken)return;if(!refs.length){message('这个列表暂时没有题目。');return}
  const id='english-collection-'+kind+(kind==='favorite'&&folderId!=='default'?'-'+folderId:''),meta=C.progress(await api.progress(id)||{});if(token!==loadToken)return;
  await primePrepared(sentences);if(token!==loadToken)return;
  lesson={id,title:reviewMeta(kind,folderId).title||{builtin:'科研英语 · 基础表达',favorite:folderId==='default'?'我的收藏':favoriteFolders().find(f=>f.id===folderId)?.title||'收藏夹',mistake:'我的错题'}[kind],sentences,domain:'other',level:'B2',source:{title:'原课程记录'}};collection={kind,folderId,parts,refs};p={...meta,results};if(kind==='builtin'&&!p.seconds)p.seconds=[...parts.values()].reduce((n,x)=>n+x.progress.seconds,0);if(kind==='mistake')p.mode='dictation';enterPractice();if(kind==='builtin')await rememberOpened(id);
 }catch(e){message(e.message,'error')}}
 // Every mode shares the same popup budget and answer baseline, even while closed.
 let layoutFrame=0;
 function layoutPractice(){
  if(uiScreen!=='practice'||layoutFrame)return;
  layoutFrame=requestAnimationFrame(()=>{layoutFrame=0;measurePractice()});
 }
 function measurePractice(){
  if(uiScreen!=='practice')return;
  const panel=$('enAnalysis'),answer=$('enAnswer'),stage=answer.closest('.en-stage'),group=answer.closest('.en-exercise'),workspace=$('enPractice');
  answer.style.marginTop='0px';
  const workspaceTop=workspace.getBoundingClientRect().top+window.scrollY;
  workspace.style.height=Math.max(240,window.innerHeight-workspaceTop-12)+'px';
  const top=Math.max(8,workspace.querySelector('.en-toolbar').getBoundingClientRect().bottom+8);
  const naturalTop=group.getBoundingClientRect().top+stage.scrollTop-(parseFloat(group.style.marginTop)||0);
  // Keep a viewport-based baseline independent of mode, notes, and device controls.
  // Long exercises and optional tools scroll below it instead of shrinking the answer space.
  const baseline=Math.max(naturalTop,window.innerHeight*.48);
  group.style.marginTop=Math.max(0,baseline-naturalTop)+'px';
  panel.style.top=top+'px';panel.style.maxHeight=Math.max(80,baseline-top-12)+'px';

 }


 const dockPaths={check:'M5 12l4 4L19 6',retry:'M3 10a9 9 0 1 1 2 9M3 4v6h6',eye:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12 M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',prev:'M15 5l-7 7 7 7',next:'M9 5l7 7-7 7',play:'M8 4l12 8-12 8Z',stop:'M6 6h12v12H6Z',loading:'M12 3a9 9 0 1 1-9 9',sound:'M3 9h4l5-4v14l-5-4H3ZM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14',rate:'M3 16a9 9 0 1 1 18 0M12 14l5-6M6 19h12',loop:'M4 7h13l-3-3M20 17H7l3 3M20 7v5M4 17v-5'};
 const dockImages=new Map(),dockKeys=new WeakMap();
 function dockIcon(el,key){if(dockKeys.get(el)===key)return;if(!dockImages.has(key)){const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="'+dockPaths[key]+'" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';dockImages.set(key,'url("data:image/svg+xml,'+encodeURIComponent(svg)+'")')}el.style.setProperty('--dock-icon',dockImages.get(key));dockKeys.set(el,key)}
 function syncDock(){for(const [id,icon,key]of [['enCheck',passed?'next':'check','Enter'],['enRetry','retry',''],['enReveal','eye','Alt + A / F8'],['enPrev','prev',''],['enNext','next',''],['enPlay',playState==='playing'?'stop':playState==='loading'?'loading':'play','Alt + P'],['enSoundToggle','sound',''],['enRetryAudio','retry','']]){const b=$(id);dockIcon(b,icon);b.title=b.textContent.trim()+(key?' · '+key:'');b.setAttribute('aria-label',b.title)}$('enRate').parentElement.title='播放速度 · '+$('enRate').value+'×';$('enCacheProgress').title=$('enCacheText').textContent;$('enAudioStatus').title=$('enAudioStatus').textContent;}
 dockIcon($('enRate').parentElement,'rate');dockIcon($('enLoopButton'),'loop');
 const dockObserver=new MutationObserver(syncDock);dockObserver.observe($('enPlayerBar'),{childList:true,subtree:true,characterData:true});syncDock();

 const practiceFields={enAutoPlay:'autoPlay',enRevealAfter:'revealAfter',enShowPhonetics:'showPhonetics',enShowChinese:'showChinese',enShowImages:'showImages',enNextPreviewEnabled:'nextPreview',enCelebrate:'celebrate',enShowWave:'showWave',enToolbarStyle:'toolbarStyle',enShortcutHints:'shortcutHints',enOnlineVoice:'allowOnline',enPreload:'preload',enAutoAnalysis:'autoAnalysis'};
 function practiceSettings(){for(const [id,key]of Object.entries(practiceFields)){const el=$(id);if(el.type==='checkbox')el.checked=settings[key]!==false;else el.value=String(settings[key])}practicePresentation()}
 function nextPreview(){const el=$('enNextPreview'),i=lesson&&settings.nextPreview&&settings.showChinese?adjacentIndex(1):-1;el.hidden=i<0||!lesson.sentences[i]?.zh;el.textContent=el.hidden?'':'下一句 · '+lesson.sentences[i].zh}
 function practicePresentation(){
  $('enPractice').classList.toggle('en-toolbar-compact',settings.toolbarStyle==='compact');
  $('enWave').hidden=playState!=='playing'||!settings.showWave;
  $('enChinese').hidden=!settings.showChinese;
  if(!settings.shortcutHints)$('enShortcutOverlay').hidden=true;
  if(!settings.celebrate){clearCelebration();closeCourseReward()}
  if(lesson){$('enAllowCloud').checked=settings.online[origin().id]??true;$('enAllowCloud').disabled=settings.allowOnline===false;$('enAllowCloud').title=settings.allowOnline===false?'全局在线语音已关闭，可在主页与设置 → 练习偏好中开启':'';
   const img=$('enSentenceImage'),src=settings.showImages?sentence().image?.url:'';
   if(src){img.hidden=false;img.alt=sentence().image.alt||'本句配图';if(img.getAttribute('src')!==src)img.src=src}else{img.hidden=true;img.removeAttribute('src')}
  }
  nextPreview();layoutPractice();
 }
 for(const [id,key]of Object.entries(practiceFields))$(id).onchange=()=>{
  const el=$(id);settings[key]=el.type==='checkbox'?el.checked:id==='enRevealAfter'?Number(el.value):el.value;
  practicePresentation();if(lesson&&!$('enAnalysis').hidden)analysis();
  if(key==='allowOnline'||key==='preload'){stopAudio();warm()}
  if(key==='autoPlay'&&!settings.autoPlay&&autoPlaying)stopAudio();
  saveSettings();
 };
 $('enSentenceImage').onload=layoutPractice;$('enSentenceImage').onerror=()=>{$('enSentenceImage').hidden=true;layoutPractice()};
 let quickFocus=null;
 function restoreQuickSettings(){$('enPracticeOptionsHome').append($('enPracticeOptions'));$('enSoundOptionsHome').append($('enSoundOptions'));if(quickFocus?.isConnected)quickFocus.focus({preventScroll:true});layoutPractice()}
 function closeQuickSettings(){if($('enQuickDialog').open)$('enQuickDialog').close()}
 $('enQuickSettings').onclick=()=>{quickFocus=['dictation','typing'].includes(p.mode)&&lastInput?.isConnected?lastInput:document.activeElement;$('enShortcutOverlay').hidden=true;closePanels();$('enQuickContent').append($('enPracticeOptions'),$('enSoundOptions'));$('enQuickDialog').showModal()};
 $('enQuickClose').onclick=closeQuickSettings;$('enQuickDialog').addEventListener('close',restoreQuickSettings);
 $('enQuickDialog').onclick=e=>{if(e.target===$('enQuickDialog')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeQuickSettings()}};
 function clearCelebration(){clearTimeout(celebrationTimer);$('enCelebration').replaceChildren()}
 function celebrate(){clearCelebration();if(!settings.celebrate||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;for(let i=0;i<24;i++){const d=node('i');const angle=2*Math.PI*i/24;d.style.setProperty('--dx',Math.cos(angle)*(60+i%4*20)+'px');d.style.setProperty('--dy',(Math.sin(angle)*80-35)+'px');d.style.setProperty('--turn',i*47+'deg');d.style.background=['#159b8e','#e4b258','#7e8de0','#dd88a0'][i%4];$('enCelebration').append(d)}celebrationTimer=setTimeout(clearCelebration,850)}
 document.addEventListener('keydown',e=>{if(active&&uiScreen==='practice'&&settings.shortcutHints&&!$('enQuickDialog').open&&(e.key==='Control'||e.key==='Meta'))$('enShortcutOverlay').hidden=false});
 document.addEventListener('keyup',e=>{if(!e.ctrlKey&&!e.metaKey)$('enShortcutOverlay').hidden=true});
 document.addEventListener('visibilitychange',()=>{if(document.hidden){$('enShortcutOverlay').hidden=true;clearCelebration()}});

 function fitAnalysis(){layoutPractice()}
 window.addEventListener('resize',layoutPractice);
 if(typeof ResizeObserver!=='undefined'){const layoutObserver=new ResizeObserver(layoutPractice);layoutObserver.observe($('enAnswer').closest('.en-stage'));layoutObserver.observe($('enPlayerBar'));layoutObserver.observe($('enSpeaking'));layoutObserver.observe($('enAnswer').closest('.en-exercise'))}
 function closeAnalysis(restore=false){$('enAnalysis').hidden=true;$('enReveal').setAttribute('aria-expanded','false');if(restore&&lastInput?.isConnected)lastInput.focus({preventScroll:true})}
 function closePanels(){closeAnalysis();if(!$('enDirectory').hidden)$('enOutline').replaceChildren();for(const [panel,toggle]of [['enDirectory','enDirectoryToggle'],['enSound','enSoundToggle']]){$(panel).hidden=true;$(toggle).setAttribute('aria-expanded','false')}}
 function focusWord(index,end=false){const inputs=$('enAnswer').querySelectorAll('input'),n=inputs[index];if(!n)return;n.focus({preventScroll:true});const at=end?n.value.length:0;n.setSelectionRange(at,at);lastInput=n}
 function focusDraft(){if(!['dictation','typing'].includes(p.mode))return;const i=typed.findIndex(t=>!t.trim());focusWord(i<0?0:i,true)}
 let analysisFrame=0;
 function fitInput(input,word){const width=Math.max(3,word.length+1,input.value.length+1)+'ch';if(input.style.getPropertyValue('--width')!==width)input.style.setProperty('--width',width);if(!$('enAnalysis').hidden&&!analysisFrame)analysisFrame=requestAnimationFrame(()=>{analysisFrame=0;fitAnalysis()})}
 function arrowInput(e,input,i,inputs){
  if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return false;let next=-1,end=false;
  if(e.key==='ArrowLeft'&&input.selectionStart===0&&input.selectionEnd===0){next=i-1;end=true}
  if(e.key==='ArrowRight'&&input.selectionStart===input.value.length&&input.selectionEnd===input.value.length)next=i+1;
  if(e.key==='ArrowUp'||e.key==='ArrowDown'){const delta=e.key==='ArrowUp'?-1:1,rect=input.getBoundingClientRect(),x=rect.left+rect.width/2;let distance=Infinity;inputs.forEach((n,j)=>{const r=n.getBoundingClientRect(),dy=(r.top-rect.top)*delta;if(dy>4){const d=dy*1000+Math.abs(r.left+r.width/2-x);if(d<distance){distance=d;next=j}}});if(next<0)next=i+delta;end=true}
  if(next>=0&&next<inputs.length){e.preventDefault();focusWord(next,end);return true}return false;
 }
 function clearFeedback(force=false){if(!force&&!checked&&!passed&&!$('enFeedback').textContent)return;closeCourseReward();checked=passed=false;$('enFeedback').textContent='';$('enFeedback').className='status';$('enCheck').textContent='提交整句';$('enAnswer').querySelectorAll('input').forEach(n=>n.classList.remove('good','bad'))}
 function renderSentence(){practiceId=crypto.randomUUID();wrongAttempts=0;clearCelebration();closePanels();stopAudio();$('enAudioStatus').textContent='';stopRecording();const s=sentence(),tokens=C.words(s.en),r=modeResult();typed=tokens.map(()=> '');chosen=[];helped=false;checked=passed=false;const d=r.draft;if(d){if(Array.isArray(d.typed)&&d.typed.length===tokens.length)typed=d.typed.map(String);if(Array.isArray(d.chosen))chosen=[...new Set(d.chosen.filter(n=>Number.isInteger(n)&&n>=0&&n<tokens.length))];helped=!!d.helped}order=tokens.map((_,i)=>i);for(let i=order.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[order[i],order[j]]=[order[j],order[i]]}
  $('enPosition').textContent=`${p.index+1} / ${lesson.sentences.length}`;$('enChinese').textContent=s.zh||'听懂意思，再把这一句完整表达出来。';$('enHelp').textContent={dictation:'空格换词 · 方向键移动 · Enter 提交 · Alt + P 播放 · Alt + A / F8 答案',puzzle:'点击词块排列 / 撤回 · Enter 提交 · Alt + P 播放 · Alt + A / F8 答案',typing:'跟随灰色字母输入 · 空格换词 · 方向键移动 · Enter 提交整句',speaking:'先听后跟读，回放对照，再回答下方科研追问。'}[p.mode];if(p.mode==='dictation')$('enHelp').append(' · ',node('span','全绿后提交才算已完成','en-completion-hint'));$('enAnswer').replaceChildren();clearFeedback(true);$('enCheck').hidden=p.mode==='speaking';$('enCheck').textContent='提交整句';$('enSpeaking').hidden=p.mode!=='speaking';syncFavorite();$('enNotes').value=result().notes||'';$('enQuestion').textContent=s.question||'Explain this idea using your own research.';
  if(['dictation','typing'].includes(p.mode))renderWordInputs(tokens);
  else if(p.mode==='puzzle')renderPuzzle();else $('enAnswer').append(node('p',s.en,'en-reading'));stats();outline();if(p.mode==='speaking'){loadRecording();refreshMicrophones()}else{
   for(const id of ['enRecorded','enPreviousRecorded']){const player=$(id);if(!player.paused)player.pause()}
  }cache.prioritize(s.en);practicePresentation();$('enPractice').classList.toggle('is-typing',p.mode==='typing');$('enPractice').classList.toggle('is-speaking',p.mode==='speaking');$('enPractice').classList.toggle('is-dictation',['dictation','typing'].includes(p.mode));$('enAnswer').closest('.en-stage').scrollTop=0;layoutPractice();save({draft:true});focusDraft();if(settings.autoPlay&&active&&uiScreen==='practice'&&!document.hidden&&!recorder&&!$('enRecord').disabled)play({automatic:true})}
 function renderWordInputs(tokens){
  const ghost=p.mode==='typing',row=node('div',null,ghost?'en-sentence-typing':'en-inputs'),inputs=[],draws=[];
  tokens.forEach((word,i)=>{
   const input=node('input',null,ghost?'en-word-keystrokes':'');inputs.push(input);input.setAttribute('aria-label',`英语第 ${i+1} 个词`);input.autocomplete='off';input.autocapitalize='off';input.spellcheck=false;input.value=typed[i];input.maxLength=1000;
   let draw=()=>{};
   if(ghost){
    const wrap=node('div',null,'en-word-target-wrap en-sentence-word'),target=node('div',null,'en-word-target');target.setAttribute('aria-hidden','true');
    const letters=Array.from(word),spans=[];let lastDraw='';
    draw=()=>{const value=input.value,at=input.selectionStart??value.length,focused=document.activeElement===input,signature=JSON.stringify([value,at,focused]);if(signature===lastDraw)return;lastDraw=signature;const length=Math.max(letters.length,value.length),count=length+(focused&&at>=length?1:0);while(spans.length>count)spans.pop().remove();for(let j=0;j<count;j++){let span=spans[j];if(!span){span=node('span');spans.push(span);target.append(span)}const text=j<letters.length?letters[j]:j<value.length?value[j]:'\u200b',cls=(j<value.length?(j<letters.length&&C.norm(value[j])===C.norm(letters[j])?'is-correct':'is-wrong'):'')+(focused&&j===at?' is-current':'');if(span.textContent!==text)span.textContent=text;if(span.className!==cls.trim())span.className=cls.trim()}};
    wrap.append(target,input);row.append(wrap);input.addEventListener('blur',draw);for(const event of ['keyup','click','select'])input.addEventListener(event,draw);
   }else{row.append(input);fitInput(input,word)}
   draws.push(draw);input.onfocus=()=>{lastInput=input;draw()};input.oninput=()=>{typed[i]=input.value;if(!ghost)fitInput(input,word);draw();clearFeedback();persist()};
   input.onkeydown=e=>{if(e.isComposing)return;if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&(e.key.length===1||['Backspace','Delete'].includes(e.key)))sound('key');if(e.key.startsWith('Arrow')&&arrowInput(e,input,i,inputs))return;if(e.code==='Space'||e.key===' '){e.preventDefault();if(i===tokens.length-1)check();else focusWord(i+1,true)}else if(e.key==='Enter'){e.preventDefault();if(!e.repeat)check()}else if(e.key==='Backspace'&&!input.value&&i>0){e.preventDefault();focusWord(i-1,true)}};
   input.onpaste=e=>{const value=e.clipboardData.getData('text');if(/\s/.test(value.trim())){e.preventDefault();C.words(value).slice(0,tokens.length-i).forEach((w,j)=>{typed[i+j]=w;inputs[i+j].value=w;if(!ghost)fitInput(inputs[i+j],tokens[i+j]);draws[i+j]()});clearFeedback();persist()}};
  });$('enAnswer').append(row);draws.forEach(draw=>draw());
 }
 function renderPuzzle(){const tokens=C.words(sentence().en),box=$('enAnswer');box.replaceChildren();const top=node('div',null,'en-selected'),bottom=node('div',null,'en-pool');if(!chosen.length)top.append(node('span','把词块放到这里','help-text'));chosen.forEach((id,pos)=>{const b=node('button',tokens[id],'en-tile'+(checked?(C.norm(tokens[id])===C.norm(tokens[pos])?' good':' bad'):''));b.onclick=()=>{sound('key');chosen.splice(pos,1);clearFeedback();persist();renderPuzzle()};top.append(b)});order.forEach(id=>{const b=node('button',tokens[id],'en-tile');b.disabled=chosen.includes(id);b.onclick=()=>{sound('key');chosen.push(id);clearFeedback();persist();renderPuzzle()};bottom.append(b)});box.append(top,bottom)}
 function check(){if(passed){move(1);return}const target=C.words(sentence().en),grade=C.grade(sentence().en,['dictation','typing'].includes(p.mode)?typed:chosen.map(i=>target[i]));if(p.mode==='puzzle'&&!grade.complete){$('enFeedback').textContent='请先填完或拼完这一句，再统一提交。';focusDraft();return}trackAchievement('attempt',{mode:p.mode,correct:grade.correct,complete:grade.correct,helped,practiceId});sound(grade.correct?'correct':'incorrect');checked=true;const r=modeResult();r.attempts++;if(!grade.correct){wrongAttempts++;r.errors++;markComplete(false);r.corrected=false}if(['dictation','typing'].includes(p.mode))$('enAnswer').querySelectorAll('input').forEach((n,i)=>{n.classList.toggle('good',grade.marks[i]);n.classList.toggle('bad',!grade.marks[i])});else renderPuzzle();$('enFeedback').textContent=grade.correct?'✓ 整句正确'+(helped?' · 使用过提示，可再练习巩固':''):`${grade.marks.filter(Boolean).length} / ${target.length} 个词正确。再听一次，修改后重新提交。`;$('enFeedback').className='status status--'+(grade.correct?'success':'error');if(grade.correct){done();celebrate();if(settings.autoAnalysis)analysis()}else {if(settings.revealAfter>0&&wrongAttempts>=settings.revealAfter){helped=true;persist();analysis()}if(['dictation','typing'].includes(p.mode))focusWord(grade.marks.indexOf(false),true)}stats();if(!grade.correct)save()}
 function practicedCourse(){return lesson?.sentences.length>0&&completedSentences===lesson.sentences.length}
 function done(){const wasComplete=practicedCourse(),completedId=lesson.id,submittedPractice=practiceId;if(!passed&&p.mode==='speaking')sound('correct');const r=modeResult();markComplete(true);r.corrected=!helped;r.helped=helped;r.completedAt=new Date().toISOString();if(p.mode==='speaking')trackAchievement('complete',{mode:p.mode,helped,practiceId});if(api.activity){const day=activityDay(new Date()),ref=collection?.refs[p.index],key=(ref?.id||lesson.id)+':'+(ref?.index??p.index);activitySentences[day]=[...new Set([...(activitySentences[day]||[]),key])];}if(collection?.kind==='mistake'&&!helped&&['dictation','puzzle'].includes(p.mode))for(const m of Object.values(result().modes))if(m.errors)m.corrected=true;passed=true;$('enCheck').textContent='下一句 →';if(p.mode==='speaking')$('enFeedback').textContent='✓ 本句已练习';const newlyComplete=!wasComplete&&practicedCourse()&&(!collection||collection.kind==='builtin');stats();outline();save().then(async saved=>{if(!saved)return;await Promise.all([achievementQueue,activityQueue]);if(lesson?.id!==completedId||practiceId!==submittedPractice||uiScreen!=='practice')return;if(showPendingAchievement())return;if(newlyComplete&&!courseRewards.has(completedId)){courseRewards.add(completedId);if(settings.celebrate)showCourseReward()}}).catch(e=>message('课程已保存，徽章更新失败：'+e.message,'error'))}
 function stats(){if(!lesson||uiScreen!=='practice')return;$('enDone').textContent=(completedByMode.get(p.mode)||0)+' / '+lesson.sentences.length+' 完成';const running=timerActive(),reason=paused?'已手动暂停，点击继续':!windowFocused||!document.hasFocus()||document.hidden?'窗口不在前台，自动暂停':!pointerInside?'鼠标移入界面后继续计时':'正在计时，点击暂停';$('enPracticeToday').textContent='今日 '+clock(todaySeconds());$('enTimer').textContent='课程累计 '+(running?'':'Ⅱ ')+clock(Number(p.seconds)||0);$('enTimer').title=reason;$('enTimer').setAttribute('aria-label','课程累计 '+clock(Number(p.seconds)||0)+'，'+reason);$('enTimer').dataset.running=String(running)}
 function matches(i,f=$('enFilter').value){const r=p.results[i];return f==='all'||f==='incomplete'&&!r?.modes?.[p.mode]?.complete||f==='favorite'&&r?.favorite||f==='mistake'&&r?.modes?.[p.mode]?.errors>0&&!r?.modes?.[p.mode]?.corrected}
 function adjacentIndex(step){
  const filter=$('enFilter').value;
  for(let i=p.index+step;i>=0&&i<lesson.sentences.length;i+=step)if(matches(i,filter))return i;
  return -1;
 }
 function move(delta){closeCourseReward();const next=adjacentIndex(delta);if(next<0){message(delta>0?'已到本组最后一句。可以复习错句，或返回素材库选择下一课。':'已经是本组第一句。');return}save();p.index=next;renderSentence()}
 function outline(){if($('enDirectory').hidden)return;const box=$('enOutline'),fragment=document.createDocumentFragment(),filter=$('enFilter').value;lesson.sentences.forEach((s,i)=>{if(!matches(i,filter))return;const r=p.results[i];const b=node('button',`${i+1}. ${s.en} ${r?.favorite?'★':''} ${r?.modes?.[p.mode]?.complete?'✓':''}`,'en-outline'+(i===p.index?' is-on':''));b.onclick=()=>{save();p.index=i;renderSentence()};fragment.append(b)});if(!fragment.childElementCount)fragment.append(node('p','这个筛选下还没有句子。','help-text'));box.replaceChildren(fragment);const source=$('enSource');source.replaceChildren(node('span',origin().source.title||'用户提供的学习素材'));if(origin().source.url){const a=node('a',' · 打开原文 ↗');a.href=origin().source.url;a.onclick=e=>{e.preventDefault();openExternal(origin().source.url)};source.append(a)}}
 function lookupText(tag,text,cls=''){const n=node(tag,null,'en-lookup-text '+cls);const parts=text.split(/([A-Za-z]+(?:['’\-][A-Za-z]+)*)/g);parts.forEach((part,i)=>{if(i%2){const span=node('span',part,'en-lookup-word');span.tabIndex=0;span.setAttribute('role','button');span.setAttribute('aria-label','查询 '+part);n.append(span)}else n.append(document.createTextNode(part))});return n}
 function analysis(){if(lastInput?.isConnected)lastInput.focus({preventScroll:true});const s=sentence(),box=document.createDocumentFragment();box.append(lookupText('p',s.en,'en-answer-sentence'));const chunks=node('div',null,'en-chunks');s.chunks.forEach(c=>{const kind=/主语|subject/i.test(c.role)?'subject':/谓语|系动词|助动词|predicate|verb/i.test(c.role)?'predicate':/宾语|object/i.test(c.role)?'object':/表语|补语|补足语|complement/i.test(c.role)?'complement':'modifier';const d=node('div',null,'en-chunk en-chunk--'+kind);d.style.setProperty('--chunk-weight',Math.max(3,c.en.length));d.style.setProperty('--chunk-basis',Math.max(88,Math.min(360,c.en.length*7+27),c.role.length*11+27)+'px');d.style.setProperty('--chunk-min',Math.max(88,c.role.length*11+27)+'px');d.append(node('small',c.role),lookupText('strong',c.en),node('span',c.zh));chunks.append(d)});if(s.chunks.length)box.append(chunks);if(settings.showPhonetics&&s.phonetics.length){const ph=node('div',null,'en-phonetics');s.phonetics.forEach(v=>{const d=node('div',v.word);d.append(node('small',v.ipa?'/'+v.ipa+'/':'未提供音标'));ph.append(d)});box.append(ph,node('p','美式词典读音；多音词按语境选择。','help-text'))}box.append(node('p',s.note||'可在自建题库中使用 AI 补充语法与表达说明。'));s.vocabulary.forEach(v=>{const n=node('div',null,'en-word');n.append(node('b',v.term),node('span',` ${settings.showPhonetics&&v.ipa?'/'+v.ipa+'/':''} · ${v.meaning}`));box.append(n)});if(s.quote)box.append(node('p','原文依据：'+s.quote,'en-quote'));if(s.question)box.append(node('p','试着回答：'+s.question));$('enAnalysisBody').replaceChildren(box);$('enAnalysis').hidden=false;$('enReveal').setAttribute('aria-expanded','true');fitAnalysis();}
 async function stopRecording(){recordToken++;const r=recorder;if(!r||r.state!=='recording')return;recorder=null;$('enRecord').disabled=true;$('enRecord').textContent='处理录音…';clearTimeout(r.testTimer);try{const captured=await r.stop();if(!captured)return;const {blob,peak,duration,rms,device}=captured;const silent=peak<0.003;
  let saved=false,metadata=null;if(!r.test&&!silent){try{const old=await blobGet(r.key),previous=await blobGet('previous:'+r.key),oldMeta=await blobGet(r.key+':meta'),previousMeta=await blobGet('previous:'+r.key+':meta');if(old&&(!previous||!previousMeta&&oldMeta)){await blobPut('previous:'+r.key,old);if(oldMeta)await blobPut('previous:'+r.key+':meta',oldMeta)}metadata={id:crypto.randomUUID(),at:new Date().toISOString()};await blobPut(r.key,blob);await blobPut(r.key+':meta',metadata);saved=true;await trackAchievement('recording',{recordingId:metadata.id,previousAvailable:!!(previous||old)},r.achievementRef)}catch{message('录音存储失败，请下载保留。','error')}}
  if(lesson?.id===r.lessonId&&p.index===r.index){if(saved)await loadRecording();else displayRecording(blob);$('enRecordStatus').textContent=(r.test?'麦克风测试：':'')+(silent?'输入近乎无声，请检查系统输入音量或更换麦克风；未覆盖原录音。':(r.test?'已采集到声音，点击回放确认。':saved?'录音已保存 · 点击回放对照。':'录音未保存，请下载保留。'))+' '+(device||'')+' · '+duration.toFixed(1)+' 秒';}
 }catch(e){$('enRecordStatus').textContent=e.message;message(e.message,'error')}finally{$('enRecord').disabled=false;$('enRecord').textContent='● 开始录音';$('enMicTest').disabled=false;$('enMicLevel').value=0}}
 function displayRecording(blob,metadata,ref=achievementRef()){const player=$('enRecorded');player.pause();if(recordURL)URL.revokeObjectURL(recordURL);recordURL=URL.createObjectURL(blob);player.src=recordURL;player.muted=false;player.volume=1;player.playbackRate=1;player.load();player.hidden=false;player.onerror=()=>message('录音无法解码，请下载保留或重新录音。','error');player.onplay=()=>{if(recorder||$('enRecord').disabled){player.pause();return}stopAudio();$('enPreviousRecorded').pause()};player.onended=()=>{if(metadata?.id)trackAchievement('playback',{recordingId:metadata.id},ref).then(()=>showPendingAchievement())};$('enDownloadRecord').href=recordURL;$('enDownloadRecord').download='research-speaking.'+(blob.type.includes('wav')?'wav':blob.type.includes('mp4')?'m4a':'webm');$('enDownloadRecord').hidden=false}
 async function loadRecording(){const token=++recordToken,key=recordingKey(),ref=achievementRef(),previous=$('enPreviousRecorded');$('enRecorded').pause();previous.pause();$('enRecorded').hidden=true;$('enPreviousRecording').hidden=true;$('enDownloadRecord').hidden=true;if(previousRecordURL){URL.revokeObjectURL(previousRecordURL);previousRecordURL=''}$('enRecordStatus').textContent='录音时请留意输入音量';try{const [b,meta,old,oldMeta]=await Promise.all([blobGet(key),blobGet(key+':meta'),blobGet('previous:'+key),blobGet('previous:'+key+':meta')]);if(token!==recordToken)return;if(b)displayRecording(b,meta,ref);if(old){previousRecordURL=URL.createObjectURL(old);previous.src=previousRecordURL;previous.load();$('enPreviousRecording').hidden=false;previous.onplay=()=>{if(recorder){previous.pause();return}stopAudio();$('enRecorded').pause()};previous.onended=()=>{if(oldMeta?.id)trackAchievement('playback',{recordingId:oldMeta.id},ref).then(()=>showPendingAchievement())}}}catch{}}
 async function refreshMicrophones(){const select=$('enMicDevice'),selected=select.value;try{const devices=await navigator.mediaDevices?.enumerateDevices();select.replaceChildren(new Option('系统默认麦克风',''),...(devices||[]).filter(d=>d.kind==='audioinput'&&d.deviceId&&d.deviceId!=='default').map((d,i)=>new Option(d.label||'麦克风 '+(i+1),d.deviceId)));select.value=[...select.options].some(o=>o.value===selected)?selected:'';}catch(e){$('enRecordStatus').textContent='无法读取设备：'+e.message}}
 async function record({test=false}={}){if(recorder?.state==='recording'){await stopRecording();return}if($('enRecord').disabled)return;if(!window.EnglishRecorder){message('录音模块未加载，请重新打开插件。','error');return}stopAudio();$('enRecorded').pause();$('enPreviousRecorded').pause();const token=++recordToken,key=recordingKey(),id=lesson.id,i=p.index,ref=achievementRef();$('enRecord').disabled=true;$('enMicTest').disabled=true;$('enRecordStatus').textContent='正在请求麦克风，请留意权限提示…';try{const r=await window.EnglishRecorder.start({deviceId:$('enMicDevice').value,onLevel:level=>{$('enMicLevel').value=Math.min(1,level*8)}});if(token!==recordToken){await r.stop();return}Object.assign(r,{key,lessonId:id,index:i,test,achievementRef:ref});recorder=r;recordingSince=Date.now();$('enRecord').textContent='■ 停止录音';$('enRecordStatus').textContent=test?'请说一句话 · 测试 4 秒后自动结束，仅供回放':'正在录音 · 最长 5 分钟';if(test)r.testTimer=setTimeout(()=>{if(recorder===r)stopRecording()},4000);await refreshMicrophones()}catch(e){$('enRecordStatus').textContent=e.message;message('无法录音：'+e.message,'error')}finally{$('enRecord').disabled=false;$('enMicTest').disabled=!!recorder}}
 $('enMicRefresh').onclick=refreshMicrophones;$('enMicTest').onclick=()=>record({test:true});navigator.mediaDevices?.addEventListener?.('devicechange',refreshMicrophones);

 function download(name,value){const u=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'})),a=node('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}
 let automaticReturn=false;
 function setAutomaticReturn(value){automaticReturn=value;$('enAgentReturnTitle').textContent=value?'AI 返回的素材 · 自动填入':'导入 AI 返回的素材';$('enAgentReturnHint').hidden=!value;$('enAgentReturn').querySelector('.en-json-file-row').hidden=value;$('enImportAgent').hidden=value;$('enAgentJson').readOnly=value}
 let draftReview=false,reviewOriginal=null,reviewExcluded=new Set(),reviewInitialPartial=false,reviewJsonDirty=false;
 function reviewIssues(){return reviewOriginal?C.teachingIssues(reviewOriginal,{requireChunks:true,learningReady:true}):[]}
 function syncDraftJSON(){const json=JSON.stringify(draft,null,2);$('enDraftJson').value=json;if(automaticReturn)$('enAgentJson').value=json;reviewJsonDirty=false}
 function renderDraftPreview(){
  const box=$('enPreview'),top=box.scrollTop;box.replaceChildren();if(draft.description)box.append(node('p',draft.description,'en-draft-description'));
  $('enReviewSummary').hidden=!draftReview;box.classList.toggle('en-review-preview',draftReview);
  const issues=draftReview?reviewIssues():[],source=draftReview?reviewOriginal:draft,rows=draftReview?source.sentences:source.sentences.slice(0,8),warningIndices=new Set(issues.filter(x=>x.sentenceIndex!=null).map(x=>x.sentenceIndex));
  if(draftReview){
   const keptWarnings=[...warningIndices].filter(i=>!reviewExcluded.has(i)).length,courseIssues=issues.filter(x=>x.sentenceIndex==null);
   $('enReviewSummary').dataset.warnings=String(issues.length>0);$('enReviewStatus').textContent='共 '+source.sentences.length+' 句 · '+warningIndices.size+' 句有警告 · 保留 '+draft.sentences.length+' 句'+(keptWarnings?'（其中 '+keptWarnings+' 句带警告，可直接保存）':'')+(courseIssues.length?' · '+courseIssues.length+' 条课程信息建议':'')+(!draft.sentences.length?'；至少保留一句才能保存':'');
   const courseBox=$('enReviewCourseWarnings');courseBox.replaceChildren(...courseIssues.map(x=>node('p',x.message,'en-teaching-warning')));
   $('enExcludeWarnings').disabled=![...warningIndices].some(i=>!reviewExcluded.has(i));$('enRestoreSentences').disabled=!reviewExcluded.size;
  }
  rows.forEach((sentence,index)=>{
   const d=node('div',null,'en-preview-item');if(draftReview){
    d.classList.toggle('is-excluded',reviewExcluded.has(index));const choice=node('label',null,'en-preview-choice'),check=node('input');check.type='checkbox';check.checked=!reviewExcluded.has(index);check.dataset.reviewIndex=index;check.setAttribute('aria-label','保留第 '+(index+1)+' 句');check.onchange=()=>{if(!reviewSelectionReady()){check.checked=!reviewExcluded.has(index);return}if(check.checked)reviewExcluded.delete(index);else reviewExcluded.add(index);applyReviewSelection();$('enPreview').querySelector('[data-review-index="'+index+'"]').focus({preventScroll:true})};choice.append(check,node('strong',`${index+1}. ${sentence.en}`));d.append(choice);
    for(const issue of issues.filter(x=>x.sentenceIndex===index))d.append(node('p',issue.message,'en-teaching-warning'));
   }else d.append(node('strong',`${index+1}. ${sentence.en}`));
   d.append(node('p',sentence.zh),node('p',sentence.note,'help-text'));if(sentence.quote)d.append(node('p','原文依据：'+sentence.quote,'en-quote'));box.append(d);
  });
  if(!draftReview&&source.sentences.length>8)box.append(node('p','显示前 8 句，完整内容可在下方 JSON 中编辑。','help-text'));
  $('enDraftCount').textContent=draftReview?'保留 '+draft.sentences.length+' / '+reviewOriginal.sentences.length+' 句':draft.sentences.length+' 句';
  $('enSave').textContent=draftReview?'保存保留的 '+draft.sentences.length+' 句并开始练习':draftPartial?'保存已完成的 '+draft.sentences.length+' 句':'保存题库并开始练习';$('enSave').disabled=aiBusy||!draft.sentences.length;box.scrollTop=top;
 }
 function reviewSelectionReady(){if(reviewJsonDirty){message('JSON 中有未校验的编辑，请先点击「重新校验并预览」，再筛选句子。','error');return false}return true}
 function applyReviewSelection(){draft={...reviewOriginal,sentences:reviewOriginal.sentences.filter((_,index)=>!reviewExcluded.has(index))};draftPartial=reviewInitialPartial||reviewExcluded.size>0;syncDraftJSON();renderDraftPreview()}
 $('enExcludeWarnings').onclick=()=>{if(!draftReview||!reviewSelectionReady())return;for(const issue of reviewIssues())if(issue.sentenceIndex!=null)reviewExcluded.add(issue.sentenceIndex);applyReviewSelection()};
 $('enRestoreSentences').onclick=()=>{if(!draftReview||!reviewSelectionReady())return;reviewExcluded.clear();applyReviewSelection()};
 async function preview(raw,session=null,partial=false,review=false){draft=C.clean(raw);materialSession=session;draftPartial=partial;draftReview=review;reviewOriginal=review?JSON.parse(JSON.stringify(draft)):null;reviewExcluded=new Set();reviewInitialPartial=partial;syncDraftJSON();$('enDraft').hidden=false;renderDraftPreview()}
 async function showImported(raw){openCreate();importedCourse=raw;$('enCreate').classList.add('is-json-import');$('enImportedSummary').hidden=false;$('enImportedSummary').textContent='已载入 JSON · '+raw.sentences.length+' 句，校验预览后即可保存。';$('enTitle').value=raw.title;$('enImportDomain').value=C.domainLabel(raw.domain);$('enLevel').value=C.levelStars(raw.level);$('enTags').value=(raw.tags||[]).join('，');$('enSourceUrl').value=raw.source?.url||'';categoryBaseline={domain:$('enImportDomain').value};$('enAgentJson').value=JSON.stringify(raw,null,2);uploadedSourceTitle=raw.source?.title||raw.title;}

 async function restoreBackup(obj){const folders=cleanFolders(obj.favoriteFolders);if(!Array.isArray(obj.lessons)||obj.lessons.length>504)throw Error('备份课程格式无效');const clean=obj.lessons.map(C.clean);await save();lesson=null;collection=null;for(let i=0;i<clean.length;i++){const saved=await api.save({...clean[i],id:obj.lessons[i].id,customCopy:obj.lessons[i].customCopy,catalog:obj.lessons[i].catalog});const incoming=obj.progress?.[obj.lessons[i].id]?C.progress(obj.progress[obj.lessons[i].id]):null;if(incoming){const current=await api.progress(saved.id);await api.saveProgress(saved.id,C.mergeProgress(current,incoming))}}settings.favoriteFolders=cleanFolders([...favoriteFolders(),...folders]);if(obj.reviewLibraries&&typeof obj.reviewLibraries==='object')settings.reviewLibraries={...cleanReviewLibraries(obj.reviewLibraries),...settings.reviewLibraries};await saveSettings();await refresh()}
 function input(){return {text:$('enMaterial').value,title:$('enTitle').value||'我的科研素材',domain:C.category($('enImportDomain').value,'领域',C.domains,'other'),level:$('enLevel').value||'★★★',tags:C.tags($('enTags').value.split(/[,，]/).map(t=>t.trim()).filter(Boolean)),count:Number($('enCount').value),source:{title:uploadedSourceTitle||$('enTitle').value||'用户提供的素材',url:$('enSourceUrl').value.trim(),kind:'user'}}}
 function generationBusy(value){aiBusy=value;for(const id of ['enAI','enConfigureAI','enResumeAI','enTitle','enImportDomain','enTags','enSourceUrl','enLevel','enMaterial','enCount','enFile','enParse','enSave','enValidate','enAgentToggle','enAgentClose','enAgentFile','enAgentFilePath','enImportAgent','enDraftJson','enMaterialFilter','enDownloadMaterial','enCopyAgent','enCopyMCP','enPrefilterMaterial','enUseSuggestedCount'])$(id).disabled=value;$('enStopAI').hidden=!value;updateAIGate();updateAgentMaterial();if(!value&&aiState.state==='busy')connection?.refresh()}
 async function generate(resume=false){
  if(aiBusy)return;if(!$('enMaterial').value.trim()){message('请先粘贴素材正文，或上传 PDF / 文本，再点击「AI 整理」。','error');return}message('');if(!api.prepare||!window.researchApi){message('请在 ZTools 内使用已配置的 AI；也可以直接分句或导入 AI 生成的 JSON。','error');return}
  if(connection){const state=await connection.refresh();if(!state.ok){message(state.message,'error');return}if(aiBusy||materialReading)return}
  let request;try{request=input()}catch(e){message(e.message,'error');return}
  if(resume&&(!aiJob||JSON.stringify(request)!==JSON.stringify(aiJob.input))){message('素材或设置已修改，请点击「AI 整理」开始新任务；已有草稿仍保留。','error');return}
  setAutomaticReturn(true);
  if(!resume){$('enAgentJson').value='';aiJob=new window.EnglishGeneration({api,call:messages=>window.researchApi.call(messages),parse:text=>window.ResearchCore.jsonResult(text),cancel:()=>window.researchApi.cancel(),onDraft:preview,onProgress:updateProgress});$('enDraft').hidden=true;materialSession=null;draftPartial=false}
  let state={phase:'prepare',completed:aiJob.sentences.length,total:request.count},started=Date.now();
  function updateProgress(next){state=next;renderProgress()}
  function renderProgress(){const elapsed=Math.floor((Date.now()-started)/1000);$('enGenerationProgress').hidden=false;$('enGenerationMeter').max=Math.max(1,state.total||1);$('enGenerationMeter').value=state.completed||0;$('enGenerationStatus').textContent=(state.phase==='prepare'?'正在准备原文片段':state.phase==='done'?'整理完成':state.phase==='error'?'本批未完成，请查看上方提示':state.phase==='stopped'?'已停止，完成部分已保留':state.phase==='repair'?'正在修订简介、表达和词块（本批修订 1 次）':`第 ${state.batch} / ${state.batches} 批 · 已完成 ${state.completed} / ${state.total} 句`)+` · 本次 ${elapsed} 秒`+(state.inputChars?` · 本批输入 ${state.inputChars.toLocaleString()} 字符`:'')}
  // Rebind progress on resume so elapsed time describes the current request.
  aiJob.onProgress=updateProgress;generationBusy(true);$('enResumeAI').hidden=true;$('enFailedDraft').hidden=true;const progressTimer=setInterval(renderProgress,1000);stopAI=()=>aiJob.stop();
  try{await (resume?aiJob.run():aiJob.start(request));message('AI 草稿已生成，原文片段已定位。请核对表达后保存。','success')}
  catch(e){state={...state,phase:aiJob.cancelled?'stopped':'error'};renderProgress();const n=aiJob.sentences.length;message((aiJob.cancelled?'已停止整理':e.message)+(n?'；已完成的 '+n+' 句已保留，可保存或继续剩余部分。':'；素材仍保留，可重试本批。'),aiJob.cancelled?'':'error');if(aiJob.failedResponse){$('enFailedDraft').hidden=false;$('enFailedJson').value=aiJob.failedResponse}}
  finally{clearInterval(progressTimer);generationBusy(false);$('enResumeAI').hidden=!aiJob.prepared||aiJob.sentences.length>=request.count;stopAI=()=>{}}
 }
 let stopAI=()=>{},aiJob=null,draftPartial=false,uploadedSourceTitle='';
 let categoryBaseline={},importedCourse=null,uploadedMaterialName='',materialScreening=null;
 function updateAgentMaterial(){
  const text=$('enMaterial').value,info=window.EnglishAgent?.attachment({text,title:$('enTitle').value},{fileName:uploadedMaterialName});
  $('enDownloadMaterial').hidden=!text.trim();for(const id of ['enDownloadMaterial','enCopyAgent','enCopyMCP','enPrefilterMaterial','enUseSuggestedCount','enMaterialFilter'])$(id).disabled=materialReading||aiBusy;$('enMaterialFilter').disabled=materialReading||aiBusy||!materialScreening;$('enPrefilterMaterial').disabled=materialReading||aiBusy||!materialScreening;
  $('enAgentMaterialHint').textContent=!text.trim()?'复制指令后，请在自己的 AI 中上传论文 PDF 或素材文件。':info?.required?'当前正文 '+text.length.toLocaleString()+' 字符；复制时只带建库要求，不带正文。请下载当前素材文本，并与提示词一起上传给 AI。使用已筛选的 TXT 可避免上传全文的无关内容。':'当前正文 '+text.length.toLocaleString()+' 字符，将随提示词一起复制，无需另传附件。';
 }
 function renderMaterialScreening(){
  if(!materialScreening)return;
  const result=window.EnglishMaterial.prefilter(materialScreening.raw,{mode:materialScreening.mode,pages:materialScreening.pages}),current=$('enMaterial').value.length,removed=Math.max(0,materialScreening.raw.length-current),percent=Math.round(removed/materialScreening.raw.length*100);
  $('enMaterialScreening').hidden=false;$('enMaterialFilter').value=materialScreening.mode;
  $('enMaterialFilterStatus').textContent=result.missingSection?'未识别到'+window.EnglishMaterial.modes[materialScreening.mode].replace('只看','')+'章节，请切换为正文或原始全文核对。':(result.combinedSection?'原文将结果与讨论合为一节，已保留该合并章节。':'')+(result.fallback?'未能可靠识别章节，已保留全文。':materialScreening.mode==='raw'?'保留 PDF 提取的完整文字。':'按章节标题筛选，较原始全文减少约 '+percent+'%；图内文字暂未自动排除。');
 }
 let materialView='edit',suggestedCount=null,materialInfoTimer;
 function showMaterialView(view){materialView=view;const reading=view==='read'&&!!materialScreening;$('enMaterialReader').hidden=!reading;$('enMaterialEditor').hidden=reading;$('enMaterialRead').setAttribute('aria-pressed',String(reading));$('enMaterialEdit').setAttribute('aria-pressed',String(!reading));if(reading)renderMaterialReader()}
 function renderMaterialReader(){const box=$('enMaterialReader');box.replaceChildren();if(!window.EnglishMaterial)return;for(const block of window.EnglishMaterial.readingBlocks($('enMaterial').value))box.append(node(block.kind==='heading'?'h4':'p',block.text));if(!box.children.length)box.append(node('p','当前范围没有可预览的正文，请调整筛选选项。','help-text'));}
 function updateMaterialInfo(){
  clearTimeout(materialInfoTimer);const text=$('enMaterial').value;$('enMaterialMetrics').hidden=!text.trim()&&!materialScreening;$('enMaterialScreening').hidden=!text.trim()&&!materialScreening;
  const raw=materialScreening?.raw.length??text.length,current=text.length;$('enMaterialCharacters').textContent='原始 '+raw.toLocaleString()+' 字符 · '+(materialScreening&&materialScreening.mode!=='raw'?'预筛选后 ':'当前 ')+current.toLocaleString()+' 字符';
  suggestedCount=window.EnglishMaterial?.suggestCount(text);$('enUseSuggestedCount').hidden=!suggestedCount;$('enMaterialSuggestion').textContent=suggestedCount?'建议 '+suggestedCount.min+'–'+suggestedCount.max+' 句，可先练 '+suggestedCount.count+' 句（按可读正文长度估算）':(materialScreening&&!text.trim()?'当前范围未识别到正文，暂不推荐句数。':'正文较少，请补充有完整句子的素材。');if(suggestedCount)$('enUseSuggestedCount').textContent='采用建议 '+suggestedCount.count+' 句';
  if(materialScreening)renderMaterialScreening();else{$('enMaterialFilter').disabled=true;$('enMaterialFilterStatus').textContent='粘贴或文本文件素材；上传 PDF 后可按论文章节筛选。'}if(materialView==='read')renderMaterialReader();
 }
 function setMaterialFilter(mode){if(!materialScreening)return;materialScreening.versions[materialScreening.mode]=$('enMaterial').value;materialScreening.mode=mode;$('enMaterial').value=materialScreening.versions[mode]??window.EnglishMaterial.prefilter(materialScreening.raw,{mode,pages:materialScreening.pages}).text;updateMaterialInfo();updateAgentMaterial()}
 function screenMaterial(raw,pages){materialScreening={raw,pages,mode:'raw',versions:{raw}};$('enMaterial').value=raw;$('enMaterialViewSwitch').hidden=false;showMaterialView('read');updateMaterialInfo();if(uiScreen==='create')$('enPdfDialog').showModal()}
 function choosePdf(screen){if(screen)setMaterialFilter('body');$('enPdfDialog').close();updateMaterialInfo()}
 $('enPdfScreen').onclick=()=>choosePdf(true);$('enPdfKeep').onclick=()=>choosePdf(false);$('enPdfDialog').addEventListener('cancel',e=>{e.preventDefault();choosePdf(false)});
 $('enPrefilterMaterial').onclick=()=>{if(materialScreening&&!$('enPdfDialog').open)$('enPdfDialog').showModal()};
 $('enMaterialFilter').onchange=()=>setMaterialFilter($('enMaterialFilter').value);
 $('enMaterialRead').onclick=()=>showMaterialView('read');$('enMaterialEdit').onclick=()=>showMaterialView('edit');
 $('enUseSuggestedCount').onclick=()=>{if(suggestedCount){$('enCount').value=suggestedCount.count;message('已采用建议 '+suggestedCount.count+' 句；可按学习计划继续调整。','success')}};
 $('enDownloadMaterial').onclick=()=>{const text=$('enMaterial').value;if(!text.trim())return;const info=window.EnglishAgent.attachment({text,title:$('enTitle').value},{fileName:uploadedMaterialName}),url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'})),a=node('a');a.href=url;a.download=info.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);message('已下载当前正文，请在外部 AI 对话中上传此 TXT，并粘贴建库指令。','success')};
 async function rememberCategories(values,baseline=categoryBaseline){const history=settings.materialSuggestions||{};for(const key of ['domain','kind','level']){const value=String(values[key]||'').trim();if(value&&value!==baseline[key])history[key]=[...new Set([...(history[key]||[]),value])].slice(-100)}settings.materialSuggestions=history;await saveSettings();refreshCategories()}
 function refreshCategories(){
  const materials=availableMaterials(),domains=[...new Set(materials.map(l=>l.domain))],selected=$('enDomain').value;
  $('enDomain').replaceChildren(new Option('所有领域',''),...domains.map(v=>new Option(C.domainLabel(v),v)));$('enDomain').value=domains.includes(selected)?selected:'';
  $('enSort').value=['recent','completion-asc','completion-desc','title'].includes(settings.materialSort)?settings.materialSort:'recent';
  $('enDomainSuggestions').replaceChildren(...(settings.materialSuggestions?.domain||[]).map(v=>new Option(v,v)));
  for(const [id,values,label,display]of [['enKindFilter',materials.map(c=>['builtin','downloaded'].includes(materialOrigin(c))?'system':materialOrigin(c)),'所有来源',v=>originLabels[v]],['enLevelFilter',materials.map(l=>C.levelStars(l.level)||l.level),'所有难度',v=>C.levelLabel(v)]]){const value=$(id).value;$(id).replaceChildren(new Option(label,''),...[...new Set(values)].map(v=>new Option(display(v),v)));$(id).value=values.includes(value)?value:''}

 }
 const systemTheme=window.matchMedia?.('(prefers-color-scheme: dark)');
 function applyTheme(){const theme=settings.theme||{},choice=['dark','light','system'].includes(theme.mode)?theme.mode:'light',mode=choice==='system'?(systemTheme?.matches?'dark':'light'):choice,accent=['green','blue','violet','amber','cyan','rose','indigo','slate'].includes(theme.accent)?theme.accent:'blue',view=$('view-english');view.dataset.theme=mode;view.dataset.accent=accent;document.body.classList.toggle('en-theme-active',active);document.body.dataset.enTheme=mode;document.body.dataset.enAccent=accent;for(const b of $('enThemeMode').querySelectorAll('[data-en-mode]'))b.setAttribute('aria-pressed',String(b.dataset.enMode===choice));for(const b of view.querySelectorAll('[data-en-accent]'))b.setAttribute('aria-pressed',String(b.dataset.enAccent===accent))}
 const systemThemeChanged=()=>{if(settings.theme?.mode==='system')applyTheme()};if(systemTheme?.addEventListener)systemTheme.addEventListener('change',systemThemeChanged);else systemTheme?.addListener?.(systemThemeChanged);
 for(const b of $('enThemeMode').querySelectorAll('[data-en-mode]'))b.onclick=()=>{settings.theme={...settings.theme,mode:b.dataset.enMode};applyTheme();saveSettings()};for(const b of $('view-english').querySelectorAll('[data-en-accent]'))b.onclick=()=>{settings.theme={...settings.theme,accent:b.dataset.enAccent};applyTheme();saveSettings()};
 function selectPreference(key,focus=false){for(const tab of $('enPreferences').querySelectorAll('[role="tab"]')){const on=tab.id==='enPrefTab-'+key;tab.setAttribute('aria-selected',String(on));tab.tabIndex=on?0:-1;$(tab.getAttribute('aria-controls')).hidden=!on;if(on&&focus)tab.focus()}if(key==='activity'&&activityChartsDirty&&activityState)renderActivity(activityState)}
 const preferenceTabs=[...$('enPreferences').querySelectorAll('[role="tab"]')];
 preferenceTabs.forEach((tab,index)=>{tab.onclick=()=>selectPreference(tab.id.replace('enPrefTab-',''));tab.onkeydown=e=>{let next=index;if(['ArrowDown','ArrowRight'].includes(e.key))next=(index+1)%preferenceTabs.length;else if(['ArrowUp','ArrowLeft'].includes(e.key))next=(index+preferenceTabs.length-1)%preferenceTabs.length;else if(e.key==='Home')next=0;else if(e.key==='End')next=preferenceTabs.length-1;else return;e.preventDefault();selectPreference(preferenceTabs[next].id.replace('enPrefTab-',''),true)}});
 $('enActivityDetails').onclick=()=>{selectPreference('activity');showHub('settings').catch(e=>message(e.message,'error'))};
 $('enNewFolder').onclick=()=>openFavoriteDialog(false);$('enFavoriteFolder').onclick=()=>openFavoriteDialog(true);

 for(const [id,key]of Object.entries({enLibraryTab:'builtin',enCustomTab:'custom',enCommunityTab:'community',enSettingsTab:'settings',enWordsTab:'words'}))$(id).onclick=()=>{if(key==='words')extras?.resetWords();showHub(key).catch(e=>message(e.message,'error'))};
 function fileChoice(fieldId,onDrop){
  const field=$(fieldId),state={file:null,revision:0,pending:false,reset(){this.file=null;this.revision++;this.pending=false;field.value=''},select(file){this.file=file;this.revision++;this.pending=true;field.value=api.platform==='browser'?file.name:(api.filePath?.(file)||file.path||file.name||'已选择 JSON 文件')},async read(){
   if(this.file){if(this.file.name&&!/\.json$/i.test(this.file.name))throw Error('请选择 .json 文件');if(this.file.size>2*1024*1024)throw Error('题库 JSON 最大 2 MB');return (await this.file.text()).replace(/^\uFEFF/,'')}
   const address=field.value.trim();if(!address)throw Error('请先粘贴 JSON、选择文件或拖入 .json 文件');if(api.platform==='browser'||!api.readLessonFile)throw Error('浏览器无法读取本机路径，请选择或拖入 JSON 文件');return api.readLessonFile(address);
  }};
  field.addEventListener('input',()=>{state.file=null;state.revision++;state.pending=!!field.value.trim()});
  field.addEventListener('dragover',e=>{e.preventDefault();field.classList.add('is-dragover');if(e.dataTransfer)e.dataTransfer.dropEffect='copy'});field.addEventListener('dragleave',()=>field.classList.remove('is-dragover'));
  field.addEventListener('drop',async e=>{e.preventDefault();e.stopPropagation();field.classList.remove('is-dragover');if(e.dataTransfer?.files?.length)state.select(e.dataTransfer.files[0]);else{field.value=(e.dataTransfer?.getData('text/plain')||'').trim();field.dispatchEvent(new Event('input'))}try{await onDrop?.()}catch(error){message(error.message,'error')}});
  return state;
 }
 const bankFile=fileChoice('enImportUrl'),agentFile=fileChoice('enAgentFilePath',()=>readAgentFile());
 async function importBank(text){const raw=JSON.parse(text);if(raw.format==='research-english-backup-v1'){await restoreBackup(raw);await showHub('custom');message('备份已导入；已有学习记录优先保留。','success')}else{await showImported(C.readCourse(raw));message('JSON 已载入，请点击「校验并预览素材」。','success')}}
 async function readAgentFile(){const revision=agentFile.revision,text=await agentFile.read();if(revision!==agentFile.revision)return false;JSON.parse(text);$('enAgentJson').value=text;agentFile.pending=false;return true}
 $('enAgentFile').onchange=async e=>{const file=e.target.files[0];if(!file)return;agentFile.select(file);try{await readAgentFile()}catch(error){message(error.message,'error')}finally{e.target.value=''}};
 $('enAgentJson').addEventListener('input',()=>{agentFile.reset();if(!automaticReturn&&!importedCourse){draft=null;draftReview=false;reviewOriginal=null;$('enDraft').hidden=true}});
 if(api?.platform==='browser'){$('enCopyMCP').hidden=true;$('enMCPHint').hidden=true;$('enAgentFilePath').placeholder='拖入 JSON 文件，或点击左侧选择文件';$('enImportUrl').placeholder='拖入 JSON 文件，或填写 https://…/course.json';}
 function openCreate(){if(aiBusy)return;courseAppearancePicker=window.CommunityDomains?.picker();const appearanceSlot=$('enCourseAppearance');if(appearanceSlot)appearanceSlot.replaceChildren(...(courseAppearancePicker?[courseAppearancePicker.element]:[]));draftReview=false;reviewOriginal=null;reviewExcluded=new Set();reviewJsonDirty=false;uploadedMaterialName='';materialScreening=null;if($('enPdfDialog').open)$('enPdfDialog').close();$('enMaterialScreening').hidden=true;$('enMaterialViewSwitch').hidden=true;showMaterialView('edit');setAutomaticReturn(false);importedCourse=null;$('enCreate').classList.remove('is-json-import');$('enImportedSummary').hidden=true;categoryBaseline={};for(const id of ['enTitle','enImportDomain','enTags','enLevel','enSourceUrl','enMaterial','enCount','enFile','enAgentJson'])$(id).value='';agentFile.reset();$('enAgentGuide').hidden=true;$('enAgentToggle').setAttribute('aria-expanded','false');uploadedSourceTitle='';draft=null;materialSession=null;draftPartial=false;aiJob=null;for(const id of ['enDraft','enResumeAI','enGenerationProgress','enFailedDraft'])$(id).hidden=true;$('enCloud').checked=settings.allowOnline!==false;$('enCloud').disabled=settings.allowOnline===false;loadToken++;stopAudio();stopRecording();cache.enabled=false;save();screen('create');message('');updateAgentMaterial();updateMaterialInfo();connection?.refresh()}
 $('enAgentStart').onclick=()=>{if($('enMaterial').value||$('enTitle').value||$('enAgentJson').value||$('enAgentFilePath').value){screen('create');connection?.refresh()}else openCreate()};$('enAgentHelp').onclick=()=>{selectPreference('agent');showHub('settings')};$('enCreateTab').onclick=openCreate;$('enRestore').onclick=async()=>{hubPanes.custom='custom';await showHub('custom');$('enImportPanel').hidden=false;$('enImportBank').focus()};$('enImportBank').onclick=()=>{$('enImportPanel').hidden=!$('enImportPanel').hidden};$('enImportLocal').onchange=async e=>{const file=e.target.files[0];if(!file)return;bankFile.select(file);try{await importBank(await bankFile.read())}catch(e){message(e.message,'error')}finally{e.target.value=''}};$('enImportUrlButton').onclick=async()=>{const b=$('enImportUrlButton');b.disabled=true;b.textContent='读取中…';try{if(bankFile.file||!/^https?:/i.test($('enImportUrl').value.trim()))await importBank(await bankFile.read());else{const raw=await api.importURL($('enImportUrl').value.trim());await showImported(raw);message('JSON 已载入，请点击「校验并预览素材」。','success')}}catch(e){message(e.message,'error')}finally{b.disabled=false;b.textContent='读取并预览'}};$('enCreateBack').onclick=()=>{if(aiBusy)stopAI();showHub('custom')};$('enPracticeBack').onclick=()=>showHub();$('enOpenPreferences').onclick=()=>{selectPreference('sound');showHub('settings')};
 $('enRefresh').onclick=async()=>{try{await showHub('custom');message('题库已刷新。','success')}catch(e){message(e.message,'error')}};
 for(const id of ['enSoundsEnabled','enTypingSound','enFeedbackSound','enSoundsDuringSpeech'])$(id).onchange=()=>{settings.sounds={enabled:$('enSoundsEnabled').checked,typing:$('enTypingSound').checked,feedback:$('enFeedbackSound').checked,duringSpeech:$('enSoundsDuringSpeech').checked,volume:Number($('enSoundVolume').value),keySound:$('enKeySound').value};sounds?.stop();soundSettings();saveSettings()};
 $('enKeySound').onchange=()=>{settings.sounds.keySound=$('enKeySound').value;sounds?.stop();soundSettings();saveSettings()};
 $('enSoundVolume').oninput=()=>{settings.sounds.volume=Number($('enSoundVolume').value);soundSettings()};$('enSoundVolume').onchange=saveSettings;
 for(const[id,kind]of [['enTestKey','key'],['enTestCorrect','correct'],['enTestIncorrect','incorrect']])$(id).onclick=()=>{if(!soundBusy())sounds?.play(kind)};
 $('enRecorded').addEventListener('play',()=>{if(!settings.sounds?.duringSpeech)sounds?.stop()});

 function toggleAnalysis(){if(!$('enAnalysis').hidden){closeAnalysis(true);return}if(['dictation','puzzle'].includes(p.mode)&&!passed){helped=true;persist()}analysis()}
 for(const id of ['enReveal','enAnalysisClose'])$(id).onmousedown=e=>e.preventDefault();$('enAnalysisClose').onclick=()=>closeAnalysis(true);
 for(const [panel,toggle,close]of [['enDirectory','enDirectoryToggle','enDirectoryClose'],['enSound','enSoundToggle','enSoundClose']]){$(toggle).onclick=()=>{const open=$(panel).hidden;closePanels();$(panel).hidden=!open;if(open&&panel==='enDirectory')outline();$(toggle).setAttribute('aria-expanded',String(open))};$(close).onclick=()=>{closePanels();if(lastInput?.isConnected)lastInput.focus({preventScroll:true})}}
 // Capture practice shortcuts before text fields process Option/Alt characters.
 document.addEventListener('keydown',e=>{
  if(!active||uiScreen!=='practice'||$('enQuickDialog').open||document.querySelector('dialog[open]')||e.isComposing||e.defaultPrevented)return;
  const code=e.code||(/^[a-z]$/i.test(e.key)?'Key'+e.key.toUpperCase():e.key),alt=e.altKey&&!e.ctrlKey&&!e.metaKey;
  const answer=alt&&code==='KeyA'||code==='F8'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey;
  const playback=alt&&code==='KeyP';if(!answer&&!playback)return;
  e.preventDefault();e.stopPropagation();if(e.repeat)return;if(answer)toggleAnalysis();else play();
 },true);
 document.addEventListener('keydown',e=>{if(!active||uiScreen!=='practice'||$('enQuickDialog').open||e.isComposing||e.defaultPrevented)return;if(e.key==='Escape'){closePanels();if(lastInput?.isConnected)lastInput.focus({preventScroll:true})}else if(e.key==='Enter'&&p.mode==='puzzle'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.target.closest?.('input,textarea,select,#enAnalysis,#enSound,#enDirectory')){e.preventDefault();if(!e.repeat)check()}});
 $('enDiscoverCustom').onclick=()=>showHub('custom').catch(e=>message(e.message,'error'));$('enDiscoverCommunity').onclick=()=>showHub('community').catch(e=>message(e.message,'error'));
 $('enCourses').addEventListener('en-course-added',()=>{expandedMaterialGroups.add('new');renderLibrary()});
 $('enSort').onchange=()=>{settings.materialSort=$('enSort').value;renderLibrary();saveSettings()};
 $('enSearch').oninput=$('enDomain').onchange=$('enKindFilter').onchange=$('enLevelFilter').onchange=renderLibrary;$('enMode').onchange=()=>{save();p.mode=$('enMode').value;renderSentence()};$('enCheck').onclick=check;$('enRetry').onclick=()=>{delete modeResult().draft;renderSentence()};$('enReveal').onclick=toggleAnalysis;$('enPrev').onclick=()=>move(-1);$('enNext').onclick=()=>move(1);$('enPlay').onclick=play;$('enFavorite').onclick=()=>{const r=result();r.favorite=!r.favorite;trackAchievement('favorite',{value:r.favorite});delete r.favoriteFolder;syncFavorite();outline();save()};$('enFilter').onchange=()=>{outline();nextPreview()};$('enTimer').onclick=()=>{paused=!paused;syncStudyTime()};$('enRecord').onclick=record;$('enSpoken').onclick=done;$('enNotes').onkeydown=e=>{if(!e.isComposing&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&(e.key.length===1||['Backspace','Delete'].includes(e.key)))sound('key')};$('enNotes').oninput=()=>{result().notes=$('enNotes').value;scheduleSave(false)};
 $('enFallbackSpeech').onchange=()=>{settings.browserFallback=$('enFallbackSpeech').checked;saveSettings();warm()};$('enVoicePreview').onclick=previewVoice;const changeVoice=value=>{settings.voice=value;$('enVoice').value=value;$('enPracticeVoice').value=value;stopAudio();$('enVoiceStatus').textContent='';saveSettings();warm()};$('enVoice').onchange=()=>changeVoice($('enVoice').value);$('enPracticeVoice').onchange=()=>changeVoice($('enPracticeVoice').value);$('enRate').onchange=()=>{settings.rate=Number($('enRate').value);syncDock();audio.playbackRate=settings.rate;saveSettings()};$('enAllowCloud').onchange=()=>{if(collection?.kind==='builtin'){for(const id of collection.parts.keys())settings.online[id]=$('enAllowCloud').checked}else settings.online[origin().id]=$('enAllowCloud').checked;stopAudio();saveSettings();warm()};$('enRetryAudio').onclick=()=>cache.retry();$('enLoopButton').onclick=()=>{$('enLoop').checked=!$('enLoop').checked;$('enLoop').onchange()};$('enLoop').onchange=()=>{$('enLoopButton').setAttribute('aria-pressed',String($('enLoop').checked));if(!$('enLoop').checked)clearTimeout(loopTimer)};
 $('enAI').onclick=()=>generate();$('enResumeAI').onclick=()=>generate(true);$('enStopAI').onclick=()=>stopAI();$('enParse').onclick=async()=>{try{const x=input();if(/^[{[]/.test(x.text.trim()))throw Error('课程 JSON 请在自建课程的「导入题库」中读取');setAutomaticReturn(false);const c=C.parse(x.text,x.title,x.domain);c.source=x.source;c.level=x.level;c.tags=x.tags;aiJob=null;$('enResumeAI').hidden=true;$('enGenerationProgress').hidden=true;$('enFailedDraft').hidden=true;await preview(c);message('已分句，请核对中文和解析后保存。','success')}catch(e){message(e.message,'error')}};
 $('enValidate').onclick=async()=>{try{const c=C.clean(JSON.parse($('enDraftJson').value));let validated=c;if(materialSession)validated=await api.validateSession({session_id:materialSession,lesson:c,partial:draftPartial,teaching:draftReview?'review':'strict'});if(!draftReview&&aiJob&&JSON.stringify(input())===JSON.stringify(aiJob.input)){aiJob.sentences=JSON.parse(JSON.stringify(validated.sentences));aiJob.description=validated.description}await preview(validated,materialSession,draftPartial,draftReview);message('课程结构校验通过。','success')}catch(e){message(e.message,'error')}};
 $('enSave').onclick=async()=>{try{let c=C.clean(JSON.parse($('enDraftJson').value));if(materialSession)c=await api.validateSession({session_id:materialSession,lesson:c,partial:draftPartial,teaching:draftReview?'review':'strict'});const saved=await api.save(c,true);if(courseAppearancePicker&&api.materialAppearance&&!saved.existing)await api.materialAppearance('set',{id:saved.id,...courseAppearancePicker.value()});await rememberCategories({domain:$('enImportDomain').value});settings.online[saved.id]=$('enCloud').checked;await saveSettings();hubSection='builtin';hubPanes.builtin='available';await refresh();await load(saved.id);message(saved.existing?'相同课程已存在，继续使用原记录。':'题库已保存，旧课程与记录继续保留。','success')}catch(e){message(e.message,'error')}};
 $('enFile').onchange=async e=>{const file=e.target.files[0];if(!file)return;materialReading=true;updateAgentMaterial();$('enAI').disabled=$('enParse').disabled=$('enFile').disabled=true;$('enResumeAI').hidden=true;try{if(!/\.(pdf|txt|md)$/i.test(file.name))throw Error('这里支持 PDF、TXT、Markdown；课程 JSON 请使用自建课程的「导入题库」');if(file.size>10*1024*1024)throw Error('文件最大 10 MB');message('正在本机读取素材…','loading');let value,pages=[];if(/\.pdf$/i.test(file.name)){const pdf=await import('./english-pdf.mjs');value=await pdf.extractPDF(await file.arrayBuffer(),{onProgress:(page,total)=>message('正在本机读取 PDF：'+page+' / '+total+' 页…','loading'),onPages:value=>{pages=value}})}else value=await file.text();
 if(!$('enTitle').value.trim())$('enTitle').value=file.name.replace(/\.[^.]+$/,'').slice(0,160);uploadedSourceTitle=file.name;uploadedMaterialName=file.name;materialScreening=null;$('enMaterialScreening').hidden=true;$('enMaterialViewSwitch').hidden=true;showMaterialView('edit');aiJob=null;$('enFailedDraft').hidden=true;$('enGenerationProgress').hidden=true;$('enMaterial').value=value;if(/\.pdf$/i.test(file.name))screenMaterial(value,pages);updateAgentMaterial();updateMaterialInfo();materialSession=null;$('enDraft').hidden=true;message('素材已载入。请核对正文顺序，删除页眉与参考文献，再选择 AI 整理或直接分句。','success');
 }catch(e){message(e.message,'error')}finally{materialReading=false;updateAgentMaterial();$('enParse').disabled=$('enFile').disabled=false;updateAIGate();e.target.value=''}};
 $('enFullBackupExport').onclick=async()=>{try{if(lesson)await save();download('科研英语-双端完整备份.json',await api.exportFullBackup());$('enFullBackupStatus').textContent='已下载完整备份，可在 ZTools 或网页版恢复。'}catch(e){$('enFullBackupStatus').textContent=e.message}};
 $('enFullBackupImport').onchange=async event=>{try{const file=event.target.files?.[0];if(!file)return;if(file.size>32*1024*1024)throw Error('完整备份最大 32 MB');await api.restoreFullBackup(JSON.parse(await file.text()));event.target.value='';$('enFullBackupStatus').textContent='完整备份已合并，已有课程与设置优先保留。请重新打开科研英语以加载恢复后的设置。';await refresh()}catch(e){$('enFullBackupStatus').textContent=e.message}};
 $('enExport').onclick=async()=>{try{if(lesson)await save();const saved=await api.list(),courses=[],progress={};for(const c of saved){courses.push(await api.get(c.id));progress[c.id]=await api.progress(c.id)}download('科研英语-题库备份.json',{format:'research-english-backup-v1',exportedAt:new Date().toISOString(),lessons:courses,progress,favoriteFolders:favoriteFolders(),reviewLibraries:settings.reviewLibraries||{}});message('已导出题库与练习记录。录音请单独下载。','success')}catch(e){message(e.message,'error')}};
 $('enDraftJson').oninput=()=>{if(draftReview)reviewJsonDirty=true;if(automaticReturn)$('enAgentJson').value=$('enDraftJson').value};
 $('enAgentToggle').onclick=()=>{setAutomaticReturn(false);updateAgentMaterial();const guide=$('enAgentGuide');guide.hidden=!guide.hidden;$('enAgentToggle').setAttribute('aria-expanded',String(!guide.hidden));if(!guide.hidden)guide.scrollIntoView?.({block:'nearest',behavior:'auto'})};$('enAgentClose').onclick=()=>{$('enAgentGuide').hidden=true;$('enAgentToggle').setAttribute('aria-expanded','false');$('enAgentToggle').focus({preventScroll:true})};
 $('enImportAgent').onclick=async()=>{try{if(importedCourse){const data=input();await preview({...importedCourse,title:data.title,domain:data.domain,level:data.level,tags:data.tags,source:{...importedCourse.source,url:data.source.url}},null,false,true);message('课程结构校验通过，请核对预览后保存。','success');return}if(agentFile.pending&&!(await readAgentFile()))return;const raw=window.ResearchCore.jsonResult($('enAgentJson').value);let c=C.readCourse(raw),session=null;const data=input();if(data.text.trim()){const prepared=await api.prepare(data);session=prepared.session_id;c=await api.validateSession({session_id:session,lesson:c,partial:false,teaching:'review'})}await preview(c,session,false,true);const warningCount=reviewIssues().length;message((session?'结构、句数与原文依据校验通过。':'结构校验通过；未提供原文，引用来源尚未核实。')+(warningCount?'有 '+warningCount+' 条学习建议，请在预览中选择保留或剔除相关句子。':'可以在预览中选择要保留的句子。'),'success')}catch(e){message(e.message,'error')}};
 async function copyAgentInstructions(mcp=false){try{const data=input(),options={fileName:uploadedMaterialName},agent=window.EnglishAgent,prompt=mcp?agent.mcpPrompt(data,options):agent.prompt(data,options);await copyToClipboard(prompt,mcp?'已复制 Agent 建库指令':'已复制完整建库提示词');updateAgentMaterial();message(agent.attachment(data,options).required?'已复制精简指令（不含正文）。请下载素材文本，并在外部 AI 中同时上传该 TXT；文件不会自动发送。':'已复制建库指令'+(data.text.trim()?'，内含短正文。':'，请在外部 AI 中附上素材文件。')+(mcp?'':'将返回的 JSON 导入第 3 步。'),'success')}catch(e){message(e.message,'error')}}
 $('enCopyAgent').onclick=()=>copyAgentInstructions();$('enCopyMCP').onclick=()=>copyAgentInstructions(true);
 $('enMaterial').addEventListener('input',()=>{uploadedSourceTitle='';updateAgentMaterial();clearTimeout(materialInfoTimer);materialInfoTimer=setTimeout(updateMaterialInfo,180)});$('enTitle').addEventListener('input',updateAgentMaterial);
 for(const id of ['enTitle','enImportDomain','enLevel','enTags','enSourceUrl'])$(id).addEventListener('input',()=>{if(importedCourse){draft=null;$('enDraft').hidden=true}});
 $('enCopyCoach').onclick=()=>copyToClipboard(`Act as my research English speaking coach. Ask one question at a time and wait for my answer. Current practice: ${sentence().en}\nStart with: ${sentence().question||'Explain your research project.'}\nMy notes: ${result().notes||'(not provided)'}\nCorrect two important language issues, then ask a research follow-up. Do not invent my results or contributions.`,'已复制口语提示');
 setInterval(()=>{const now=Date.now();syncStudyTime();if(recorder?.state==='recording'){if(now-recordingSince>300000)stopRecording();else $('enRecord').textContent='■ 停止录音 '+clock((now-recordingSince)/1000)}},1000);setInterval(()=>{if(active&&lesson&&uiScreen==='practice')save()},15000);
 document.addEventListener('visibilitychange',()=>{windowFocused=document.hasFocus();pointerInside=!document.hidden&&document.documentElement.matches(':hover');syncStudyTime();if(document.hidden){closeCourseReward();stopAudio();stopRecording();if(lesson)save()}});
 document.documentElement.addEventListener('mouseenter',()=>{pointerInside=true;syncStudyTime()});document.documentElement.addEventListener('mouseleave',()=>{pointerInside=false;syncStudyTime()});document.addEventListener('mousemove',()=>{if(!pointerInside){pointerInside=true;syncStudyTime()}},{passive:true});
 window.addEventListener('focus',()=>{if(active&&uiScreen==='create'&&!aiBusy&&!materialReading)connection?.refresh();windowFocused=true;pointerInside=document.documentElement.matches(':hover');syncStudyTime()});window.addEventListener('blur',()=>{$('enShortcutOverlay').hidden=true;clearCelebration();sounds?.stop();windowFocused=false;pointerInside=false;syncStudyTime();if(lesson)save()});window.addEventListener('pagehide',()=>{
  if(lesson)save();
  if(api?.finishStudy){
   const hasActivity=Object.keys(activityTotals).length||Object.keys(activitySentences).length||Object.keys(activityWords).length;
   api.finishStudy({events:[...unsavedEvents.values()],progress:[...pendingProgress],attendance:hasActivity?{session:activitySession,totals:activityTotals,sentences:activitySentences,words:activityWords}:null});
  }
  stopRecording();
 });
 $('enStartupRetry').onclick=()=>window.location.reload();
 window.EnglishUI={playbackCache,back(){if(uiScreen==='hub')return false;showHub();return true},async onView(view){const entering=!active&&view==='english';active=view==='english';if(!active&&uiScreen==='practice')setStudySession(false);applyTheme();syncStudyTime();if(!active){$('enRecorded').pause();$('enPreviousRecorded').pause();closeCourseReward();closeFavoriteDialog();extras?.hide();closeQuickSettings();$('enShortcutOverlay').hidden=true;clearCelebration();stopAudio();stopRecording();closePanels();cache.enabled=false;$('settingsBtn')?.classList.remove('en-hidden-fab');if(lesson)save();return}try{await initialize();if(entering)await showHub();if(lesson&&uiScreen==='practice'){$('settingsBtn')?.classList.add('en-hidden-fab');warm()}}catch(e){$('enHub').hidden=true;$('enStartupErrorText').textContent=e.message;$('enStartupError').hidden=false;$('enStartupError').scrollIntoView?.({block:'nearest'})}}};
})();
