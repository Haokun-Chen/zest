import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {linkSetup} from './link-setup.mjs'
import {transportFor} from './link-transport.mjs'
const run=promisify(execFile)
const site='__DEFAULT_ORIGIN__'
const defaultOrigin=site.startsWith('__')?process.argv[2]:site
let app
try{
  app=await linkSetup({defaultOrigin,transport:transportFor(defaultOrigin)})
  for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>void app.close())
  await run('/usr/bin/open',[app.url],{timeout:15000})
}catch(e){
  await app?.close()
  const reason=e.code==='EADDRINUSE'?'Return to the open setup tab or quit the other copy.':'Check the Railway website address and your default browser.'
  await run('/usr/bin/osascript',['-e','display alert "Zest Link could not open" message "'+reason+'"'],{timeout:60000}).catch(()=>{})
  process.exitCode=1
}
