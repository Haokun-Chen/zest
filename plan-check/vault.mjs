// One owner, one running service. Stop that service for administrative imports.
// A Mac does the interactive OAuth verification before transferring one grant.
import {randomUUID} from 'node:crypto'
import {constants, closeSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync,
  openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {isAbsolute, join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {refreshTime, revoke} from './oauth.mjs'

const limit=65536
const resource='https://api.openai.com/v1'
const endpoint='https://auth.openai.com/api/accounts/oauth/token'
const expired=new Set(['invalid_grant','invalid_refresh_token','token_expired',
  'refresh_token_expired','refresh_token_invalidated','refresh_token_reused'])
function fail(code='PLAN_DISABLED') { throw new Error(code) }

function storage(dir) {
  if(!dir || !isAbsolute(dir) || typeof process.getuid!=='function') fail('STORAGE')
  const owner=process.getuid()
  const root=resolve(dir)
  mkdirSync(root,{recursive:true,mode:0o700})
  const info=lstatSync(root)
  if(!info.isDirectory() || info.uid!==owner || (info.mode&0o777)!==0o700) fail('STORAGE')

  function read(name) {
    let fd
    try {
      fd=openSync(join(root,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      const stat=fstatSync(fd)
      if(!stat.isFile() || stat.uid!==owner || stat.nlink!==1 ||
         (stat.mode&0o777)!==0o600 || stat.size>limit) fail('STORAGE')
      const value=JSON.parse(readFileSync(fd,'utf8'))
      if(!value || typeof value!=='object') fail('STORAGE')
      return value
    } catch(e) {
      if(e.code==='ENOENT') return null
      fail('STORAGE')
    } finally { if(fd!==undefined) closeSync(fd) }
  }

  function syncDir() {
    const d=openSync(root,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW)
    try { fsyncSync(d) } finally { closeSync(d) }
  }

  function save(name, value, replace=false) {
    const dest=join(root,name)
    const tmp=join(root,'.'+randomUUID()+'.part')
    const data=JSON.stringify(value)
    if(Buffer.byteLength(data)>limit) fail('STORAGE')
    const fd=openSync(tmp,'wx',0o600)
    try {
      try { writeFileSync(fd,data); fsyncSync(fd) } finally { closeSync(fd) }
      if(replace) renameSync(tmp,dest)
      else linkSync(tmp,dest) // Atomic create-only. Two imports cannot replace one another.
    } finally {
      try { unlinkSync(tmp) } catch(e) { if(e.code!=='ENOENT') throw e }
    }
    syncDir()
  }

  function erase() {
    try { unlinkSync(join(root,'session.json')); syncDir(); return true }
    catch(e) { return e.code==='ENOENT' }
  }

  // This file never comes from another installation, even during a re-link.
  if(!read('host.json')) save('host.json',{host:'urn:uuid:'+randomUUID()})
  const {host}=read('host.json')
  if(!/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(host)) fail('STORAGE')
  return {read:()=>read('session.json'),save:(s,replace)=>save('session.json',s,replace),erase}
}

function normalize(s) {
  const {id,access,refresh,subject,expiresAt,scopes,earliestRefreshAt=0}=s??{}
  const token=v=>typeof v==='string' && /^[\x21-\x7e]{1,24576}$/.test(v)
  if(typeof id!=='string' || !/^[\w.:-]{4,256}$/.test(id) || id==='dynamic_agent_client' ||
     !token(access) || !token(refresh) || access===refresh ||
     typeof subject!=='string' || !subject || subject.length>1024 ||
     !Number.isSafeInteger(expiresAt) || expiresAt<=0 || expiresAt>Date.now()+3_900_000 ||
     !Number.isSafeInteger(earliestRefreshAt) || earliestRefreshAt<0 ||
     !Array.isArray(scopes) || scopes.length>128 ||
     !scopes.every(scope=>typeof scope==='string' && /^[\x21-\x7e]{1,256}$/.test(scope)) ||
     !scopes.includes('chatgpt.tokens.use.direct') || !scopes.includes('resource.invoke')) fail()
  // Do not import a Mac host ID, browser cookies, ID token, email or any other fields.
  return {id,subject,access,refresh,expiresAt,earliestRefreshAt,scopes:[...scopes]}
}

async function requestRefresh(session,fetcher) {
  let response
  try {
    response=await fetcher(endpoint,{method:'POST',cache:'no-store',redirect:'error',
      signal:AbortSignal.timeout(15000),body:new URLSearchParams({
        client_id:session.id,grant_type:'refresh_token',refresh_token:session.refresh,resource
      })})
  } catch { fail('NETWORK') }
  if(response.status===429 || response.status>=500) {
    try { await response.body?.cancel() } catch {}
    fail('TEMPORARY')
  }
  let data
  try {
    let size=0
    const parts=[]
    for await(const chunk of response.body) {
      if((size+=chunk.byteLength)>limit) fail('TEMPORARY')
      parts.push(chunk)
    }
    data=JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch {fail('TEMPORARY')}
  if(!response.ok) {
    const error=typeof data?.error==='string'?data.error:data?.error?.code
    if(expired.has(error) || error==='invalid_client') fail('EXPIRED')
    fail('TEMPORARY')
  }
  return data
}

export function openVault({dir=process.env.ZEST_STATE,fetcher=fetch}={}) {
  const disk=storage(dir)
  const saved=disk.read()
  let session=saved?normalize(saved):null
  let renewing=null,stopping=null,closed=false
  const current=()=>closed||stopping ? null : session
  function forget() {
    if(session) session.access=session.refresh=null
    session=null
    return disk.erase()
  }
  function install(input) {
    if(closed||stopping||renewing||session) fail('ACTIVE')
    const clean=normalize(input)
    if(clean.expiresAt<=Date.now()) fail()
    try { disk.save(clean,false) } catch { fail('STORAGE') }
    session=clean
  }
  async function rotate() {
    let data
    try { data=await requestRefresh(session,fetcher) }
    catch(e) {
      if(e.message==='EXPIRED') { forget(); fail() }
      throw e
    }
    // A successful rotation invalidates the old grant. Never fall back to it.
    const next={...session,access:data?.access_token,refresh:data?.refresh_token}
    try {
      if(typeof data?.token_type!=='string' || !/^Bearer$/i.test(data.token_type) ||
         !Number.isInteger(data.expires_in) ||
         data.expires_in<=0 || data.expires_in>3600 || next.refresh===session.refresh ||
         (data.client_id!==undefined && data.client_id!==session.id)) fail()
      next.expiresAt=Date.now()+data.expires_in*1000
      next.earliestRefreshAt=refreshTime(data.earliest_refresh_at)
      if(data.scope!==undefined) next.scopes=data.scope.trim().split(/\s+/)
      const clean=normalize(next)
      disk.save(clean,true)
      Object.assign(session,clean)
    } catch {
      forget()
      if(typeof next.refresh==='string') await revoke(next,fetcher)
      fail()
    }
  }
  async function ensure() {
    const active=current()
    if(!active) fail()
    const now=Date.now()
    if(active.expiresAt>now+120_000) return active
    if(active.earliestRefreshAt>now) {
      if(active.expiresAt<=now) fail('TEMPORARY')
      return active
    }
    // All simultaneous estimates must await the same rotating token exchange.
    if(!renewing) renewing=rotate().finally(()=>{renewing=null})
    await renewing
    if(active!==current()) fail()
    return active
  }
  function disconnect() {
    if(stopping) return stopping
    if(closed) return Promise.resolve(false)
    stopping=(async()=>{
      // Do not revoke an old token while its replacement is in flight.
      if(renewing) await renewing.catch(()=>{})
      if(!session) return true
      const retiring={...session}
      const cleared=forget()
      return await revoke(retiring,fetcher) && cleared
    })().finally(()=>{stopping=null})
    return stopping
  }
  async function close() {
    closed=true
    await stopping
    if(renewing) await renewing.catch(()=>{})
    if(session) session.access=session.refresh=null
    session=null
  }
  return {current,ensure,disconnect,import:install,close}
}

async function cli() {
  const command=process.argv[2]
  if(process.argv.length!==3 || !['init','status','import'].includes(command)) fail()
  const vault=openVault()
  if(command==='import') {
    if(process.stdin.isTTY) fail()
    let size=0
    const chunks=[]
    for await(const chunk of process.stdin) {
      if((size+=chunk.length)>limit) fail()
      chunks.push(chunk)
    }
    vault.import(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  }
  console.log(command==='status' ? (vault.current()?'CONNECTED':'EMPTY') : 'READY')
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  cli().catch(()=>{process.exitCode=1})
