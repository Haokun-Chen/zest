// Only synthetic grants, temporary state directories, and simulated OAuth responses.
import assert from 'node:assert/strict'
import test from 'node:test'
import {randomBytes,randomUUID} from 'node:crypto'
import {chmodSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openVault} from './vault.mjs'

const tokenURL='https://auth.openai.com/api/accounts/oauth/token'
const revokeURL='https://auth.openai.com/api/accounts/oauth/revoke'
const host=()=>'urn:uuid:'+randomUUID()
const key=()=>randomBytes(32).toString('hex')
const grant=(extra={})=>({
  id:'oaiapp_fixture',subject:'dummy-subject',scopes:['resource.invoke','chatgpt.tokens.use.direct'],
  access:'dummy-old-access',refresh:'dummy-old-refresh',expiresAt:Date.now()+60000,
  linkID:randomBytes(24).toString('base64url'),...extra
})
const rotated=(extra={})=>Response.json({access_token:'dummy-new-access',refresh_token:'dummy-new-refresh',
  token_type:'Bearer',expires_in:3600,...extra})

function fixture(t,respond=()=>assert.fail('Unexpected request')){
  const dir=mkdtempSync(join(tmpdir(),'zest-renewal-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hostID=host(),secret=key(),calls=[]
  async function fetcher(url,opts){
    calls.push({url,opts})
    return respond(url,opts)
  }
  const open=(extra={})=>openVault({dir,hostID,secret,fetcher,...extra})
  return {open,dir,calls,hostID,secret,file:join(dir,'session.json'),identity:join(dir,'host.json')}
}

test('encrypted state survives restart, retains its link and excludes Mac identity',async t=>{
  const {dir,open,hostID,secret,file,identity,calls}=fixture(t)
  const vault=open()
  assert.deepEqual(JSON.parse(readFileSync(identity)),{host:hostID})
  const mac=host()
  const input=grant({expiresAt:Date.now()+3600000,host:mac,renewedAt:12345})
  vault.import(input)
  assert.equal(vault.current().renewedAt,null)
  assert.throws(()=>vault.import(grant()),/ACTIVE/)
  await vault.close()
  assert.deepEqual(readdirSync(dir).sort(),['host.json','session.json'])
  assert.equal(statSync(dir).mode&0o777,0o700)
  for(const name of [file,identity]){
    assert.equal(statSync(name).mode&0o777,0o600)
    const raw=readFileSync(name,'utf8')
    for(const sensitive of [secret,input.id,input.access,input.refresh,input.subject,input.linkID,mac])
      assert.equal(raw.includes(sensitive),false)
  }
  const restarted=open()
  const active=await restarted.ensure()
  assert.equal(active.access,input.access)
  assert.equal(active.refresh,input.refresh)
  assert.equal(active.linkID,input.linkID)
  assert.equal(active.renewedAt,null)
  assert.equal(active.host,undefined)
  assert.equal(calls.length,0)
})

test('a wrong key, changed host, damaged ciphertext, plaintext or permissive mode fails closed',async t=>{
  const {open,file,identity}=fixture(t)
  for(const bad of [{secret:''},{secret:null},{secret:'z'.repeat(64)},{hostID:'mac'}])
    assert.throws(()=>open(bad),/STORAGE/)
  const vault=open()
  for(const linkID of ['',null,'a'.repeat(33),'='.repeat(32)])
    assert.throws(()=>vault.import(grant({linkID})),/PLAN_DISABLED/)
  const input=grant()
  vault.import(input)
  await vault.close()
  for(const bad of [{secret:key()},{secret:undefined},{hostID:host()}])
    assert.throws(()=>open(bad),/STORAGE/)
  const other=host(),saved=readFileSync(identity)
  writeFileSync(identity,JSON.stringify({host:other}))
  assert.throws(()=>open({hostID:other}),/STORAGE/) // matching host file but wrong authenticated host
  writeFileSync(identity,saved)
  chmodSync(file,0o644)
  assert.throws(()=>open(),/STORAGE/)
  chmodSync(file,0o600)
  const record=JSON.parse(readFileSync(file))
  for(const position of [0,12,-1]){ // IV, encrypted payload, authentication tag
    const bytes=Buffer.from(record.sealed,'base64url')
    bytes[position<0 ? bytes.length+position : position]^=1
    writeFileSync(file,JSON.stringify({...record,sealed:bytes.toString('base64url')}))
    assert.throws(()=>open(),/STORAGE/)
  }
  writeFileSync(file,JSON.stringify(input))
  assert.throws(()=>open(),/STORAGE/)
})

test('one refresh serves concurrent estimates after restart with an expired access token',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {open,calls,file}=fixture(t,()=>rotated())
  const input=grant()
  const initial=open()
  initial.import(input)
  const before=readFileSync(file,'utf8')
  await initial.close()
  now+=3600000
  const restarted=open()
  const session=restarted.current()
  assert.ok(session.expiresAt<now)
  const results=await Promise.all(Array.from({length:16},()=>restarted.ensure()))
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,tokenURL)
  assert.equal(calls[0].opts.redirect,'error')
  assert.deepEqual(Object.fromEntries(calls[0].opts.body),{client_id:input.id,refresh_token:input.refresh,
    grant_type:'refresh_token',resource:'https://api.openai.com/v1'})
  assert.ok(results.every(s=>s===session))
  assert.equal(session.access,'dummy-new-access')
  assert.equal(session.refresh,'dummy-new-refresh')
  assert.equal(session.linkID,input.linkID)
  assert.equal(session.renewedAt,now)
  const after=readFileSync(file,'utf8')
  assert.notEqual(after,before)
  assert.doesNotMatch(after,/dummy-/)
  assert.equal(statSync(file).mode&0o777,0o600)
  await restarted.close()
  assert.equal(session.refresh,null)
  const saved=await open().ensure()
  assert.equal(saved.renewedAt,now)
  assert.equal(saved.linkID,input.linkID)
  assert.equal(saved.refresh,'dummy-new-refresh')
  assert.equal(calls.length,1)
})

