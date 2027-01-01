import {icon as I} from './icons.js'
import {defaults,localDay} from './data.js'
import {contextEntries,validateContext,applyChanges,sameDay,undoChanges,readChat} from './chat-data.js'
import {markdown} from './markdown.js'

const $=s=>document.querySelector(s)
const arrow='<svg width="23" height="23" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.25" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>'
const stop='<svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="12" height="12" rx="2"/></svg>'
const summary=actions=>['add','update','delete','removePhoto'].map((op,i)=>{
  const count=actions.filter(a=>a.op===op).length
  return count?count+' '+['added','updated','deleted',count===1?'photo removed':'photos removed'][i]:''
}).filter(Boolean).join(' · ')
const bottom=el=>{if(el)el.scrollTop=el.scrollHeight}
const nearEnd=el=>el&&el.scrollHeight-el.scrollTop-el.clientHeight<62
// Only the current tab holds the conversation. Use a fresh snapshot on every turn.
export function createChat({esc,getDay,getRecord,save,photos,links,notify,checked,ready,clearDraft,restoreDraft,status}){
  // The server uses this ephemeral ID only to supersede requests from this tab.
  const id=crypto.randomUUID()
  let seq=0,date,turns=[],expanded=false,running=null,failed=null,undo=null
  function reset(){
    interrupt()
    date=getDay()
    turns=[];undo=null;failed=null;expanded=false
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
    return `<div class="chatActions"><button hidden class="openChat" data-do="openChat" aria-label="Resume chat">Resume</button>
      <button hidden class="halt" data-do="stop" title="Stop response" aria-label="Stop response">${stop}</button>
      <button class="primary estimate" data-do="estimate" aria-label="Send message" title="Send message">${arrow}</button></div>`
  }
  function state(){
    const active=!!running
    $('.settings').disabled=active
    const send=$('.estimate')
    if(!send)return
    const draft=!!$('#description').value.trim()||!$('.photoRow').hidden
    const stopping=active&&!draft
    $('.halt').hidden=!active||!draft
    if(send.classList.contains('stop')!==stopping)send.innerHTML=stopping?stop:arrow
    send.dataset.do=stopping?'stop':'estimate'
    send.title=stopping?'Stop response':'Send message'
    send.setAttribute('aria-label',send.title)
    send.classList.toggle('stop',stopping)
    for(const b of document.querySelectorAll('.addTools button'))b.disabled=!!running?.image
    $('[data-do="all"]').disabled=active
    for(const b of document.querySelectorAll('.chatWindow button'))b.disabled=active
  }
  // Activity is optional. All visible text here comes from public summary
  // parts. An in-progress tool event changes only its corresponding icon.
  function activity(t){
    const live=t===running&&!t.reply
    const body=t.summary.trim()
    if(live){
      const icon=t.stage==='search'
        ?'<span class="streamSearch" role="status" aria-label="Web search in progress">'+I('search',16)+'</span>'
        :t.stage==='thinking'&&!body?'<span class="streamThinking" role="status" aria-label="Reasoning in progress"></span>':''
      return (body?'<div class="chatMarkdown chatReason" dir="auto">'+markdown(body)+'</div>':'')+icon
    }
    if(!body)return ''
    // Keep the exact Markdown summary available after the answer starts.
    const excerpt=body.split('\n')[0].replace(/^[#> ]+|[*_`]/g,'').trim()||body
    return `<details class="chatSteps">
      <summary aria-label="Reasoning summary"><span dir="auto">${esc(excerpt)}</span>${I('chevron-right',15)}</summary>
      <div class="chatMarkdown chatReason" dir="auto">${markdown(body)}</div>
    </details>`
  }
  function renderTurn(t){
    const active=t===running
    const receipt=t.undone?'Changes undone':t.receipt
    const bubbles=t.messages.map((message,i)=>`<div class="question">${i===t.imageIndex&&t.image?'<img alt="Meal sent" src="'+t.image+'">':''}
      ${message?'<p dir="auto">'+esc(message)+'</p>':t.image?'':'<p>Meal photo</p>'}</div>`).join('')
    if(t===failed)return `<article class="chatTurn">${bubbles}
      <div class="chatReceipt"><span role="status">${esc(t.error)}</span><button data-do="retryChat">${I('rotate-ccw',14)}Retry</button></div></article>`
    return `<article class="chatTurn">
      ${bubbles}
      <div class="response${active?' responding':''}">
        <div class="chatActivity">${activity(t)}</div>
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
    const pending=running||failed
    const empty=!turns.length&&!pending
    $('.openChat').hidden=expanded||empty
    field.placeholder=running?'Add a detail or correction…':expanded?'Message Zest…':'Log a meal or ask about your diary…'
    if(!expanded){state();return}
    const log=$('.chatScroll')
    log.innerHTML=!empty?turns.map(renderTurn).join('')+(pending?renderTurn(pending):''):
      `<div class="chatPrompts">
      <button data-do="chatIdea">How much protein have I had?</button>
      <button data-do="chatIdea">Which foods added the most saturated fat?</button>
      <button data-do="chatIdea">Suggest a high-fiber snack</button></div>`
    $('[data-do=clearChat]').hidden=empty
    state()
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
    if(action==='retryChat'&&failed)return submit(failed)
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
      t.stage=event.stage
      t.activityChanged=true
    }else if(event.type==='summary'){
      t.summary+=event.text
      t.activityChanged=true
    }else if(event.type==='delta'){
      if(!t.reply)t.activityChanged=true
      t.reply+=event.text
    }
    if(t.frame)return
    t.frame=requestAnimationFrame(()=>{
      t.frame=0
      if(t!==running||date!==getDay())return
      const log=$('.chatScroll'),response=$('.responding')
      if(!response)return
      const follow=nearEnd(log)
      if(t.activityChanged){
        const panel=response.querySelector('.chatActivity')
        const open=panel.querySelector('details')?.open
        panel.innerHTML=activity(t)
        if(open&&panel.querySelector('details'))panel.querySelector('details').open=true
        t.activityChanged=false
      }
      response.querySelector(':scope > .chatMarkdown').innerHTML=markdown(t.reply)
      if(follow)bottom(log)
    })
  }
  function history(){
    return turns.slice(-6).flatMap(t=>[
      {role:'user',text:historyText(t.messages)},
      {role:'assistant',text:t.undone?'The user undid these changes. Use the current diary.':t.reply}
    ])
  }
  // Preserve the original request and the most recent corrections within
  // the existing history limit. Never truncate an in-flight instruction.
  function historyText(messages){
    const lines=messages.map(m=>m||'[Meal photo]')
    while(lines.length>2&&lines.join('\n').length>2000)lines.splice(1,1)
    return lines.join('\n')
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
      try{removed.set(id,await photos.photo(id))}catch{throw Error('PHOTO')}
      signal.throwIfAborted()
    }
    signal.throwIfAborted()
    if(t!==running||date!==getDay()||!sameDay(getRecord(),date,rows))throw Error('STALE')
    const current=getRecord()
    const result=current===snapshot?next:applyChanges(current,date,rows,actions,photoId)
    if(!save(result))throw Error('LOCAL')
    if(photoId)photos.queuePhoto(photoId,t.image)
    undo={turn:t,before:rows,after:result.entries.filter(e=>e.date===date),removed}
    t.receipt=summary(actions)
  }
  // A replacement owns the entire in-flight exchange. Superseded requests
  // cannot publish an error, overwrite a draft, or win a late save.
  function interrupt(){
    const old=running
    if(!old)return
    running=null
    clearTimeout(old.timer)
    cancelAnimationFrame(old.frame)
    old.control.abort()
  }
  function fail(turn,message,stopped=false){
    if(turn!==running)return
    interrupt()
    if(turn.messages.length===1&&restoreDraft(turn.messages[0],turn.image)){
      status(message,!stopped)
    }else{
      // Keep a multi-message retry separate from anything typed since Send.
      failed={messages:turn.messages,meal:turn.meal,image:turn.image,imageIndex:turn.imageIndex,error:message}
    }
    draw()
  }
  function cancel(){
    if(running)fail(running,'Stopped. Nothing changed.',true)
  }
  function send({text,image,meal}){
    const previous=running?.messages||[]
    if(previous.length>=12)return status('Wait for this reply to finish before sending another message.',true)
    if(image&&running?.image)return status('Wait for this reply to finish before sending another photo.',true)
    const turn={
      messages:[...previous,text],meal:running?.meal||meal,
      image:running?.image||image,imageIndex:image?previous.length:running?.imageIndex??null
    }
    clearDraft()
    return submit(turn)
  }
  async function submit({messages,image,imageIndex,meal}){
    const text=messages.at(-1)
    const steer={id,seq:++seq,previous:messages.slice(0,-1),imageIndex}
    // Keep the original snapshot while steering. A sync from another device
    // should never silently change which rows a pending instruction affects.
    const rows=running?.rows??structuredClone(getRecord().entries.filter(e=>e.date===date))
    interrupt()
    const control=new AbortController(),signal=control.signal
    const turn=running={messages,image,imageIndex,meal,control,rows,reply:'',summary:''}
    failed=null
    expanded=true
    status('')
    draw()
    scrollToInput()
    turn.timer=setTimeout(()=>fail(turn,'The reply timed out. Nothing changed. Check your plan usage before retrying.'),285000)
    let response
    try{
      const problem=await ready(signal)
      if(turn!==running)return
      if(problem)return fail(turn,problem)
      if(rows.length>100)return fail(turn,'Chat supports up to 100 foods for a single day.')
      if(date!==getDay()||!sameDay(getRecord(),date,rows))throw Error('STALE')
      let context
      try{
        const goals=Object.fromEntries(Object.keys(defaults).map(k=>[k,getRecord().goals[k]]))
        context={day:date,today:localDay(),meal,entries:contextEntries(rows),history:history(),goals}
        if(!validateContext(context))throw Error()
      }catch{return fail(turn,'Check the foods and date for this day before sending.')}
      response=await fetch('/api/chat',{method:'POST',cache:'no-store',redirect:'error',
        signal,headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},
        body:JSON.stringify({provider:'plan',text,image,context,steer})})
      const data=await readChat(response,event=>progress(turn,event))
      if(running!==turn)return
      if(!response.ok||data?.error){
        checked(data?.check,false)
        return fail(turn,data?.error&&data.error!=='Unavailable'?String(data.error):'Couldn’t complete that message. Try again.')
      }
      if(!/^gpt-6\.3-astra(?:-latest|-\d{4}-\d\d-\d\d)?$/.test(data?.model)||data.reasoning!=='max'||
         data.webSearch!==true||typeof data.reply!=='string'||!data.reply.trim()||data.reply.length>2000||
         !Array.isArray(data.actions))throw Error('INVALID')
      turn.reply=data.reply
      turn.links=links(data.sources)
      if(date!==getDay()||!sameDay(getRecord(),date,rows))throw Error('STALE')
      if(data.actions.length)await commit(turn,rows,data.actions,signal)
      if(running!==turn)return
      running=null
      checked(data.check,!!data.actions.length)
      delete turn.rows
      delete turn.control
      turns.push(turn)
      if(turns.length>24)turns.shift()
      for(const old of turns.slice(0,-3))old.image=null
      draw()
    }catch(e){
      if(running!==turn)return
      const check=response?.headers.get('X-Zest-Check')
      if(check)checked(check,false)
      const messages={
        STALE:'Your diary changed while I was working. Please send the message again.',
        PHOTO:'Couldn’t load a meal photo for Undo. Nothing changed. Check your connection and try again.',
        LOCAL:'Couldn’t save the change. Check your device storage.',
        INVALID:'I couldn’t verify the changes. Nothing was saved. Please rephrase your message.',
        INCOMPLETE:'The reply was incomplete. Nothing changed. Try sending again.'
      }
      const fallback=!response?'Couldn’t reach Zest. Check your connection and try again.':
        e.message==='STREAM_LOST'||e.name==='AbortError'?'The connection dropped during the reply. Nothing changed. Try sending again.':
        'Couldn’t process the reply. Nothing changed. Try sending again.'
      fail(turn,Object.hasOwn(messages,e.message)?messages[e.message]:fallback)
    }finally{
      clearTimeout(turn.timer)
      cancelAnimationFrame(turn.frame)
    }
  }
  return {shell,actions,state,draw,handle,send,reset,cancel,get active(){return !!running}}
}
