// One owner, one running service. Stop that service for administrative imports.
// A Mac does the interactive OAuth verification before transferring one grant.
import {createCipheriv, createDecipheriv, createSecretKey, randomBytes, randomUUID} from 'node:crypto'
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

const hostPattern=/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// The Railway volume contains no copy of the key. Authenticate both the
// format version and the installation identity, even if a file is moved.
function protection(secret,host) {
  const key=createSecretKey(Buffer.from(secret,'hex'))
  const aad=Buffer.from('Zest OAuth session v1\0'+host)
  function encrypt(session) {
    const input=Buffer.from(JSON.stringify(session))
    if(input.length>limit) fail('STORAGE')
    const iv=randomBytes(12)
    const cipher=createCipheriv('aes-256-gcm',key,iv,{authTagLength:16})
    cipher.setAAD(aad)
    const sealed=Buffer.concat([iv,cipher.update(input),cipher.final(),cipher.getAuthTag()])
    return {version:1,sealed:sealed.toString('base64url')}
  }
  function decrypt(record) {
    try {
      if(record.version!==1 || typeof record.sealed!=='string' || Object.keys(record).length!==2) fail('STORAGE')
      const data=Buffer.from(record.sealed,'base64url')
      if(data.length<=28 || data.length>limit+28 || data.toString('base64url')!==record.sealed) fail('STORAGE')
      const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12),{authTagLength:16})
      decipher.setAAD(aad)
      decipher.setAuthTag(data.subarray(-16))
      const clear=Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()])
      return JSON.parse(clear.toString('utf8'))
    } catch { fail('STORAGE') }
  }
  return {encrypt,decrypt}
}

function storage(dir,hostID,secret) {
  if(!dir || !isAbsolute(dir) || typeof process.getuid!=='function') fail('STORAGE')
  if(hostID!==undefined && (typeof hostID!=='string' || !hostPattern.test(hostID))) fail('STORAGE')
  if(secret!==undefined && (typeof secret!=='string' || !/^[0-9a-f]{64}$/i.test(secret))) fail('STORAGE')
  // Leave room for base64 expansion without raising the plaintext limit.
  const fileLimit=name=>secret!==undefined && name==='session.json' ? 2*limit : limit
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
         (stat.mode&0o777)!==0o600 || stat.size>fileLimit(name)) fail('STORAGE')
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
    if(Buffer.byteLength(data)>fileLimit(name)) fail('STORAGE')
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
  if(!read('host.json')) save('host.json',{host:hostID??'urn:uuid:'+randomUUID()})
  const {host}=read('host.json')
  if(typeof host!=='string' || !hostPattern.test(host) || (hostID!==undefined && host!==hostID)) fail('STORAGE')
  const cipher=secret===undefined ? null : protection(secret,host)
  return {
    read(){
      const record=read('session.json')
      if(!record) return null
      if(cipher) return cipher.decrypt(record)
      if(Object.hasOwn(record,'sealed')) fail('STORAGE')
      return record
    },
    save:(s,replace)=>save('session.json',cipher?cipher.encrypt(s):s,replace),
    erase
  }
}

function normalize(s) {
  const {id,access,refresh,subject,expiresAt,scopes,earliestRefreshAt=0,linkID,renewedAt=null}=s??{}
  const token=v=>typeof v==='string' && /^[\x21-\x7e]{1,24576}$/.test(v)
  if(typeof id!=='string' || !/^[\w.:-]{4,256}$/.test(id) || id==='dynamic_agent_client' ||
     !token(access) || !token(refresh) || access===refresh ||
     typeof subject!=='string' || !subject || subject.length>1024 ||
     !Number.isSafeInteger(expiresAt) || expiresAt<=0 || expiresAt>Date.now()+3_900_000 ||
     !Number.isSafeInteger(earliestRefreshAt) || earliestRefreshAt<0 ||
     (linkID!==undefined && (typeof linkID!=='string' || !/^[\w-]{32}$/.test(linkID))) ||
     (renewedAt!==null && (!Number.isSafeInteger(renewedAt) || renewedAt<=0)) ||
     !Array.isArray(scopes) || scopes.length>128 ||
     !scopes.every(scope=>typeof scope==='string' && /^[\x21-\x7e]{1,256}$/.test(scope)) ||
     !scopes.includes('chatgpt.tokens.use.direct') || !scopes.includes('resource.invoke')) fail()
  // Do not import a Mac host ID, browser cookies, ID token, email or any other fields.
  return {id,subject,access,refresh,expiresAt,earliestRefreshAt,scopes:[...scopes],
    ...(linkID===undefined?{}:{linkID}),renewedAt}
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
  } catch {
    // A successful but unreadable rotation may already have spent the old token.
    if(response.ok) return null
    fail('TEMPORARY')
  }
  if(!response.ok) {
    const error=typeof data?.error==='string'?data.error:data?.error?.code
    if(expired.has(error) || error==='invalid_client') fail('EXPIRED')
    fail('TEMPORARY')
  }
  return data
}

export function openVault({dir=process.env.ZEST_STATE,fetcher=fetch,hostID,secret}={}) {
  const disk=storage(dir,hostID,secret)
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
    // Only a successful rotation on this host counts as renewal.
    const clean=normalize({...input,renewedAt:null})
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
      next.renewedAt=Date.now()
      next.expiresAt=next.renewedAt+data.expires_in*1000
      next.earliestRefreshAt=refreshTime(data.earliest_refresh_at)
      if(data.scope!==undefined) next.scopes=data.scope.trim().split(/\s+/)
      const clean=normalize(next)
      disk.save(clean,true)
      Object.assign(session,clean)
    } catch {
      const cleared=forget()
      const revoked=typeof next.refresh==='string' && !!next.refresh && await revoke(next,fetcher)
      const failure=new Error('PLAN_DISABLED')
      if(!cleared || !revoked) failure.cleanupFailed=true
      throw failure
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
      if(renewing) {
        try { await renewing }
        catch(e) { if(e.cleanupFailed) return false }
      }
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
