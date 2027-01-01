// Public OAuth client. Only the optional private VM vault persists grants.
import {createHash, randomBytes, createPublicKey, verify, randomUUID} from 'node:crypto'
import {mkdirSync, readFileSync, writeFileSync, renameSync, lstatSync} from 'node:fs'
import {join} from 'node:path'
import {homedir} from 'node:os'

const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const planScope = 'chatgpt.tokens.use.direct'
const scopes = 'openid profile email offline_access resource.invoke ' + planScope
const digest = s => createHash('sha256').update(s).digest('base64url')
export const fresh = () => randomBytes(32).toString('base64url')
const clientOK = s => typeof s === 'string' && /^[A-Za-z0-9_.:-]{4,256}$/.test(s) && s !== 'dynamic_agent_client'
// OpenAI can return a refresh boundary as Unix time or a UTC timestamp.
export function refreshTime(value) {
  const time = typeof value==='string' && !/^\d+$/.test(value) ? Date.parse(value) : Number(value)
  return Number.isFinite(time) && time>0 ? Math.trunc(time<1e12 ? time*1000 : time) : 0
}
function check(valid, code = 'IDENTITY') {
  if (!valid) throw new Error(code)
}

// Store registrations outside the project. The subject fingerprint only checks
// that subsequent logins for an issued client are the same account.
export function registry(dir = join(homedir(), '.zest-plan')) {
  mkdirSync(dir, {recursive:true, mode:0o700})
  const d = lstatSync(dir)
  check(d.isDirectory() && (process.platform === 'win32' ||
    (d.uid === process.getuid() && (d.mode & 0o077) === 0)), 'STORAGE')
  const file = join(dir,'registrations.json')
  let data
  function save() {
    const temp = join(dir, fresh() + '.part')
    writeFileSync(temp, JSON.stringify(data), {flag:'wx',mode:0o600})
    renameSync(temp,file)
  }
  try {
    const stat = lstatSync(file)
    check(stat.isFile() && stat.size < 65536, 'STORAGE')
    data = JSON.parse(readFileSync(file,'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    data = {host:'urn:uuid:' + randomUUID(), accounts:[]}
    save()
  }
  check(/^urn:uuid:[0-9a-f-]{36}$/.test(data.host) && Array.isArray(data.accounts) &&
    data.accounts.every(r => clientOK(r.id) && /^[\w-]{43}$/.test(r.hash)), 'STORAGE')
  return {
    host: data.host, accounts: data.accounts,
    remember(id,sub) {
      check(clientOK(id))
      const hash=digest(JSON.stringify([issuer,id,sub]))
      const old=data.accounts.find(a=>a.id===id)
      if (old) check(old.hash===hash)
      else { data.accounts.push({id,hash}); save() }
    }
  }
}

export function authorize(origin, host, account = null) {
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin), 'CALLBACK')
  const state=fresh(), nonce=fresh(), verifier=fresh()
  const redirect=origin+'/auth/callback'
  const url=new URL(issuer+'/api/accounts/authorize')
  url.search = new URLSearchParams({
    client_id: account ? account.id : 'dynamic_agent_client',
    ...(account ? {} : {agent_name_hint:'Zest'}),
    ext_agent_host_id:host, response_type:'code', redirect_uri:redirect,
    scope:scopes, resource, state, nonce,
    code_challenge:digest(verifier), code_challenge_method:'S256'
  })
  return {url:url.href,state,nonce,verifier,redirect,account,expires:Date.now()+15*60*1000}
}

export function callback(tx, params) {
  check(tx && tx.expires > Date.now() && params.get('state') === tx.state, 'CALLBACK')
  for (const k of ['state','code','error','client_id','iss']) check(params.getAll(k).length<=1, 'CALLBACK')
  check(!params.has('iss') || params.get('iss')===issuer,'CALLBACK')
  if (params.has('error')) throw new Error(params.get('error')==='access_denied'?'DECLINED':'REGISTRATION')
  const id = params.get('client_id') ?? tx.account?.id
  check(clientOK(id) && (!tx.account || id === tx.account.id) && params.get('code'), 'REGISTRATION')
  return {id,code:params.get('code')}
}

