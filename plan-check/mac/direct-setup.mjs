// One fixed sample on one verified service. No vault, relay or saved Zest code.
import http from 'node:http'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fresh,registry,authorize,exchange,revoke} from '../oauth.mjs'
import {page,form,esc,headers,posted,messages} from '../zest.mjs'

const warning='Revocation was not confirmed. Disconnect Zest in ChatGPT under Settings → Security and login → Sign in with ChatGPT.'
const usage='<a target="_blank" rel="noreferrer" href="https://chatgpt.com/settings/usage">ChatGPT usage settings ↗</a>'
const style=`<style>
input[type=password]{width:100%;height:48px;padding:10px;border-radius:12px;border:1px solid #a3b7aa;color:#183f35;font:16px system-ui;margin-top:6px}
form+form{margin-top:10px}.meal{overflow-wrap:anywhere}
[role=alert]{padding:14px;background:#fff0d8;color:#743c06;border-radius:12px}
</style>`

export async function directSetup({defaultOrigin,port=38168,dir=join(homedir(),'.zest-plan'),
    oauth={authorize,exchange,revoke},fetcher=fetch,transport}={}){
  if(typeof defaultOrigin!=='string'||!/^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(defaultOrigin))throw Error('HOST')
  const reg=registry(dir)
  const launch='/open/'+fresh(),csrf=fresh(),cookie='zestdirect_'+fresh().slice(0,10)+'='+fresh()
  const address='<div class="meal"><b>Your Railway service</b><br>'+defaultOrigin+'</div>'
  const act=(path,button,before='',attrs='')=>form(path,csrf,before+'<button '+attrs+'>'+button+'</button>')
  const quit=act('quit','Quit test','','class="secondary"')
  let origin,tx,pending,armed,work,closing,launched=false
  let step='pair',code='',warn='',deadline=0

  function screen(){
    const view=(title,body)=>page(title,style+(warn?'<p role="alert">'+esc(warn)+'</p>':'')+body)
    if(work)return view('Please wait','<p>This page will update automatically.</p>')
    if(step==='pair')return view('Test direct access',address+`
      <p>Check the exact address against your Railway dashboard. Only continue if you own and control this private deployment.</p>
      ${act('check','Check my service','<label>Private Zest code<input type="password" name="code" required autocomplete="off" maxlength="64"></label>')}${quit}
      <small>Zest checks the service before sign-in. This test does not save your code.</small>`)
    if(step==='signing')return view('Finish signing in','<p>Continue in your browser on this Mac.</p>'+act('cancel','Cancel sign-in'))
    if(step==='account'){
      const options=reg.accounts.map(({id},i)=>'<option value="'+i+'">Zest · …'+esc(id.slice(-6))+'</option>').join('')
      const select=options?'<label>Saved connection<select name="account">'+options+'<option value="new">Another account</option></select></label>':''
      return view('Connect your plan',address+`
        <p>Choose your Pro account. Approve <b>Use your ChatGPT plan</b> if offered. You’ll confirm here before any authorization goes to Railway.</p>
        ${act('authorize','Continue with ChatGPT',select,'data-oai-siwc-button')}${quit}
        <small>Sign in only on auth.openai.com. OpenAI documents self-hosted virtual machines. Eligibility for managed Railway containers remains unconfirmed.</small>`)
    }
    if(step==='review')return view('Allow one sample?',address+`
      <p>Send a new short-lived access token over HTTPS to the service above. For up to ten minutes, you can request one oatmeal and banana estimate from your iPhone. It counts against your plan.</p>
      <p>Railway processes the token in memory. Administrators with access to the token could use your plan until it expires, typically within an hour. The refresh token stays in memory on this Mac for revocation.</p>
      <p>OpenAI describes <a href="https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms" target="_blank" rel="noreferrer">self-hosted VMs</a>. A successful test cannot confirm eligibility for managed containers.</p>
      <p>Turn off extra credit use for apps in ${usage} to stay within your allowance.</p>
      ${act('arm','Allow one sample','<label><input type="checkbox" name="yes" value="1" required> I control this exact service, checked my account and usage settings, and approve sending this access token.</label>')}
      ${act('cancel','Cancel and revoke','','class="secondary"')}`)
    if(step==='armed')return view('Ready for your iPhone',`
      <p>Leave this app running. Your Mac can sleep now.</p>
      <div class="meal">Open in iPhone Safari before <b>${esc(new Date(deadline).toLocaleTimeString())}</b><br>
      <a rel="noreferrer" target="_blank" href="${defaultOrigin}/direct">${defaultOrigin}/direct</a></div>
      <p>Unlock with your private Zest code if prompted, then run the sample. Return to this Mac and finish to revoke the session. If time runs out, cleanup runs when this Mac is awake.</p>
      ${act('finish','Finish and revoke')}${quit}`)
    return view('Test ended','<p>'+(warn?'Review the message above before closing.':'The test session is closed.')+'</p><p>'+usage+'</p>'+quit)
  }

  async function cleanup(){
    const grant=pending,slot=armed,key=code
    pending=armed=tx=null
    deadline=0
    code=''
    step='ended'
    const [cleared,revoked]=await Promise.allSettled([
      slot?Promise.resolve().then(()=>transport.clear(key,slot.id)):true,
      grant?Promise.resolve().then(()=>oauth.revoke(grant,fetcher)):true
    ])
    if(grant)grant.access=grant.refresh=null
    if(cleared.value!==true)warn+=' Server cleanup was not confirmed. The test window may remain active until it expires.'
    if(revoked.value!==true)warn+=' '+warning
  }

  function run(task){
    warn=''
    work=Promise.resolve().then(task).catch(async err=>{
      warn=(messages.get(err?.message)||'The test could not complete.')+(err?.cleanupFailed?' '+warning:'')
      await cleanup()
    }).finally(()=>{work=null})
    return work
  }
  function expire(){
    if(!closing&&!work&&deadline&&Date.now()>=deadline)run(async()=>{
      warn='The test window expired.'
      await cleanup()
    })
  }
  // Compare wall time again after wake, including on any immediate browser request.
  const timer=setInterval(expire,2000).unref()
  function close(){
    if(!closing)closing=Promise.resolve().then(async()=>{
      clearInterval(timer)
      await work
      await cleanup()
      await new Promise(ok=>server.close(ok))
    })
    return closing
  }

  async function handle(req,res){
    const deny=()=>res.writeHead(403,headers).end('Return to the original Zest test tab.')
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
      run(async()=>{
        pending=await oauth.exchange(attempt,u.searchParams,reg,fetcher)
        if(!pending?.access||!pending.refresh||!Number.isSafeInteger(pending.expiresAt)||pending.expiresAt<=Date.now())throw Error('PLAN_DISABLED')
        step='review'
        deadline=Math.min(Date.now()+600000,pending.expiresAt)
      })
      return go()
    }
    if(req.method!=='POST'||req.headers.origin!==origin||req.url!==u.pathname)return deny()
    const p=await posted(req)
    expire()
    if(!p||p.get('csrf')!==csrf||closing||work)return deny()
    const path=u.pathname
    if(path==='/quit'){
      if(step!=='ended')await run(cleanup)
      res.writeHead(200,{...headers,'Content-Type':'text/html; charset=utf-8'}).end(page('Test closed','<p>'+esc(warn||'You can close this tab.')+'</p>'))
      void close()
      return
    }
    if(step==='pair'&&path==='/check'){
      const input=(p.get('code')||'').trim()
      if(!/^[\w-]{32}$/.test(input)){warn='Enter your 32-character Zest code.';return go()}
      run(async()=>{
        const ok=await Promise.resolve().then(()=>transport.check(input)).catch(()=>false)
        if(ok!==true){warn='Check the Zest code and the service’s connection to OpenAI.';return}
        code=input
        step='account'
      })
    }else if(step==='account'&&path==='/authorize'){
      const choice=p.get('account')??'new'
      if(choice!=='new'&&(!/^\d+$/.test(choice)||!reg.accounts[choice]))return deny()
      tx=oauth.authorize(origin,reg.host,choice==='new'?null:reg.accounts[choice])
      step='signing';deadline=Date.now()+900000
      return go(tx.url)
    }else if(((step==='signing'||step==='review')&&path==='/cancel')||(step==='armed'&&path==='/finish')){
      run(cleanup)
    }else if(step==='review'&&path==='/arm'&&p.get('yes')==='1'&&pending){
      run(async()=>{
        let slot
        try{
          slot=await transport.arm(code,{access:pending.access,expiresAt:pending.expiresAt})
        }catch{}finally{pending.access=null}
        if(slot&&typeof slot.id==='string'&&/^[\w-]{32}$/.test(slot.id))armed={id:slot.id}
        if(!armed||!Number.isSafeInteger(slot.until)||slot.until<=Date.now()){
          warn='Railway did not confirm the test. If it received the token, the test may remain active for up to ten minutes.'
          await cleanup()
          return
        }
        step='armed';deadline=Math.min(slot.until,Date.now()+600000,pending.expiresAt)
      })
    }else return deny()
    return go()
  }

  const server=http.createServer({headersTimeout:12000,requestTimeout:20000},(req,res)=>{
    handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500,headers);res.end('Reopen the test.')})
  })
  await new Promise((ok,err)=>server.once('error',err).listen(port,'127.0.0.1',ok))
  origin='http://127.0.0.1:'+server.address().port
  return {origin,url:origin+launch,close}
}
