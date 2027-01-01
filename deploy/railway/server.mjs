// One owner, one replica. Use a renewable private connection OR the legacy relay.
import {openLink} from './link.mjs'
import {createTest} from './direct.mjs'
import {validSteering} from '../../plan-check/meal.mjs'
import {validateActions,validateContext} from '../../public/chat-data.js'
import http from 'node:http'
import {createHash,createHmac,timingSafeEqual,randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {extname} from 'node:path'
import {pathToFileURL} from 'node:url'

const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png',
  '.woff2':'font/woff2','.webmanifest':'application/manifest+json','.txt':'text/plain'}
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin',
  'Strict-Transport-Security':'max-age=31536000',
  'Content-Security-Policy':"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  'Permissions-Policy':'geolocation=(), microphone=()'}
const shell=new Set(['index.html','app.js','sync.js','data.js','foods.js','icons.js','trends.js','sw.js',
  'styles.css','trends.css','chat-data.js','chat.js','chat.css','markdown.js','markdown-it.min.js',
  'dm-sans.woff2','fraunces.woff2','citrus.png','illustrations.png'])
const icons=new Set(['manifest.webmanifest','apple-touch-icon.png','icon-192.png','icon-512.png','zest.svg'])
const hour=3600000, ttl=90*24*hour, keyName='__Host-zest'
const hash=s=>createHash('sha256').update(s).digest('hex')
const equal=(a,b)=>Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))
const random=()=>randomBytes(24).toString('base64url')
const code=()=>randomBytes(4).toString('hex').toUpperCase()
const errors=new Map(Object.entries({
  INVALID_INPUT:[400,'Try a shorter description or choose a different photo.'],
  PLAN_DISABLED:[403,'Open Zest Connect on your Mac to connect your ChatGPT plan.'],
  PLAN_INELIGIBLE:[403,'This account cannot use the ChatGPT plan connection.'],
  PLAN_LIMIT:[429,'ChatGPT usage limit reached. Check usage in ChatGPT.'],
  MODEL_UNAVAILABLE:[422,'GPT-6.3 Astra is unavailable for this input on your plan.'],
  MAX_UNAVAILABLE:[422,'Max reasoning is unavailable for this request. No lower setting was used.'],
  SEARCH_UNAVAILABLE:[422,'Web search could not be completed for this estimate. Nothing was logged.'],
  TEMPORARY:[503,'ChatGPT is temporarily unavailable. Try later.'],
  INCOMPLETE:[502,'ChatGPT could not finish the estimate. Usage may still count.'],
  NETWORK:[502,'Check that your Mac is awake with Zest Connect running.'],
  UNSUPPORTED:[422,'Your ChatGPT plan did not support this request.'],
  BUSY:[429,'An estimate is still in progress. Please wait.'],
  SUPERSEDED:[409,'A newer message replaced this request.'],
  UNKNOWN:[502,'Unable to finish your estimate.']
}))
async function read(req,max,binary=false){
  if(Number(req.headers['content-length'])>max)throw Error()
  let n=0
  const parts=[]
  for await(const part of req){if((n+=part.length)>max)throw Error();parts.push(part)}
  const body=Buffer.concat(parts)
  return binary?body:body.toString()
}
function object(value){return !!value && typeof value==='object'&&!Array.isArray(value)}
function reply(res,status,data,extra={}){
  if(res.destroyed||res.writableEnded)return
  res.writeHead(status,{...headers,'Content-Type':'application/json',...extra})
  res.end(data===undefined?undefined:JSON.stringify(data))
}
function deny(res,status=403){reply(res,status,{error:'Unavailable'})}
function redirect(res,path,extra={}){reply(res,303,undefined,{Location:path,...extra})}

