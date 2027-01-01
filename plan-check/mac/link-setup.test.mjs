// Isolated loopback tests. Only temporary state and simulated OAuth, Railway.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {registry} from '../oauth.mjs'
import {linkSetup} from './link-setup.mjs'

const target='https://zest-example.up.railway.app',code='A'.repeat(32)
const hidden=/A{32}|fake-access|fake-refresh|fake-code|fake-user/
const callback='/auth/callback?state=expected&code=fake-code'
async function setup(t,{probe={ready:true,linked:false},link=async()=>({linked:true}),
    revoke=true,renewable=true,lifetime=3600000,exchange}={}){
  const dir=mkdtempSync(join(tmpdir(),'zest-link-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const reg=registry(dir)
  reg.remember('test-client-123456','fake-user')
  const calls=[],sent=[]
  const grant={id:'test-client-123456',subject:'fake-user',earliestRefreshAt:Date.now()+120000,access:'fake-access',
    refresh:renewable?'fake-refresh':null,scopes:['chatgpt.tokens.use.direct','resource.invoke']}
  const app=await linkSetup({dir,port:0,defaultOrigin:target,fetcher:()=>assert.fail('Unexpected network'),oauth:{
    authorize(origin,host,account){
      assert.equal(account.id,grant.id)
      calls.push('authorize')
      return {state:'expected',url:'https://auth.openai.com/test'}
    },
    async exchange(tx,p){
      assert.equal(p.get('code'),'fake-code');calls.push('exchange')
      if(exchange)await exchange()
      grant.expiresAt=Date.now()+lifetime
      return grant
    },
    async revoke(session){assert.equal(session,grant);calls.push('revoke');return revoke}
  },transport:{
    async check(c){
      assert.equal(c,code);calls.push('check')
      if(probe instanceof Error)throw probe
      if(probe==='same-host')return {ready:true,linked:false,hostID:reg.host}
      return {hostID:'urn:uuid:95345678-4321-45ab-aedc-732119865301',...probe}
    },
    async link(c,pending){assert.equal(c,code);sent.push({...pending});calls.push('link');return link()}
  }})
  t.after(()=>app.close())
  const {origin}=app
  assert.equal((await fetch(origin)).status,403)
  const open=await fetch(app.url,{redirect:'manual'})
  assert.equal(open.status,303)
  assert.equal((await fetch(app.url)).status,403)
  const cookie=open.headers.get('set-cookie').split(';')[0]
  const get=(path='/')=>fetch(origin+path,{redirect:'manual',headers:{cookie}})
  async function view(match){
    for(let i=0;i<100;i++){
      const r=await get(),html=await r.text()
      assert.equal(r.status,200)
      assert.equal(r.headers.get('cache-control'),'no-store')
      assert.doesNotMatch(html,hidden)
      if(html.includes('update automatically')){await pause(10);continue}
      assert.match(html,match)
      return html
    }
    assert.fail('Unexpected delay')
  }
  const csrf=(await view(/Private Zest code/)).match(/name="csrf" value="([^"]+)"/)[1]
  async function post(path,data={},status=303,source=origin){
    const r=await fetch(origin+'/'+path,{method:'POST',redirect:'manual',headers:{origin:source,cookie},
      body:new URLSearchParams({csrf,...data})})
    assert.equal(r.status,status,path)
    assert.doesNotMatch(await r.text(),hidden)
  }
  async function signin(){
    await post('check',{code})
    await view(/Continue with ChatGPT/)
    await post('authorize',{account:'5'},403)
    await post('authorize',{account:'0'})
    assert.equal((await get('/auth/callback?state=wrong')).status,403)
    assert.equal((await get(callback)).status,303)
    assert.equal((await get(callback)).status,403)
  }
  async function review(){
    await signin()
    const html=await view(/Link your ChatGPT plan/)
    assert.ok(html.includes(target))
    assert.match(html,/access and refresh tokens/)
    assert.match(html,/managed Railway containers/)
  }
  return {app,post,review,signin,view,calls,sent,grant,dir}
}

test('only fresh sign-in and explicit consent transfer a new renewable session, once',async t=>{
  const w=await setup(t)
  await w.post('link',{yes:'1'},403)
  await w.review()
  await w.post('link',{},403)
  await w.post('link',{yes:'1',csrf:'bad'},403)
  await w.post('link',{yes:'1'},403,'https://wrong.test')
  assert.deepEqual(w.sent,[])
  const expected={...w.grant}
  await w.post('link',{yes:'1'})
  await w.view(/Ready for your iPhone/)
  assert.equal(w.grant.access,null)
  assert.equal(w.grant.refresh,null)
  assert.deepEqual(w.sent,[expected])
  await w.post('link',{yes:'1'},403)
  await w.post('quit',{},200)
  await w.app.close()
  assert.deepEqual(w.calls,['check','authorize','exchange','link'])
  assert.deepEqual(readdirSync(w.dir),['registrations.json'])
  assert.doesNotMatch(readFileSync(join(w.dir,'registrations.json'),'utf8'),hidden)
})

test('existing link, invalid service, malformed response or failed probe blocks sign-in',async t=>{
  await assert.rejects(()=>linkSetup({defaultOrigin:target+'.invalid'}),/HOST/)
  for(const probe of [{ready:true,linked:true},{ready:true},{ready:false,linked:false},Error('fake-access')]){
    const w=await setup(t,{probe})
    await w.post('check',{code:'short'})
    await w.post('check',{code})
    await w.view(probe.linked?/Already linked/:/Couldn’t verify/)
    await w.post('authorize',{account:'0'},403)
    await w.post('link',{yes:'1'},403)
    assert.deepEqual(w.calls,['check'])
  }
})

test('cancel, quit and close stop a pending session and revoke it only once',async t=>{
  for(const action of ['cancel','quit','close']){
    const w=await setup(t)
    await w.review()
    if(action!=='close')await w.post(action,{},action==='quit'?200:303)
    await w.app.close()
    await w.app.close()
    assert.deepEqual(w.calls.slice(3),['revoke'])
  }
})

test('the Mac and the Railway service must have distinct host IDs',async t=>{
  const w=await setup(t,{probe:'same-host'})
  await w.post('check',{code})
  await w.view(/same host ID/)
  await w.post('authorize',{account:'0'},403)
  assert.deepEqual(w.calls,['check'])
})

test('nonrenewable session and expired review cannot link',async t=>{
  const invalid=await setup(t,{renewable:false})
  await invalid.signin()
  await invalid.view(/Setup ended/)
  assert.deepEqual(invalid.calls.slice(3),['revoke'])
  const w=await setup(t,{lifetime:90250})
  await w.signin()
  await pause(300)
  await w.view(/timed out/)
  await w.post('link',{yes:'1'},403)
  assert.deepEqual(w.calls.slice(3),['revoke'])
})

test('missing or ambiguous save receipts never mark success and trigger local revocation',async t=>{
  for(const link of [async()=>{throw Error('fake-access')},async()=>({linked:false}),async()=>({linked:'true'})]){
    const w=await setup(t,{link,revoke:false})
    await w.review()
    await w.post('link',{yes:'1'})
    const html=await w.view(/could not confirm the save/)
    assert.match(html,/Revocation was not confirmed/)
    assert.deepEqual(w.calls.slice(3),['link','revoke'])
  }
})

test('closing while OAuth is exchanging revokes the pending session',async t=>{
  const waiting=Promise.withResolvers()
  const w=await setup(t,{exchange:()=>waiting.promise})
  await w.signin()
  const stopping=w.app.close()
  waiting.resolve()
  await stopping
  assert.deepEqual(w.calls.slice(3),['revoke'])
})

test('closing during link waits for the save and never revokes a confirmed transfer',async t=>{
  for(const linked of [true,false]){
    const waiting=Promise.withResolvers()
    const w=await setup(t,{link:()=>waiting.promise})
    await w.review()
    await w.post('link',{yes:'1'})
    await w.post('quit',{},403)
    const stopping=w.app.close()
    assert.deepEqual(w.calls.slice(3),['link'])
    waiting.resolve({linked})
    await stopping
    assert.deepEqual(w.calls.slice(3),linked?['link']:['link','revoke'])
    assert.equal(w.grant.refresh,null)
  }
})
