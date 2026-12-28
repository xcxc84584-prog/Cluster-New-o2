// SQL storage interface; no unrestricted table reads or arbitrary SQL.
import {ADMIN_POLICY as P} from '../core/main-core.mjs';
export function databaseAdminStore(query) {
 const one=async(sql,args)=> (await query(sql,args))[0]?.value;
 return Object.freeze({
  admit:key=>one('SELECT cluster_o2_admin.admit($1,$2,$3,$4) AS value',[key,P.loginWindowSeconds,P.loginPerSubject,P.loginGlobal]),
  issue:hash=>one('SELECT cluster_o2_admin.issue($1,$2) AS value',[hash,P.sessionSeconds]),
  valid:hash=>one('SELECT cluster_o2_admin.valid($1) AS value',[hash]),
  revoke:hash=>query('SELECT cluster_o2_admin.revoke($1)',[hash]),
  directory:(hash,after,count)=>query('SELECT * FROM cluster_o2_admin.account_directory($1,$2,$3)',[hash,after,count]),
  async page(hash,{filters,and,before,after,size,chain,reverse}){
   return one('SELECT cluster_o2_admin.page($1,$2::jsonb,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS value',[hash,JSON.stringify(filters),and,before?.at??null,before?.id??null,after?.at??null,after?.id??null,size+1,P.queryScan,chain??null,reverse===true]);
  },
  summary:(hash,filters,and,marks)=>one('SELECT cluster_o2_admin.summary($1,$2::jsonb,$3,$4::jsonb,$5,$6) AS value',[hash,JSON.stringify(filters),and,JSON.stringify(marks),P.statisticsHours,P.statisticsScan])
 });
}
