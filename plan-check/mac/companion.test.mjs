import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,statSync,existsSync,chmodSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as pause} from 'node:timers/promises'
import {companion} from './companion.mjs'

const target='https://zest-abc.up.railway.app',code='A'.repeat(32)
const hidden=/A{32}|fake-refresh|fake-access|fake-user|fake-code|fake-verifier/
const callback='/auth/callback?state=check&code=fake-code'
function folder(t){
  const dir=mkdtempSync(join(tmpdir(),'zest-companion-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
async function ui(t,dir=folder(t),opts={}){
  const calls=[]
  let relay
  const app=await companion({dir,port:0,defaultOrigin:target,
    async verifyPair(url,pass){
      assert.equal(url,target)
      assert.equal(pass,code)
      calls.push('pair')
      return true
    },
    serveRelay(args){
      assert.equal(args.origin,target)
      assert.equal(args.code,code)
      assert.ok(args.vault.current())
      calls.push('start')
      relay=args
      args.onState('online')
      return {stop(){calls.push('stop')}}
    },
    async fetcher(url,options){
      if(url.endsWith('/oauth/revoke')){
        calls.push('revoke')
        return new Response()
      }
      assert.equal(url,'https://auth.openai.com/api/accounts/oauth/token')
      assert.equal(options.body.get('refresh_token'),'fake-refresh')
      calls.push('renew')
      return Response.json({access_token:'fake-access-two',refresh_token:'fake-refresh-two',token_type:'Bearer',expires_in:3600})
    },
    oauth:{
      authorize(){calls.push('auth');return {url:'https://auth.openai.com/mock',state:'check',verifier:'fake-verifier'}},
      async exchange(tx,params){
        assert.equal(tx.verifier,'fake-verifier')
        assert.equal(params.get('code'),'fake-code')
        calls.push('exchange')
        return {id:'mock-client',access:'fake-access',refresh:'fake-refresh',subject:'fake-user',
          scopes:['chatgpt.tokens.use.direct','resource.invoke'],expiresAt:Date.now()+(opts.lifetime??3600000)}
      },
      async revoke(){calls.push('cancel');return true}
    },
    ...opts})
  t.after(()=>app.close())
  const base=app.origin
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal((await fetch(base)).status,403)
  const res=await fetch(app.url,{redirect:'manual'})
  assert.equal(res.status,303)
  assert.equal((await fetch(app.url,{redirect:'manual'})).status,403)
  const cookie=res.headers.get('set-cookie').split(';')[0]
  const get=(path='/')=>fetch(base+path,{redirect:'manual',headers:{cookie}})
  async function screen(pattern){
    for(let i=0;i<100;i++){
      const r=await get()
      assert.equal(r.status,200)
      assert.equal(r.headers.get('cache-control'),'no-store')
      const text=await r.text()
      assert.doesNotMatch(text,hidden)
      if(text.includes('Checking your connection')){await pause(10);continue}
      assert.match(text,pattern)
      return text
    }
    assert.fail('Companion did not settle')
  }
  const csrf=(await screen(/Zest/)).match(/name="csrf" value="([^"]+)"/)[1]
  async function post(path,data={},status=303,origin=base){
    const r=await fetch(base+'/'+path,{method:'POST',redirect:'manual',headers:{cookie,origin},
      body:new URLSearchParams({csrf,...data})})
    assert.equal(r.status,status,path)
    assert.doesNotMatch(await r.text(),hidden)
    if(status===303)assert.equal(r.headers.get('location'),path==='authorize'?'https://auth.openai.com/mock':'/')
  }
  async function review(){
    await post('pair',{origin:target,code})
    await screen(/Continue with ChatGPT/)
    await post('authorize')
    await screen(/Finish signing in/)
    assert.equal((await get('/auth/callback?code=fake-code&state=wrong')).status,403)
    assert.equal((await get(callback)).status,303)
    assert.equal((await get(callback)).status,403)
    await screen(/Enable estimates/)
  }
  const session=join(dir,'connector','vault','session.json')
  return {app,post,get,screen,review,calls,relay:()=>relay,dir,session}
}

test('local browser and pairing checks reject wrong origins, unpinned sites and invalid codes',async t=>{
  const ui1=await ui(t)
  for(const origin of ['https://other.up.railway.app',target+'.evil.test',target+'@evil.test',target+'/me',
    target+'?a=b','http://zest.up.railway.app','https://ABC.up.railway.app'])await ui1.post('pair',{origin,code})
  await ui1.post('pair',{origin:target,code:'short'})
  await ui1.post('pair',{origin:target,code,csrf:'invalid'},403)
  await ui1.post('pair',{origin:target,code},403,'https://evil.test')
  await ui1.post('authorize',{},403)
  assert.deepEqual(ui1.calls,[])
})

test('local sign-in grants nothing until confirmation and resumes only on the same private site',async t=>{
  const first=await ui(t)
  await first.review()
  await first.post('enable',{},403)
  assert.equal(existsSync(first.session),false)
  assert.equal(first.relay(),undefined)
  await first.post('enable',{yes:'1'})
  await first.screen(/Ready for your iPhone/)
  assert.equal(statSync(first.session).mode&0o777,0o600)
  assert.equal(statSync(join(first.dir,'connector','site.json')).mode&0o777,0o600)
  await first.app.close()
  assert.deepEqual(first.calls,['pair','auth','exchange','pair','start','stop'])
  await assert.rejects(()=>companion({dir:first.dir,port:0,defaultOrigin:'https://other.up.railway.app'}),/HOST/)
  const second=await ui(t,first.dir)
  await second.screen(/Ready for your iPhone/)
  assert.deepEqual(second.calls,['pair','start'])
  await second.post('disconnect')
  await second.screen(/ChatGPT disconnected/)
  assert.equal(existsSync(first.session),false)
  assert.deepEqual(second.calls,['pair','start','stop','revoke'])
})

test('a rejected pairing never starts a relay or signs in',async t=>{
  const w=await ui(t,folder(t),{verifyPair:async()=>false})
  await w.post('pair',{origin:target,code})
  await w.screen(/Couldn’t verify/)
  await w.post('authorize',{},403)
  assert.equal(existsSync(join(w.dir,'connector','site.json')),false)
  assert.deepEqual(w.calls,[])
})

test('a short grant refreshes locally and iPhone disconnect returns to sign-in',async t=>{
  const w=await ui(t,folder(t),{lifetime:60000})
  await w.review()
  await w.post('enable',{yes:'1'})
  await w.screen(/Ready for your iPhone/)
  assert.ok(w.calls.includes('renew'))
  const relay=w.relay()
  await relay.vault.disconnect()
  relay.onState('disconnected')
  await w.screen(/Continue with ChatGPT/)
  assert.equal(existsSync(w.session),false)
})

test('cancel and quit revoke pending permission exactly once',async t=>{
  for(const action of ['cancel','quit']){
    const w=await ui(t)
    await w.review()
    await w.post(action,{},action==='quit'?200:303)
    await w.app.close()
    assert.deepEqual(w.calls,['pair','auth','exchange','cancel'])
    assert.equal(existsSync(w.session),false)
  }
})

test('insecure pairing permissions and simultaneous listeners fail closed',async t=>{
  const w=await ui(t)
  await w.post('pair',{origin:target,code})
  await w.screen(/Continue with ChatGPT/)
  await assert.rejects(()=>companion({dir:w.dir,port:Number(new URL(w.app.origin).port)}),{code:'EADDRINUSE'})
  chmodSync(join(w.dir,'connector','site.json'),0o644)
  await assert.rejects(()=>companion({dir:w.dir,port:0}),/STORAGE/)
})
