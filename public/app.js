import {foods,sources} from './foods.js'
import {icon as I} from './icons.js'
import {mealNames,metrics,defaults,localDay,dateOf,shift,unit,totals,fmt,display,validate} from './data.js'
import {renderTrends} from './trends.js'
import {createSync} from './sync.js'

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
let page='diary',day=localDay(),lastToday=day,photo=null,text='',locked=false,whichMeal=null,request=null
let review=[],reviewDate,reviewMeal,editing=null,editSnapshot='',reviewEvidence=null,reviewWarning='',toastTimer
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
 if(!text&&!photo)whichMeal=null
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
 <div class="photoRow" ${!photo?'hidden':''}><img alt="Selected meal"><button data-do="removePhoto" aria-label="Remove photo">${I('x',18)}</button></div>
 <textarea rows="2" aria-label="Describe your meal" id="description" maxlength="700" placeholder="What did you eat?">${esc(text)}</textarea>
 <div class="composerActions">
 <div class="addTools">${btn('capture','camera','Take a photo','tool')}${btn('library','image','Choose a photo','tool')}
 <div class="pipe"></div><button class="lookup" data-do="browse">${I('search',19)}<span>Foods</span></button></div>
 <button class="primary estimate" data-do="estimate">${I('sparkles',19)}Estimate</button>
 </div>
 <div id="planStatus" aria-live="polite"></div>
 <div class="status" role="status"></div>
 </section>`
}
function mealCards(rows){
 return `<section class="meals">
 <div class="sectionHead"><h2>Meal log</h2><button class="textButton" data-do="manual">${I('pen-line',17)}Add manually</button></div>
 <div class="mealList">
 ${mealNames.map((m,i)=>{
    const list=rows.filter(x=>x.meal===m),t=totals(list)
    return `<div class="meal card">
    <button class="mealHead" data-do="add" data-i="${i}" aria-label="Add to ${m}">
    <span class="art art${i}"></span>
    <span class="mealName"><strong>${m}</strong><span>${fmt(t.kcal,'kcal')} kcal${list.length?' · '+fmt(t.protein)+' g protein':''}</span></span>
    <span class="addRound">${I('plus',21)}</span></button>
    ${list.map(x=>`<button class="entry" data-do="edit" data-id="${x.id}"><span>${esc(x.food.name)}<small>${fmt(x.grams)} g · ${fmt(totals([x]).kcal,'kcal')} kcal${x.photoId?' '+I('image',15):''}</small></span>${I('pencil',16)}</button>`).join('')}
    </div>`
 }).join('')}</div></section>`
}
function diary(){
 const rows=todayEntries()
 root.innerHTML=dateControls()+`<div class="dashboard">${summary(totals(rows))}${composer()}${mealCards(rows)}</div>`
 renderPlan()
 const f=$('#description')
 f.addEventListener('input',()=>{text=f.value;f.style.height='auto';f.style.height=Math.min(f.scrollHeight+1,138)+'px'})
 f.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();estimate()}})
 if(photo) $('.photoRow img').src=photo
}
// Keep the live composer, its selection and any open review or form intact.
function refreshDiary(){
 if(page==='diary'){
   const rows=todayEntries()
   $('.overview').outerHTML=summary(totals(rows))
   $('.meals').outerHTML=mealCards(rows)
   if(locked)busy(true)
   if(editing&&$('#savedPhoto')&&record.entries.find(x=>x.id===editing)?.photoId!==$('#savedPhoto').dataset.photo)$('#savedPhoto').remove()
 }else if(page==='trends')renderTrends(root,{...record,day,openDiary:d=>show('diary',d)})
 else if(page==='goals'&&!$('#goals')?.dataset.dirty&&!$('#goals')?.contains(document.activeElement))goals()
}
function nutrientTable(items,goal=false){
 const t=totals(items)
 return `<div class="table">${Object.keys(metrics).map(k=>`<div><span>${metrics[k]}</span><span><b>${display(t,k)} ${unit(k)}</b>${goal&&record.goals[k]?`<small>${k==='sat'?'Limit':'Goal'} ${fmt(record.goals[k])} ${unit(k)}</small>`:''}</span></div>`).join('')}</div>${incomplete(t)}`
}
function contributors(){
 const key=$('#byKey').value
 const rows=todayEntries().map(x=>({x,amount:x.food[key]==null?null:x.food[key]*x.grams/x.food.grams}))
 rows.sort((a,b)=>(b.amount??-1)-(a.amount??-1))
 $('#breakdown').innerHTML=rows.map(({x,amount})=>'<div><span>'+esc(x.food.name)+'<small>'+x.meal+' · '+fmt(x.grams)+' g</small></span><b>'+(amount===null?'Unknown':fmt(amount,key)+' '+unit(key))+'</b></div>').join('')
}
function showAll(){
 sheet('Daily nutrition',`<p class="small">${labelFor(day)}</p>${nutrientTable(todayEntries(),true)}

 <p class="small">Soluble fiber is part of total fiber. Saturated fat is part of total fat. All values are estimates.</p>
 ${todayEntries().length?`<label>Breakdown by food<select id="byKey">${['sat','soluble','protein','fiber','kcal','carbs','fat'].map(k=>`<option value="${k}">${metrics[k]}</option>`).join('')}</select></label><div class="table" id="breakdown"></div>`:''}
 <button data-do="goals" class="secondary wide">Edit goals</button>`)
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
function choices(sel){
 return mealNames.map(m=>`<option ${m===sel?'selected':''}>${m}</option>`).join('')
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
// Citations belong to this review only. Never attach them to a saved food.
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
function modelName(model,otherwise=model){
 return model==='gpt-6.3-astra'?'GPT-6.3 Astra':otherwise
}
function startReview(data,submittedPhoto,meal=null,warning=''){
 reviewEvidence={
   photo:submittedPhoto,
   method:modelName(data.model,data.method),
   detail:estimateFeatures(data),
   links:data.webSearch===true?estimateLinks(data.sources):''
 }
 editing=null;review=data.items;reviewDate=day;reviewMeal=meal||whichMeal||guessMeal();reviewWarning=warning
 reviewSheet()
}
function busy(active){
 locked=active
 $('.settings').disabled=active
 if(!$('.compose'))return
 for(const el of document.querySelectorAll('.compose button:not(.estimate),.compose textarea,.mealHead,.entry,[data-do="manual"],[data-do="all"]'))el.disabled=active
 $('.estimate').innerHTML=active?'<span class="spinner"></span>Cancel':I('sparkles',19)+'Estimate'
}
async function estimate(){
 if(locked){request?.abort();return}
 if(!text.trim()&&!photo){status('Describe a meal or add a photo to estimate it.');$('#description').focus();return}
 if(text.length>700)return status('Use up to 700 characters for a meal description.',true)
 const ctl=request=new AbortController(),timeout=setTimeout(()=>ctl.abort('timeout'),285000)
 busy(true);status('Checking your ChatGPT connection…')
 let slow
 try{
   // Verify the server and plan before sharing a description or photo.
   await refreshPlan()
   if(ctl.signal.aborted)return status('')
   if(disconnecting||!plan?.connected){status('Your meal hasn’t been sent.');aiSettings(false);return}
   status('ChatGPT is estimating foods and portions…')
   slow=setTimeout(()=>status('Still estimating. A web lookup can take a few minutes. Keep Zest open or tap Cancel.'),15000)
   const submittedPhoto=photo
   const response=await sendJSON('/api/estimate',{text,image:submittedPhoto,provider:'plan'},ctl.signal)
   const data=await response.json()
   lastCheck=validCode(data.check)
   // Keep one opaque lookup code separate from the diary and all exports.
   if(plan?.privateHost&&lastCheck)try{localStorage.setItem(recentKey,lastCheck)}catch{}
   const code=lastCheck?' Test code '+lastCheck:''
   if(!response.ok){status((data.error||'Couldn’t complete the estimate.')+code,true);refreshPlan();return}
   if(!data.model||!data.method?.startsWith('ChatGPT'))return status('Couldn’t verify the ChatGPT result.'+code,true)
   if(!data.items?.length){status('No matching foods. Add portion details and try again.'+code,true);return}
   status('')
   startReview(data,submittedPhoto,mealFromText(),data.unknown?.length?'Couldn’t include '+data.unknown.join(', ')+'. Add missing foods before saving.':'')
 }catch(e){
   if(ctl.signal.reason==='timeout')status('The estimate timed out. Nothing was logged. Check your plan usage before retrying.',true)
   else if(ctl.signal.aborted)status('')
   else status('Couldn’t reach ChatGPT. Check your connection and try again.',true)
 }finally{
    clearTimeout(timeout);clearTimeout(slow);request=null;busy(false)
 }
}

// Build and review a meal without touching the diary until the save action.
function reviewSheet(){
 const t=totals(review),evidence=reviewEvidence
 const savedId=editing&&record.entries.find(x=>x.id===editing)?.photoId
 sheet(editing?'Edit food':evidence?'Review estimate':'Review meal',`
 <div class="cols">
 <label>Meal<select id="mealType">${choices(reviewMeal)}</select></label>
 <label>Date<input type="date" id="mealDate" value="${reviewDate}" min="2000-01-01" max="${localDay()}"></label>
 </div>
 ${evidence?`<div class="note checkNote">
 <div class="estimateSummary">${evidence.photo?'<img alt="Meal to review" src="'+evidence.photo+'">':''}
 <div><strong>${esc(evidence.method)}</strong>${evidence.detail?`<small>${evidence.detail}</small>`:'<br>'}Check portions and add any missing oils or sauces.${testCode(lastCheck)}</div></div>
 ${evidence.links}${evidence.photo?'<small class="photoNotice">Logging this meal saves its photo to your private backup.</small>':''}</div>`:''}
 ${savedId?`<details id="savedPhoto" data-photo="${savedId}"><summary>${I('image',18)}Meal photo ${I('chevron-down',16)}</summary>
 <div class="shotView" role="status"></div><button class="textButton" data-do="deletePhoto">Remove photo</button></details>`:''}
 ${reviewWarning?`<p class="warn small">${esc(reviewWarning)}</p>`:''}
 <div class="reviewList">${review.map(({food:f,grams},i)=>`<div>
 <button class="revItem" data-do="adjust" data-i="${i}">
 <span><strong>${esc(f.name)}</strong><small>${fmt(grams)} g · ${fmt(grams*f.kcal/f.grams,'kcal')} kcal${f.source==='ai'?' · AI nutrients':''}</small></span>${I('pencil',17)}
 </button>${!editing?btn('drop','x','Remove '+esc(f.name),'plainIcon','data-i="'+i+'"',18):''}</div>`).join('')}</div>
 ${!editing?'<div class="split"><button data-do="more" class="textButton">'+I('plus',18)+'Add food</button><button data-do="moreManual" class="textButton">Custom food</button></div>':''}
 ${review.length?nutrientTable(review):'<p class="small">Add a food to continue.</p>'}
 <div class="sticky"><button class="wide primary" data-do="save" ${!review.length?'disabled':''}>${I('check',20)}${editing?'Save changes':'Log '+reviewMeal.toLowerCase()} · ${fmt(t.kcal,'kcal')} kcal</button></div>
 ${editing?'<button class="danger wide" data-do="delete">'+I('trash-2',18)+'Delete food</button>':''}`)
 $('#mealType').onchange=e=>{reviewMeal=e.target.value;reviewSheet()}
 $('#mealDate').onchange=e=>{if(e.target.value&&e.target.validity.valid)reviewDate=e.target.value;else e.target.value=reviewDate}
 if(savedId)$('#savedPhoto').ontoggle=e=>loadPhoto(e.currentTarget,savedId)
}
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
   if(box.isConnected)view.textContent='Photo unavailable. Check your connection or backup, then reopen the photo.'
 }finally{delete view.dataset.loading}
}
function editIsCurrent(){
 if(!editing||JSON.stringify(record.entries.find(x=>x.id===editing))===editSnapshot)return true
 announce('This food changed elsewhere. Reopen it to see the latest entry.')
 return false
}
function removePhoto(){
 if(!editing||!editIsCurrent())return
 const id=$('#savedPhoto')?.dataset.photo
 if(!id)return
 const count=record.entries.filter(x=>x.photoId===id).length
 sheet('Remove meal photo?',`<p>This removes the shared photo from your private backup and ${count===1?'this entry':'all '+count+' linked entries'} when Zest syncs. The food and nutrient values stay in your diary.</p>
 <div class="split"><button class="secondary" data-do="review">Cancel</button><button class="danger" id="removeSavedPhoto">Remove photo</button></div>`)
 $('#removeSavedPhoto').onclick=()=>{
   if(!editIsCurrent())return
   const entries=record.entries.map(x=>{
     if(x.photoId!==id)return x
     const {photoId,...entry}=x
     return entry
   })
   if(!update({...record,entries}))return
   editSnapshot=JSON.stringify(entries.find(x=>x.id===editing))
   refreshDiary();reviewSheet();announce('Photo removed')
 }
}
function saveReview(){
 if(!review.length||!$('#mealDate').reportValidity()||!editIsCurrent())return
 const submittedPhoto=!editing&&reviewEvidence?.photo
 const photoId=editing?record.entries.find(x=>x.id===editing)?.photoId:submittedPhoto?crypto.randomUUID():null
 const entries=record.entries.filter(x=>x.id!==editing)
 for(const {food,grams} of review){
  entries.push({food,grams,id:editing||crypto.randomUUID(),date:reviewDate,meal:reviewMeal,...(photoId?{photoId}:{})})
 }
 if(!update({...record,entries}))return
 if(submittedPhoto)sync.queuePhoto(photoId,submittedPhoto)
 if(reviewEvidence){
   text='';photo=null
   if(lastCheck){testEvent(lastCheck,'saved');trendCheck=lastCheck}
 }
 whichMeal=null
 show('diary',reviewDate,false);announce(editing?'Changes saved':reviewMeal+' logged')
 if(reviewEvidence&&lastCheck)status('Test code '+lastCheck+' · Open Trends to see your updated totals.')
 reviewEvidence=null
}
function startManual(meal,mode='library'){
 editing=null;review=[];reviewMeal=meal||guessMeal();reviewDate=day;reviewEvidence=null;reviewWarning=''
 if(mode==='library')browse()
 else formFood()
}
function browse(){
 sheet('Find a food',`<div class="search">${I('search',20)}<input type="search" id="query" autocomplete="off" placeholder="Search foods" aria-label="Search foods"></div>
 <div class="split"><span class="small">${reviewMeal}</span><button class="textButton" data-do="newFood">${I('plus',18)}Custom food</button></div>
 <div class="results"></div>`,review.length?'review':'')
 const featured=['oats','yogurt','egg','chicken','salmon','apple','beans','banana','avocado','lentils']
 const recent=record.entries.slice().reverse().map(e=>e.food)
 const all=[...recent,...featured.map(id=>foods.find(f=>f.id===id)),...foods].filter(Boolean)
 const catalog=[...new Map(all.map(f=>[JSON.stringify(f),f])).values()]
 const updateList=()=>{
   const q=$('#query').value.trim().toLowerCase(),terms=q.split(/\s+/)
   const matches=catalog.filter(f=>terms.every(term=>[f.name,f.id,f.group,f.portion].join(' ').toLowerCase().replaceAll('-',' ').includes(term)))
   $('.results').innerHTML=matches.map(f=>`<button class="pickFood" data-food="${catalog.indexOf(f)}"><span><strong>${esc(f.name)}</strong><small>${f.portion?esc(f.portion)+' · ':''}${fmt(f.grams)} g · ${fmt(f.kcal,'kcal')} kcal</small></span>${I('plus',19)}</button>`).join('')||'<p class="small">No match. You can create a custom food above.</p>'
 }
 $('#query').oninput=updateList;updateList()
 $('.results').onclick=e=>{
   const el=e.target.closest('[data-food]')
   if(el)portion({food:catalog[Number(el.dataset.food)],grams:catalog[Number(el.dataset.food)].grams})
 }
}
function sourceInfo(f){
 const link=(url,name)=>`<a href="${url}" target="_blank" rel="noopener noreferrer">${esc(name)}</a>`
 if(f.source==='ai'||f.source==='chatgpt')return (f.source==='chatgpt'?'ChatGPT':'AI')+' nutrient estimate. Check the package if available.'
 if(!Number.isInteger(f.fdcId))return 'Custom nutritional values'
 let source=link('https://fdc.nal.usda.gov/food-details/'+f.fdcId+'/nutrients','USDA FoodData Central')
 if(f.source!=='usda'&&Object.hasOwn(sources,f.source))source+=' · Soluble fiber from '+link(sources[f.source].url,sources[f.source].label)
 return source
}
let currentPortion
function portion({food,grams},idx=-1){
 currentPortion={food,grams,idx}
 const count=grams/food.grams
 sheet('Portion size',`<h3>${esc(food.name)}</h3><p class="small">1 serving = ${food.portion?esc(food.portion)+' · ':''}${fmt(food.grams)} g</p>
 <div class="cols"><label>Servings<input type="number" id="servings" inputmode="decimal" min="0.001" step="any" value="${Number(count.toFixed(3))}"></label><label>Grams<input type="number" id="mass" inputmode="decimal" required min="0.01" max="10000" step="any" value="${grams}"></label></div>
 <div class="portionShortcuts">${[.5,1,1.5,2].map(n=>`<button data-n="${n}">${n}×</button>`).join('')}</div>
 <div id="portionTable"></div>
 <p class="small">${sourceInfo(food)}</p>
 <button data-do="override" class="textButton">${I('pencil',16)}Edit nutritional values</button>
 <div class="sticky"><button class="primary wide" id="portionNext">${idx>=0?'Update portion':'Add to meal'}</button></div>`,idx>=0?'review':'browse')
 const mass=$('#mass'),serv=$('#servings')
 const sync=()=>{
  currentPortion.grams=Number(mass.value)
  $('#portionTable').innerHTML=mass.validity.valid?nutrientTable([currentPortion]):'<p class="warn small">Enter a portion between 0.01 and 10,000 g.</p>'
 }
 mass.oninput=()=>{serv.value=Number((Number(mass.value)/food.grams).toFixed(3));sync()}
 serv.oninput=()=>{mass.value=Number((Number(serv.value)*food.grams).toFixed(3));sync()}
 for(const btn of document.querySelectorAll('[data-n]'))btn.onclick=()=>{serv.value=btn.dataset.n;serv.oninput()}
 sync()
 $('#portionNext').onclick=()=>{
  if(mass.reportValidity()){put({food,grams:Number(mass.value)},idx)}
 }
}
function put(item,i){
 if(i<0)review.push(item)
 else review[i]=item
 reviewSheet()
}
function formFood(base=null,back=null){
 const t=base?totals([base]):{},idx=base?.idx??-1
 sheet('Custom food',`<form id="custom">
 <label>Food name<input required name="name" maxlength="100" placeholder="e.g. Protein shake" value="${esc(base?.food.name)}"></label>
 <p class="small">Enter values for the portion you ate. Leave soluble fiber blank if it isn’t listed.</p>
 <div class="cols">${['grams',...Object.keys(metrics)].map(k=>{
 const v=k==='grams'?base?.grams:k==='soluble'&&t.missing?null:t[k]
 return `<label>${k==='grams'?'Weight (g)':metrics[k]+' ('+unit(k)+')'}<input type="number" inputmode="decimal" step="any" min="${k==='grams'?0.01:0}" max="${k==='kcal'?100000:10000}" ${k==='soluble'?'placeholder="Unknown"':'required'} name="${k}" value="${v==null?'':Number(v.toFixed(2))}"></label>`
 }).join('')}</div><p class="small warn" role="alert"></p>
 <button class="primary wide">Review food</button></form>`,back??(review.length?'review':''))
 $('#custom').onsubmit=e=>{
  e.preventDefault()
  const form=new FormData(e.target)
  const food={source:'manual',name:form.get('name').trim(),grams:Number(form.get('grams'))}
  for(const k of Object.keys(metrics))food[k]=form.get(k)===''?null:Number(form.get(k))
  const fail=s=>$('#custom [role=alert]').textContent=s
  if(!food.name)return fail('Enter a food name.')
  if(food.soluble>food.fiber||food.fiber>food.carbs)return fail('Soluble fiber is part of total fiber, which is part of carbohydrates. Check those three values.')
  if(food.sat>food.fat)return fail('Saturated fat can’t exceed total fat.')
  put({food,grams:food.grams},idx)
 }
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
 const estimateInfo=plan?.railwayHost?'Your personal Railway server sends each meal you submit to OpenAI. Food queries may go to web search providers.':
   plan?.macHost?'Estimates go through your private Railway service to your Mac, then to OpenAI.':
   'Estimate sends your meal description and photo to OpenAI using your connected ChatGPT plan.'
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
 </div>
 <div class="note">Zest backs up your logged foods, goals and saved meal photos to your private server. Exports include entries and goals, without the photos.</div>
 <p class="small">${estimateInfo} Only foods you confirm go into your diary.</p>`)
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
       privateHost:['private','mac','railway'].includes(config.host),macHost:config.host==='mac',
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
 PLAN_REQUEST:'Request received',PLAN_COMPLETED:'Estimate ready',SAVED:'Saved',TRENDS:'Trends opened',
 PLAN_DISABLED:'Reconnect ChatGPT',INVALID_INPUT:'Check the meal input',PLAN_INELIGIBLE:'Plan unavailable',
 PLAN_LIMIT:'Plan limit reached',MODEL_UNAVAILABLE:'Model unavailable',NO_FOOD:'No foods found',
 SEARCH_UNAVAILABLE:'Web search unavailable',MAX_UNAVAILABLE:'Max reasoning unavailable',
 TEMPORARY:'Temporarily unavailable',UNKNOWN:'Estimate failed',BUSY:'Server busy',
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
function setupSteps(privateHost){
 if(plan?.railwayHost)return `<ol class="connectSteps macSteps">
 <li><strong>Open Zest Link.app on your Mac</strong><span>Enter your private Zest code and confirm this server address.</span><span class="pairOrigin">${esc(location.origin)}</span></li>
 <li><strong>Sign in with ChatGPT</strong><span>Choose your Pro account and approve <b>Use your ChatGPT plan</b>.</span></li>
 <li><strong>Allow automatic renewal</strong><span>Approve access for your personal Railway server, then check the connection below. Your Mac can be off after setup.</span></li>
 </ol>`
 if(plan?.macHost)return `<ol class="connectSteps macSteps">
 <li><strong>Open Zest Connect on your Mac</strong><span>In Zest Connect.app, use the same login code as this diary and check the website address.</span><span class="pairOrigin">${esc(location.origin)}</span></li>
 <li><strong>Connect ChatGPT</strong><span>Choose your Pro account, check your allowance and approve <b>Use your ChatGPT plan</b> if offered.</span></li>
 <li><strong>Check the connection here</strong><span>Keep your Mac awake and online with Zest Connect running for estimates. Manual logging works without it.</span></li>
 </ol>`
 if(privateHost)return `<ol class="connectSteps macSteps">
 <li><strong>Open Zest Setup.app on your Mac</strong><span>Use the same private server as your iPhone diary.</span></li>
 <li><strong>Connect your ChatGPT plan</strong><span>Choose your Pro account. Approve <b>Use your ChatGPT plan</b> if offered, then finish setup on your Mac.</span></li>
 <li><strong>Return to Zest on your iPhone</strong><span>Check the connection below and try a meal.</span></li>
 </ol>`
 return `<p>Zest needs your ChatGPT plan for every estimate. Set it up on the Cloud computer running Zest.</p>
 <ol class="connectSteps">
 <li>Open <b>http://127.0.0.1:38165</b> in the Cloud desktop browser. This address works only there.</li>
 <li>Choose <strong>Continue with ChatGPT</strong>. Sign in to your Pro account and approve <strong>Use your ChatGPT plan</strong> if offered.</li>
 <li>Confirm your account and usage settings with the checkbox, then choose <strong>Enable Zest on my phone</strong>.</li>
 <li>Return here and check the connection. You can then estimate meals for up to an hour.</li>
 </ol>`
}
function railwayInfo(ready){
 const stamp=plan.renewedAt
 const renewed=ready&&Number.isSafeInteger(stamp)&&stamp>=1e12&&stamp<=Date.now()+300000
 const when=renewed?new Date(stamp).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):''
 return `${ready?`<div class="renewalInfo">Your server renews access when an estimate needs it. After about 30 days without a renewal, sign in again with Zest Link on your Mac.
 ${renewed?`<small>${I('circle-check',15)}Last automatic renewal · ${esc(when)}</small>`:''}</div>`:''}
 <p class="small">Estimate sends your text and photo through your personal Railway server to OpenAI. Food queries may go to web search providers. Zest backs up confirmed entries and their photos separately. Estimates stop if your plan is unavailable.</p>`
}
function renderPlan(lookup=false){
 const bar=$('#planStatus')
 const box=$('#provider')
 if(plan?.needsUnlock){
   if(bar)bar.innerHTML=`<button data-do="ai">${I('info',16)}Unlock Zest${I('chevron-right',15)}</button>`
   if(box)box.innerHTML=`<p>Enter your Zest login code to use estimates again. You can still log meals manually on this device.</p>
   ${text||photo?'<p class="small">Unlocking reloads the diary. Your unsaved meal description or photo will be cleared.</p>':''}
   <a class="primary wide unlockZest" href="/unlock">Unlock Zest</a>`
   return
 }
 const ready=plan?.connected,privateHost=plan?.privateHost,mac=plan?.macHost,railway=plan?.railwayHost
 const label=ready?'Using ChatGPT plan':railway?'Link your ChatGPT plan':mac?'Open Zest Connect on your Mac':privateHost?'Connect ChatGPT on your Mac':plan?'Connect ChatGPT on your Cloud desktop':
   plan===null?'Check ChatGPT connection':'Checking ChatGPT…'
 if(bar)bar.innerHTML=`<button data-do="ai" ${locked?'disabled':''}>${I(ready?'circle-check':'info',16)}${label}${ready?'':I('chevron-right',15)}</button>${ready?manageUsage:''}`
 if(!box)return
 const until=ready&&!privateHost&&Number.isFinite(plan.expiresAt)?' until '+new Date(plan.expiresAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):''
 const recent=privateHost?recentCode():''
 const setupCode=privateHost?(ready&&recent?'':plan.check):(ready&&lastCheck?lastCheck:plan?.check)
 const detail=railway?(ready?'Your Mac can be off.':'Set up once on your Mac.') :
   mac?(ready?'Keep your Mac awake with Zest Connect running.':'Your ChatGPT sign-in stays on your Mac.'):
   privateHost?(ready&&plan.renewable?'Your private server renews access automatically.':'Estimates use only your ChatGPT plan.'):''
 box.innerHTML=`<div class="note planNote ${privateHost?'privateNote':''}"><div><strong>${label}${until}</strong>${detail?'<small>'+detail+'</small>':''}${testCode(setupCode)}</div>${privateHost?'<img src="./zest.svg" alt="">':''}</div>
 ${disconnectMessage?'<p class="small">'+esc(disconnectMessage)+'</p>':''}
 ${mac?'<p>Estimate sends the current meal through your private Railway service to your Mac, then to OpenAI. Estimates stop if your plan is unavailable.</p>':''}
 ${railway?railwayInfo(ready):''}
 ${ready&&!mac&&!railway?'<p>Tap Estimate to send the current description and photo to OpenAI. If your plan is unavailable, estimates stop.</p>':''}
 ${ready?'<button data-do="close" class="primary wide">Back to Zest</button>':
 `${plan?setupSteps(privateHost):'<p>Zest needs a connection to your server for estimates. You can still log meals manually while offline.</p>'}
 <button data-do="refreshPlan" class="${privateHost?'primary':'secondary'} wide">${I('rotate-ccw',17)}Check connection</button>`}
 <p class="small">Estimates use your plan allowance. To avoid extra charges, turn off credit use for apps in ChatGPT. ${manageUsage}</p>
 ${recent?`<section id="recentCheck" aria-label="Recent estimate">
 <div class="split"><div><strong>Recent estimate</strong>${testCode(recent)}</div>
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
   plan={connected:false,privateHost:plan?.privateHost,macHost:plan?.macHost,railwayHost:plan?.railwayHost}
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
 const action=button.dataset.do,idx=Number(button.dataset.i)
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
  case 'add':{
    whichMeal=mealNames[idx]
    sheet('Add to '+whichMeal.toLowerCase(),`<div class="options">
    <button data-do="typeHere">${I('sparkles')}Describe a meal</button>
    <button data-do="cameraHere">${I('camera')}Take a photo</button>
    <button data-do="photoHere">${I('image')}Choose a photo</button>
    <button data-do="forMeal">${I('search')}Search foods</button>
    <button data-do="customMeal">${I('pen-line')}Add manually</button>
    </div>`);break
  }
  case 'cameraHere':case 'photoHere':case 'typeHere':
    modal.close();$('.compose').scrollIntoView({block:'center'})
    if(action==='typeHere')$('#description').focus()
    else $(action==='cameraHere'?'#capture':'#library').click()
    status('Adding to '+whichMeal.toLowerCase());break
  case 'forMeal':case 'customMeal':startManual(whichMeal,action==='forMeal'?'library':'custom');break
  case 'manual':startManual(whichMeal,'custom');break
  case 'browse':if(modal.open)browse();else startManual(whichMeal);break
  case 'more':browse();break
  case 'newFood':formFood(null,'browse');break
  case 'moreManual':formFood();break
  case 'override':if($('#mass').reportValidity())formFood(currentPortion,'portion');break
  case 'portion':portion(currentPortion,currentPortion.idx);break
  case 'adjust':portion(review[idx],idx);break
  case 'review':reviewSheet();break
  case 'drop':review.splice(idx,1);reviewSheet();break
  case 'edit':{
    const row=record.entries.find(x=>x.id===button.dataset.id)
    if(!row)return
    editSnapshot=JSON.stringify(row)
    editing=row.id;review=[{food:row.food,grams:row.grams}];reviewMeal=row.meal;reviewDate=row.date;reviewEvidence=null;reviewWarning='';reviewSheet();break
  }
  case 'save':saveReview();break
  case 'deletePhoto':removePhoto();break
  case 'delete':sheet('Delete food?',`<p>Remove ${esc(review[0].food.name)} from your diary?</p><div class="split"><button class="secondary" data-do="review">Cancel</button><button class="danger" data-do="confirmDelete">Delete</button></div>`);break
  case 'confirmDelete':if(editIsCurrent()&&update({...record,entries:record.entries.filter(e=>e.id!==editing)})){show('diary',day,false);announce('Food deleted')}break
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
  case 'about':sheet('Nutrition sources',`<p>Amounts are estimates for typical foods. Check your labels, recipes and serving sizes. Soluble fiber is part of total fiber and often isn’t reported.</p><p class="small">Base values use USDA FoodData Central. Additional sources help estimate soluble fiber. Tap a food and edit its portion for the source.</p>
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
 if(lastToday!==now&&!modal.open&&!locked&&!text&&!photo){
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
show()
sync.start()
refreshPlan()
if(corrupt)announce('Diary storage unavailable. Check Settings.')
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{})
