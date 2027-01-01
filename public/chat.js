import {icon as I} from './icons.js'
import {defaults,localDay} from './data.js'
import {contextEntries,validateContext,applyChanges,sameDay,undoChanges,readChat} from './chat-data.js'
import {markdown} from './markdown.js'

const $=s=>document.querySelector(s)
const stages={
  diary:'Reading your diary',model:'Connecting to ChatGPT',thinking:'Thinking',
  search:'Searching the web',reading:'Web search complete',writing:'Writing reply',checking:'Checking the response',
  photos:'Preparing photo recovery',saving:'Updating your diary'
}
const opened='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a9 9 0 0 1-9 9 11 11 0 0 1-4.1-.85L3 21l1.3-5A9 9 0 1 1 21 11.5Z"/></svg>'
const arrow='<svg width="23" height="23" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.25" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>'
const stop='<svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="12" height="12" rx="2"/></svg>'
const summary=actions=>['add','update','delete'].map((op,i)=>{
  const count=actions.filter(a=>a.op===op).length
  return count?count+' '+['added','updated','deleted'][i]:''
}).filter(Boolean).join(' · ')
const bottom=el=>{if(el)el.scrollTop=el.scrollHeight}
const nearEnd=el=>el&&el.scrollHeight-el.scrollTop-el.clientHeight<62
const duration=s=>s<60?s+'s':Math.floor(s/60)+'m '+s%60+'s'
const elapsed=t=>Math.max(0,Math.floor((Date.now()-t.started)/1000))