test('provider expiry clears the grant even after a long idle period',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {open,calls,dir}=fixture(t,()=>Response.json({error:'invalid_grant'},{status:400}))
  const vault=open()
  vault.import(grant())
  now+=31*86400000
  await assert.rejects(vault.ensure(),{message:'PLAN_DISABLED'})
  assert.equal(calls.length,1)
  assert.equal(vault.current(),null)
  assert.equal(open().current(),null)
  assert.deepEqual(readdirSync(dir),['host.json'])
})

test('refresh boundary and transient errors defer renewal without discarding a grant',async t=>{
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const responses=[()=>{throw Error('sensitive simulator details')},
    ()=>Response.json({error:'sensitive'},{status:503}),()=>rotated()]
  const {open,calls,file}=fixture(t,()=>responses.shift()())
  const vault=open()
  vault.import(grant({earliestRefreshAt:now+90000}))
  const before=readFileSync(file)
  assert.equal((await vault.ensure()).access,'dummy-old-access')
  now+=61000
  await assert.rejects(vault.ensure(),{message:'TEMPORARY'})
  assert.equal(calls.length,0)
  now+=30000
  await assert.rejects(vault.ensure(),{message:'NETWORK'})
  await assert.rejects(vault.ensure(),{message:'TEMPORARY'})
  assert.deepEqual(readFileSync(file),before)
  assert.equal(vault.current().renewedAt,null)
  assert.equal((await vault.ensure()).renewedAt,now)
  assert.equal(calls.length,3)
})

test('disconnect during renewal blocks new work and revokes only the latest grant once',async t=>{
  const gate=Promise.withResolvers()
  const {open,calls}=fixture(t,url=>url===tokenURL?gate.promise:new Response(null,{status:200}))
  const vault=open()
  vault.import(grant())
  const active=vault.current()
  const work=assert.rejects(vault.ensure(),{message:'PLAN_DISABLED'})
  const first=vault.disconnect(),second=vault.disconnect()
  assert.equal(vault.current(),null)
  await assert.rejects(vault.ensure(),{message:'PLAN_DISABLED'})
  assert.throws(()=>vault.import(grant()),/ACTIVE/)
  gate.resolve(rotated())
  assert.deepEqual(await Promise.all([first,second]),[true,true])
  await work
  assert.deepEqual(calls.map(c=>c.url),[tokenURL,revokeURL])
  assert.equal(calls[1].opts.body.get('token'),'dummy-new-refresh')
  assert.equal(active.access,null)
  assert.equal(active.refresh,null)
  assert.equal(open().current(),null)
})

test('reduced scopes discard the unusable replacement and revoke it',async t=>{
  const {open,calls}=fixture(t,url=>url===tokenURL?
    rotated({scope:'resource.invoke'}):new Response(null,{status:200}))
  const vault=open()
  vault.import(grant())
  await assert.rejects(vault.ensure(),{message:'PLAN_DISABLED'})
  assert.deepEqual(calls.map(c=>c.url),[tokenURL,revokeURL])
  assert.equal(calls[1].opts.body.get('token'),'dummy-new-refresh')
  assert.equal(open().current(),null)
})

test('shutdown during renewal persists the replacement and wipes the live grant',async t=>{
  const gate=Promise.withResolvers()
  const {open,calls}=fixture(t,()=>gate.promise)
  const vault=open()
  vault.import(grant())
  const active=vault.current()
  const work=assert.rejects(vault.ensure(),{message:'PLAN_DISABLED'})
  const closed=vault.close()
  assert.equal(vault.current(),null)
  gate.resolve(rotated())
  await Promise.all([work,closed])
  assert.equal(active.access,null)
  assert.equal(active.refresh,null)
  assert.equal((await open().ensure()).refresh,'dummy-new-refresh')
  assert.equal(calls.length,1)
})

test('an unreadable successful exchange cannot cause reuse of the spent refresh token',async t=>{
  const {open,calls}=fixture(t,()=>new Response('truncated success'))
  const vault=open()
  vault.import(grant())
  await assert.rejects(vault.ensure(),{message:'PLAN_DISABLED',cleanupFailed:true})
  await assert.rejects(vault.ensure(),{message:'PLAN_DISABLED'})
  assert.equal(open().current(),null)
  assert.equal(calls.length,1)
})

test('disconnect reports failed revocation after a rejected rotation',async t=>{
  const gate=Promise.withResolvers()
  const {open,calls}=fixture(t,url=>url===tokenURL?gate.promise:new Response(null,{status:400}))
  const vault=open()
  vault.import(grant())
  const work=assert.rejects(vault.ensure(),{message:'PLAN_DISABLED',cleanupFailed:true})
  const disconnected=vault.disconnect()
  gate.resolve(rotated({scope:'resource.invoke'}))
  assert.equal(await disconnected,false)
  await work
  assert.equal(open().current(),null)
  assert.deepEqual(calls.map(c=>c.url),[tokenURL,revokeURL])
})

test('legacy storage without optional settings still loads older sessions',async t=>{
  const {dir,file}=fixture(t)
  const local=()=>openVault({dir,fetcher:async()=>assert.fail('Unexpected request')})
  const original=local()
  const input=grant({linkID:undefined,expiresAt:Date.now()+3600000})
  original.import(input)
  await original.close()
  writeFileSync(file,JSON.stringify(input))
  const session=await local().ensure()
  assert.equal(session.access,input.access)
  assert.equal(session.renewedAt,null)
})