export async function start({domain,port=0,host='127.0.0.1',ownerHash,macHash,sessionKey,directHostID,renewal,diary,photoCheck=true,fetcher=fetch,pollMs=24000,jobMs=270000}={}){
  if(typeof domain!=='string'||!/^[a-z0-9][a-z0-9-]{0,62}\.up\.railway\.app$/.test(domain)
    ||![ownerHash,macHash,sessionKey].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x))
    ||new Set([ownerHash,macHash,sessionKey]).size!==3)throw Error('Check Zest configuration')
  const origin='https://'+domain
  if(renewal && [ownerHash,macHash,sessionKey].includes(renewal.secret))throw Error('Check Zest configuration')
  const link=renewal?openLink({dir:renewal.dir,secret:renewal.secret,hostID:directHostID,ownerHash,origin,fetcher}):null
  const direct=link?null:createTest({origin,ownerHash,hostID:directHostID,fetcher})
  const sign=t=>createHmac('sha256',sessionKey).update(origin+'|'+ownerHash+'|'+t).digest('base64url')
  function valid(req){
    const value=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(keyName+'='))?.slice(keyName.length+1)
    if(!value||!/^\d{13}\.[\w-]{43}$/.test(value))return false
    const [t,mac]=value.split('.')
    return Number(t)>Date.now()&&equal(mac,sign(t))
  }
  let listener=null,job=null
  const diagnostics=new Map(),boot=code()
  function prune(){
    for(const [k,row] of diagnostics)if(Date.now()-row.at>24*hour||diagnostics.size>50)diagnostics.delete(k)
  }
  function respondMeal(res,record,{items,model,webSearch,reasoning,sources,reply:answer,actions},context,emit){
    // The phone applies the validated batch to the matching snapshot and syncs once.
    if(context&&!validateActions(actions,context.entries))throw Error('INCOMPLETE')
    record.model=model
    record.steps.push(context||items.length?'PLAN_COMPLETED':'NO_FOOD')
    // The diagnostics map keeps the mode, never queries, source URLs, or food data.
    const details={}
    if(webSearch===true && reasoning==='max'){
      record.reasoning=details.reasoning='max'
      record.webSearch=details.webSearch=true
      details.sources=Array.isArray(sources)?sources.slice(0,6):[]
    }
    const result=context?{reply:answer,actions}:{items,unknown:[],method:'ChatGPT · '+model}
    const data={check:record.check,model,...result,...details}
    if(emit)emit({type:'done',data})
    else reply(res,200,data)
  }
  function finish(data){
    const current=job
    if(!current)return
    clearTimeout(job.timer);job=null
    const {res,record}=current
    if(!record){
      return data?.disconnected===true ? reply(res,200,{connected:false,revoked:data.revoked===true}) : deny(res,503)
    }
    record.ms=Date.now()-record.at
    if(data?.ok===true&&Array.isArray(data.items)&&data.items.length<=12&&
      typeof data.model==='string'&&/^gpt-[\w.-]{1,96}$/.test(data.model)){
      respondMeal(res,record,data)
    }else{
      const reason=errors.has(data?.error)?data.error:'UNKNOWN'
      const [status,error]=errors.get(reason)
      record.steps.push(reason)
      reply(res,status,{check:record.check,error})
    }
  }
  function dispatch(res,meal){
    if(job)return reply(res,429,{error:errors.get('BUSY')[1]})
    if(!listener)return reply(res,503,{error:errors.get('NETWORK')[1]})
    const worker=listener;listener=null;clearTimeout(worker.timer)
    let record
    if(meal){
      record={at:Date.now(),check:code(),steps:['PLAN_REQUEST']}
      diagnostics.set(record.check,record);prune()
    }
    job={res,id:random(),record,timer:setTimeout(()=>finish({error:'NETWORK'}),jobMs)}
    reply(worker.res,200,meal?{id:job.id,action:'estimate',text:meal.text,image:meal.image}:{id:job.id,action:'disconnect'})
  }
  async function estimate(res,data,stream=false){
    const record={at:Date.now(),check:code(),steps:['PLAN_REQUEST']}
    diagnostics.set(record.check,record);prune()
    const controller=new AbortController()
    let heartbeat
    const cancel=()=>{clearInterval(heartbeat);controller.abort()}
    res.once('close',cancel)
    const emit=stream?event=>{
      if(res.destroyed||res.writableEnded)return
      heartbeat.refresh()
      res.write(JSON.stringify(event)+'\n')
    }:null
    try{
      if(emit){
        // Keep an otherwise silent stream open through idle proxies. Blank
        // lines are ignored by readChat and never appear as activity events.
        heartbeat=setInterval(()=>{
          if(!res.destroyed&&!res.writableEnded)res.write('\n')
        },12000)
        res.writeHead(200,{...headers,'Content-Type':'application/x-ndjson; charset=utf-8',
          'X-Zest-Check':record.check,
          'Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'})
        res.flushHeaders()
      }
      const result=await link.estimate(data,controller.signal,emit)
      respondMeal(res,record,result,data.context,emit)
    }catch(e){
      if(controller.signal.aborted){
        record.steps.push('CLIENT_CLOSED')
        return
      }
      const reason=errors.has(e.message)?e.message:'UNKNOWN'
      const [status,message]=errors.get(reason)
      const error=reason==='NETWORK'?'Railway could not reach OpenAI. Try again later.':
        reason==='PLAN_DISABLED'?'Open Zest Link on your Mac to reconnect your ChatGPT plan.':message
      record.steps.push(reason)
      if(emit)emit({type:'error',error,check:record.check})
      else reply(res,status,{check:record.check,error})
    }finally{
      clearInterval(heartbeat)
      res.off('close',cancel)
      record.ms=Date.now()-record.at
      if(emit&&!res.destroyed&&!res.writableEnded)res.end()
    }
  }
  async function diaryRequest(req,res,path,get){
    if(!diary)return deny(res,503)
    const photo=path.match(/^\/api\/photos\/([a-f0-9-]{36})$/)?.[1]
    if(!photo&&path!=='/api/diary')return deny(res,404)
    try{
      if(get){
        if(!photo)return reply(res,200,diary.read())
        const bytes=await diary.getPhoto(photo)
        res.writeHead(200,{...headers,'Content-Type':'image/jpeg','Cross-Origin-Resource-Policy':'same-origin'})
        return res.end(bytes)
      }
      if(req.method!=='POST'||req.headers.origin!==origin)return deny(res)
      if(photo){
        if(req.headers['content-type']!=='image/jpeg')return deny(res,415)
        await diary.putPhoto(photo,await read(req,1350000,true))
        return reply(res,200,{ok:true})
      }
      if(req.headers['content-type']!=='application/json')return deny(res,415)
      let change
      try{change=JSON.parse(await read(req,6100000))}catch{return deny(res,400)}
      return reply(res,200,diary.save(change))
    }catch(e){
      const code=e.message==='CONFLICT'?409:e.message==='MISSING'?404:e.message==='INVALID'?400:503
      return deny(res,code)
    }
  }
  async function handle(req,res){
    const path=req.url,get=req.method==='GET'||req.method==='HEAD'
    if(get&&path==='/healthz')return reply(res,200,{ok:true,...(link?{renewal:true}:{}),...(diary?{diary:true,photos:photoCheck}:{})})
    if(req.headers.host!==domain || (req.headers.origin!==undefined&&req.headers.origin!==origin)||
       !/^\/(?!\/)/.test(path))return deny(res)
    if(path.startsWith('/bridge/')){
      // No browser credentials accepted here. The hashed verifier is distinct from the phone session.
      const auth=req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)
      if(!auth||!equal(hash(auth[1]),macHash)||req.method!=='POST'||req.headers.origin!==undefined)return deny(res)
      if(link){
        if(!path.startsWith('/bridge/link/'))return deny(res)
        if(req.headers['content-type']!=='application/json')return deny(res,400)
        const data=JSON.parse(await read(req,92000))
        if(!object(data))return deny(res,400)
        const [status,result]=await link.admin(path.slice('/bridge/link/'.length),data)
        return reply(res,status,result)
      }
      if(path.startsWith('/bridge/direct/')){
        if(req.headers['content-type']!=='application/json')return deny(res,400)
        const data=JSON.parse(await read(req,26000))
        if(!object(data))return deny(res,400)
        const [status,result]=await direct.admin(path.slice('/bridge/direct/'.length),data)
        return reply(res,status,result)
      }
      if(path==='/bridge/verify')return reply(res,200,{paired:true})
      if(path==='/bridge/wait'){
        if(job||listener)return deny(res,409)
        const drop=()=>{if(listener?.res===res){clearTimeout(listener.timer);listener=null}}
        listener={res,timer:setTimeout(()=>{drop();reply(res,204)},pollMs)}
        res.once('close',drop)
        return
      }
      if(path==='/bridge/result'){
        const data=JSON.parse(await read(req,48000))
        if(!job||!object(data)||data.id!==job.id)return deny(res,409)
        finish(data);return reply(res,204)
      }
      return deny(res,404)
    }
    if(link&&(path==='/direct'||path==='/unlock/direct'))return get?redirect(res,'/'):deny(res)
    if(path==='/direct'){
      if(!valid(req))return get?redirect(res,'/unlock/direct'):deny(res,401)
      if(get)return res.writeHead(200,{...headers,'Content-Type':mime['.html']}).end(direct.status())
      if(req.method!=='POST'||req.headers.origin!==origin||
        !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']||''))return deny(res)
      const form=new URLSearchParams(await read(req,128))
      if(form.size!==1||!form.has('nonce'))return deny(res,400)
      await direct.run(form.get('nonce'))
      return redirect(res,'/direct')
    }
    if(path==='/unlock'||path==='/unlock/direct'){
      if(get){
        let html=await readFile(new URL('./unlock.html',import.meta.url),'utf8')
        if(path==='/unlock/direct')html=html.replace('action="/unlock"','action="/unlock/direct"')
          .replace('Open your diary','Unlock the Railway test').replace('Open Zest</button>','Continue to the test</button>')
        return res.writeHead(200,{...headers,'Content-Type':mime['.html']}).end(html)
      }
      if(req.method!=='POST'||req.headers.origin!==origin||
        !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type']||''))return deny(res)
      const input=new URLSearchParams(await read(req,512)).get('code')?.trim()||''
      if(!/^[\w-]{32}$/.test(input)||!equal(hash(input),ownerHash))return redirect(res,path+'#retry')
      const expiry=Date.now()+ttl
      return redirect(res,path==='/unlock/direct'?'/direct':'/',{'Set-Cookie':keyName+'='+expiry+'.'+sign(expiry)+'; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age='+ttl/1000})
    }
    if(path.startsWith('/api/')){
      if(!valid(req))return deny(res,401)
      if(['cross-site','same-site'].includes(req.headers['sec-fetch-site']))return deny(res)
      if(path==='/api/diary'||path.startsWith('/api/photos/'))return diaryRequest(req,res,path,get)
      if(get&&path==='/api/models')return reply(res,200,link?{...link.status(),check:boot}:{provider:'plan',host:'mac',renewable:true,
        connected:!!listener||!!job,check:boot})
      if(get&&/^\/api\/check\/[0-9A-F]{8}$/.test(path)){
        prune()
        const record=diagnostics.get(path.slice(-8))
        if(!record)return deny(res,404)
        const {at,...safe}=record
        return reply(res,200,safe)
      }
      if(req.method!=='POST'||req.headers.origin!==origin||
        !/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return deny(res)
      const chat=path==='/api/chat'
      const data=JSON.parse(await read(req,chat?2048000:path==='/api/estimate'?1810000:128))
      if(!object(data))return deny(res,400)
      if(path==='/api/disconnect'&&!Object.keys(data).length){
        if(!link)return dispatch(res,null)
        return reply(res,200,{connected:false,revoked:await link.disconnect()})
      }
      if(path==='/api/test-event'){
        const record=diagnostics.get(data.check)
        const event=data.step==='saved'?'SAVED':data.step==='trend'?'TRENDS':''
        if(!record?.steps.includes('PLAN_COMPLETED')||!event)return deny(res,400)
        if(!record.steps.includes(event))record.steps.push(event)
        return reply(res,200,{ok:true})
      }
      if(!chat&&path!=='/api/estimate')return deny(res,404)
      if(chat&&!link)return reply(res,503,{error:'Diary chat requires a linked Railway service.'})
      if(chat&&!validateContext(data.context))return deny(res,400)
      const fields=chat?['text','provider','image','context','steer']:['text','provider','image']
      if(data.provider!=='plan'||typeof data.text!=='string'||data.text.length>700||
         !(data.text.trim()||data.image)||Object.keys(data).some(k=>!fields.includes(k))||
         (data.image!=null&&(typeof data.image!=='string'||data.image.length>1800000||
         !data.image.startsWith('data:image/jpeg;base64,'))))return deny(res,400)
      if(chat&&!validSteering(data))return deny(res,400)
      const stream=chat&&req.headers.accept?.split(',').some(type=>type.trim().toLowerCase().split(';')[0]==='application/x-ndjson')
      return link?estimate(res,data,stream):dispatch(res,data)
    }
    if(!get)return deny(res,405)
    const name=path.split('?')[0].slice(1)||'index.html'
    if(!icons.has(name)){
      if(!shell.has(name))return deny(res,404)
      if(!valid(req))return name==='index.html'?redirect(res,'/unlock'):deny(res,401)
    }
    const body=await readFile(new URL('../../public/'+name,import.meta.url))
    res.writeHead(200,{...headers,'Content-Type':mime[extname(name)],'Cache-Control':'private, no-cache'}).end(body)
  }
  const server=http.createServer({headersTimeout:10000,requestTimeout:25000},(req,res)=>{
    handle(req,res).catch(()=>{if(!res.headersSent)deny(res,400);else res.end()})
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,host,resolve))
  return {port:server.address().port,async close(){
    direct?.close()
    const stopped=link?.close()
    if(listener){clearTimeout(listener.timer);reply(listener.res,503);listener=null}
    finish({error:'NETWORK'})
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
    await Promise.all([stopped,diary?.close()])
  }}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  let stage='private mount'
  try{
    const {prepare}=await import('./storage.mjs')
    const renewal=prepare()
    let diary,photoCheck
    if(process.env.ZEST_DIARY_KEY!==undefined){
      const env=process.env
      try{
        stage='database module'
        const {openDiary}=await import('./diary.mjs')
        stage='database configuration'
        if(!renewal||[renewal.secret,env.ZEST_SESSION_KEY,env.ZEST_OWNER_HASH,env.ZEST_MAC_HASH].includes(env.ZEST_DIARY_KEY))throw Error()
        // If the bucket is temporarily unavailable, keep the encrypted
        // diary and the iPhone upload queue intact.
        const unavailable=async()=>{throw Error('STORAGE')}
        let photos={get:unavailable,put:unavailable,remove:unavailable}
        photoCheck=false
        try{
          stage='photo module'
          const {openPhotos}=await import('./photos.mjs')
          for(const field of ['BUCKET','REGION','ENDPOINT','ACCESS_KEY_ID','SECRET_ACCESS_KEY']){
            stage='photo variable '+field
            const value=env['ZEST_PHOTO_'+field]
            if(!value||value.startsWith('$'+'{{'))throw Error()
          }
          stage='photo endpoint configuration'
          photos=openPhotos({bucket:env.ZEST_PHOTO_BUCKET,endpoint:env.ZEST_PHOTO_ENDPOINT,
            region:env.ZEST_PHOTO_REGION,accessKeyId:env.ZEST_PHOTO_ACCESS_KEY_ID,secretAccessKey:env.ZEST_PHOTO_SECRET_ACCESS_KEY})
          stage='bucket connectivity'
          await photos.probe()
          photoCheck=true
          console.log('Photo storage verified')
        }catch(e){diagnose(stage,e)}
        stage='encrypted database'
        diary=openDiary({dir:renewal.dir,secret:env.ZEST_DIARY_KEY,photos})
        console.log('Diary storage verified')
      }catch(e){diagnose(stage,e)}
      delete env.ZEST_DIARY_KEY
      delete env.ZEST_PHOTO_ACCESS_KEY_ID
      delete env.ZEST_PHOTO_SECRET_ACCESS_KEY
    }
    stage='private connection'
    const app=await start({renewal,diary,photoCheck,host:'0.0.0.0',port:Number(process.env.PORT||3000),
      domain:process.env.ZEST_DOMAIN,directHostID:process.env.ZEST_DIRECT_HOST_ID,ownerHash:process.env.ZEST_OWNER_HASH,
      macHash:process.env.ZEST_MAC_HASH,sessionKey:process.env.ZEST_SESSION_KEY})
    console.log('Zest is ready')
    for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>app.close())
  }catch(e){diagnose(stage,e);process.exitCode=1}
  function diagnose(area,e){
    const safe=['ERR_UNKNOWN_BUILTIN_MODULE','ERR_MODULE_NOT_FOUND','ERR_UNSUPPORTED_DIR_IMPORT',
      'ERR_REQUIRE_ESM','ENOENT','EACCES','EPERM','ERR_SQLITE_ERROR']
    const status=area==='bucket connectivity'&&Number.isInteger(e?.httpStatus)?' (HTTP '+e.httpStatus+')':''
    console.error('Unavailable at '+area+(safe.includes(e?.code)?' ('+e.code+')':status))
  }
}