export function verifyID(token, keys, client, nonce) {
  try {
    const parts=token.split('.')
    check(parts.length===3 && parts.every(s=>/^[\w-]+$/.test(s)))
    const decode = s=>JSON.parse(Buffer.from(s,'base64url').toString('utf8'))
    const {alg,kid,crit}=decode(parts[0])
    check(alg==='RS256' && typeof kid==='string' && kid && !crit)
    const key=keys.find(k=>k.kid===kid && k.kty==='RSA' && (!k.alg || k.alg==='RS256') && (!k.use || k.use==='sig'))
    check(key && verify('RSA-SHA256', Buffer.from(parts[0]+'.'+parts[1]),
      createPublicKey({key,format:'jwk'}), Buffer.from(parts[2],'base64url')))
    const claims=decode(parts[1])
    const now=Date.now()/1000
    const aud=Array.isArray(claims.aud)?claims.aud:[claims.aud]
    check(claims.iss===issuer && aud.includes(client) && claims.nonce===nonce)
    check((aud.length===1 && !('azp' in claims)) || claims.azp===client)
    check(Number.isFinite(claims.exp) && claims.exp>now && Number.isFinite(claims.iat) && claims.iat<=now+60)
    check(!('nbf' in claims) || (Number.isFinite(claims.nbf) && claims.nbf<=now+30))
    check(typeof claims.sub==='string' && claims.sub.length>0)
    return claims.sub
  } catch { throw new Error('IDENTITY') }
}

async function authFetch(fetcher,path,form) {
  try {
    return await fetcher(issuer+path,{
      ...(form ? {method:'POST',body:new URLSearchParams(form)} : {}),
      redirect:'error',signal:AbortSignal.timeout(15000),cache:'no-store'
    })
  } catch { throw new Error('NETWORK') }
}

export async function revoke(session,fetcher=fetch) {
  if (!session) return true
  const {refresh,id}=session
  session.access=session.refresh=null
  if (!refresh) return false
  for (let n=0;n<2;n++) {
    try {
      const r=await authFetch(fetcher,'/api/accounts/oauth/revoke',{
        token:refresh,token_type_hint:'refresh_token',client_id:id
      })
      await r.body?.cancel()
      if (r.status===200) return true
      if (r.status<500) return false
    } catch {}
    if (!n) await new Promise(r=>setTimeout(r,600))
  }
  return false
}

export async function exchange(tx,params,registrations,fetcher=fetch) {
  const {id,code}=callback(tx,params)
  const response=await authFetch(fetcher,'/api/accounts/oauth/token',{
    grant_type:'authorization_code',client_id:id,code,code_verifier:tx.verifier,
    redirect_uri:tx.redirect,resource
  })
  check(response.ok,'EXCHANGE')
  const fields=await response.json().catch(()=>null)
  check(fields,'EXCHANGE')
  const lifetime=Number.isFinite(fields.expires_in) ? Math.max(0, Math.min(3600,fields.expires_in)) : 3600
  const session={id,access:fields.access_token,refresh:fields.refresh_token,expiresAt:Date.now()+lifetime*1000}
  try {
    const r=await authFetch(fetcher,'/.well-known/jwks.json')
    check(r.ok,'NETWORK')
    const user=verifyID(fields.id_token,(await r.json()).keys,id,tx.nonce)
    registrations.remember(id,user)
    const granted = new Set(String(fields.scope??'').split(/\s+/))
    check(granted.has(planScope) && granted.has('resource.invoke'),'PLAN_DISABLED')
    check(typeof session.access==='string' && session.access && /^Bearer$/i.test(fields.token_type),'EXCHANGE')
    return {...session, subject:user, scopes:[...granted].filter(Boolean),
      earliestRefreshAt:refreshTime(fields.earliest_refresh_at)}
  } catch (e) {
    if (!await revoke(session,fetcher)) e.cleanupFailed=true
    throw e
  }
}
