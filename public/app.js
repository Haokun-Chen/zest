import {sources} from './foods.js'
import {icon as I} from './icons.js'
import {mealNames,metrics,defaults,localDay,dateOf,shift,unit,totals,fmt,display,validate} from './data.js'
import {renderTrends} from './trends.js'
import {createSync} from './sync.js'
import {createChat} from './chat.js'

const $=sel=>document.querySelector(sel)
const root=$('#root'),modal=$('#modal')
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const storage='zest-diary-v1'
const recentKey='zest-last-check'
const manageUsage='<a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">Manage usage</a>'
let plan,planRequest,expiryTimer,lastCheck='',trendCheck='',disconnectMessage='',disconnecting=false
let record={version:1,goals:{...defaults},entries:[]}, corrupt=false
try{
 const raw=localStorage.getItem(storage)
 if(raw){const data=JSON.parse(raw);if(!validate(data))throw Error();record=data}
}catch{corrupt=true}
let page='diary',day=localDay(),lastToday=day,photo=null,text='',locked=false,request=null
let toastTimer
const names={diary:'Diary',trends:'Trends',goals:'Goals'}
const navIcons={diary:'book-open',trends:'chart-no-axes-combined',goals:'target'}
const symbols={protein:'dumbbell',soluble:'wheat',sat:'droplet',fiber:'sprout',kcal:'flame'}
const todayEntries=()=>record.entries.filter(x=>x.date===day)
const labelFor=ds=>dateOf(ds).toLocaleDateString('en-US',{weekday:'long',month:'short',day:'numeric',...(ds.slice(0,4)!==localDay().slice(0,4)?{year:'numeric'}:{})})
const heading=d=>d===localDay()?'Today':d===shift(localDay(),-1)?'Yesterday':dateOf(d).toLocaleDateString('en-US',{weekday:'long'})
function announce(s){
 const t=$('#toast')
 if(modal.open){modal.append(t)}else{document.body.append(t)}
 clearTimeout(toastTimer);t.textContent=s;t.classList.add('show')
 toastTimer=setTimeout(()=>t.classList.remove('show'),3600)
}
function update(next,restoring=false,fromServer=false){
 if(!validate(next)){announce('Check the food values and try again.');return false}
 if(corrupt&&!restoring){announce('Couldn’t read stored data. Restore a backup in Settings.');return false}
 try{localStorage.setItem(storage,JSON.stringify(next))}catch{announce('Couldn’t save. Check your device storage and permissions.');return false}
 record=next;corrupt=false
 if(!fromServer)sync.changed()
 return true
}
function sheet(title,body,back=''){
 const old=modal.open
 if(modal.querySelector('#toast'))document.body.append($('#toast'))
 modal.innerHTML=`<div class="sheetHead">${back?btn(back,'chevron-left','Back','plainIcon'):''}<h2 id="sheetTitle">${esc(title)}</h2>${btn('close','x','Close','plainIcon')}</div><div class="sheetBody">${body}</div>`
 if(!old)modal.showModal()
 document.body.classList.add('sheetUp')
 modal.scrollTop=0
}
modal.addEventListener('close',()=>{
 if(!modal.open){document.body.classList.remove('sheetUp');if(modal.querySelector('#toast'))document.body.append($('#toast'));modal.replaceChildren()}
})
modal.addEventListener('click',ev=>{if(ev.target===modal&&ev.clientY<modal.getBoundingClientRect().top)modal.close()})
function btn(action,icon,label,classes='round',extra='',size=21){
 return `<button type="button" data-do="${action}" class="${classes}" aria-label="${label}" title="${label}" ${extra}>${I(icon,size)}</button>`
}
function show(p='diary',d=day,scroll=true){
 if(locked&&request)request.abort()
 if(day!==d){text='';photo=null;chat.reset()}
 page=p;day=d>localDay()?localDay():d
 $('#toast').classList.remove('show')
 if(modal.open)modal.close()
 $('nav').innerHTML=Object.keys(names).map(k=>`<button data-do="${k}" ${page===k?'aria-current="page"':''}>${I(navIcons[k],20)}${names[k]}</button>`).join('')
 $('.settings').innerHTML=I('settings',22)
 if(p==='diary')diary()
 else if(p==='trends'){
   renderTrends(root,{...record,day,openDiary:d=>show('diary',d)})
   if(trendCheck){testEvent(trendCheck,'trend');trendCheck=''}
 }
 else goals()
 if(scroll)window.scrollTo(0,0)
}
function dateControls(){
 return `<section class="dateLine">
 <div class="dayName"><h1>${heading(day)}</h1><span>${heading(day)==='Today'||heading(day)==='Yesterday'?labelFor(day):labelFor(day).split(', ').slice(1).join(', ')}</span></div>
 <div class="dates">${day===localDay()?'':'<button class="jump" data-do="today">Today</button>'}
 ${btn('prev','chevron-left','Previous day','dateButton')}
 <label class="dateButton pick" title="Select date">${I('calendar-days',20)}<input id="calendar" type="date" aria-label="Select date" value="${day}" max="${localDay()}" min="2000-01-01"></label>
 ${btn('next','chevron-right','Next day','dateButton',day>=localDay()?'disabled':'')}</div>
 </section>`
}
const bar=(k,v)=>`<div class="track ${k}" aria-hidden="true"><div style="width:${Math.min(100,v/record.goals[k]*100)}%"></div></div>`
function summary(t) {
 const goal=record.goals
 return `<section class="overview" aria-label="Daily nutrition">
 <div class="energy">
 <img src="./citrus.png" class="orange" alt="" fetchpriority="high">
 <div class="energyText"><div class="calTitle">${I('flame',21)}Calories</div>
 <div class="amount ${t.kcal>=1000?'four':''}"><strong>${fmt(t.kcal,'kcal')}</strong> kcal</div>
 ${bar('kcal',t.kcal)}
 <div class="budget">${fmt(goal.kcal,'kcal')} kcal goal</div></div>
 </div>
 <div class="focus">
 <div class="sectionHead"><h2>Daily targets</h2>${btn('goals','sliders-horizontal','Edit daily goals','plainIcon','',19)}</div>
 <div class="targetList">
 ${['protein','soluble','sat'].map(k=>`<div class="nutrient ${k}">
 <div class="nutIcon">${I(symbols[k],21)}</div><div class="nutData">
 <div class="nutLine"><b>${metrics[k]}</b><span class="${k==='sat'&&t.sat>goal.sat?'over':''}"><strong>${display(t,k)}</strong> / ${fmt(goal[k])} g${k==='sat'?' limit':''}</span></div>
 ${bar(k,t[k])}</div></div>`).join('')}</div>
 ${incomplete(t)}
 <button class="detailButton" data-do="all">${I('chart-pie',19)}View all nutrients</button>
 </div></section>`
}
function incomplete(t){
 return t.missing?`<p class="small warn">Soluble fiber is unknown for ${t.missing} ${t.missing===1?'food':'foods'}. ${t.n>t.missing?'Only known amounts are counted.':''}</p>`:''
}
function composer(){
 return `<section class="compose card" aria-label="Log food">
 ${chat.shell()}
 <div class="chatInput">
 <div class="photoRow" ${!photo?'hidden':''}><img alt="Selected meal"><button data-do="removePhoto" aria-label="Remove photo">${I('x',18)}</button></div>
 <textarea rows="2" enterkeyhint="send" aria-label="Message Zest" id="description" maxlength="700" placeholder="Log a meal or ask about your diary…">${esc(text)}</textarea>
 <div class="composerActions">
 <div class="addTools">${btn('capture','camera','Take a photo','tool')}${btn('library','image','Choose a photo','tool')}
</div>
 ${chat.actions()}
 </div>
 </div>
 <div class="status" role="status"></div>
 </section>`
}
function mealCards(rows,opened=new Set()){
 return `<section class="meals">
 <div class="sectionHead"><h2>Meal log</h2></div>
 <div class="mealList">
 ${mealNames.map((m,i)=>{
    const list=rows.filter(x=>x.meal===m),t=totals(list)
    return `<div class="meal card">
    <div class="mealHead">
    <span class="art art${i}"></span>
    <div class="mealName"><h3>${m}</h3><span>${fmt(t.kcal,'kcal')} kcal${list.length?' · '+fmt(t.protein)+' g protein':''}</span></div>
    </div>
    ${list.map(x=>{
     const amounts=totals([x])
     return `<details class="foodDetails" data-id="${x.id}" ${opened.has(x.id)?'open':''}${x.photoId?' data-photo="'+x.photoId+'"':''}>
     <summary class="entry"><span>${esc(x.food.name)}<small>${fmt(x.grams)} g · ${fmt(amounts.kcal,'kcal')} kcal${x.photoId?' '+I('image',15):''}</small></span>${I('chevron-down',16)}</summary>
     ${nutrientTable(amounts)}
     ${x.photoId?'<div class="shotView" role="status"></div>':''}
     ${Number.isInteger(x.food.fdcId)?'<small>'+sourceInfo(x.food)+'</small>':''}
    </details>`
    }).join('')}
    </div>`
 }).join('')}</div></section>`
}
function diary(){
 const rows=todayEntries()
 root.innerHTML=dateControls()+`<div class="dashboard">${summary(totals(rows))}${composer()}${mealCards(rows)}</div>`
 const f=$('#description')
 f.addEventListener('input',()=>{text=f.value;f.style.height='auto';f.style.height=Math.min(f.scrollHeight+1,138)+'px'})
 f.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();estimate()}})
 if(photo) $('.photoRow img').src=photo
 chat.draw()
}
// Keep the live composer and expanded food details intact.
function refreshDiary(){
 if(page==='diary'){
   const rows=todayEntries()
   $('.overview').outerHTML=summary(totals(rows))
   const opened=new Set([...root.querySelectorAll('.foodDetails[open]')].map(el=>el.dataset.id))
   $('.meals').outerHTML=mealCards(rows,opened)
   if(locked)busy(true)
 }else if(page==='trends')renderTrends(root,{...record,day,openDiary:d=>show('diary',d)})
 else if(page==='goals'&&!$('#goals')?.dataset.dirty&&!$('#goals')?.contains(document.activeElement))goals()
}
function nutrientTable(t){
 return `<div class="table">${Object.keys(metrics).map(k=>{
   const amount=display(t,k)
   return `<div><span>${metrics[k]}</span><b>${amount==='—'?'Unknown':amount+' '+unit(k)}</b></div>`
 }).join('')}</div>`
}
function contributors(){
 const key=$('#byKey').value
 const rows=todayEntries().map(x=>({x,amount:x.food[key]==null?null:x.food[key]*x.grams/x.food.grams}))
 rows.sort((a,b)=>(b.amount??-1)-(a.amount??-1))
 $('#breakdown').innerHTML=rows.map(({x,amount})=>'<div><span>'+esc(x.food.name)+'<small>'+x.meal+' · '+fmt(x.grams)+' g</small></span><b>'+(amount===null?'Unknown':fmt(amount,key)+' '+unit(key))+'</b></div>').join('')
}
function showAll(){
 const rows=todayEntries(),t=totals(rows)
 const daily=Object.keys(metrics).map(k=>{
   const goal=record.goals[k],limit=k==='sat',amount=display(t,k)
   const value=amount==='—'?'<span aria-label="Unknown">—</span>':amount+' '+unit(k)
   const target=goal?(limit?'≤ ':'')+fmt(goal)+' '+unit(k):'—'
   return `<tr><th scope="row">${metrics[k]}</th><td class="${limit&&t[k]>goal?'over':''}">${value}</td>
   <td ${limit?'aria-label="Limit '+fmt(goal)+' grams"':''}>${target}</td></tr>`
 }).join('')
 sheet('Daily nutrition',`<div class="dailyActions"><time datetime="${day}">${labelFor(day)}</time>
 <button data-do="goals" class="textButton">${I('pencil',15)}Edit goals</button></div>
 <table class="dailyTable" aria-label="Daily nutrition for ${labelFor(day)}">
 <thead><tr><th scope="col">Nutrient</th><th scope="col">Intake</th><th scope="col">Target</th></tr></thead>
 <tbody>${daily}</tbody></table>
 ${rows.length?`<details class="dailyDetail"><summary>Breakdown by food ${I('chevron-down',16)}</summary>
 <select aria-label="Nutrient to break down" id="byKey">${['sat','soluble','protein','fiber','kcal','carbs','fat'].map(k=>`<option value="${k}">${metrics[k]}</option>`).join('')}</select><div class="table" id="breakdown"></div></details>`:''}`)
 if($('#byKey')){$('#byKey').onchange=contributors;contributors()}
}
function mealFromText(){
 const meal=text.match(/^(?:for )?(breakfast|lunch|dinner|snacks?)\b/i)?.[1]?.toLowerCase()
 return mealNames.find(n=>n.toLowerCase()===meal)||(meal==='snack'?'Snacks':null)
}
function guessMeal(){
 const h=new Date().getHours()
 return h<11?'Breakfast':h<15?'Lunch':h<17?'Snacks':h<21?'Dinner':'Snacks'
}
function status(msg,error=false){
 const el=$('.status')
 if(el){el.textContent=msg;el.classList.toggle('over',error)}
}
async function readPhoto(file){
 if(!file||locked)return
 if(file.size>35000000)return status('Choose a smaller photo (up to 35 MB).',true)
 const url=URL.createObjectURL(file)
 try{
   const img=new Image();img.src=url;await img.decode()
   const scale=Math.min(1,800/Math.max(img.naturalWidth,img.naturalHeight))
   const c=document.createElement('canvas')
   c.width=Math.max(1,Math.round(img.naturalWidth*scale));c.height=Math.max(1,Math.round(img.naturalHeight*scale))
   const ctx=c.getContext('2d')
   ctx.fillStyle='white';ctx.fillRect(0,0,c.width,c.height);ctx.drawImage(img,0,0,c.width,c.height)
   photo=c.toDataURL('image/jpeg',.86)
   $('.photoRow img').src=photo;$('.photoRow').hidden=false
   status('')
 }catch{status('Couldn’t read this picture. Try taking a photo or choosing a JPEG.',true)}
 finally{URL.revokeObjectURL(url)}
}
// Citations belong to this reply only. Never attach them to a saved food.
function estimateLinks(list){
 if(!Array.isArray(list))return ''
 const seen=new Set(),links=[]
 for(const source of list){
   const url=source?.url
   if(typeof url!=='string'||url.length>4096||!/^https:\/\//i.test(url)||/[\s\\\x00-\x1f\x7f]/.test(url))continue
   let target
   try{target=new URL(url)}catch{continue}
   const host=target.hostname
   if(target.protocol!=='https:'||target.username||target.password||target.port||seen.has(target.href)||
      !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(host)||/\.(localhost|local|internal|home\.arpa)$/i.test(host))continue
   seen.add(target.href)
   const domain=host.replace(/^www\./,'')
   const title=typeof source.title==='string'?source.title.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,160):''
   const label=esc(title?domain+' · '+title:domain)
   links.push(`<a href="${esc(target.href)}" title="${label}" aria-label="${label}" target="_blank" rel="noopener noreferrer">${esc(domain)}<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M2.5 9.5 9.5 2.5M3 2.5h6.5V9"/></svg></a>`)
   if(links.length===6)break
 }
 return links.length?`<div class="estimateLinks" role="group" aria-label="Estimate sources"><strong>Sources</strong>${links.join('')}</div>`:''
}
function estimateFeatures(data){
 const features=[]
 if(data.reasoning==='max')features.push('Max reasoning')
 else if(data.reasoning==='xhigh')features.push('Extra high reasoning')
 else if(data.reasoning==='high')features.push('High reasoning')
 if(data.webSearch===true)features.push('Web search')
 return features.join(' · ')
}
function modelName(model){
 return model==='gpt-6.3-astra'?'GPT-6.3 Astra':model
}
function busy(active){
 locked=active
 $('.settings').disabled=active
 if(!$('.compose'))return
 for(const el of document.querySelectorAll('.compose button:not(.estimate),.compose textarea,[data-do="all"]'))el.disabled=active
 chat.state(active)
}
async function estimate(){
 if(locked){request?.abort();return}
 if(!text.trim()&&!photo){chat.handle('openChat');$('#description').focus();return}
 if(text.length>700)return status('Use up to 700 characters per message.',true)
 const ctl=request=new AbortController(),timeout=setTimeout(()=>ctl.abort('timeout'),285000)
 busy(true);status('')
 $('#description').blur()
 try{
   // Verify the server and plan before sharing a description or photo.
   await refreshPlan()
   if(ctl.signal.aborted)return
   if(plan&&!plan.needsUnlock&&(!plan.railwayHost||!plan.renewable)){
     status('Chat needs your linked Railway service. Your message hasn’t been sent.',true)
     return
   }
   if(disconnecting||!plan?.connected){status('Your message hasn’t been sent.');aiSettings(false);return}
   if(corrupt)return status('Check your diary storage in Settings before sending.',true)
   const field=$('#description')
   field.value='';field.style.height=''
   $('.photoRow').hidden=true
   const error=await chat.send({text:text.trim(),image:photo,meal:mealFromText()||guessMeal(),signal:ctl.signal})
   if(error){status(error,true);return}
   text='';photo=null
 }catch(e){
   if(ctl.signal.reason==='timeout')status('The reply timed out. Nothing changed. Check your plan usage before retrying.',true)
   else if(ctl.signal.aborted)status('Stopped. Nothing changed.')
   else status('Couldn’t reach ChatGPT. Check your connection and try again.',true)
 }finally{
    clearTimeout(timeout);request=null;busy(false)
    if($('#description')){
      $('#description').value=text
      $('.photoRow').hidden=!photo
      if(photo)$('.photoRow img').src=photo
      else $('.photoRow img').removeAttribute('src')
    }
 }
}

