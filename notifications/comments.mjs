import {validPath,reserveCount,addressKey,createWindowLimiter} from './service.mjs';
export function createCommentBridge({service,store,origin,waline,secret,reportEditToken,fetch:transport=fetch,now=Date.now}){
 const burst=createWindowLimiter(30,60000,now);
 const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
 // `ip` is the address the platform vouches for; null skips the address limits.
 return async (req,ip=null)=>{
  const operation=new URL(req.url).searchParams.get('operation');
  const edit=operation==='report-edit';
  const ownership=operation==='report-ownership';
  if(req.method!==(edit?'PATCH':'POST'))return json({errno:1,errmsg:'方法不支持。'},405);
  if(req.headers.get('origin')!==origin)return json({errno:1,errmsg:'请求来源无效。'},403);
  const cookie=req.headers.get('cookie'),owner=service.identity(cookie);if(!owner)return json({errno:1,errmsg:'通知身份失效，请刷新页面后重试。'},401);
  if(!req.headers.get('content-type')?.startsWith('application/json'))return json({errno:1,errmsg:'请求格式无效。'},415);
  try{
   const target=new URL(waline);if(target.protocol!=='https:'||target.username||target.password||target.search||target.hash||target.pathname!=='/'||target.port)return json({errno:1,errmsg:'评论服务配置无效。'},503);
   const raw=await req.text();if(raw.length>16000)return json({errno:1,errmsg:'评论内容过长。'},413);const body=JSON.parse(raw);
   const validReport=(id,path)=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(id)&&validPath(path)&&path.startsWith('/feedback/');
   if((edit||ownership)&&!reportEditToken)
    return ownership?json({errno:0,data:Array.isArray(body)?body.slice(0,24).map(()=>false):[]}):json({errno:1,errmsg:'申报编辑尚未启用。'},503);
   if(ownership){
    if(!Array.isArray(body)||body.length>24||!body.every(row=>row&&validReport(row.id,row.path)))
     return json({errno:1,errmsg:'申报编号无效。'},400);
   }else if(!body||!validPath(body.url)||typeof body.comment!=='string'||body.comment.length>10000||
     (edit&&(!validReport(body.id,body.url)||!body.comment.trim())))
    return json({errno:1,errmsg:'评论格式无效。'},400);
   // An identity costs nothing to obtain, so it cannot be the only thing that
   // is counted: the address is limited first, in memory and then in storage,
   // before this request reaches the comment service at all.
   if(ip){
    if(!burst(ip))return json({errno:1,errmsg:'发送过于频繁，请稍后重试。'},429);
    if(secret&&!await reserveCount(store,'limits/address/'+addressKey(secret,ip)+'/'+Math.floor(now()/600000),30))return json({errno:1,errmsg:'发送过于频繁，请稍后重试。'},429);
   }
   const rateKey=`limits/${owner}/${Math.floor(now()/60000)}`;let allowed=false;
   for(let i=0;i<5;i++){const record=await store.read(rateKey),count=record?.value.count||0;if(count>=20)return json({errno:1,errmsg:'发送过于频繁，请稍后重试。'},429);if(await store.write(rateKey,{count:count+1},record?.etag??null)){allowed=true;break;}}
   if(!allowed)return json({errno:1,errmsg:'暂时无法发送。'},503);
   if(ownership)return json({errno:0,data:await Promise.all(body.map(report=>service.owns(cookie,report)))});
   if(edit){
    if(!await service.owns(cookie,{id:body.id,path:body.url}))return json({errno:1,errmsg:'只有这条申报的提交者可以修改。'},403);
    const updated=await transport(target.origin+'/api/comment/'+encodeURIComponent(body.id)+'?lang=zh-CN',{
     method:'PUT',headers:{'content-type':'application/json',origin,authorization:'Bearer '+reportEditToken},
     body:JSON.stringify({comment:body.comment,turnstile:body.turnstile}),redirect:'error',signal:AbortSignal.timeout(20000),
    });
    const result=await updated.json();
    if(!updated.ok||result.errno)return json({errno:1,errmsg:'暂时无法保存修改。'},updated.ok?502:updated.status);
    return json({errno:0});
   }
   // Waline checks the site origin. Use the configured origin validated above.
   const headers={'content-type':'application/json',origin};const auth=req.headers.get('authorization');if(auth){if(!/^Bearer [a-zA-Z0-9._~-]{1,4096}$/.test(auth))return json({errno:1,errmsg:'登录信息无效。'},400);headers.authorization=auth;}
   const upstream=await transport(target.origin+'/api/comment?lang=zh-CN',{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
   const text=await upstream.text();if(text.length>100000)throw Error('response too large');const result=JSON.parse(text);
   if(!upstream.ok||result.errno)return json(result,upstream.status);
   const id=String(result.data?.objectId??'');
   try{
    await service.bind(cookie,{id,path:body.url});
    if(body.pid&&result.data?.status==='approved')await service.event({id:'reply-'+id,commentId:id,parentId:String(body.pid),path:body.url,text:body.comment});
   }catch{result.notificationWarning='评论已成功提交，但通知关联尚未确认。请勿重复发送评论。';}
   return json(result);
  }catch(e){return json({errno:1,errmsg:e instanceof SyntaxError?'请求格式无效。':'发送结果未确认，请先查看评论是否出现。'},e instanceof SyntaxError?400:503);}
 };
}
