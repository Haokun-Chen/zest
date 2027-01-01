// Local loopback only. The transport, OpenAI and credentials are simulated.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {registry} from '../oauth.mjs'
import {directSetup} from './direct-setup.mjs'

const target='https://zest-example.up.railway.app',code='A'.repeat(32),id='B'.repeat(32)
const secrets=/A{32}|B{32}|fake-access|fake-refresh|fake-code/
async function setup(t,{probe=true,fail=false,removed=true,ttl=600000}={}){
  const dir=mkdtempSync(join(tmpdir(),'zest-direct-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  registry(dir).remember('test-client-123456','mock-user')
  const calls=[],arms=[]
  const pending={id:'test-client-123456',access:'fake-access',refresh:'fake-refresh',expiresAt:Date.now()+3600000}
  const app=await directSetup({dir,port:0,defaultOrigin:target,fetcher:()=>assert.fail('Unexpected network'),oauth:{
    authorize(origin,host,account){
      assert.equal(account.id,pending.id)
      calls.push('authorize')
      return {state:'expected',url:'https://auth.openai.com/test'}
    },
    async exchange(tx,p){assert.equal(p.get('code'),'fake-code');calls.push('exchange');return pending},
    async revoke(grant){assert.equal(grant.refresh,'fake-refresh');calls.push('revoke');return true}
  },transport:{
    async check(c){assert.equal(c,code);calls.push('check');return probe},
    async arm(c,grant){
      assert.equal(c,code);arms.push({...grant});calls.push('arm')
      if(fail)throw Error('fake-access')
      return {until:Date.now()+ttl,id}
    },
    async clear(c,i){assert.equal(c,code);assert.equal(i,id);calls.push('clear');return removed}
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
      assert.doesNotMatch(html,secrets)
      if(html.includes('Please wait')){await pause(10);continue}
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
    assert.doesNotMatch(await r.text(),secrets)
  }
  async function review(){
    await post('check',{code})
    await view(/Continue with ChatGPT/)
    await post('authorize',{account:'0'})
    assert.equal((await get('/auth/callback?state=wrong')).status,403)
    const callback='/auth/callback?state=expected&code=fake-code'
    assert.equal((await get(callback)).status,303)
    assert.equal((await get(callback)).status,403)
    const html=await view(/Allow one sample/)
    assert.ok(html.includes(target))
    assert.match(html,/managed containers/)
  }
  return {app,post,review,view,calls,arms,pending,dir}
}

test('pinned service and explicit consent before sharing only a short-lived access token',async t=>{
  const w=await setup(t)
  await w.post('arm',{yes:'1'},403)
  await w.review()
  await w.post('arm',{},403)
  await w.post('arm',{yes:'1',csrf:'bad'},403)
  await w.post('arm',{yes:'1'},403,'https://wrong.test')
  assert.deepEqual(w.arms,[])
  await w.post('arm',{yes:'1'})
  const html=await w.view(/Ready for your iPhone/)
  assert.ok(html.includes(target+'/direct'))
  assert.equal(w.pending.access,null)
  assert.deepEqual(w.arms,[{access:'fake-access',expiresAt:w.pending.expiresAt}])
  await w.post('arm',{yes:'1'},403)
  await w.post('finish')
  await w.view(/test session is closed/)
  await w.app.close()
  assert.deepEqual(w.calls,['check','authorize','exchange','arm','clear','revoke'])
  assert.deepEqual(readdirSync(w.dir),['registrations.json'])
  assert.doesNotMatch(readFileSync(join(w.dir,'registrations.json'),'utf8'),secrets)
})

test('invalid service or failed probe cannot open sign-in',async t=>{
  await assert.rejects(()=>directSetup({defaultOrigin:target+'.invalid'}),/HOST/)
  const w=await setup(t,{probe:false})
  await w.post('check',{code:'short'})
  await w.post('check',{code})
  await w.view(/Check the Zest code/)
  await w.post('authorize',{},403)
  assert.deepEqual(w.calls,['check'])
})

test('cancel or lost arm receipt revokes locally and never retries the sample',async t=>{
  for(const fail of [false,true]){
    const w=await setup(t,{fail})
    await w.review()
    if(fail)await w.post('arm',{yes:'1'})
    else await w.post('cancel')
    await w.view(fail?/did not confirm/:/test session is closed/)
    assert.deepEqual(w.calls.slice(3),fail?['arm','revoke']:['revoke'])
  }
})

test('deadline or quit cleans the armed service and revokes on the Mac',async t=>{
  for(const expire of [false,true]){
    const w=await setup(t,{ttl:expire?100:600000,removed:false})
    await w.review()
    await w.post('arm',{yes:'1'})
    if(expire){
      await pause(150)
      await w.view(/cleanup was not confirmed/)
    }else await w.post('quit',{},200)
    await w.app.close()
    assert.deepEqual(w.calls.slice(3),['arm','clear','revoke'])
  }
})