// Load a saved photo only when the matching food is expanded.
root.addEventListener('toggle',event=>{
 const box=event.target
 if(box.matches('.foodDetails[data-photo]'))loadPhoto(box,box.dataset.photo)
},true)
async function loadPhoto(box,id){
 const view=box.querySelector('.shotView')
 if(!box.open||view.querySelector('img')||view.dataset.loading)return
 view.dataset.loading='1'
 view.textContent='Loading photo…'
 try{
   const src=await sync.photo(id)
   if(!box.isConnected||!box.open||box.dataset.photo!==id)return
   if(typeof src!=='string'||!src.startsWith('data:image/jpeg;base64,'))throw Error()
   const img=new Image()
   img.alt='Saved meal'
   img.onerror=()=>{if(img.isConnected)view.textContent='Couldn’t display this photo.'}
   img.src=src
   view.replaceChildren(img)
 }catch{
   if(box.isConnected)view.textContent='Photo unavailable. Check your connection or backup, then reopen this food.'
 }finally{delete view.dataset.loading}
}
function sourceInfo(f){
 const link=(url,name)=>`<a href="${url}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>`
 let source=link('https://fdc.nal.usda.gov/food-details/'+f.fdcId+'/nutrients','USDA FoodData Central')
 if(f.source!=='usda'&&Object.hasOwn(sources,f.source))source+=' · Soluble fiber from '+link(sources[f.source].url,sources[f.source].label)
 return source
}
function goals(){
 const guidance={
 kcal:'2,000 kcal is a food-label reference. Your energy needs may be different.',
 protein:'120 g is an example for a 75 kg adult training at 1.6 g/kg. Athletes’ needs vary. <a href="https://ods.od.nih.gov/factsheets/ExerciseAndAthleticPerformance-HealthProfessional/" target="_blank" rel="noopener">NIH guidance</a>',
 soluble:'10 g is the low end of the 10–25 g range in <a href="https://medlineplus.gov/howtolowercholesterolwithdiet.html" target="_blank" rel="noopener">MedlinePlus guidance</a>. Increase fiber gradually.',
 sat:'The <a href="https://www.heart.org/en/healthy-living/healthy-eating/eat-smart/fats/saturated-fats" target="_blank" rel="noopener">American Heart Association</a> suggests less than 6% of calories, about 13 g at 2,000 kcal.',
 fiber:'The <a href="https://www.fda.gov/food/nutrition-facts-label/how-understand-and-use-nutrition-facts-label" target="_blank" rel="noopener">FDA Daily Value</a> is 28 g. This includes soluble fiber.'
 }
 root.innerHTML=`<div class="goalPage"><h1>Daily goals</h1><p>The starting values are examples. Set each one to match your needs or your clinician’s advice.</p>
 <form id="goals" class="card">
 ${Object.keys(defaults).map(k=>`<div class="goalRow"><div><label for="g-${k}">${I(symbols[k],19)}${metrics[k]}${k==='sat'?' limit':''}</label>
 <p class="small">${guidance[k]}</p></div><div class="valueBox"><input type="number" id="g-${k}" inputmode="decimal" required min=".1" step="any" max="${k==='kcal'?30000:3000}" value="${record.goals[k]}"><span>${unit(k)}</span></div></div>`).join('')}
 <p role="alert" class="warn small"></p>
 <div class="split"><button class="textButton" data-do="resetGoals" type="button">Use examples</button><button class="primary">Save goals</button></div>
 </form><p class="small">Targets don’t change automatically when you adjust calories. If you have kidney disease, discuss protein intake with your care team.</p></div>`
 $('#goals').oninput=e=>{e.currentTarget.dataset.dirty='1'}
 $('#goals').onsubmit=e=>{
   e.preventDefault()
   const goals=Object.fromEntries(Object.keys(defaults).map(k=>[k,Number($('#g-'+k).value)]))
   if(goals.soluble>goals.fiber){$('#goals [role=alert]').textContent='Soluble fiber can’t exceed total fiber.';return}
   if(update({...record,goals})){show();announce('Goals saved')}
 }
}

