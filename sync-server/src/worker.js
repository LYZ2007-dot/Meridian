import {createPlanService,internalError,isApi,route} from './protocol.js';

export class PlanSync {
  constructor(state) {
    const {sql} = state.storage;
    sql.exec(`CREATE TABLE IF NOT EXISTS plan (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1), rev TEXT NOT NULL, body TEXT NOT NULL
    )`);
    this.service = createPlanService({
      read:()=>sql.exec('SELECT rev, body FROM plan WHERE singleton = 1').toArray()[0],
      async write({rev,body}){
        sql.exec(`INSERT INTO plan (singleton, rev, body) VALUES (1, ?, ?)
          ON CONFLICT(singleton) DO UPDATE SET rev = excluded.rev, body = excluded.body`,rev,body);
        await state.storage.sync();
      }
    });
  }

  fetch(request) {
    return this.service.fetch(request);
  }
}

export default {
  async fetch(request,env){
    if(!isApi(new URL(request.url).pathname))return env.ASSETS.fetch(request);
    try{
      return await route(request,{
        token:env.SYNC_TOKEN,
        timingSafeEqual:(a,b)=>crypto.subtle.timingSafeEqual(a,b),
        dispatch:req=>env.PLANS.get(env.PLANS.idFromName('personal-plan')).fetch(req)
      });
    }catch{
      return internalError();
    }
  }
};
