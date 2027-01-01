// On top of HTTPS the Mac verifies the independent owner hash provisioned on
// the service. The bridge bearer alone cannot authorize a grant transfer.
import {createHmac,createCipheriv,createDecipheriv,randomBytes,hkdfSync} from 'node:crypto'

export const identifier=s=>typeof s==='string'&&/^[\w-]{32}$/.test(s)
export const newID=()=>randomBytes(24).toString('base64url')
export function proof(hash,origin,action,nonce,{hostID,linked,ticket='',linkID=''}) {
  return createHmac('sha256',hash).update(JSON.stringify([
    'zest-link-v1',origin,action,nonce,hostID,linked,ticket,linkID
  ])).digest('base64url')
}
function context(hash,{origin,hostID,ticket,linkID}){
  const key=Buffer.from(hkdfSync('sha256',Buffer.from(hash,'hex'),Buffer.from(ticket,'base64url'),'Zest private link v1',32))
  const aad=Buffer.from(JSON.stringify([origin,hostID,ticket,linkID]))
  return {key,aad}
}
export function seal(hash,params,{id,subject,access,refresh,expiresAt,earliestRefreshAt,scopes}){
  const {key,aad}=context(hash,params)
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',key,iv)
  cipher.setAAD(aad)
  const json=JSON.stringify({id,subject,access,refresh,expiresAt,earliestRefreshAt,scopes})
  return Buffer.concat([iv,cipher.update(json,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url')
}
export function unpack(hash,params,record){
  if(typeof record!=='string'||!/^[\w-]{40,88000}$/.test(record))throw Error('LINK')
  const bytes=Buffer.from(record,'base64url')
  if(bytes.toString('base64url')!==record)throw Error('LINK')
  const {key,aad}=context(hash,params)
  const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12),{authTagLength:16})
  decipher.setAAD(aad)
  decipher.setAuthTag(bytes.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString())
}
