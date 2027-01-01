// Generate outside the source tree. This file must never be committed.
import {randomBytes,createHash} from 'node:crypto'
import {writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
const file=process.argv[2]&&resolve(process.argv[2])
if(!file||file.startsWith(fileURLToPath(new URL('../../',import.meta.url))))throw Error('Provide a new private file outside the project')
const code=randomBytes(24).toString('base64url')
const hash=(s,out='hex')=>createHash('sha256').update(s).digest(out)
writeFileSync(file,code+'\n',{flag:'wx',mode:0o600})
console.log(JSON.stringify({ZEST_OWNER_HASH:hash(code),ZEST_MAC_HASH:hash(hash('zest-connector:'+code,'base64url')),ZEST_SESSION_KEY:randomBytes(32).toString('hex')}))
