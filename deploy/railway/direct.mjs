// Fixed-sample, in-memory test for a single owner. The ordinary Mac relay
// neither provides a token to this test nor participates in the inference.
import {createHmac,randomBytes} from 'node:crypto'
import {testMeal} from '../../plan-check/meal.mjs'

const random=()=>randomBytes(24).toString('base64url')
const identifier=s=>typeof s==='string'&&/^[\w-]{32}$/.test(s)
const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
const details={
  PLAN_LIMIT:'Your plan reached its limit. Check ChatGPT usage settings.',
  PLAN_DISABLED:'OpenAI rejected the request. Check the permission and your selected account.',
  PLAN_INELIGIBLE:'OpenAI reported that this account or workspace is ineligible.',
  MODEL_UNAVAILABLE:'The account’s model list contained no compatible model.',
  NETWORK:'Railway could not complete its connection to OpenAI.',
  TEMPORARY:'OpenAI was temporarily unavailable. The test did not retry.',
  UNSUPPORTED:'OpenAI did not support this request.',
  INCOMPLETE:'There was no complete, usable result. Usage may still count.'
}
function page(title,body){
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="robots" content="noindex,nofollow"><title>Railway test · Zest</title>
    <link rel="icon" href="/zest.svg"><style>
    *{box-sizing:border-box}body{margin:0;background:#f8f7ef;color:#173f34;font:16px/1.52 system-ui}
    main{width:min(92%,480px);margin:7vh auto;background:white;border-radius:28px;border:1px solid #d8e4da;padding:clamp(22px,6vw,36px)}
    header{display:flex;align-items:center;gap:8px;font:bold 30px Georgia;letter-spacing:-1px}
    img{width:29px}h1{font:normal 32px/1.1 Georgia;margin:28px 0 14px;letter-spacing:-.6px}
    button{background:#173f34;color:white;padding:15px 8px;width:100%;border:0;border-radius:16px;font:600 16px system-ui;cursor:pointer}
    ol{padding-left:1.3em}li{padding:.28em 0}a{color:#236049}section{padding:16px 18px;background:#eff5e9;border-radius:16px;margin:18px 0}
    small,footer{display:block;color:#506659;font-size:14px;margin-top:18px}
    </style></head><body><main><header><img alt="" src="/zest.svg">Zest</header>
    <h1>${title}</h1>${body}<footer><a href="/">Open diary</a> · <a href="https://chatgpt.com/settings/usage" rel="noreferrer">Check plan usage</a></footer>
    </main></body></html>`
}
const breakfast='<section><b>Oatmeal with banana</b><br>40 g dry oats cooked in water and 118 g banana</section>'
const finish='<small>Reopen your Mac and finish the test to revoke the temporary sign-in. Your diary hasn’t changed.</small>'
export function createTest({origin,ownerHash,hostID,fetcher=fetch,now=Date.now}){
  let ticket=null,active=null,timer=null,last=null,task=null
  const configured=typeof hostID==='string'&&/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(hostID)
  function erase(){
    clearTimeout(timer)
    if(active)active.access=null
    active=null
  }
  function prune(){
    if(active&&now()>=active.until)erase()
    if(ticket&&now()>=ticket.until)ticket=null
    if(last&&now()>=last.until)last=null
  }
  async function probe(){
    // Missing authorization must elicit a real API authentication challenge.
    // Send neither a bearer token nor a model request.
    try{
      const r=await fetcher('https://api.openai.com/v1/models',{method:'GET',redirect:'error',
        headers:{Accept:'application/json'},signal:AbortSignal.timeout(9500)})
      await r.body?.cancel()
      return {status:r.status,ready:r.status===401&&/application\/json/i.test(r.headers.get('content-type')||'')}
    }catch{return {status:0,ready:false}}
  }
  async function admin(action,data){
    prune()
    if(!configured)return [503,{ready:false}]
    if(action==='check'&&identifier(data.nonce)){
      const result=await probe()
      if(!result.ready)return [503,result]
      const proof=createHmac('sha256',ownerHash).update([origin,data.nonce,hostID].join('|')).digest('base64url')
      return [200,{...result,hostID,proof}]
    }
    if(action==='ticket'&&identifier(data.nonce)){
      if(active||task)return [409,{}]
      ticket={value:random(),until:now()+30000}
      const proof=createHmac('sha256',ownerHash).update([origin,data.nonce,hostID,ticket.value].join('|')).digest('base64url')
      return [200,{ticket:ticket.value,hostID,proof}]
    }
    if(action==='arm'){
      if(!ticket||data.ticket!==ticket.value||active||task)return [409,{}]
      ticket=null
      if(Object.keys(data).length!==3||typeof data.access!=='string'||data.access.length>24576||
         !/^[a-zA-Z0-9._~+\/-]+=*$/.test(data.access)||!Number.isSafeInteger(data.expiresAt)||
         data.expiresAt<=now()+90000||data.expiresAt>now()+3700000)return [400,{}]
      const until=Math.min(now()+600000,data.expiresAt-75000)
      active={access:data.access,until,id:random(),nonce:random()}
      data.access=null
      last=null
      timer=setTimeout(erase,Math.max(1,until-now())).unref()
      return [200,{until,id:active.id}]
    }
    if(action==='clear'&&identifier(data.id)){
      if(active?.id===data.id)erase()
      if(task?.id===data.id)task.controller.abort()
      return [200,{cleared:true}]
    }
    return [400,{}]
  }
  function status(){
    prune()
    if(task)return page('Checking with OpenAI','<p>The Railway service is running the sample. There’s no need to submit it again.</p><a href="/direct">Check result</a>')
    if(active)return page('Try it with your Mac asleep',`<p>Close your Mac lid. Railway will send this sample straight to OpenAI using your temporary plan access.</p>${breakfast}
      <form method="post" action="/direct"><input type="hidden" name="nonce" value="${active.nonce}"><button>Estimate on Railway</button></form>
      <small>Uses your ChatGPT allowance once. About ${Math.ceil((active.until-now())/60000)} min left. The test may end sooner if the server sleeps. Nothing is added to your diary.</small>`)
    if(last)return last.html
    return page('Test Railway directly',`<p>This one-meal check is separate from regular diary estimates.</p>
      <ol><li>Open <b>Zest Railway Test</b> on your Mac and pair it with your Zest code.</li><li>Sign in, check your usage settings and approve the temporary test.</li>
      <li>Put your Mac to sleep. Return here on your iPhone and tap below.</li></ol>
      <a href="/direct">Check again</a><small>If you already approved a test, it may have expired or the service may have restarted. Finish on your Mac before trying again.</small>`)
  }
  async function run(nonce){
    prune()
    if(!active||active.nonce!==nonce||task)return false
    // Take the grant before any await. A duplicate POST cannot reuse it.
    const {id,access}=active
    erase()
    const controller=new AbortController()
    task={id,controller}
    let html
    try{
      const {model,estimate}=await testMeal(access,(url,opts)=>fetcher(url,{...opts,signal:AbortSignal.any([controller.signal,opts.signal])}))
      html=page('Railway completed the estimate',`<p>Railway called OpenAI directly with your ChatGPT plan. No Mac relay was used.</p>
        ${breakfast}<b>${esc(model)}</b><p>${esc(estimate)}</p>
        <p>This checks one live text request. Long-term access and photo estimates still need separate checks.</p>${finish}`)
    }catch(e){
      const reason=Object.hasOwn(details,e.message)?e.message:'INCOMPLETE'
      html=page('The test didn’t finish',`<p>${details[reason]}</p><section>Test result · ${reason}</section>${finish}`)
    }finally{task=null}
    last={html,until:now()+900000}
    return true
  }
  return {admin,status,run,close(){ticket=null;erase();task?.controller.abort();last=null}}
}
