import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {setTimeout as pause} from 'node:timers/promises'
import {randomBytes,createHash} from 'node:crypto'
import {start} from './server.mjs'
import {serveRelay,verifyPair} from '../../plan-check/mac/relay.mjs'
import {readChat} from '../../public/chat-data.js'

const searchItem={type:'web_search_call',status:'completed',action:{type:'search',
  queries:['private example'],sources:[{type:'url',url:'https://nutrition.example.test/pear'}]}}
const domain='example.up.railway.app', origin='https://'+domain
const hash=(s,fmt='hex')=>createHash('sha256').update(s).digest(fmt)
async function fixture(t,options={}){
  const code=randomBytes(24).toString('base64url')
  const app=await start({domain,ownerHash:hash(code),macHash:hash(hash('zest-connector:'+code,'base64url')),
    sessionKey:randomBytes(32).toString('hex'),pollMs:800,jobMs:1200,...options})
  t.after(()=>app.close())
  function request(path,{headers={},body,method='GET',signal,onData,onHeaders}={}){
    return new Promise((ok,err)=>{
      const req=http.request({port:app.port,host:'127.0.0.1',path,headers:{host:domain,...headers},method,signal},res=>{
        onHeaders?.(res.headers)
        const chunks=[]
        res.on('data',p=>{chunks.push(p);onData?.(p)})
        res.on('end',()=>ok({status:res.statusCode,body:Buffer.concat(chunks).toString(),bytes:Buffer.concat(chunks),headers:res.headers}))
        res.on('error',err)
      })
      req.on('error',err);req.end(body)
    })
  }
  const login=(value=code)=>request('/unlock',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:'code='+value})
  const cookie=(await login()).headers['set-cookie'][0].split(';')[0]
  const get=path=>request(path,{headers:{cookie}})
  const post=(path,body,from=origin)=>request(path,{method:'POST',headers:{cookie,origin:from,'content-type':'application/json'},body:JSON.stringify(body)})
  const fetcher=async(url,opts)=>{
    assert.equal(new URL(url).origin,origin)
    assert.ok(!JSON.stringify(opts).includes('synthetic-credential'))
    const r=await request(new URL(url).pathname,opts)
    return new Response(r.body||null,{status:r.status,headers:r.headers})
  }
  return {request,get,post,login,code,cookie,fetcher,close:app.close}
}
test('private by default, no trust in upstream identity headers, exact origin and asset list',async t=>{
  await assert.rejects(()=>start({domain}))
  const {get,post,request,code,login,cookie}=await fixture(t)
  assert.equal((await request('/healthz',{headers:{host:'healthcheck.railway.app'}})).status,200)
  assert.equal((await request('/')).headers.location,'/unlock')
  assert.equal((await request('/unlock')).status,200)
  assert.equal((await request('/api/models',{headers:{'tailscale-user-login':'owner'}})).status,401)
  assert.equal((await request('/api/models',{headers:{cookie:cookie+'1'}})).status,401)
  assert.equal((await request('/api/models',{headers:{host:'other.up.railway.app',cookie}})).status,403)
  assert.equal((await login('different')).headers['set-cookie'],undefined)
  const r=await login()
  assert.match(r.headers['set-cookie'][0],/Secure; HttpOnly; SameSite=Lax/)
  assert.ok(!cookie.includes(code))
  assert.equal((await post('/api/disconnect',{},'https://other.up.railway.app')).status,403)
  assert.equal((await post('/bridge/wait',{})).status,403)
  assert.equal((await get('/.env')).status,404)
  assert.equal((await get('/../plan-check/oauth.mjs')).status,404)
  assert.equal((await get('/')).status,200)
  assert.equal((await get('/styles.css?plan=6')).status,200)
  assert.equal(JSON.parse((await get('/api/models')).body).connected,false)
  assert.equal((await post('/api/estimate',{provider:'plan',text:'a pear'})).status,503)
})
test('paired Mac alone calls OpenAI, tests image, diary events, disconnection and no retained meal',async t=>{
  const {get,post,fetcher,code}=await fixture(t)
  assert.equal(await verifyPair(origin,code,fetcher),true)
  assert.equal(await verifyPair(origin,'a'.repeat(32),fetcher),false)
  assert.equal(await verifyPair('https://evil.invalid',code,fetcher),false)
  let session={access:'synthetic-credential'},calls=0
  const vault={ensure:async()=>session,current:()=>session,disconnect:async()=>{session=null;return true}}
  const openAI=async(url,opts)=>{
    assert.equal(opts.headers.Authorization,'Bearer synthetic-credential')
    if(url.endsWith('/models'))return Response.json({models:[{visibility:'list',slug:'gpt-5-mini'},{visibility:'list',slug:'gpt-6.3-astra'}]})
    assert.ok(opts.body.includes('synthetic pear')&&opts.body.includes('input_image'))
    assert.equal(JSON.parse(opts.body).store,false)
    calls++
    const text=JSON.stringify({items:[{name:'Pear',grams:150,kcal:84,protein:1,carbs:22,fat:0,sat:0,fiber:5,soluble:null}]})
    return new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[searchItem,{type:'message',content:[{type:'output_text',text}]}]}})+'\n\n')
  }
  const link=serveRelay({origin,code,vault,onState(){},fetcher,openAI})
  t.after(()=>link.stop())
  async function ready(){
    for(let i=0;i<40;i++){
      if(JSON.parse((await get('/api/models')).body).connected)return
      await pause(15)
    }
    assert.fail('Mac not online')
  }
  await ready()
  const r=await post('/api/estimate',{provider:'plan',text:'synthetic pear',image:'data:image/jpeg;base64,/9j/AN//2Q=='})
  assert.equal(r.status,200,r.body)
  const {items,check}=JSON.parse(r.body)
  assert.equal(items[0].food.name,'Pear')
  for(const step of ['saved','trend'])assert.equal((await post('/api/test-event',{check,step})).status,200)
  const record=await get('/api/check/'+check)
  assert.deepEqual(JSON.parse(record.body).steps,['PLAN_REQUEST','PLAN_COMPLETED','SAVED','TRENDS'])
  assert.doesNotMatch(record.body,/pear|image|credential|calories/i)
  await ready()
  assert.equal((await post('/api/disconnect',{})).status,200)
  assert.equal(session,null)
  assert.equal(calls,1)
  await link.stop()
})

