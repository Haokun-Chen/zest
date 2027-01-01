// A new OAuth session for a single owner-operated installation. Only the
// registration index is read on this Mac. The existing Mac vault is untouched.
import http from 'node:http'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fresh,registry,authorize,exchange,revoke} from '../oauth.mjs'
import {page,form,esc,headers,posted,messages} from '../zest.mjs'

const cleanup='Revocation was not confirmed. Disconnect Zest under ChatGPT → Settings → Security and login → Sign in with ChatGPT.'
const usage='<a target="_blank" rel="noreferrer" href="https://chatgpt.com/settings/usage">ChatGPT usage settings ↗</a>'
const caveat='OpenAI documents <a target="_blank" rel="noreferrer" href="https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms">self-hosted virtual machines</a>. Eligibility for managed Railway containers remains unconfirmed.'
const style=`<style>
input[type=password]{width:100%;height:48px;padding:10px;border-radius:12px;border:1px solid #a3b7aa;color:#183f35;font:16px system-ui;margin-top:6px}
form+form{margin-top:10px}.meal{overflow-wrap:anywhere}
[role=alert]{padding:14px;background:#fff0d8;color:#743c06;border-radius:12px}
li+li{margin-top:8px}ol{padding-left:22px}
</style>`

export async function linkSetup({defaultOrigin,port=38169,dir=join(homedir(),'.zest-plan'),
    oauth={authorize,exchange,revoke},fetcher=fetch,transport}={}){
  if(typeof defaultOrigin!=='string'||!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(defaultOrigin))throw Error('HOST')
  const reg=registry(dir)
  const launch='/open/'+fresh(),csrf=fresh(),cookie='zestlink_'+fresh().slice(0,10)+'='+fresh()
  const address='<div class="meal"><b>Your private Railway service</b><br>'+defaultOrigin+'</div>'
  const diary='<div class="meal"><a rel="noreferrer" target="_blank" href="'+defaultOrigin+'/">'+defaultOrigin+'</a></div>'
  const act=(path,button,before='',attrs='')=>form(path,csrf,before+'<button '+attrs+'>'+button+'</button>')
  const quit=act('quit','Quit Zest Link','','class="secondary"')
  let origin,tx,pending,work,activity,closing,timer,launched=false
  let step='pair',code='',warn='',deadline=0

  function screen(){
    const view=(title,body)=>page(title,style+(warn?'<p role="alert">'+esc(warn)+'</p>':'')+body)
    if(work)return view(activity,'<p>Keep Zest Link open. This page will update automatically.</p>')
    if(step==='pair')return view('Zest Link',address+`
      <p>Set up estimates on your private server so your Mac can sleep. Compare this exact address with your Railway dashboard before continuing.</p>
      ${act('check','Check my service','<label>Private Zest code<input type="password" name="code" required autocomplete="off" maxlength="64"></label>')}${quit}
      <small>Use the code that unlocks your diary. Zest Link keeps it in memory only.</small>`)
    if(step==='existing')return view('Already linked',diary+`
      <p>This service already has a ChatGPT connection. Zest Link won’t replace it.</p>
      <p>To switch accounts, first open your diary and use Settings → ChatGPT plan → Disconnect ChatGPT. Then reopen Zest Link.</p>${quit}`)
    if(step==='account'){
      const options=reg.accounts.map(({id},i)=>'<option value="'+i+'">Zest · …'+esc(id.slice(-6))+'</option>').join('')
      const select=options?'<label>Saved registration<select name="account">'+options+'<option value="new">Another account</option></select></label>':''
      return view('Sign in for Zest Link',address+`
        <p>Choose your Pro account on auth.openai.com and approve <b>Use your ChatGPT plan</b> if offered. This creates a fresh session. You’ll review the transfer before Railway receives it.</p>
        <p>${caveat}</p>
        ${act('authorize','Continue with ChatGPT',select,'data-oai-siwc-button')}${quit}`)
    }
    if(step==='signing')return view('Finish signing in','<p>Continue in this browser on your Mac.</p>'+act('cancel','Cancel sign-in'))
    if(step==='review')return view('Link your ChatGPT plan?',address+`
      <p>Zest Link will transfer your new access and refresh tokens and registration details over HTTPS to this service. It saves them in private persistent storage and takes over renewals. This Mac will forget the new tokens after confirmation.</p>
      <p>Server administrators could access these credentials. Anyone who can unlock your diary could use your plan. Only link a service you control.</p>
      <p>Estimates send selected meals to OpenAI through Railway. The server renews access as needed. Each successful refresh starts a new 30-day window. After inactivity you may need to sign in again.</p>
      <p>To stay within your plan, turn off extra credits for apps in ${usage}.</p>
      <small>${caveat}</small>
      ${act('link','Link my private service','<label><input type="checkbox" name="yes" value="1" required> I own this exact service, checked my account and usage settings, and approve transferring my renewable ChatGPT session.</label>')}
      ${act('cancel','Cancel and revoke','','class="secondary"')}`)
    if(step==='done')return view('Ready for your iPhone',diary+`
      <p>Your service confirmed saving the connection. You can quit Zest Link and put your Mac to sleep.</p>
      <ol><li>Open your diary on iPhone. Unlock it with your private Zest code if needed.</li>
      <li>Check Settings → ChatGPT plan. Try “40 g oats and one banana” and tap <b>Estimate</b>.</li>
      <li>Check the estimate before saving and review ${usage}. Try a photo separately.</li></ol>
      <p>To end access, choose <b>Disconnect ChatGPT</b> in the diary settings.</p>${quit}`)
    return view('Setup ended','<p>'+(warn?'Review the message above before trying again.':'No new connection was enabled.')+'</p>'+quit)
  }

  function forget(){
    if(pending)pending.access=pending.refresh=null
    pending=tx=null
    code=''
    deadline=0
  }
  async function cancel(){
    const grant=pending
    step='ended'
    if(grant){
      let revoked=false
      try{revoked=await oauth.revoke(grant,fetcher)}catch{}
      if(!revoked)warn+=' '+cleanup
    }
    forget()
  }
  function run(title,task){
    warn=''
    activity=title
    work=Promise.resolve().then(task).catch(async err=>{
      warn=(messages.get(err?.message)||'Setup could not complete. Open Zest Link to retry.')+(err?.cleanupFailed?' '+cleanup:'')
      await cancel()
    }).finally(()=>{work=null})
    return work
  }
  function expire(){
    if(!closing&&!work&&deadline&&Date.now()>=deadline)run('Ending setup',async()=>{
      warn='Setup timed out. Reopen Zest Link to start again.'
      await cancel()
    })
  }
  function close(){
    // Closing during transfer must wait for the receipt. Revoking while the
    // server is saving the grant would also break a successful installation.
    if(!closing)closing=Promise.resolve().then(async()=>{
      clearInterval(timer)
      await work
      if(pending)await cancel()
      else forget()
      await new Promise(ok=>server.close(ok))
    })
    return closing
  }
  async function transfer(){
    let receipt
    try{receipt=await transport.link(code,pending)}catch{}
    if(receipt?.linked===true){
      forget()
      step='done'
      return
    }
    warn='Zest Link could not confirm the save. The service may have received the session. Check ChatGPT plan in your diary and disconnect any incomplete link before retrying.'
    await cancel()
  }

  async function handle(req,res){
    const deny=()=>res.writeHead(403,headers).end('Return to your original Zest Link tab.')
    const go=(to='/')=>res.writeHead(303,{...headers,Location:to}).end()
    if(closing||!origin||req.headers.host!==new URL(origin).host||!/^\/(?!\/)/.test(req.url))return deny()
    const u=new URL(req.url,origin)
    if(u.origin!==origin)return deny()
    if(req.method==='GET'&&!launched&&req.url===launch){
      launched=true
      return res.writeHead(303,{...headers,Location:'/', 'Set-Cookie':cookie+'; Path=/; HttpOnly; SameSite=Lax'}).end()
    }
    if(!req.headers.cookie?.split(/;\s*/).includes(cookie))return deny()
    expire()
    if(req.method==='GET'&&req.url==='/'){
      const refresh=work?2:deadline?Math.max(1,Math.ceil((deadline-Date.now())/1000)):0
      return res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8',...(refresh?{Refresh:String(refresh)}:{})}).end(screen())
    }
    if(work)return deny()
    if(req.method==='GET'&&u.pathname==='/auth/callback'&&step==='signing'&&tx&&tx.state===u.searchParams.get('state')){
      const attempt=tx
      tx=null
      run('Checking your permission',async()=>{
        pending=await oauth.exchange(attempt,u.searchParams,reg,fetcher)
        if(!pending?.access||!pending.refresh||!pending.subject||!Number.isSafeInteger(pending.earliestRefreshAt)||
            !Number.isSafeInteger(pending.expiresAt)||
            pending.expiresAt<=Date.now()+90000)throw Error('PLAN_DISABLED')
        step='review'
        deadline=Math.min(Date.now()+600000,pending.expiresAt-90000)
      })
      return go()
    }
    if(req.method!=='POST'||req.headers.origin!==origin||req.url!==u.pathname)return deny()
    const p=await posted(req)
    expire()
    if(!p||p.get('csrf')!==csrf||closing||work)return deny()
    const path=u.pathname
    if(path==='/quit'){
      if(pending)await run('Ending setup',cancel)
      res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'}).end(page('Zest Link closed','<p>'+esc(warn||'You can close this tab.')+'</p>'))
      void close()
      return
    }
    if(step==='pair'&&path==='/check'){
      const input=(p.get('code')||'').trim()
      if(!/^[\w-]{32}$/.test(input)){warn='Enter your 32-character Zest code.';return go()}
      run('Checking your service',async()=>{
        let result
        try{result=await transport.check(input)}catch{}
        if(result?.ready!==true||typeof result.linked!=='boolean'||typeof result.hostID!=='string'||!result.hostID){
          warn='Couldn’t verify your service. Check the private Zest code, address and connection, then retry.'
          return
        }
        if(result.hostID===reg.host){
          warn='This Mac and the server have the same host ID. Give the server its own host ID before linking.'
          return
        }
        if(result.linked){step='existing';return}
        code=input
        step='account'
        deadline=Date.now()+900000
      })
    }else if(step==='account'&&path==='/authorize'){
      const choice=p.get('account')??'new'
      if(choice!=='new'&&(!/^\d+$/.test(choice)||!reg.accounts[choice]))return deny()
      tx=oauth.authorize(origin,reg.host,choice==='new'?null:reg.accounts[choice])
      step='signing';deadline=Date.now()+900000
      return go(tx.url)
    }else if((step==='signing'||step==='review')&&path==='/cancel'){
      run('Ending setup',cancel)
    }else if(step==='review'&&path==='/link'&&p.get('yes')==='1'&&pending){
      run('Linking your service',transfer)
    }else return deny()
    return go()
  }
  const server=http.createServer({headersTimeout:12000,requestTimeout:20000},(req,res)=>{
    handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500,headers);res.end('Reopen Zest Link.')})
  })
  await new Promise((ok,err)=>server.once('error',err).listen(port,'127.0.0.1',ok))
  origin='http://127.0.0.1:'+server.address().port
  timer=setInterval(expire,2000).unref()
  return {origin,url:origin+launch,close}
}
