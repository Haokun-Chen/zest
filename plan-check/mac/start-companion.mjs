import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {companion} from './companion.mjs'
import {verifyPair,serveRelay} from './relay.mjs'

const run=promisify(execFile)
const name='__DEFAULT_ORIGIN__'
let app
try{
  app=await companion({verifyPair,serveRelay,defaultOrigin:name.startsWith('__')?'':name})
  for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>void app.close())
  await run('/usr/bin/open',[app.url],{timeout:15000})
}catch(e){
  await app?.close()
  const reason=e.code==='EADDRINUSE'
    ?'Zest may already be running. Return to the existing companion tab or quit the other copy first.'
    :'Check the installed Zest address, your default browser and the permissions of your private Zest folder.'
  await run('/usr/bin/osascript',['-e','display alert "Zest companion could not open" message "'+reason+'"'],{timeout:60000}).catch(()=>{})
  process.exitCode=1
}
