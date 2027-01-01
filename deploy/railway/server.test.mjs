import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {setTimeout as pause} from 'node:timers/promises'
import {randomBytes,createHash} from 'node:crypto'
import {start} from './server.mjs'
import {serveRelay,verifyPair} from '../../plan-check/mac/relay.mjs'

const domain='example.up.railway.app', origin='https://'+domain
const hash=(s,fmt='hex')=>createHash('sha256').update(s).digest(fmt)
async function fixture(t,options={}){
  const code=randomBytes(24).toString('base64url')
  const app=await start({domain,ownerHash:hash(code),macHash:hash(hash('zest-connector:'+code,'base64url')),
    sessionKey:randomBytes(32).toString('hex'),pollMs:800,jobMs:1200,...options})
  t.after(()=>app.close())
  function request(path,{headers={},body,method='GET',signal}={}){
    return new Promise((ok,err)=>{
      const req=http.request({port:app.port,host:'127.0.0.1',path,headers:{host:domain,...headers},method,signal},res=>{
        const chunks=[]
        res.on('data',p=>chunks.push(p))
        res.on('end',()=>ok({status:res.statusCode,body:Buffer.concat(chunks).toString(),headers:res.headers}))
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
  return {request,get,post,login,code,cookie,fetcher}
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
    if(url.endsWith('/models'))return Response.json({models:[{visibility:'list',slug:'gpt-5-mini'}]})
    assert.ok(opts.body.includes('synthetic pear')&&opts.body.includes('input_image'))
    assert.equal(JSON.parse(opts.body).store,false)
    calls++
    const text=JSON.stringify({items:[{name:'Pear',grams:150,kcal:84,protein:1,carbs:22,fat:0,sat:0,fiber:5,soluble:null}]})
    return new Response('data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[{type:'message',content:[{type:'output_text',text}]}]}})+'\n\n')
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
    if(url.endsWith('/models'))return Response.json({models:[{visibility:'list',slug:'gpt-5-mini'}]})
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