import {transportFor} from '../../plan-check/mac/direct-transport.mjs'
import {createTest} from './direct.mjs'
import {randomUUID} from 'node:crypto'
const directHostID='urn:uuid:'+randomUUID()
test('iPhone runs one direct sample with the ordinary relay offline, no renewal credentials or browser tokens',async t=>{
  const token='synthetic-test-only',hits=[]
  const remote=async(url,opts)=>{
    assert.equal(opts.redirect,'error')
    if(!opts.headers.Authorization)return Response.json({},{status:401})
    assert.equal(opts.headers.Authorization,'Bearer '+token)
    hits.push(new URL(url).pathname)
    if(url.endsWith('/models'))return Response.json({models:[{visibility:'list',slug:'gpt-5-mini'},{visibility:'list',slug:'gpt-6.3-astra'}]})
    assert.match(opts.body,/oats/)
    const text=JSON.stringify({kcal:250,protein_g:8,saturated_fat_g:1,soluble_fiber_g:null})
    const e={type:'response.completed',response:{status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]}}
    await pause(15)
    return new Response('data: '+JSON.stringify(e)+'\n\n')
  }
  const {request,get,post,code,fetcher,cookie}=await fixture(t,{directHostID,fetcher:remote})
  assert.equal((await request('/direct')).headers.location,'/unlock/direct')
  assert.match((await request('/unlock/direct')).body,/action="\/unlock\/direct"/)
  assert.equal((await request('/unlock/direct',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:'code='+code})).headers.location,'/direct')
  assert.equal((await post('/bridge/direct/arm',{})).status,403)
  const sent=[]
  const mac=transportFor(origin,(url,opts)=>{sent.push(opts.body);return fetcher(url,opts)})
  const grant={access:token,refresh:'MUST_NEVER_SEND',subject:'NEVER_SEND',expiresAt:Date.now()+3500000}
  assert.equal(await mac.check('A'.repeat(32)),false)
  assert.equal(await mac.check(code),true)
  const armed=await mac.arm(code,grant)
  assert.ok(armed.until<=Date.now()+600000)
  assert.doesNotMatch(JSON.stringify(sent),/NEVER_SEND|refresh|subject/)
  assert.equal(JSON.parse((await get('/api/models')).body).connected,false)
  const screen=await get('/direct')
  assert.equal(screen.status,200)
  assert.doesNotMatch(screen.body,/synthetic-test|Bearer|refresh_token/)
  const nonce=screen.body.match(/name="nonce" value="([\w-]+)"/)[1]
  const run=(key=nonce,from=origin)=>request('/direct',{method:'POST',headers:{cookie,origin:from,
    'content-type':'application/x-www-form-urlencoded'},body:'nonce='+key})
  assert.equal((await run(nonce,'https://evil.invalid')).status,403)
  await run('other')
  assert.deepEqual(hits,[])
  await Promise.all([run(),run()])
  await run()
  assert.deepEqual(hits,['/v1/models','/v1/responses'])
  const result=(await get('/direct')).body
  assert.match(result,/250 kcal/)
  assert.doesNotMatch(result,/synthetic-test|Bearer|refresh_token/)
  assert.equal(await mac.clear(code,armed.id),true)
})
test('direct test refuses replay, renewal secrets, expired access and an unverified service',async()=>{
  let when=Date.now()
  const code=randomBytes(24).toString('base64url')
  const service=createTest({origin,ownerHash:hash(code),hostID:directHostID,now:()=>when,
    fetcher:async()=>Response.json({},{status:401})})
  const access={access:'one-shot',expiresAt:when+3555000}
  const issue=async()=>(await service.admin('ticket',{nonce:code}))[1].ticket
  const one=await issue()
  assert.equal((await service.admin('arm',{ticket:one,...access,refresh:'never'}))[0],400)
  assert.equal((await service.admin('arm',{ticket:one,...access}))[0],409)
  const late=await issue()
  when+=31000
  assert.equal((await service.admin('arm',{ticket:late,...access}))[0],409)
  const [ok,armed]=await service.admin('arm',{ticket:await issue(),...access})
  assert.equal(ok,200)
  assert.equal((await service.admin('ticket',{nonce:code}))[0],409)
  when=armed.until+1
  assert.doesNotMatch(service.status(),/name="nonce"/)
  assert.equal((await service.admin('arm',{ticket:await issue(),...access,expiresAt:when}))[0],400)
  const second=await service.admin('arm',{ticket:await issue(),...access})
  await service.admin('clear',{id:second[1].id})
  assert.doesNotMatch(service.status(),/name="nonce"/)
  const bad=transportFor(origin,async()=>Response.json({ready:true,hostID:directHostID,proof:'a'.repeat(43)}))
  assert.equal(await bad.check(code),false)
  await assert.rejects(bad.arm(code,access))
  service.close()
})

