import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {randomBytes,randomUUID,createHash} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openVault} from '../../plan-check/vault.mjs'
import {openLink} from './link.mjs'
import {start} from './server.mjs'

const domain='example.up.railway.app',origin='https://'+domain
const key=()=>randomBytes(32).toString('hex')
const chat=(id,seq,previous=[])=>({
  text:'Log a pear',provider:'plan',image:null,
  context:{day:'2026-12-31',today:'2026-12-31',meal:'Dinner',entries:[],history:[]},
  steer:{id,seq,previous,imageIndex:null}
})
const models=()=>Response.json({models:[{visibility:'list',slug:'gpt-6.3-astra'}]})
function result(reply){
  const text=JSON.stringify({reply,actions:[]})
  const output=[{type:'web_search_call',status:'completed'},{type:'message',content:[{type:'output_text',text}]}]
  const event={type:'response.completed',response:{status:'completed',output}}
  return new Response('data: '+JSON.stringify(event)+'\n\n')
}
async function credentials(t,renew=false){
  const dir=mkdtempSync(join(tmpdir(),'zest-steer-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const options={dir,secret:key(),hostID:'urn:uuid:'+randomUUID()}
  const vault=openVault(options)
  vault.import({id:'app_sample_client',subject:'user',access:'sample-access',refresh:'sample-refresh',
    expiresAt:Date.now()+(renew?90_000:3_600_000),scopes:['resource.invoke','chatgpt.tokens.use.direct']})
  await vault.close()
  return options
}

test('only a validated, newer chat in the same tab can supersede an active stream',{timeout:5000},async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const id=randomUUID(),code=randomBytes(24).toString('base64url')
  const ready=Promise.withResolvers(),calls=[]
  const renewal=await credentials(t)
  const app=await start({domain,renewal,directHostID:renewal.hostID,
    ownerHash:createHash('sha256').update(code).digest('hex'),macHash:key(),sessionKey:key(),
    fetcher:async(url,{signal,body})=>{
      if(url.endsWith('/models'))return models()
      calls.push(body)
      if(calls.length>1)return result('Updated')
      ready.resolve(signal)
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
      // Simulate a provider that already produced the old result as it was cancelled.
      return result('Obsolete')
    }})
  t.after(()=>app.close())
  function request(path,body,headers={}){
    return new Promise((resolve,reject)=>{
      const req=http.request({port:app.port,host:'127.0.0.1',path,method:body?'POST':'GET',
        headers:{host:domain,origin,'content-type':'application/json',...headers}},res=>{
        let output=''
        res.on('data',part=>{output+=part})
        res.on('end',()=>resolve({status:res.statusCode,body:output,headers:res.headers}))
        res.on('error',reject)
      })
      req.on('error',reject)
      req.end(body)
    })
  }
  const login=await request('/unlock','code='+code,{'content-type':'application/x-www-form-urlencoded'})
  const cookie=login.headers['set-cookie'][0].split(';')[0]
  const post=(data,headers={})=>request('/api/chat',JSON.stringify(data),{cookie,...headers})
  const stream=post(chat(id,2),{accept:'application/x-ndjson'})
  const active=await ready.promise
  t.mock.timers.tick(12_000)
  const next=chat(id,3,['Lunch pear'])
  assert.equal((await post(next,{cookie:''})).status,401)
  assert.equal((await post(next,{origin:'https://invalid.example'})).status,403)
  assert.equal((await post(chat(id,3,['']))).status,400)
  assert.equal((await post({...next,steer:null})).status,400)
  assert.equal((await post(chat(randomUUID(),3))).status,429)
  assert.equal((await post(chat(id,1))).status,409)
  assert.equal((await post(chat(id,2))).status,409)
  const {context,...estimate}=next
  assert.equal((await request('/api/estimate',JSON.stringify(estimate),{cookie})).status,400)
  assert.equal(active.aborted,false)
  const corrected=await post(next)
  assert.equal(corrected.status,200)
  assert.equal(JSON.parse(corrected.body).reply,'Updated')
  assert.equal(active.aborted,true)
  const prior=await stream
  assert.match(prior.body,/^\n\{/) // one silent heartbeat before the terminal error
  const old=JSON.parse(prior.body)
  assert.equal(prior.headers['x-zest-check'],old.check)
  assert.equal(old.type,'error')
  assert.match(old.error,/newer message/)
  assert.equal((await post(next)).status,409)
  assert.equal((await post(chat(id,1))).status,409)
  assert.equal(calls.length,2)
  assert.ok(calls.every(body=>!body.includes(id)))
  const diag=await request('/api/check/'+old.check,null,{cookie})
  assert.deepEqual(JSON.parse(diag.body).steps,['PLAN_REQUEST','SUPERSEDED'])
  assert.ok(!diag.body.includes(id)&&!diag.body.includes('pear'))
})

test('rapid corrections serialize behind a single uninterrupted refresh and skip intermediate sends',{timeout:5000},async t=>{
  const rotating=Promise.withResolvers(),resume=Promise.withResolvers()
  const used=[],id=randomUUID()
  const link=openLink({...await credentials(t,true),origin,ownerHash:key(),fetcher:async(url,opts)=>{
    if(url.endsWith('/oauth/token')){
      used.push('rotate')
      rotating.resolve(opts.signal)
      await resume.promise
      return Response.json({access_token:'fresh',refresh_token:'replacement',expires_in:3600,token_type:'Bearer'})
    }
    used.push([new URL(url).pathname,opts.headers.Authorization])
    return url.endsWith('/models')?models():result('Latest')
  }})
  t.after(()=>link.close())
  const first=assert.rejects(link.estimate(chat(id,1)),/SUPERSEDED/)
  const tokenSignal=await rotating.promise
  const middle=assert.rejects(link.estimate(chat(id,2)),/SUPERSEDED/)
  const latest=link.estimate(chat(id,3))
  resume.resolve()
  await Promise.all([first,middle])
  assert.equal((await latest).reply,'Latest')
  assert.equal(tokenSignal.aborted,false)
  assert.deepEqual(used,['rotate',['/v1/models','Bearer fresh'],['/v1/responses','Bearer fresh']])
  assert.ok(link.status().renewedAt)
})