// Only the current tab holds the conversation. Use a fresh snapshot on every turn.
export function createChat({esc,getDay,getRecord,save,photos,links,notify,checked}){
  let date,turns=[],expanded=false,running=null,undo=null
  function reset(){
    date=getDay()
    turns=[];undo=null;running=null;expanded=false
  }
  function shell(){
    if(date!==getDay())reset()
    return `<section class="chatWindow" aria-label="Diary chat" hidden>
      <div class="chatTop"><strong>Diary chat</strong>
      <button type="button" data-do="clearChat" class="plainIcon" aria-label="New chat" title="New chat">${I('notebook-pen',19)}</button>
      <button type="button" data-do="closeChat" class="plainIcon" aria-label="Collapse chat">${I('chevron-down',20)}</button></div>
      <div class="chatScroll" tabindex="0" role="log" aria-label="Messages"></div>
    </section>`
  }
  function actions(){
    return `<div class="chatActions"><button class="openChat" data-do="openChat">${opened}Chat</button>
      <button class="primary estimate" data-do="estimate" aria-label="Send message" title="Send message">${arrow}</button></div>`
  }
  function state(active){
    const send=$('.estimate')
    if(!send)return
    send.innerHTML=active?stop:arrow
    send.title=active?'Stop response':'Send message'
    send.setAttribute('aria-label',send.title)
    send.classList.toggle('stop',active)
    for(const b of document.querySelectorAll('.chatWindow button'))b.disabled=active
  }
  function stepList(t){
    const active=t===running
    const working=active&&!t.firstWord
    const label=working?stages[t.steps.at(-1)]:'Worked for '+duration(t.firstWord||t.elapsed)
    const heading=working&&t.summary?t.summary.split('\n\n').at(-1).split('\n')[0].replace(/[*_#`]/g,'').trim():''
    return `<summary class="${working?'thinking':''}"><span class="stepName" ${working?'role="status"':''}>${label}</span>
      ${working?`<span class="chatClock">${duration(elapsed(t))}</span>`:''}${I('chevron-right',14)}
      ${heading?'<span class="stepPreview">'+esc(heading)+'</span>':''}</summary>
      <div class="chatTrail"><ol>${t.steps.map((s,i)=>`<li>${active&&i===t.steps.length-1?'<span class="chatPulse"></span>':I('check',14)}${stages[s]}</li>`).join('')}</ol>
      ${t.summary?'<div class="chatMarkdown chatReason">'+markdown(t.summary)+'</div>':''}</div>`
  }
  function renderTurn(t){
    const active=t===running
    const receipt=t.undone?'Changes undone':t.receipt
    return `<article class="chatTurn">
      <div class="question">${t.image?'<img alt="Meal sent" src="'+t.image+'">':''}
      ${t.text?'<p dir="auto">'+esc(t.text)+'</p>':t.image?'':'<p>Meal photo</p>'}</div>
      <div class="response${active?' responding':''}">
        <details class="chatSteps">${stepList(t)}</details>
        <div class="chatMarkdown" dir="auto">${markdown(t.reply)}</div>
        ${t.links||''}
        ${receipt?`<div class="chatReceipt">${I('circle-check',16)}<span>${esc(receipt)}</span>
        ${undo?.turn===t&&!running?'<button data-do="undoChat">'+I('rotate-ccw',14)+'Undo</button>':''}</div>`:''}
      </div></article>`
  }
  function draw(){
    const area=$('.chatWindow'),field=$('#description')
    if(!area)return
    area.hidden=!expanded
    $('.compose').classList.toggle('isChat',expanded)
    $('.openChat').hidden=expanded
    $('.openChat').innerHTML=opened+(turns.length?'Resume':'Chat')
    field.placeholder=expanded?'Message Zest…':'Log a meal or ask about your diary…'
    if(!expanded)return
    const log=$('.chatScroll')
    log.innerHTML=turns.length?turns.map(renderTurn).join(''):
      `<div class="chatPrompts">
      <button data-do="chatIdea">How much protein have I had?</button>
      <button data-do="chatIdea">Which foods added the most saturated fat?</button>
      <button data-do="chatIdea">Suggest a high-fiber snack</button></div>`
    $('[data-do=clearChat]').hidden=!turns.length
    bottom(log)
  }
  function scrollToInput(){
    const box=$('.compose')
    if(!box||!expanded)return
    const frame=box.getBoundingClientRect()
    const height=window.visualViewport?.height||innerHeight
    if(frame.bottom>height-(innerWidth<=800?78:14)||frame.top<0)box.scrollIntoView({block:'center'})
  }
  function handle(action,button){
    if(running)return
    if(action==='openChat'){expanded=true;draw();scrollToInput();return}
    if(action==='closeChat'){expanded=false;draw();return}
    if(action==='clearChat'){reset();expanded=true;draw();$('#description').focus();return}
    if(action==='chatIdea'){
      const f=$('#description')
      f.value=button.textContent
      f.dispatchEvent(new Event('input'))
      f.focus()
      return
    }
    if(action==='undoChat'&&undo){
      const {before,after,removed,turn}=undo
      try{
        const next=undoChanges(getRecord(),date,after,before)
        if(!save(next))return
        for(const [id,image] of removed)photos.queuePhoto(id,image)
        turn.undone=true
        undo=null
        draw()
      }catch{
        notify('This day changed since the last message. Undo would overwrite those changes.')
      }
    }
  }
  function progress(t,event){
    if(t!==running)return
    if(event.type==='status'){
      if(!Object.hasOwn(stages,event.stage)||t.steps.at(-1)===event.stage)return
      if(t.steps.length<32)t.steps.push(event.stage)
      t.stepsChanged=true
    }else if(event.type==='summary'){t.summary+=event.text;t.stepsChanged=true}
    else if(event.type==='delta'){
      if(!t.firstWord){
        t.firstWord=Math.max(1,elapsed(t))
        t.steps.push('writing')
        t.stepsChanged=true
        const steps=$('.responding .chatSteps')
        if(steps)steps.open=false
      }
      t.reply+=event.text
    }
    if(t.frame)return
    t.frame=requestAnimationFrame(()=>{
      t.frame=0
      if(t!==running||date!==getDay())return
      const log=$('.chatScroll'),response=$('.responding')
      if(!response)return
      const follow=nearEnd(log)
      if(t.stepsChanged){
        response.querySelector('.chatSteps').innerHTML=stepList(t)
        t.stepsChanged=false
      }
      response.querySelector(':scope > .chatMarkdown').innerHTML=markdown(t.reply)
      if(follow)bottom(log)
    })
  }
  function history(){
    return turns.slice(-6).flatMap(t=>[
      {role:'user',text:t.text||'[Meal photo]'},
      {role:'assistant',text:t.undone?'The user undid these changes. Use the current diary.':t.reply}
    ])
  }
  async function commit(t,rows,actions,signal){
    const photoId=t.image&&actions.some(a=>a.op==='add')?crypto.randomUUID():null
    const snapshot=getRecord()
    const next=applyChanges(snapshot,date,rows,actions,photoId)
    // When deleting the last reference to an image, retain a temporary copy
    // for Undo in this tab. Never include saved photos in model context.
    const kept=new Set(next.entries.map(e=>e.photoId))
    const removed=new Map()
    for(const {photoId:id} of rows){
      if(!id||kept.has(id)||removed.has(id))continue
      progress(t,{type:'status',stage:'photos'})
      try{removed.set(id,await photos.photo(id))}catch{throw Error('PHOTO')}
      signal.throwIfAborted()
    }
    signal.throwIfAborted()
    if(t!==running||date!==getDay()||!sameDay(getRecord(),date,rows))throw Error('STALE')
    progress(t,{type:'status',stage:'saving'})
    const current=getRecord()
    const result=current===snapshot?next:applyChanges(current,date,rows,actions,photoId)
    if(!save(result))throw Error('LOCAL')
    if(photoId)photos.queuePhoto(photoId,t.image)
    undo={turn:t,before:rows,after:result.entries.filter(e=>e.date===date),removed}
    t.receipt=summary(actions)
  }
  async function send({text,image,meal,signal}){
    const rows=structuredClone(getRecord().entries.filter(e=>e.date===date))
    if(rows.length>100)return 'This day has over 100 foods. Use the meal log to edit it.'
    let context
    try{
      const goals=Object.fromEntries(Object.keys(defaults).map(k=>[k,getRecord().goals[k]]))
      context={day:date,today:localDay(),meal,entries:contextEntries(rows),history:history(),goals}
      if(!validateContext(context))throw Error()
    }catch{return 'Check the foods and date for this day before sending.'}
    const started=Date.now()
    const turn=running={text,image,reply:'',steps:['diary'],summary:'',started}
    expanded=true
    turns.push(turn)
    draw()
    state(true)
    scrollToInput()
    const timer=setInterval(()=>{
      const clock=$('.responding .chatClock')
      if(clock&&turn===running)clock.textContent=duration(elapsed(turn))
    },1000)
    try{
      const response=await fetch('/api/chat',{method:'POST',cache:'no-store',redirect:'error',
        signal,headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},
        body:JSON.stringify({provider:'plan',text,image,context})})
      const data=await readChat(response,event=>progress(turn,event))
      signal.throwIfAborted()
      if(running!==turn||getDay()!==date)throw Error('STALE')
      if(!response.ok||data?.error){
        checked(data?.check,false)
        return data?.error&&data.error!=='Unavailable'?String(data.error):'Couldn’t complete that message. Try again.'
      }
      if(!/^gpt-6\.3-astra(?:-latest|-\d{4}-\d\d-\d\d)?$/.test(data?.model)||data.reasoning!=='max'||
         data.webSearch!==true||typeof data.reply!=='string'||!data.reply.trim()||data.reply.length>2000||
         !Array.isArray(data.actions))throw Error('INVALID')
      turn.reply=data.reply
      turn.links=links(data.sources)
      if(!sameDay(getRecord(),date,rows))throw Error('STALE')
      if(data.actions.length)await commit(turn,rows,data.actions,signal)
      turn.elapsed=Math.max(1,Math.round((Date.now()-started)/1000))
      checked(data.check,!!data.actions.length)
      // Bound the tab's memory, especially for photos. No persistent chat history.
      if(turns.length>24)turns.shift()
      for(const old of turns.slice(0,-3))old.image=null
      return ''
    }catch(e){
      if(signal.aborted)throw e
      if(e.message==='STALE')return 'Your diary changed while I was working. Please send the message again.'
      if(e.message==='PHOTO')return 'I couldn’t load a meal photo for Undo. Nothing changed. Check your backup and retry.'
      if(e.message==='LOCAL')return 'Couldn’t save the change. Check your device storage.'
      if(e.message==='INVALID')return 'I couldn’t verify the changes. Nothing was saved. Please rephrase your message.'
      return 'The reply was interrupted. Nothing changed. Try sending again.'
    }finally{
      clearInterval(timer)
      cancelAnimationFrame(turn.frame)
      if(running===turn){
        running=null
        if(!turn.elapsed)turns.pop()
        draw()
      }
    }
  }
  return {shell,actions,state,draw,handle,send,reset}
}
