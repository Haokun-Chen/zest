// The image starts as root only for the private mount setup. Refuse to store
// a renewable session on an ephemeral filesystem, including after a redeploy.
import {accessSync,chmodSync,chownSync,constants,lstatSync,mkdirSync,readFileSync} from 'node:fs'
export function prepare(){
  const dir='/data/zest'
  const secret=process.env.ZEST_VAULT_KEY
  const mount=process.env.RAILWAY_VOLUME_MOUNT_PATH
  const isRoot=process.getuid()===0
  if(secret!==undefined||mount!==undefined){
    if(!/^[a-f0-9]{64}$/.test(secret??'')||mount!=='/data'||
      !readFileSync('/proc/self/mountinfo','utf8').split('\n').some(row=>row.split(' ')[4]===mount))throw Error('MOUNT')
    // The dedicated volume is mounted by Railway and may initially be root-only.
    if(!lstatSync(mount).isDirectory())throw Error('MOUNT')
    if(isRoot)chmodSync(mount,0o711)
    mkdirSync(dir,{recursive:true,mode:0o700})
    const info=lstatSync(dir)
    if(!info.isDirectory())throw Error('MOUNT')
    if(isRoot){
      if(info.uid!==0&&info.uid!==1000)throw Error('MOUNT')
      chownSync(dir,1000,1000)
      chmodSync(dir,0o700)
    }
  }
  if(isRoot){
    process.setgroups([])
    process.setgid(1000)
    process.setuid(1000)
  }
  if(process.getuid()===0||process.getgid()===0)throw Error('OWNER')
  if(secret===undefined)return undefined
  delete process.env.ZEST_VAULT_KEY
  accessSync(dir,constants.R_OK|constants.W_OK|constants.X_OK)
  return {dir,secret}
}
