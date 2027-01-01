import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {setTimeout as pause} from 'node:timers/promises'
import {randomBytes,createHash} from 'node:crypto'
import {start} from './server.mjs'
import {serveRelay,verifyPair} from '../../plan-check/mac/relay.mjs'

const domain='example.up.railway.app', origin='https://'+domain
const hash=(s,fmt='hex')=>createHash('sha256').update(s).digest(fmt)
async function fixture(t){
  const code=randomBytes(24).toString('base64url')
  const app=await start({domain,ownerHash:hash(code),macHash:hash(hash('zest-connector:'+code,'base64url')),
    sessionKey:randomBytes(32).toString('hex'),pollMs:800,jobMs:1200})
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