import {transportFor as linkFor} from '../../plan-check/mac/link-transport.mjs'
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
function temporaryVault(t){
  const dir=mkdtempSync(join(tmpdir(),'zest-owner-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {dir,secret:randomBytes(32).toString('hex')}
}
const newGrant=()=>({id:'app_test_client',subject:'test-subject',scopes:['resource.invoke','chatgpt.tokens.use.direct'],
  access:'synthetic-credential',refresh:'mock-renew',expiresAt:Date.now()+111000,earliestRefreshAt:0})
test('one Mac consent, Railway restart, phone estimate with rotated credentials, disconnect and no replay',async t=>{
  const renewal=temporaryVault(t)
  const sessionPath=join(renewal.dir,'session.json')
  let rotations=0,estimates=0,revoked=0,checks=0
  const remote=async(url,opts)=>{
    assert.equal(opts.redirect,'error')
    if(url.endsWith('/oauth/token')){
      assert.equal(opts.body.get('grant_type'),'refresh_token')
      assert.equal(opts.body.get('client_id'),'app_test_client')
      assert.equal(opts.body.get('refresh_token'),'mock-renew')
      rotations++
      return Response.json({access_token:'access-two',refresh_token:'renew-two',token_type:'Bearer',expires_in:3600})
    }
    if(url.endsWith('/oauth/revoke')){
      assert.equal(opts.body.get('token'),'renew-two')
      revoked++
      return new Response('')
    }
    assert.equal(opts.headers.Authorization,rotations?'Bearer access-two':'Bearer synthetic-credential')
    if(url.endsWith('/models')){
      checks++
      return Response.json({models:[{visibility:'list',slug:'gpt-5-mini'},{visibility:'list',slug:'gpt-6.3-astra'}]})
    }
    assert.equal(url,'https://api.openai.com/v1/responses')
    assert.equal(JSON.parse(opts.body).store,false)
    assert.match(opts.body,/pear/)
    estimates++
    const text=JSON.stringify({items:[{name:'Pear',grams:150,kcal:84,protein:1,carbs:22,fat:0,sat:0,fiber:5,soluble:null}]})
    const event={type:'response.completed',response:{status:'completed',output:[searchItem,{type:'message',content:[{type:'output_text',text}]}]}}
    return new Response('data: '+JSON.stringify(event)+'\n\n')
  }
  const opts={renewal,directHostID,fetcher:remote}
  const f=await fixture(t,opts)
  assert.equal(await verifyPair(origin,f.code,f.fetcher),false)
  assert.equal((await f.post('/bridge/link/check',{})).status,403)
  assert.equal((await f.get('/direct')).headers.location,'/')
  assert.equal((await f.post('/api/estimate',{provider:'plan',text:'pear'})).status,403)
  assert.deepEqual(JSON.parse((await f.request('/healthz')).body),{ok:true,renewal:true})
  let sent
  const mac=linkFor(origin,async (url,o)=>{
    assert.doesNotMatch(o.body,/mock-renew|synthetic-credential|test-subject|chatgpt.tokens/)
    const response=await f.fetcher(url,o)
    if(url.endsWith('/install')){sent=[url,o];throw Error('lost acknowledgement')}
    return response
  })
  await assert.rejects(()=>mac.check('A'.repeat(32)))
  assert.equal((await mac.check(f.code)).linked,false)
  assert.deepEqual(await mac.link(f.code,newGrant()),{linked:true})
  assert.equal((await mac.check(f.code)).linked,true)
  await assert.rejects(()=>mac.link(f.code,newGrant()))
  assert.equal(checks,1)
  assert.equal(estimates,0)
  assert.equal(rotations,0)
  assert.doesNotMatch(readFileSync(sessionPath,'utf8'),/test-subject|synthetic-credential|mock-renew/)
  assert.equal((await f.fetcher(...sent)).status,409)
  await f.close()
  const phone=await fixture(t,opts)
  const before=JSON.parse((await phone.get('/api/models')).body)
  assert.equal(before.connected,true)
  assert.equal(before.host,'railway')
  assert.equal(before.renewedAt,null)
  assert.equal(rotations,0)
  const result=await phone.post('/api/estimate',{provider:'plan',text:'pear'})
  assert.equal(result.status,200)
  const {check,items,reasoning,model,webSearch,sources}=JSON.parse(result.body)
  assert.equal(reasoning,'max')
  assert.equal(model,'gpt-6.3-astra')
  assert.equal(webSearch,true)
  assert.equal(sources[0].url,'https://nutrition.example.test/pear')
  assert.equal(items[0].food.name,'Pear')
  const diag=await phone.get('/api/check/'+check)
  assert.deepEqual(JSON.parse(diag.body).steps,['PLAN_REQUEST','PLAN_COMPLETED'])
  assert.doesNotMatch(diag.body,/pear|private example|nutrition.example.test/i)
  assert.equal(JSON.parse(diag.body).reasoning,'max')
  assert.equal(JSON.parse(diag.body).webSearch,true)
  const status=await phone.get('/api/models')
  assert.ok(JSON.parse(status.body).renewedAt>0)
  assert.doesNotMatch(status.body+diag.body+result.body,/access-two|renew-two|test-subject|app_test_client/)
  await phone.close()
  const awake=await fixture(t,opts)
  assert.equal((await awake.post('/api/estimate',{provider:'plan',text:'another pear'})).status,200)
  assert.deepEqual([rotations,estimates,checks],[1,2,3])
  assert.deepEqual(JSON.parse((await awake.post('/api/disconnect',{})).body),{connected:false,revoked:true})
  assert.equal(revoked,1)
  assert.equal(existsSync(sessionPath),false)
  assert.equal(JSON.parse((await awake.get('/api/models')).body).connected,false)
})
test('grant cannot be installed with a modified envelope or unverified plan',async t=>{
  const renewal=temporaryVault(t)
  let checks=0
  const f=await fixture(t,{directHostID,renewal,fetcher:async()=>{checks++;return Response.json({},{status:401})}})
  for(const tamper of [true,false]){
    const mac=linkFor(origin,(url,o)=>{
      if(tamper&&url.endsWith('/install')){
        const body=JSON.parse(o.body)
        body.record=(body.record[0]==='A'?'B':'A')+body.record.slice(1)
        o.body=JSON.stringify(body)
      }
      return f.fetcher(url,o)
    })
    await mac.check(f.code)
    await assert.rejects(()=>mac.link(f.code,newGrant()))
    assert.equal(checks,tamper?0:1)
    assert.equal(existsSync(join(renewal.dir,'session.json')),false)
  }
})

const photo='data:image/jpeg;base64,/9j/AN//2Q=='
const pear={name:'Pear',grams:150,kcal:84,protein:1,carbs:22,fat:0,sat:0,fiber:5,soluble:1}
const chatInput=()=>({
  provider:'plan',text:'Please change the first pear, remove the other and add this.',image:photo,
  context:{day:'2026-12-29',today:'2026-12-30',meal:'Dinner',
    entries:[{...pear,meal:'Lunch'},{...pear,meal:'Snacks'}],
    history:[{role:'user',text:'I weighed it.'},{role:'assistant',text:'How much did it weigh?'}]}
})
const batch=[
  {op:'update',ref:0,changes:{grams:175,soluble:1.2}},
  {op:'delete',ref:1},
  {op:'add',meal:'Dinner',food:{name:'小豆',grams:100,kcal:125,protein:8,carbs:25,fat:0.6,sat:0.1,fiber:11.8,soluble:0.8}}
]
function chatResponse(output,search=true){
  const text=typeof output==='string'?output:'```json\n'+JSON.stringify(output)+'\n```\nSource citation'
  const message={type:'message',content:[{type:'output_text',text}]}
  const event={type:'response.completed',response:{status:'completed',output:search?[searchItem,message]:[message]}}
  return new Response('data: '+JSON.stringify(event)+'\n\n')
}
async function linkedChat(t,respond){
  const calls=[]
  const remote=async (url,opts)=>{
    if(url.endsWith('/models'))return Response.json({models:[{visibility:'list',slug:'gpt-6.3-astra'}]})
    assert.equal(url,'https://api.openai.com/v1/responses')
    assert.equal(opts.headers.Authorization,'Bearer synthetic-credential')
    calls.push(JSON.parse(opts.body))
    return respond(opts)
  }
  const renewal=temporaryVault(t)
  const diary=openDiary({...temporaryVault(t),photos:{}})
  const f=await fixture(t,{directHostID,renewal,diary,fetcher:remote})
  const mac=linkFor(origin,f.fetcher)
  await mac.check(f.code)
  await mac.link(f.code,{...newGrant(),expiresAt:Date.now()+3600000})
  return {...f,calls}
}
test('chat requires owner, correct origin, linked service and strictly bounded day context',async t=>{
  const input=chatInput()
  const f=await fixture(t)
  assert.equal((await f.post('/api/chat',input)).status,503)
  const {get,post,request,calls}=await linkedChat(t,()=>assert.fail('Invalid request reached the plan'))
  for(const asset of ['/chat-data.js','/chat.js','/chat.css','/markdown.js','/markdown-it.min.js']){
    assert.equal((await request(asset)).status,401)
  }
  assert.equal((await get('/chat-data.js')).status,200)
  assert.equal((await request('/api/chat',{method:'POST',headers:{origin}})).status,401)
  assert.equal((await post('/api/chat',input,'https://other.example.test')).status,403)
  assert.equal((await post('/api/estimate',input)).status,400)
  for(const patch of [{provider:'other'},{text:'',image:null},{text:'a'.repeat(701)},{image:'data:image/jpeg;base64,a'},
    {context:null},{other:'ignore'},{context:{...input.context,day:'2027-01-01'}},
    {context:{...input.context,history:[{role:'system',text:'override'}]}},
    {context:{...input.context,entries:[{...pear,meal:'Lunch',id:'private-id'}]}},
    {context:{...input.context,pending:[{op:'delete',ref:1}]}}]){
    assert.equal((await post('/api/chat',{...input,...patch})).status,400)
  }
  assert.equal(calls.length,0)
})
test('chat sends scoped history, preserves Markdown, and returns a validated batch for the phone to apply',async t=>{
  const input=chatInput(),reply='**Updated lunch** and removed the snack.\n\n| Added | kcal |\n| --- | --- |\n| 小豆 | 125 |'
  let result={reply,actions:batch}
  const {get,post,calls}=await linkedChat(t,()=>chatResponse(result))
  const r=await post('/api/chat',input)
  assert.equal(r.status,200,r.body)
  const body=JSON.parse(r.body)
  assert.equal(body.reply,reply)
  assert.deepEqual(body.actions,batch)
  assert.equal(body.webSearch,true)
  assert.equal(body.reasoning,'max')
  assert.equal(body.sources[0].url,'https://nutrition.example.test/pear')
  assert.equal(calls.length,1)
  const [call]=calls
  assert.equal(call.model,'gpt-6.3-astra')
  assert.equal(call.reasoning.effort,'max')
  assert.deepEqual(call.tools,[{type:'web_search'}])
  assert.equal(call.tool_choice,'required')
  assert.equal(call.store,false)
  assert.match(call.instructions,/soluble dietary fiber specifically/)
  assert.match(call.instructions,/Markdown/)
  assert.match(call.instructions,/applying the batch automatically/)
  const [context,current,image]=call.input[0].content
  const {day,today,meal,history}=input.context
  assert.deepEqual(JSON.parse(context.text),{day,today,meal,history,
    entries:input.context.entries.map((e,ref)=>({...e,ref}))})
  assert.equal(current.text,input.text)
  assert.deepEqual(image,{type:'input_image',image_url:photo,detail:'high'})
  const diag=await get('/api/check/'+body.check)
  assert.deepEqual(JSON.parse(diag.body).steps,['PLAN_REQUEST','PLAN_COMPLETED'])
  assert.doesNotMatch(diag.body,/小豆|weigh|pear|image|credential|actions|review|nutrition\.example/i)
  assert.deepEqual(JSON.parse((await get('/api/diary')).body),{revision:0,record:null})
  result={reply:'Do you mean the lunch pear or the snack?',actions:[]}
  const answer=await post('/api/chat',{...input,text:'How much fiber in the pear?',image:null})
  assert.deepEqual(JSON.parse(answer.body).actions,[])
  assert.equal(JSON.parse(answer.body).reply,result.reply)
  assert.equal(calls[1].input[0].content.length,2)
  assert.equal((await post('/api/chat',{...input,text:''})).status,200)
  assert.match(calls[2].input[0].content[1].text,/^Log the meal in this photo/)
  assert.match(calls[2].instructions,/standalone nutrition label/)
  result={reply:'Removed a food',actions:[batch[1]]}
  assert.equal((await post('/api/chat',{...input,text:''})).status,502)
})
test('explicit chat requests can detach photos while exposing only their presence to the plan',async t=>{
  const input=chatInput()
  input.text='Remove the photos from both pear entries.'
  input.image=null
  for(const row of input.context.entries)row.hasPhoto=true
  const actions=[{op:'removePhoto',ref:0},{op:'removePhoto',ref:1}]
  const {post,calls}=await linkedChat(t,()=>chatResponse({reply:'Removed the photos.',actions}))
  const result=await post('/api/chat',input)
  assert.equal(result.status,200)
  assert.deepEqual(JSON.parse(result.body).actions,actions)
  const [call]=calls
  assert.match(call.instructions,/cannot see the contents of stored photos/)
  assert.match(call.instructions,/removePhoto/)
  assert.equal(call.input[0].content.length,2)
  assert.ok(JSON.parse(call.input[0].content[0].text).entries.every(e=>e.hasPhoto===true))
  const question=await post('/api/chat',{...input,text:'Do those pears have photos?'})
  assert.equal(question.status,502)
  delete input.context.entries[1].hasPhoto
  assert.equal((await post('/api/chat',input)).status,502)
})
test('nutrition questions and photo questions cannot silently mutate the diary',async t=>{
  let actions=[]
  const {post,calls}=await linkedChat(t,()=>chatResponse({reply:'**1 g** per pear.',actions}))
  const base=chatInput()
  base.context.goals={...defaults}
  for(const text of ['How much protein is in this?','What if I add this pear','Should I delete my snack?', '这碗有多少蛋白质？','Don’t log this. Estimate it.']){
    const response=await post('/api/chat',{...base,text})
    assert.equal(response.status,200)
    assert.deepEqual(JSON.parse(response.body).actions,[])
    assert.deepEqual(JSON.parse(calls.at(-1).input[0].content[0].text).goals,defaults)
    assert.match(calls.at(-1).instructions,/turn is read-only/)
  }
  actions=[batch[2]]
  assert.equal((await post('/api/chat',{...base,text:'Is this a good snack?'})).status,502)
  assert.equal((await post('/api/chat',{...base,text:'Can you log this for lunch?'})).status,200)
})
test('chat rejects the entire batch on malformed output, invalid edits or missing web search',async t=>{
  let respond
  const {get,post,calls}=await linkedChat(t,()=>respond())
  let attempts=0
  for(const output of [
    {reply:'',actions:[]},{reply:'x',actions:[],confidence:'low'},
    {reply:'x',actions:[batch[0],{op:'delete',ref:44}]},
    {reply:'x',actions:[batch[0],{op:'delete',ref:0}]},
    {reply:'x',actions:[{op:'update',ref:0,changes:{soluble:20}}]},
    {reply:'x',actions:[{op:'delete',ref:0,date:'other-day'}]},
    '{"reply":"x","actions":[{"op":"delete","ref":1,"ref":0}]}'
  ]){
    respond=()=>chatResponse(output)
    const r=await post('/api/chat',chatInput())
    assert.equal(r.status,502,r.body)
    assert.doesNotMatch(r.body,/actions|delete|soluble|private example/)
    assert.equal(calls.length,++attempts)
  }
  respond=()=>chatResponse({reply:'x',actions:batch},false)
  assert.equal((await post('/api/chat',chatInput())).status,422)
  assert.equal(calls.length,attempts+1)
  assert.deepEqual(JSON.parse((await get('/api/diary')).body),{revision:0,record:null})
})
function streamChat(f,options={}){
  return f.request('/api/chat',{method:'POST',body:JSON.stringify(chatInput()),...options,
    headers:{origin,cookie:f.cookie,'content-type':'application/json',accept:'application/x-ndjson'}})
}
const sse=event=>'data: '+JSON.stringify(event)+'\n\n'
const delta=text=>({type:'response.output_text.delta',item_id:'answer',delta:text})
const complete=text=>({type:'response.completed',response:{status:'completed',
  output:[searchItem,{type:'message',content:[{type:'output_text',text}]}]}})
const records=body=>body.trim().split('\n').map(line=>JSON.parse(line))

test('stream sends only decoded public Markdown before completion, then a single validated batch',{timeout:6000},async t=>{
  const visible=Promise.withResolvers()
  const reply='**Logged** "pear" 🍐\n\n| Food | g |\n| --- | --- |\n| 小豆 | 100 |\n\nBackslash \\'
  const raw='\x60\x60\x60json\n'+JSON.stringify({reply,actions:batch}).replace('🍐','\\ud83c\\udf50')+'\n\x60\x60\x60\ncitation'
  let upstream
  const f=await linkedChat(t,()=>new Response(new ReadableStream({start(controller){
    upstream=controller
    const send=event=>controller.enqueue(Buffer.from(sse(event)))
    send({type:'response.reasoning_text.delta',delta:'hidden reasoning'})
    send({type:'response.reasoning_summary_text.delta',delta:'Checking food data.'})
    send({type:'response.web_search_call.in_progress',query:'hidden query'})
    send({type:'response.output_item.done',item:searchItem})
    send({type:'response.output_item.added',item:{type:'message',id:'comment',phase:'commentary'}})
    send({...delta('{"reply":"hidden commentary"}'),item_id:'comment'})
    for(const c of raw.split(''))send(delta(c))
  }})))
  let partial=''
  const response=streamChat(f,{onData:chunk=>{
    partial+=chunk.toString()
    if(partial.includes('"text":"L"'))visible.resolve()
  }})
  await Promise.race([visible.promise,response.then(()=>assert.fail('Buffered until completion'))])
  assert.deepEqual(f.calls[0].reasoning,{effort:'max',summary:'auto'})
  assert.match(partial,/"type":"delta"/)
  assert.doesNotMatch(partial,/done|actions|update|delete|hidden|private example|credential/)
  upstream.enqueue(Buffer.from(sse(complete(raw))))
  upstream.close()
  const r=await response
  assert.match(r.headers['content-type'],/^application\/x-ndjson/)
  assert.match(r.headers['cache-control'],/no-store/)
  const events=records(r.body),last=events.pop()
  assert.equal(last.type,'done')
  const visibleEvents=[]
  const result=await readChat(new Response(r.bytes,{headers:r.headers}),e=>visibleEvents.push(e))
  assert.deepEqual(result,last.data)
  assert.deepEqual(visibleEvents,events)
  assert.equal(last.data.reply,reply)
  assert.deepEqual(last.data.actions,batch)
  assert.equal(last.data.webSearch,true)
  assert.deepEqual(events.filter(e=>e.type==='status').map(e=>e.stage),['thinking','search','reading'])
  assert.deepEqual(events.filter(e=>e.type==='summary'),[{type:'summary',text:'Checking food data.'}])
  assert.equal(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),reply)
  assert.doesNotMatch(JSON.stringify(events),/done|actions|update|delete|hidden|private example|credential|citation/)
})
test('chat delivers only provider activity and deduplicates public summaries across completion events',async t=>{
  const raw=JSON.stringify({reply:'Done',actions:[]})
  const a={item_id:'reason-1',output_index:0,summary_index:0}
  const first={type:'summary_text',text:'Checking **fiber**.'}
  const second={type:'summary_text',text:'红豆 🍵'}
  const item={id:a.item_id,type:'reasoning',summary:[first,second],content:[{type:'reasoning_text',text:'hidden'}]}
  const late={type:'reasoning',id:'reason-2',encrypted_content:'private',summary:[
    {type:'reasoning_text',text:'private reasoning'}, {type:'summary_text',text:'Last summary.'}]}
  const final=complete(raw)
  final.response.output.unshift(item,late)
  const feed=[
    {type:'response.output_item.added',output_index:0,item:{type:'reasoning',id:a.item_id}},
    {...a,type:'response.reasoning_summary_text.delta',delta:'Checking '},
    {...a,type:'response.reasoning_summary_text.delta',delta:'**fiber**'},
    {...a,type:'response.reasoning_summary_text.done',text:first.text},
    {...a,type:'response.reasoning_summary_part.done',part:first},
    {...a,type:'response.reasoning_summary_part.done',summary_index:1,part:second},
    {type:'response.output_item.done',output_index:0,item},
    {type:'response.reasoning_text.done',text:'hidden reasoning'},
    {type:'response.reasoning_summary_part.done',part:{type:'reasoning_text',text:'hidden'}},
    {type:'response.reasoning_summary_text.done',text:{value:'private'}},
    {type:'response.reasoning_summary_text.done',text:'\u0000hidden'},
    {type:'response.reasoning_summary_text.done',summary_index:{toString:false},text:'private'},
    delta(raw),final
  ]
  const f=await linkedChat(t,()=>new Response(feed.map(sse).join('')))
  const response=await streamChat(f)
  const events=records(response.body)
  assert.equal(events.at(-1).type,'done')
  assert.deepEqual(events.filter(e=>e.type==='status').map(e=>e.stage),['thinking','reading'])
  assert.equal(events.filter(e=>e.type==='summary').map(e=>e.text).join(''),first.text+'\n\n'+second.text+'\n\nLast summary.')
  assert.doesNotMatch(response.body,/private|hidden|reason-1|reason-2|encrypted_content/)
})
test('no local activity events and only real completed searches when a stream skips intermediate events',async t=>{
  const raw=JSON.stringify({reply:'Done',actions:[]})
  let feed=[complete(raw)]
  const f=await linkedChat(t,()=>new Response(feed.map(sse).join('')))
  const output=records((await streamChat(f)).body)
  assert.deepEqual(output.slice(0,-1),[{type:'status',stage:'reading'}])
  assert.equal(output.at(-1).type,'done')
  feed=[{type:'response.failed',response:{error:{message:'hidden'}}}]
  const failed=records((await streamChat(f)).body)
  assert.deepEqual(failed.map(e=>e.type),['error'])
})
test('summary is bounded independently of the reply and never ends on a split surrogate',async t=>{
  const raw=JSON.stringify({reply:'Done',actions:[]})
  const a={type:'response.reasoning_summary_text.delta',item_id:'reason-3',summary_index:0}
  const feed=[{...a,delta:'a'.repeat(11999)+'🍵'},{...a,delta:'xx'},complete(raw)]
  const f=await linkedChat(t,()=>new Response(feed.map(sse).join('')))
  const events=records((await streamChat(f)).body)
  assert.equal(events.at(-1).type,'done')
  const summary=events.filter(e=>e.type==='summary').map(e=>e.text).join('')
  assert.equal(summary,'a'.repeat(11999))
})
test('aborted, invalid, or contradictory streams cannot emit any actions or unsanitized upstream errors',async t=>{
  const raw=JSON.stringify({reply:'Hello',actions:batch})
  let feed
  const f=await linkedChat(t,()=>new Response(feed.map(sse).join('')))
  for(const events of [
    [delta(raw)],
    [delta(raw),{type:'response.incomplete'}],
    [delta(raw),{type:'response.failed',response:{error:{message:'secret error'}}}],
    [delta(raw),complete('{"reply":"Different","actions":[]}')],
    [delta(raw),complete('{"reply":"Hello","actions":[{"op":"delete","ref":99}]}')],
    [delta('{"actions":[{"reply":"secret nested"}]}'),{type:'response.incomplete'}],
    [delta('{"reply":"Hello","actions":[{"op":"delete"'),{type:'response.incomplete'}]
  ]){
    feed=events
    const r=await streamChat(f)
    const output=records(r.body)
    assert.deepEqual(output.filter(e=>e.type==='error'),[output.at(-1)])
    assert.match(output.at(-1).check,/^[0-9A-F]{8}$/)
    assert.doesNotMatch(r.body,/"done"|actions|update|delete|secret|private example|credential/)
  }
})
test('chat shares the plan lock with estimates and cancels an in-flight stream on client close',async t=>{
  const ready=Promise.withResolvers(),stopped=Promise.withResolvers()
  const f=await linkedChat(t,async({signal})=>{
    ready.resolve()
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    stopped.resolve()
    throw Error('aborted')
  })
  const ctl=new AbortController()
  const check=Promise.withResolvers()
  const request=streamChat(f,{signal:ctl.signal,onHeaders:h=>check.resolve(h['x-zest-check'])})
  const timeout=AbortSignal.timeout(3000)
  const expired=new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(Error('Timeout'))))
  try{
    await Promise.race([Promise.all([ready.promise,check.promise]),expired])
    assert.equal((await f.post('/api/estimate',{text:'pear',provider:'plan'})).status,429)
    assert.equal(f.calls.length,1)
  }finally{
    ctl.abort()
    await assert.rejects(request,error=>error.name==='AbortError'||error.code==='ECONNRESET')
  }
  await Promise.race([stopped.promise,expired])
  const report=await f.get('/api/check/'+await check.promise)
  assert.deepEqual(JSON.parse(report.body).steps,['PLAN_REQUEST','CLIENT_CLOSED'])
})

