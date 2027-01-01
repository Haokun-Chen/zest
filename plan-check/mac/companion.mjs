// Only the local, authenticated browser can configure this Mac. The relay
// receives the Zest pairing code. It never handles the OpenAI authorization.
import http from 'node:http'
import {lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {fresh, registry, authorize, exchange, revoke} from '../oauth.mjs'
import {openVault} from '../vault.mjs'
import {page, form, esc, headers as policies, posted, messages} from '../zest.mjs'

const validOrigin=s=>typeof s==='string' &&
  /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(s)
const validCode=s=>typeof s==='string' && /^[\w-]{32}$/.test(s)
const cleanup=' Disconnect Zest in ChatGPT under Settings → Security and login → Sign in with ChatGPT.'
const quit='<button class="secondary">Quit companion</button>'
const style=`<style>
  input[type=url],input[type=password]{width:100%;height:48px;padding:10px;border-radius:12px;border:1px solid #a3b7aa;color:#183f35;font:16px system-ui;margin-top:6px}
  input[readonly]{background:#f4f6ed}
  form+form{margin-top:10px} .meal{overflow-wrap:anywhere}
  .warning{padding:14px;background:#fff0d8;color:#743c06;border-radius:12px}
</style>`

function settings(dir,pin){
  if(pin&&!validOrigin(pin))throw Error('HOST')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const root=lstatSync(dir)
  if(!root.isDirectory()||root.uid!==process.getuid()||(root.mode&0o777)!==0o700)throw Error('STORAGE')
  const path=join(dir,'site.json')
  function read(){
    try{
      const st=lstatSync(path)
      if(!st.isFile()||st.uid!==process.getuid()||st.nlink!==1||(st.mode&0o777)!==0o600||st.size>512)throw Error('STORAGE')
      const {origin,code}=JSON.parse(readFileSync(path,'utf8'))
      if(!validOrigin(origin)||!validCode(code)||(pin&&pin!==origin))throw Error('HOST')
      return {origin,code}
    }catch(e){if(e.code==='ENOENT')return null;throw e}
  }
  function save(site){
    const temp=join(dir,fresh()+'.part')
    writeFileSync(temp,JSON.stringify(site),{flag:'wx',mode:0o600})
    try{renameSync(temp,path)}catch(e){unlinkSync(temp);throw e}
  }
  return {read,save}
}

export async function companion({verifyPair,serveRelay,defaultOrigin='',port=38167,
  dir=join(homedir(),'.zest-plan'),oauth={authorize,exchange,revoke},fetcher=fetch}={}){
  const registrations=registry(dir)
  const base=join(dir,'connector')
  const config=settings(base,defaultOrigin)
  let site=config.read(),pin=site?.origin||defaultOrigin
  let local,vault,relay,tx,pending,timer,work,closing
  let state='pair',connection='offline',warn='',launched=false
  const launch='/open/'+fresh(),csrf=fresh(),cookie='zestlocal_'+fresh().slice(0,10)+'='+fresh()
  const act=(path,html)=>form(path,csrf,html)
  const address=()=>'<div class="meal"><b>Your diary</b><br><a rel="noreferrer" target="_blank" href="'+site.origin+'">'+site.origin+'</a></div>'
  function view(){
    const screen=(title,body)=>page(title,style+(warn?'<p role="alert" class="warning">'+esc(warn)+'</p>':'')+body)
    if(work)return screen('Checking your connection','<p>This page will update automatically.</p>')
    const end=act('quit',quit)
    if(state==='pair')return screen('Pair your Mac',`
      <p>Connect your own Zest diary. Your ChatGPT authorization stays on this Mac.</p>
      ${act('pair',`<label>Railway address<input type="url" name="origin" required maxlength="100" value="${pin}" ${pin?'readonly':''} placeholder="https://your-site.up.railway.app" autocomplete="off"></label>
      <label>Private Zest code<input type="password" name="code" required autocomplete="off" maxlength="64"></label>
      <small>Check the address before pairing. Only enter the Zest code for your own deployment. Keep it private.</small>
      <button>Pair with Zest</button>`)}${end}`)
    if(state==='signing')return screen('Finish signing in','<p>Complete sign-in on OpenAI’s site in this browser.</p>'+act('cancel','<button>Cancel sign-in</button>')+end)
    if(state==='review')return screen('Enable estimates?',address()+`
      <p>When you tap Estimate, the meal text and photo travel through your private Railway service to this Mac. This Mac sends them to OpenAI with your ChatGPT plan and returns the estimates through Railway.</p>
      <p>Keep the companion running and this Mac awake and online. Zest saves and renews your authorization on this Mac. Anyone with access to your private service could use your allowance.</p>
      <p>To stay within your plan, turn off extra credits for apps in <a target="_blank" rel="noreferrer" href="https://chatgpt.com/settings/usage">ChatGPT usage settings ↗</a>.</p>
      ${act('enable','<label><input type="checkbox" name="yes" value="1" required> I verified my diary, ChatGPT account and usage settings.</label><button>Enable on this Mac</button>')}
      ${act('cancel','<button class="secondary">Cancel and revoke</button>')}`)
    if(vault.current()){
      const live=state==='live',online=live&&connection==='online'
      return screen(online?'Ready for your iPhone':live?'Connecting to Zest':'Reconnect your Mac',address()+`
        <p>${online?'Open the diary in Safari on your iPhone and try a meal.':live?'Waiting for your private diary. Check your internet connection.':'Your authorization is saved on this Mac.'}</p>
        <p>Keep this Mac awake and online for estimates. Closing the tab leaves the companion running. To return, open <b>${local}</b> in this browser. Quitting pauses estimates and keeps your sign-in for later.</p>
        ${!live?act('resume','<button>Reconnect</button>')+act('repair','<button class="secondary">Update Zest code</button>'):''}
        ${act('disconnect','<button class="secondary">Disconnect ChatGPT</button>')}${end}
        <small>Disconnect removes local plan access and requests revocation with OpenAI.</small>`)
    }
    const options=registrations.accounts.map(({id},i)=>'<option value="'+i+'">Zest · …'+esc(id.slice(-6))+'</option>').join('')
    const choose=options?'<label>Saved connection<select name="account">'+options+'<option value="new">Another account</option></select></label>':''
    return screen('Connect your plan',address()+`
      <p>Choose your Pro account and approve <b>Use your ChatGPT plan</b> if offered. You’ll review the permission here before enabling estimates.</p>
      ${act('authorize',choose+'<button data-oai-siwc-button>Continue with ChatGPT</button>')}
      ${act('repair','<button class="secondary">Update Zest code</button>')}${end}
      <small>Only sign in on auth.openai.com. The private Zest code is saved separately on this Mac.</small>`)
  }

  function stopRelay(){
    const active=relay
    relay=null
    active?.stop()
    connection='offline'
  }
  async function clearPending(){
    const grant=pending
    pending=null
    if(grant&&!await oauth.revoke(grant,fetcher))warn+=cleanup
  }
  function close(){
    if(!closing){
      closing=Promise.resolve().then(async()=>{
        clearTimeout(timer)
        tx=null
        stopRelay()
        await work
        await clearPending()
        await vault?.close()
        await new Promise(resolve=>server.close(resolve))
      })
    }
    return closing
  }
  function background(task){
    clearTimeout(timer)
    warn=''
    work=Promise.resolve().then(task).catch(async err=>{
      warn=(messages.get(err.message)||'Couldn’t complete setup. Check your connection and retry.')+(err.cleanupFailed?cleanup:'')
      await clearPending()
      state=vault.current()?'resume':site?'account':'pair'
    }).finally(()=>{
      work=null
      if(closing)return
      if(state==='review'||state==='signing'){
        timer=setTimeout(()=>{
          tx=null
          state='account'
          background(async()=>{warn='Sign-in timed out. Please try again.';await clearPending()})
        },state==='review'?600000:900000)
        timer.unref()
      }
    })
  }

  async function reconnect(){
    stopRelay()
    state='resume'
    if(!await verifyPair(site.origin,site.code)){
      warn='Couldn’t verify this diary. Check the connection or update your private code.'
      return
    }
    await vault.ensure()
    if(closing)return
    state='live'
    relay=serveRelay({origin:site.origin,code:site.code,vault,onState(status){
      connection=status
    }})
  }

  async function handle(req,res){
    const deny=()=>res.writeHead(403,policies).end('Return to the Zest companion tab.')
    const go=(url='/')=>res.writeHead(303,{...policies,Location:url}).end()
    if(closing||!local||req.headers.host!==new URL(local).host||!/^\/(?!\/)/.test(req.url))return deny()
    const u=new URL(req.url,local)
    if(u.origin!==local)return deny()
    if(!launched&&req.method==='GET'&&req.url===launch){
      launched=true
      return res.writeHead(303,{...policies,Location:'/', 'Set-Cookie':cookie+'; Path=/; SameSite=Lax; HttpOnly'}).end()
    }
    if(!req.headers.cookie?.split(/;\s*/).includes(cookie))return deny()
    if(!work&&state==='live'&&(!vault.current()||connection==='rejected'||connection==='disconnected')){
      stopRelay()
      state=vault.current()?'resume':'account'
      warn=state==='account'?'ChatGPT is disconnected.':'Check your private Zest code and reconnect.'
    }
    if(req.method==='GET'&&req.url==='/'){
      const interval=work?2:state==='live'?(connection==='online'?30:4):null
      return res.writeHead(200,{...policies,'Content-Type':'text/html; charset=utf-8',...(interval?{Refresh:String(interval)}:{})}).end(view())
    }
    if(work)return deny()
    if(req.method==='GET'&&u.pathname==='/auth/callback'&&tx&&state==='signing'&&tx.state===u.searchParams.get('state')){
      const attempt=tx
      tx=null
      background(async()=>{
        pending=await oauth.exchange(attempt,u.searchParams,registrations,fetcher)
        if(!pending?.refresh)throw Error('PLAN_DISABLED')
        state='review'
      })
      return go()
    }
    if(req.method!=='POST'||req.headers.origin!==local||req.url!==u.pathname)return deny()
    const p=await posted(req)
    if(!p||p.get('csrf')!==csrf||closing||work)return deny()
    const path=u.pathname
    if(path==='/quit'){
      res.writeHead(200,{...policies,'Content-Type':'text/html; charset=utf-8'}).end(page('Companion stopped','<p>You can close this tab. Open the app again to reconnect.</p>'))
      void close()
      return
    }
    if(state==='pair'&&path==='/pair'){
      const origin=(p.get('origin')||'').trim().replace(/\/$/,'')
      const code=(p.get('code')||'').trim()
      if(!validOrigin(origin)||(pin&&pin!==origin)||!validCode(code)){
        warn='Enter your exact HTTPS Railway address and 32-character Zest code.'
        return go()
      }
      background(async()=>{
        if(!await verifyPair(origin,code)){
          warn='Couldn’t verify this diary. Check the address, private code and connection.'
          return
        }
        config.save({origin,code})
        site={origin,code}
        pin=origin
        state='account'
        if(vault.current())await reconnect()
      })
    }else if((state==='resume'||state==='account')&&path==='/repair'){
      state='pair';warn=''
    }else if(state==='resume'&&path==='/resume'){
      background(reconnect)
    }else if(state==='account'&&!vault.current()&&path==='/authorize'){
      const choice=p.get('account')??'new'
      if(choice!=='new'&&(!/^\d+$/.test(choice)||!registrations.accounts[choice]))return deny()
      tx=oauth.authorize(local,registrations.host,choice==='new'?null:registrations.accounts[choice])
      state='signing'
      background(()=>{})
      return go(tx.url)
    }else if((state==='signing'||state==='review')&&path==='/cancel'){
      tx=null;state='account';background(clearPending)
    }else if(state==='review'&&path==='/enable'&&p.get('yes')==='1'&&pending){
      background(async()=>{
        vault.import(pending)
        pending.access=pending.refresh=null
        pending=null
        await reconnect()
      })
    }else if((state==='live'||state==='resume')&&path==='/disconnect'){
      stopRelay()
      background(async()=>{
        state='account'
        warn=await vault.disconnect()?'ChatGPT disconnected.':'Remote revocation was not confirmed.'+cleanup
      })
    }else return deny()
    return go()
  }

  const server=http.createServer({headersTimeout:12000,requestTimeout:20000},(req,res)=>{
    handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500,policies);res.end('Reopen the companion.')})
  })
  // Reserve the single loopback port before touching renewable credentials.
  await new Promise((ok,err)=>server.once('error',err).listen(port,'127.0.0.1',ok))
  try{
    vault=openVault({dir:join(base,'vault'),fetcher})
    if(vault.current()&&!site)throw Error('STORAGE')
    local='http://127.0.0.1:'+server.address().port
    if(vault.current())background(reconnect)
    else if(site)state='account'
  }catch(e){await close();throw e}
  return {origin:local,url:local+launch,close}
}
