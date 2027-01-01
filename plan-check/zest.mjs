import http from 'node:http'
import {pathToFileURL} from 'node:url'
import {authorize, exchange, fresh, registry, revoke} from './oauth.mjs'
import {testMeal} from './meal.mjs'

const messages = new Map(Object.entries({
  DECLINED:'Authorization was declined. No sample was sent.',
  REGISTRATION:'OpenAI did not return a usable Zest registration. This does not determine your plan eligibility.',
  CALLBACK:'Sign-in expired or the callback did not match this browser. Start the check again.',
  EXCHANGE:'The authorization code could not be exchanged. No sample was sent.',
  IDENTITY:'The signed identity could not be verified for this registration. No sample was sent.',
  PLAN_DISABLED:'The connection lacks usable plan permission or access is restricted. Check your workspace and the permission offered by OpenAI.',
  PLAN_LIMIT:'A usage limit was reached. Check your plan and app limits before trying again.',
  PLAN_INELIGIBLE:'OpenAI reported this account, workspace or policy is ineligible for plan usage.',
  MODEL_UNAVAILABLE:'No compatible general GPT model was available for this check.',
  UNSUPPORTED:'The selected model or request is unsupported. Plan access remains unverified.',
  TEMPORARY:'The service is temporarily unavailable or busy. No automatic retry was made.',
  INCOMPLETE:'The sample did not produce a complete, readable estimate. Usage may still have counted.',
  NETWORK:'The connection to OpenAI failed. Check Internet access and retry later.',
  UNKNOWN:'The check could not be completed. No paid API fallback was used.'
}))
const esc = value => String(value).replace(/[&<>"']/g, c=>'&#'+c.charCodeAt(0)+';')
const usage = '<a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">ChatGPT usage settings ↗</a>'
const sample = '<div class="meal"><b>Oatmeal with banana</b><br>40 g dry oats cooked in water · 118 g banana</div>'
const safety = 'Before testing, check '+usage+' and turn off credit use for apps after plan limits. Zest cannot read this preference.'
const disconnect = '<p>Session cleanup could not be confirmed. Disconnect Zest in ChatGPT under Settings → Security and login → Sign in with ChatGPT.</p>'

function page(title, content) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)} · Zest</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f7f6f0;color:#183f35;font:16px/1.5 system-ui}
  main{margin:7vh auto 2rem;width:min(94%,490px);padding:32px;background:#fff;border:1px solid #dbe5db;border-radius:26px}
  header{display:flex;align-items:center;gap:9px;font: bold 31px Georgia}
  i{width:26px;height:26px;background:#e6b238;border-radius:70% 25% 70% 25%;transform:rotate(12deg)}
  h1{font:normal 34px/1.08 Georgia;margin:28px 0 16px}
  p{margin:16px 0}small{color:#51665c;display:block;margin-top:18px}
  .meal{padding:16px 18px;background:#eff5e9;border-radius:14px;margin:20px 0;font-size:15px}
  .meal b{font-size:17px}button,select{display:block;width:100%;padding:14px;border-radius:14px;font:600 16px system-ui;cursor:pointer}
  select{font-size:15px;margin:10px 0;background:white;color:inherit;border:1px solid #87a896}
  button{background:#183f35;color:white;border:none}button[data-oai-siwc-button]{background:#151515}
  button:hover{opacity:.85}button.secondary{background:white;color:inherit;font-size:15px}
  a{color:#246248}label{display:block;font-size:15px;margin:18px 0}input{accent-color:#183f35;width:17px;height:17px;vertical-align:middle}
  @media(max-width:520px){main{margin-top:3vh;padding:24px}}
  </style><main><header><i></i>Zest</header><h1>${esc(title)}</h1>${content}</main></html>`
}

function form(path,csrf,fields){
  return '<form method="post" action="/'+path+'"><input type="hidden" name="csrf" value="'+csrf+'">'+fields+'</form>'
}
function connect(reg,csrf,phone) {
  const known=reg.accounts.map(({id},i)=>'<option value="'+i+'">Zest connection '+(i+1)+' · …'+esc(id.slice(-6))+'</option>').join('')
  const select=known ? '<label>Saved connection<select name="account">'+known+'<option value="new">Another account</option></select></label>' : ''
  if(phone) return page('Connect your iPhone diary',`<p>Let your private Zest website use your ChatGPT plan for estimates. Choose your personal Pro account and approve <b>Use your ChatGPT plan</b> if offered.</p>
    <div class="meal">After sign-in, you’ll confirm before the website can use your plan. You can disconnect at any time.</div>
    ${form('start',csrf,select+'<button data-oai-siwc-button>Continue with ChatGPT</button>')}
    <small>Sign in only on auth.openai.com. Zest keeps tokens in memory on this computer for up to an hour. Registration details stay here for your next sign-in.</small>`)
  return page('Try your ChatGPT plan',`<p>Check whether Zest can estimate one sample meal using your plan. Your diary and photos stay private.</p>${sample}
    <p>Choose your personal Pro account. Look for <b>Use your ChatGPT plan</b> on the OpenAI consent screen.</p>
    ${form('start',csrf,select+'<button data-oai-siwc-button>Continue with ChatGPT</button>')}
    <small>You’ll review the sample before sending it. No API key is needed. Zest keeps tokens only in memory for this test. A local registration lets you recognize this connection next time.</small>`)
}

function review(csrf,phone) {
  if(phone) return page('Enable meal estimates?',`<p>OpenAI granted plan access. Your private Zest website can use it for up to one hour or until you disconnect.</p>
    <div class="meal">Each time you tap <b>Estimate</b>, Zest will send that description and any attached photo to OpenAI. Your diary stays on your phone.</div>
    <p>${safety}</p>
    ${form('enable',csrf,'<label><input type="checkbox" name="checked" value="yes" required> I checked usage settings and selected my Pro account.</label><button>Enable Zest on my phone</button>')}
    ${form('stop',csrf,'<button class="secondary">Disconnect</button>')}`)
  return page('Plan permission granted',`<p>OpenAI authorized Zest to use your ChatGPT plan. The next step tests one estimate against your shared allowance.</p>
    ${sample}<p>${safety}</p>
    ${form('estimate',csrf,'<label><input type="checkbox" name="checked" value="yes" required> I checked my settings and want to use my plan.</label><button>Test one sample meal</button>')}
    ${form('stop',csrf,'<button class="secondary">End without running</button>')}`)
}

function done(code, cleaned, meal) {
  const result=meal ? page('Your plan works with Zest',`<p>A live request completed using ${esc(meal.model)}.</p>${sample}<p><b>Estimated totals</b><br>${esc(meal.estimate)}</p>
    <p>This confirms a text estimate on this computer. Check attribution and limits in ${usage}. This sample was never added to your diary.</p>${cleaned?'':disconnect}`) :
    page(code==='STOPPED'?'Check stopped':'Access unconfirmed','<p>'+(code==='STOPPED'?'No meal was submitted.':messages.get(code))+'</p><p>'+usage+'</p>'+(cleaned?'':disconnect))
  return result
}

const headers={
  'Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https://auth.openai.com",
  'Cross-Origin-Opener-Policy':'same-origin'
}
async function posted(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return null
  let body=''
  for await (const chunk of req) {
    body+=chunk
    if (body.length>2048) return null
  }
  return new URLSearchParams(body)
}

export async function serve({registrations=registry(),fetcher=fetch,port=0,report=()=>{},phone=false}={}) {
  let tx, session, phase='start', html, timer
  const cookie=fresh(), csrf=fresh(), cookieName='zest_'+fresh().slice(0,12)
  let origin
  function schedule(ms) {
    clearTimeout(timer)
    timer=setTimeout(()=>{
      if(!phone) return close()
      if(phase==='linked'||phase==='review') void finish('STOPPED')
      else if(phase==='signing'){phase='start';tx=null;report('CALLBACK')}
    },ms)
    timer.unref()
  }
  async function close() {
    if (phase==='closed') return
    const s=session
    session=tx=null
    phase='closed'
    clearTimeout(timer)
    web.close()
    if (!await revoke(s,fetcher)) report('CLEANUP_UNCONFIRMED')
  }
  async function finish(code,meal=null,cleanupFailed=false) {
    phase='ending'
    const s=session
    session=tx=null
    const cleaned=await revoke(s,fetcher) && !cleanupFailed
    if(phase==='closed')return cleaned
    html=phone ? page(code==='STOPPED'?'Disconnected':'Connection incomplete',
      '<p>'+(code==='STOPPED'?'Meal estimates are off.':messages.get(code))+'</p>'+(cleaned?'':disconnect)+
      form('again',csrf,'<button>Back to setup</button>')) : done(code,cleaned,meal)
    phase='done'
    report(code)
    if (!cleaned) report('CLEANUP_UNCONFIRMED')
    if(!phone) schedule(5*60*1000)
    return cleaned
  }
  async function handler(req,res) {
    const plain=(status=403)=>res.writeHead(status,headers).end('Open the original local Zest check in the same browser.')
    const show=(doc,extra={})=>res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8',...extra}).end(doc)
    const go=where=>res.writeHead(303,{...headers,Location:where}).end()
    if (req.headers.host!==new URL(origin).host || !req.url.startsWith('/') || req.url.startsWith('//')) return plain()
    const url=new URL(req.url,origin)
    if (url.origin!==origin) return plain()
    const path=url.pathname
    const same=req.headers.cookie?.split(/;\s*/).includes(cookieName+'='+cookie)
    if (req.method==='GET' && path==='/') {
      // A new browser visit after session expiry needs a fresh setup cookie.
      if(phone && !same && phase==='done')phase='start'
      if(phase==='start') return show(connect(registrations,csrf,phone),{
        'Set-Cookie':cookieName+'='+cookie+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600'})
      if(!same) return plain()
      if (phase==='review') return show(review(csrf,phone))
      if (phase==='linked') return show(page('Ready for your iPhone',`<p>Open your private Zest link in Safari. Tap <b>Estimate</b> for a sample such as “40 g oats and a banana”. Review the result and save the meal.</p>
        <div class="meal">Share just the test code in chat to verify the request. Closing this tab keeps Zest connected for up to an hour.</div>
        <p>Using ChatGPT plan · ${usage}</p>${form('stop',csrf,'<button>Disconnect</button>')}`))
      if (phase==='done') return show(html)
      return show(page('Check in progress','<p>Finish in the original tab. No second request has been sent.</p>'))
    }
    if(!same) return plain()
    if(req.method==='GET' && path==='/auth/callback') {
      if (phase!=='signing' || !tx || url.searchParams.get('state')!==tx.state) return plain()
      const attempt=tx
      tx=null
      phase='verifying'
      try {
        const granted=await exchange(attempt,url.searchParams,registrations,fetcher)
        if(phase==='closed') { await revoke(granted,fetcher); return plain() }
        session=granted
        phase='review'
        report('PLAN_PERMISSION')
        schedule(10*60*1000)
      } catch(e) { await finish(messages.has(e.message)?e.message:'UNKNOWN',null,e.cleanupFailed) }
      return go('/')
    }
    if (req.method!=='POST' || req.headers.origin!==origin) return plain()
    const params=await posted(req)
    if (params?.get('csrf')!==csrf) return plain()
    if(phone && phase==='done' && path==='/again'){phase='start';return go('/')}
    if (phase==='start' && path==='/start') {
      const choice=params.get('account')??'new'
      if(choice!=='new' && (!/^\d+$/.test(choice)||!registrations.accounts[choice])) return plain()
      tx=authorize(origin,registrations.host,choice==='new'?null:registrations.accounts[choice])
      phase='signing'
      if(phone)report('SIGNING')
      schedule(16*60*1000)
      return go(tx.url)
    }
    if(phone && phase==='review' && path==='/enable' && params.get('checked')==='yes'){
      if(session.expiresAt<=Date.now()) await finish('STOPPED')
      else {phase='linked';schedule(session.expiresAt-Date.now());report('LINKED')}
      return go('/')
    }
    if (['linked','review'].includes(phase) && path==='/stop') {
      await finish('STOPPED')
      return go('/')
    }
    if (!phone && phase==='review' && path==='/estimate' && params.get('checked')==='yes') {
      phase='testing'
      schedule(150000)
      try { await finish('LIVE_SAMPLE_OK',await testMeal(session.access,fetcher)) }
      catch (e) { await finish(messages.has(e.message)?e.message:'UNKNOWN') }
      return go('/')
    }
    return plain()
  }
  const web=http.createServer({headersTimeout:12000,requestTimeout:20000},(req,res)=>{
    handler(req,res).catch(()=>{ if(!res.headersSent) res.writeHead(500,headers); res.end('Unexpected error. Close this test and start again.') })
  })
  await new Promise((ok,err)=>web.once('error',err).listen(port,'127.0.0.1',ok))
  origin='http://127.0.0.1:'+web.address().port
  if(!phone) schedule(45*60*1000)
  const current=()=>phase==='linked' && session.expiresAt>Date.now() ? session : null
  return {origin,close,current,disconnect:async()=>phase==='linked'?finish('STOPPED'):true}
}

export {page, form, esc, headers, posted, messages}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const app=await serve({report:code=>console.log('Zest check',code)}).catch(()=>{
    console.error('Zest could not start. Check local permissions for ~/.zest-plan and use Node.js 24.')
    process.exit(1)
  })
  console.log('Open in a browser on this computer\n'+app.origin)
  for (const event of ['SIGINT','SIGTERM']) process.once(event,()=>app.close())
}
