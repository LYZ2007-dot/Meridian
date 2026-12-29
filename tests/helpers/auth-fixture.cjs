'use strict';

const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createServer,createMemoryMailer}=require('../../sync-server/node-server.cjs');
const {createAuthClient}=require('../../src/cloud-sync.js');

const key=()=>randomBytes(32).toString('base64url');
async function startAuthFixture({assetsDir,emailVerification=true,hybrid=false}={}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'meridian-auth-'));
  const mailer=createMemoryMailer(),adminSecret=key();
  let server;
  async function close(){
    await server?.meridian.shutdown();
    await fs.rm(dataDir,{recursive:true,force:true});
  }
  try{
    server=await createServer({assetsDir,dataDir,authMode:hybrid?'hybrid':'account',token:hybrid?key():undefined,
      adminSecret,authPepper:key(),mailer:emailVerification?mailer:null});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    const auth=createAuthClient({baseUrl:origin});
    async function invite(options={}){
      const response=await fetch(origin+'/api/admin/invites/create',{
        method:'POST',redirect:'error',headers:{Authorization:'Bearer '+adminSecret,'Content-Type':'application/json'},
        body:JSON.stringify({maxUses:1,note:'',bootstrap:false,expiresAt:new Date(Date.now()+15*60000).toISOString(),...options})
      });
      if(response.status!==201)throw new Error('Fixture invite failed ('+response.status+')');
      return (await response.json()).inviteCode;
    }
    async function register(fields){
      const {email,inviteCode}=fields;
      if(!emailVerification)return auth.register(fields);
      await auth.sendRegisterCode({email,inviteCode});
      await server.meridian.drainMail();
      const message=mailer.messages.findLast(m=>m.to===email.trim().toLowerCase()&&m.purpose==='register');
      if(!message)throw new Error('Fixture mail not delivered');
      return auth.register({...fields,code:message.code});
    }
    return {server,origin,mailer,invite,register,close};
  }catch(e){await close();throw e;}
}
module.exports={startAuthFixture};