function showBackupStatus(){
 const {state,detail,conflict}=sync.status()
 $('.settings').classList.toggle('conflict',!!conflict)
 $('.settings').setAttribute('aria-label',conflict?'Settings · Backup conflict':'Settings')
 const box=$('#backupStatus')
 if(!box)return
 box.querySelector('.backupState').textContent=state
 box.querySelector('.backupDetail').textContent=detail||''
 box.querySelector('.backupChoices').hidden=!conflict
 box.querySelector('[data-do="retrySync"]').hidden=!!conflict
}
function confirmSync(choice){
 if(!sync.status().conflict)return showBackupStatus()
 const server=choice==='server'
 const action=server?'Use server copy':'Use device copy'
 sheet(action+'?',`<p>${server?'This replaces the diary and goals on this device with the server copy. Any changes and photos saved only on this device will be lost.':'This replaces the server backup with this device’s diary and goals. Changes and photos saved only on the server may be lost.'}</p>
 <p class="small">Export your diary first to keep a separate copy of the entries and goals. Exports exclude photos.</p>
 <button class="danger wide" id="resolveSync">${action}</button>
 <button class="textButton wide" data-do="settings">Cancel</button>`)
 $('#resolveSync').onclick=async e=>{
   const button=e.currentTarget
   if(!sync.status().conflict)return settings()
   button.disabled=true;button.textContent='Syncing…'
   const ok=await sync.resolve(choice).catch(()=>false)
   if(!button.isConnected)return
   settings()
   if(!ok)announce('Couldn’t finish. Check the backup status.')
 }
}
function settings(){
 sheet('Settings',`<section id="backupStatus" aria-label="Private backup">
 <div class="split"><strong>Private backup</strong><button class="textButton" data-do="retrySync">${I('rotate-ccw',16)}Sync now</button></div>
 <div role="status"><span class="backupState"></span><small class="backupDetail"></small></div>
 <div class="backupChoices" hidden><button class="secondary" data-do="serverCopy">Use server copy</button><button class="secondary" data-do="deviceCopy">Use device copy</button></div>
 </section><div class="options">
 <button data-do="goals">${I('target')}Daily goals</button>
 <button data-do="ai">${I('sparkles')}ChatGPT plan</button>
 <button data-do="backup">${I('download')}Export diary</button>
 <button data-do="restore">${I('upload')}Restore a backup</button>
 <button data-do="install">${I('share')}Add to iPhone Home Screen</button>
 <button data-do="about">${I('info')}Nutrition sources</button>
 </div>`)
 showBackupStatus()
}
function sendJSON(path,data,signal){
 return fetch(path,{method:'POST',cache:'no-store',signal,redirect:'error',
   headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})
}
function validCode(code){return typeof code==='string'&&/^[A-Fa-f0-9]{8}$/.test(code)?code.toUpperCase():''}
function recentCode(){
 if(lastCheck)return lastCheck
 try{return validCode(localStorage.getItem(recentKey))}catch{return ''}
}
function testCode(check){
 return check?'<small class="testCode">Test code <b>'+validCode(check)+'</b></small>':''
}
function testEvent(check,step){
 // No meal, diary or account data in test events. Failures never affect local saves.
 sendJSON('/api/test-event',{check,step}).catch(()=>{})
}
async function refreshPlan(){
 if(disconnecting)return
 if(planRequest)return planRequest
 planRequest=(async()=>{
   const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),8000)
   try{
     const res=await fetch('/api/models',{cache:'no-store',redirect:'error',signal:ctl.signal})
     if(res.status===401){
       if(disconnecting)return
       clearTimeout(expiryTimer)
       plan={connected:false,needsUnlock:true}
       return renderPlan()
     }
     const config=res.ok?await res.json():null
     if(config?.provider!=='plan'||typeof config.connected!=='boolean')throw Error()
     if(disconnecting)return
     plan={connected:config.connected,expiresAt:config.expiresAt,check:validCode(config.check),
       privateHost:['private','mac','railway'].includes(config.host),
       railwayHost:config.host==='railway',renewable:config.renewable===true,renewedAt:config.renewedAt}
     if(plan.connected)disconnectMessage=''
   }catch{if(disconnecting)return;plan=null}
   finally{clearTimeout(timeout)}
   clearTimeout(expiryTimer)
   if(plan?.connected&&!plan.privateHost&&Number.isFinite(plan.expiresAt)){
     expiryTimer=setTimeout(refreshPlan,Math.max(30000,plan.expiresAt-Date.now()+1000))
   }
   renderPlan(true)
 })()
 try{await planRequest}finally{planRequest=null}
}
const checkSteps=new Map(Object.entries({
 PLAN_REQUEST:'Request received',PLAN_COMPLETED:'Response ready',SAVED:'Saved',TRENDS:'Trends opened',
 PLAN_DISABLED:'Reconnect ChatGPT',INVALID_INPUT:'Check the meal input',PLAN_INELIGIBLE:'Plan unavailable',
 PLAN_LIMIT:'Plan limit reached',MODEL_UNAVAILABLE:'Model unavailable',NO_FOOD:'No foods found',
 SEARCH_UNAVAILABLE:'Web search unavailable',MAX_UNAVAILABLE:'Max reasoning unavailable',
 TEMPORARY:'Temporarily unavailable',UNKNOWN:'Request failed',BUSY:'Server busy',
 INCOMPLETE:'Incomplete result',UNSUPPORTED:'Unsupported input',NETWORK:'Connection failed'
}))
async function showCheck(box,check){
 // Only the fixed stage labels, validated model slug, duration and code can be copied.
 const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),8000)
 let summary='Couldn’t verify this test code.'
 try{
   const res=await fetch('/api/check/'+check,{cache:'no-store',redirect:'error',signal:ctl.signal})
   if(res.status===404)summary='This test code is no longer available.'
   else if(res.ok){
     const row=await res.json()
     if(row.check!==check||!Array.isArray(row.steps)||row.steps[0]!=='PLAN_REQUEST')throw Error()
     const steps=[...new Set(row.steps.map(step=>checkSteps.get(step)).filter(Boolean))]
     if(steps.length>1)steps.shift()
     const details=[]
     if(typeof row.model==='string'&&/^gpt-[a-z0-9.-]{1,65}$/.test(row.model))details.push(modelName(row.model))
     const features=estimateFeatures(row)
     if(features)details.push(features)
     if(Number.isFinite(row.ms)&&row.ms>=0&&row.ms<=3600000)details.push((row.ms/1000).toFixed(1)+' s')
     summary=steps.join(' · ')+(details.length?'\n'+details.join(' · '):'')
   }
 }catch{}finally{clearTimeout(timeout)}
 if(!box.isConnected)return
 box.querySelector('.checkResult').textContent=summary
 const copy=box.querySelector('button')
 copy.disabled=false
 copy.onclick=async()=>{
   try{
     await navigator.clipboard.writeText('Zest test '+check+'\n'+summary)
     announce('Copied test details')
   }catch{announce('Press and hold the test code to copy it.')}
 }
}
function setupSteps(){
 return `<ol class="connectSteps macSteps">
 <li><strong>Open Zest Link.app on your Mac</strong><span>Enter your private Zest code and confirm this server address.</span><span class="pairOrigin">${esc(location.origin)}</span></li>
 <li><strong>Sign in with ChatGPT</strong><span>Choose your Pro account and approve <b>Use your ChatGPT plan</b>.</span></li>
 <li><strong>Allow automatic renewal</strong><span>Approve access for your personal Railway server, then check the connection below. Your Mac can be off after setup.</span></li>
 </ol>`
}
function railwayInfo(ready){
 const stamp=plan.renewedAt
 const renewed=ready&&Number.isSafeInteger(stamp)&&stamp>=1e12&&stamp<=Date.now()+300000
 const when=renewed?new Date(stamp).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):''
 return `${ready?`<div class="renewalInfo">Your server renews access when you send a message. After about 30 days without a renewal, sign in again with Zest Link on your Mac.
 ${renewed?`<small>${I('circle-check',15)}Last automatic renewal · ${esc(when)}</small>`:''}</div>`:''}
 <p class="small">Chat sends your message, attached photo, recent conversation, nutrition goals and selected day’s foods to OpenAI through Railway. Food queries may go to search providers. Changes save automatically. You can undo the latest batch in chat.</p>`
}
function renderPlan(lookup=false){
 const box=$('#provider')
 if(!box)return
 if(plan?.needsUnlock){
   box.innerHTML=`<p>Enter your Zest login code to use chat again.</p>
   ${text||photo?'<p class="small">Unlocking reloads the diary. Your unsaved meal description or photo will be cleared.</p>':''}
   <a class="primary wide unlockZest" href="/unlock">Unlock Zest</a>`
   return
 }
 if(plan&&(!plan.railwayHost||!plan.renewable)){
   box.innerHTML=`<p>Diary chat needs a Railway server linked with Zest Link. Your saved diary remains available here.</p>
   <button data-do="refreshPlan" class="secondary wide">${I('rotate-ccw',17)}Check connection</button>
   ${plan.connected?'<button data-do="disconnect" class="textButton wide">Disconnect ChatGPT</button>':''}`
   return
 }
 const ready=plan?.connected,railway=plan?.railwayHost
 const label=ready?'Using ChatGPT plan':railway?'Link your ChatGPT plan':
   plan===null?'Check ChatGPT connection':'Checking ChatGPT…'
 const recent=railway?recentCode():''
 const setupCode=railway&&!(ready&&recent)?plan.check:''
 const detail=railway?(ready?'Your Mac can be off.':'Set up once on your Mac.'):''
 box.innerHTML=`<div class="note planNote ${railway?'privateNote':''}"><div><strong>${label}</strong>${detail?'<small>'+detail+'</small>':''}${testCode(setupCode)}</div>${railway?'<img src="./zest.svg" alt="">':''}</div>
 ${disconnectMessage?'<p class="small">'+esc(disconnectMessage)+'</p>':''}
 ${railway?railwayInfo(ready):''}
 ${ready?'<button data-do="close" class="primary wide">Back to Zest</button>':
 `${plan?setupSteps():'<p>Connect to your server to use chat. You can view saved meals offline.</p>'}
 <button data-do="refreshPlan" class="${railway?'primary':'secondary'} wide">${I('rotate-ccw',17)}Check connection</button>`}
 <p class="small">Messages use your plan allowance. To avoid extra charges, turn off credit use for apps in ChatGPT. ${manageUsage}</p>
 ${recent?`<section id="recentCheck" aria-label="Recent request">
 <div class="split"><div><strong>Recent request</strong>${testCode(recent)}</div>
 <button class="secondary" disabled>${I('copy',16)}Copy details</button></div>
 <div class="checkResult" role="status">Checking server…</div>
 <small>Test details exclude meal text, photos and nutrition values.</small>
 </section>`:'<p class="small">You can share a test code to troubleshoot. Zest keeps meal text, photos and nutrition values out of test logs.</p>'}
 ${ready?'<button data-do="disconnect" class="textButton wide">Disconnect ChatGPT</button>':''}`
 if(lookup&&recent)showCheck($('#recentCheck'),recent)
}
function aiSettings(refresh=true){
 sheet('ChatGPT plan','<div id="provider" class="explain" aria-live="polite"></div>',modal.open?'settings':'')
 renderPlan(!refresh)
 if(refresh)refreshPlan()
}
async function disconnect(button){
 if(disconnecting)return
 disconnecting=true
 const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),12000)
 button.disabled=true;button.textContent='Disconnecting…'
 try{
   const response=await sendJSON('/api/disconnect',{},ctl.signal)
   const result=await response.json()
   if(!response.ok||result.connected!==false)throw Error()
   disconnectMessage=result.revoked?'ChatGPT disconnected.':'Zest disconnected here. To finish, disconnect Zest in ChatGPT security settings.'
   clearTimeout(expiryTimer)
   lastCheck='';trendCheck=''
   if(plan?.privateHost)try{localStorage.removeItem(recentKey)}catch{}
   plan={connected:false,privateHost:plan?.privateHost,railwayHost:plan?.railwayHost,renewable:plan?.renewable}
   renderPlan()
 }catch{
   disconnectMessage='Couldn’t confirm disconnection. Check your ChatGPT security settings.'
   plan=null
   renderPlan()
 }finally{
   clearTimeout(timeout)
   disconnecting=false
 }
}
function exportData(){
 const url=URL.createObjectURL(new Blob([JSON.stringify(record)],{type:'application/json'}))
 const a=document.createElement('a');a.href=url;a.download='Zest-'+localDay()+'.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)
}
async function restore(file){
 if(!file)return
 try{
  if(file.size>6000000)throw Error()
  const next=JSON.parse(await file.text())
  if(!validate(next))throw Error()
  sheet('Restore diary?',`<p>This replaces your current log and goals with the ${next.entries.length} entries and goals in the file. Changes will sync to your private backup.</p>
  <p class="small">The file can reconnect photos still on your server. Photos no longer linked to entries will be removed when you sync. Deleted photos can’t be restored from this file.</p>
  <div class="split"><button class="secondary" data-do="settings">Cancel</button><button class="primary" id="replaceDiary">Restore diary</button></div>`)
  $('#replaceDiary').onclick=()=>{if(update(next,true)){show();announce('Backup restored')}}
 }catch{sheet('Couldn’t restore',`<p>Choose a valid Zest JSON backup. Your log is unchanged.</p>`,'settings')}
}
document.addEventListener('click',async ev=>{
 const button=ev.target.closest('[data-do]')
 if(!button)return
 const action=button.dataset.do
 if(['openChat','closeChat','clearChat','undoChat','chatIdea'].includes(action))return chat.handle(action,button)
 if(Object.hasOwn(names,action)){show(action);return}
 switch(action){
  case 'settings':settings();break
  case 'close':modal.close();break
  case 'today':show('diary',localDay());break
  case 'prev':show('diary',shift(day,-1));break
  case 'next':if(day<localDay())show('diary',shift(day,1));break
  case 'all':showAll();break
  case 'capture':case 'library':case 'restore':$('#'+action).click();break
  case 'removePhoto':photo=null;$('.photoRow img').removeAttribute('src');$('.photoRow').hidden=true;break
  case 'estimate':estimate();break
  case 'resetGoals':$('#goals').dataset.dirty='1';for(const k of Object.keys(defaults))$('#g-'+k).value=defaults[k];break
  case 'retrySync':
    button.disabled=true
    try{await sync.run()}finally{button.disabled=false;showBackupStatus()}
    break
  case 'serverCopy':confirmSync('server');break
  case 'deviceCopy':confirmSync('device');break
  case 'backup':exportData();break
  case 'ai':aiSettings();break
  case 'refreshPlan':
    button.disabled=true;button.textContent='Checking…'
    await refreshPlan()
    break
  case 'disconnect':disconnect(button);break
  case 'install':sheet('Add to Home Screen',`<p>In Safari, check that Private backup has finished syncing. Tap Share, then Add to Home Screen. Turn on Open as Web App if shown and tap Add.</p><p>Open Zest from the new icon, unlock with your private code and wait for the backup to load before logging.</p><p class="small">Safari and the installed app may use separate storage. Check your entries in the app before clearing either copy.</p>`,'settings');break
  case 'about':sheet('Nutrition sources',`<p>Amounts are estimates for typical foods. Check your labels, recipes and serving sizes. Soluble fiber is part of total fiber and often isn’t reported.</p><p class="small">Open a food in your meal log to see its nutrients. Chat replies include source links when available. These references can help you check estimates.</p>
 <div class="options">${Object.values(sources).map(s=>`<a href="${s.url}" target="_blank" rel="noopener noreferrer">${esc(s.label)}</a>`).join('')}</div>
 <p class="small">AI may miss foods, serving sizes or ingredients. This diary can’t measure blood cholesterol or muscle gain.</p>`,'settings');break
 }
})
document.addEventListener('change',e=>{
 const f=e.target
 if(f.id==='calendar'){if(f.value&&f.validity.valid)show('diary',f.value);else f.value=day}
 if(f.type==='file'){
  const file=f.files[0];f.value=''
  if(f.id==='restore')restore(file)
  else readPhoto(file)
 }
})
function midnight(){
 const now=localDay()
 if(lastToday!==now&&!modal.open&&!locked&&!text&&!photo&&!$('.isChat')){
   if(day===lastToday&&page==='diary')show('diary',now)
   lastToday=now
 }
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden){midnight();refreshPlan()}})
window.addEventListener('pageshow',refreshPlan)
window.addEventListener('focus',refreshPlan)
window.addEventListener('online',refreshPlan)
setInterval(midnight,60000)
window.addEventListener('storage',e=>{
 if(e.key!==storage||e.newValue==null)return
 try{
   const next=JSON.parse(e.newValue)
   if(validate(next)){record=next;corrupt=false;refreshDiary()}
 }catch{}
})
const sync=createSync({
 read:()=>corrupt?null:record,
 hasRecord:()=>localStorage.getItem(storage)!==null,
 apply:next=>{
   if(!update(next,true,true))return false
   refreshDiary()
   return true
 },
 onStatus:()=>queueMicrotask(showBackupStatus)
})
const chat=createChat({
 esc,getDay:()=>day,getRecord:()=>record,photos:sync,links:estimateLinks,notify:announce,
 save:next=>{if(!update(next))return false;refreshDiary();return true},
 checked:(check,saved)=>{
   lastCheck=validCode(check)
   if(!lastCheck)return
   try{localStorage.setItem(recentKey,lastCheck)}catch{}
   if(saved){testEvent(lastCheck,'saved');trendCheck=lastCheck}
 }
})
show()
sync.start()
refreshPlan()
if(corrupt)announce('Diary storage unavailable. Check Settings.')
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{})