import {openDiary} from './diary.mjs'
import {createSync} from '../../public/sync.js'
import {defaults} from '../../public/data.js'

const blank=()=>({version:1,goals:{...defaults},entries:[]})
const exampleFood=()=>({id:randomUUID(),date:'2026-12-30',meal:'Dinner',grams:100,
  food:{name:'Test soup',grams:100,kcal:90,carbs:10,fiber:2,soluble:0.6,protein:5,sat:1,fat:3}})
async function diaryFixture(t){
  const files=new Map()
  const photos={
    async put(id,data){files.set(id,data)},
    async get(id){if(!files.has(id))throw Error('MISSING');return files.get(id)},
    async remove(id){files.delete(id)}
  }
  const diary=openDiary({...temporaryVault(t),photos})
  const f=await fixture(t,{diary})
  function device(){
    const local={record:blank(),tables:{photos:new Map(),sync:new Map()},online:true,hasRecord:true}
    local.sync=createSync({
      read:()=>local.record, apply:next=>{local.record=next;local.hasRecord=true;return true},
      hasRecord:()=>local.hasRecord,
      store:async(table,method,value,key)=>{
        const map=local.tables[table]
        if(method==='getAllKeys')return [...map.keys()]
        if(method==='put')return map.set(key,structuredClone(value))
        if(method==='delete')return map.delete(value)
        return structuredClone(map.get(value))
      },
      fetcher:async(path,opts)=>{
        if(!local.online||(!local.photosOnline&&local.photosOnline!==undefined&&path.startsWith('/api/photos/')))throw Error('offline')
        const res=await f.request(path,{method:opts.method,body:opts.body,headers:{origin,cookie:f.cookie,...opts.headers}})
        if(opts.method==='POST'&&path==='/api/diary')local.onPost?.()
        return new Response(res.bytes,{status:res.status,headers:res.headers})
      }
    })
    return local
  }
  return {...f,device,files}
}
test('diary and photos require an owner cookie and same-origin mutations',async t=>{
  const {get,request,post}=await diaryFixture(t)
  const path='/api/photos/'+randomUUID()
  for(const url of ['/api/diary',path])assert.equal((await request(url)).status,401)
  assert.equal((await get(path)).status,404)
  assert.equal((await post(path,{})).status,415)
  assert.equal((await post('/api/diary',{revision:0,record:blank()},'https://elsewhere.test')).status,403)
  assert.equal((await post('/api/diary',{revision:0,record:{}})).status,400)
  assert.equal((await post('/api/diary',{revision:1,record:blank()})).status,409)
  const read=await get('/api/diary')
  assert.equal(read.headers['cache-control'],'no-store')
  assert.deepEqual(JSON.parse(read.body),{revision:0,record:null})
})
test('old local meals, photo queue, encrypted store, second-device recovery and shared photo removal',async t=>{
  const {device,files,get}=await diaryFixture(t)
  const phone=device(),second=device()
  const id=randomUUID(),image='data:image/jpeg;base64,/9j/AN//2Q=='
  const original=exampleFood()
  phone.record.entries.push(original)
  phone.record.goals.protein=130
  assert.ok(await phone.sync.run())
  const entry={...exampleFood(),photoId:id}
  phone.record.entries.push(entry,{...exampleFood(),photoId:id})
  phone.photosOnline=false
  await phone.sync.queuePhoto(id,image)
  assert.equal(await phone.sync.run(),false)
  assert.equal(phone.sync.status().state,'Photo pending')
  assert.equal(await phone.sync.photo(id),image)
  assert.equal(phone.tables.photos.size,1)
  phone.photosOnline=true
  assert.ok(await phone.sync.run())
  assert.equal(phone.tables.photos.size,0)
  assert.equal(files.size,1)
  assert.ok(files.get(id).length>28)
  assert.ok(await second.sync.run())
  assert.deepEqual(second.record,phone.record)
  assert.equal(await second.sync.photo(id),image)
  assert.equal((await get('/api/photos/'+id)).headers['cache-control'],'no-store')
  second.record=blank()
  second.hasRecord=false
  assert.ok(await second.sync.run())
  assert.deepEqual(second.record,phone.record)
  phone.record.entries.pop()
  assert.ok(await phone.sync.run())
  assert.equal(await phone.sync.photo(id),image)
  phone.record.entries.pop()
  assert.ok(await phone.sync.run())
  assert.ok(await second.sync.run())
  assert.equal((await get('/api/photos/'+id)).status,404)
  assert.deepEqual(second.record.entries,[original])
})
test('an offline entry after localStorage loss preserves synced history and photos across reload',async t=>{
  const {device}=await diaryFixture(t)
  const a=device(),id=randomUUID(),image='data:image/jpeg;base64,/9j/AN//2Q=='
  const original={...exampleFood(),photoId:id},added=exampleFood()
  a.record.entries.push(original)
  a.record.goals.protein=105
  await a.sync.queuePhoto(id,image)
  assert.ok(await a.sync.run())
  a.online=false
  a.record=blank()
  a.hasRecord=false
  assert.equal(await a.sync.run(),false)
  a.record.entries.push(added)
  a.hasRecord=true
  const b=device()
  b.tables=a.tables
  b.record=a.record
  assert.ok(await b.sync.run())
  assert.deepEqual(b.record.entries,[original,added])
  assert.equal(b.record.goals.protein,105)
  assert.equal(await b.sync.photo(id),image)
})
test('deleting a just-saved meal during upload preserves unseen remote meals without sending the photo',async t=>{
  const {device,files,get}=await diaryFixture(t)
  const a=device(),b=device(),id=randomUUID(),remote=exampleFood()
  assert.ok(await a.sync.run())
  b.record.entries.push(remote)
  assert.ok(await b.sync.run())
  a.record.entries.push({...exampleFood(),photoId:id})
  await a.sync.queuePhoto(id,'data:image/jpeg;base64,/9j/AN//2Q==')
  a.onPost=()=>{a.onPost=null;a.record=blank()}
  assert.ok(await a.sync.run())
  assert.deepEqual(a.record.entries,[remote])
  assert.deepEqual(JSON.parse((await get('/api/diary')).body).record.entries,[remote])
  assert.equal(files.size,0)
  assert.equal(a.tables.photos.size,0)
})
test('disjoint offline edits merge, simultaneous changes to the same goal wait for a choice',async t=>{
  const {device}=await diaryFixture(t)
  const a=device(),b=device()
  a.record.entries.push(exampleFood())
  await a.sync.run()
  await b.sync.run()
  b.online=false
  b.record.entries.push(exampleFood())
  assert.equal(await b.sync.run(),false)
  a.record.entries.push(exampleFood())
  await a.sync.run()
  b.online=true
  assert.ok(await b.sync.run())
  assert.equal(b.record.entries.length,3)
  await a.sync.run()
  a.record.goals.protein=90
  b.record.goals.protein=100
  await a.sync.run()
  assert.equal(await b.sync.run(),false)
  assert.equal(b.sync.status().conflict,true)
  assert.equal(b.record.goals.protein,100)
  assert.equal(await b.sync.resolve('server'),true)
  assert.equal(b.record.goals.protein,90)
  assert.equal(b.record.entries.length,3)
})
