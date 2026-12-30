import {blockedBody,reserveSubmission} from './comment-moderation.mjs';
import {commentPrivacy} from './comment-privacy.mjs';
import {automaticName,readHistory,labelRows} from './anonymous.mjs';
import {readThread} from './comment-reader.mjs';
import {validPath,reserveCount,addressKey,createWindowLimiter} from './service.mjs';
import {commentSizeError, MAX_REQUEST_UNITS, TOO_LARGE} from '../static/js/comment-limits.js';

// Classify known failures. A generic rejection is not evidence of a failed
// challenge. Never send raw service messages or submitted data to readers.
function commentRejection(result,status){
 const reason=typeof result.errmsg==='string'?result.errmsg.trim():'';
 const code=Number.isSafeInteger(result.errno)&&result.errno!==0?result.errno:null;
 const reference=code?'（服务码 '+code+'）':status>=400?'（状态码 '+status+'）':'';
 let message='评论服务拒绝了这条评论，请稍后重试。';
 if(status===429||/too fast|too many requests|过于频繁|太频繁|评论过快/i.test(reason))message='评论提交过于频繁，请稍后重试。';
 else if(status===413)message=TOO_LARGE;
 else if(/turnstile|captcha|人机验证|验证码/i.test(reason))message='评论服务提示人机验证未通过，请重新验证后提交。';
 else if(/验证不通过|验证未通过|验证失败|validation failed/i.test(reason))message='评论服务返回「验证未通过」，未说明具体原因。请稍后重试。';
 else if(/duplicate comment|重复评论|重复提交/i.test(reason))message='评论服务提示内容重复，请先查看评论是否已经出现。';
 else if(status>=500)message='评论服务暂时异常，发送结果未确认，请先查看评论是否出现。';
 return {errno:code||1,errmsg:message+reference};
}

export function createCommentBridge({service,guardSubmissions=false,numberService=()=>service,store,origin,waline,forumOrigins,privacy=commentPrivacy(origin,forumOrigins),secret,reportEditToken,fetch:transport=fetch,now=Date.now}){
 const burst=createWindowLimiter(30,60000,now);
 const lookupBurst=createWindowLimiter(30,60000,now);
 const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'private, no-store'}});
 // `ip` is the address the platform vouches for; null skips the address limits.
 return async (req,ip=null)=>{
  const query=new URL(req.url).searchParams;
  const operation=query.get('operation');
  const update=operation==='comment-like';
  if(operation&&!['comments','comment-like','report-edit','report-ownership'].includes(operation))
   return json({errno:1,errmsg:'操作不支持。'},400);
  const editingId=query.get('id');
  let target;
  try{target=new URL(waline);}catch{return json({errno:1,errmsg:'评论服务配置无效。'},503);}
  if(target.protocol!=='https:'||target.username||target.password||target.search||target.hash||target.pathname!=='/'||target.port)return json({errno:1,errmsg:'评论服务配置无效。'},503);
  if(operation==='comments' && req.method==='GET'){
   return readThread({request:req,origin,waline:target.origin,privacy,transport,json,numberService});
  }
  const edit=operation==='report-edit';
  const ownership=operation==='report-ownership';
  if(req.method!==(edit?'PATCH':update?'PUT':'POST'))return json({errno:1,errmsg:'方法不支持。'},405);
  if(req.headers.get('origin')!==origin)return json({errno:1,errmsg:'请求来源无效。'},403);
  const cookie=req.headers.get('cookie'),owner=service.identity(cookie);if(!owner)return json({errno:1,errmsg:'通知身份失效，请刷新页面后重试。'},401);
  if(!req.headers.get('content-type')?.startsWith('application/json'))return json({errno:1,errmsg:'请求格式无效。'},415);
  try{
   if(update&&!/^[a-zA-Z0-9_-]{1,100}$/.test(editingId||''))return json({errno:1,errmsg:'评论编号无效。'},400);
   const raw=await req.text();
   if(raw.length>MAX_REQUEST_UNITS)return json({errno:1,errmsg:TOO_LARGE},413);
   const body=JSON.parse(raw);
   const sizeError=commentSizeError(body?.comment,raw);
   if(sizeError)return json({errno:1,errmsg:sizeError},413);
   const validReport=(id,path)=>typeof id==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(id)&&validPath(path)&&path.startsWith('/feedback/');
   if((edit||ownership)&&!reportEditToken)
    return ownership?json({errno:0,data:Array.isArray(body)?body.slice(0,24).map(()=>false):[]}):json({errno:1,errmsg:'申报编辑尚未启用。'},503);
   if(ownership){
    if(!Array.isArray(body)||body.length>24||!body.every(row=>row&&validReport(row.id,row.path)))
     return json({errno:1,errmsg:'申报编号无效。'},400);
   }else if(update){
    if(!body||typeof body.like!=='boolean'||Object.keys(body).length!==1)
     return json({errno:1,errmsg:'只能更改点赞状态。'},400);
   }else if(!body||!validPath(body.url)||typeof body.comment!=='string'||
     (edit&&(!validReport(body.id,body.url)||!body.comment.trim())))
    return json({errno:1,errmsg:'评论格式无效。'},400);
   if(!ownership && !privacy.safeValue(body)){
    return json({errno:1,errmsg:'内容中含有非公开地址，请移除后再提交。'},400);
   }
   // An identity costs nothing to obtain, so it cannot be the only thing that
   // is counted: the address is limited first, in memory and then in storage,
   // before this request reaches the comment service at all.
   // Read-only editability lookups have their own address and visitor limits.
   const submit=!ownership&&!update;
   if(submit && blockedBody(body.comment))
    return json({errno:1,errmsg:'此内容已被拦截。'},400);
   if(submit && guardSubmissions && (typeof body.turnstile!=='string' ||
       !body.turnstile.trim() || body.turnstile.length>2048))
    return json({errno:1,errmsg:'请重新完成人机验证。'},400);
   const tooFast=()=>json({errno:1,errmsg:'发送过于频繁，请稍后重试。'},429);
   if(ip && !(ownership?lookupBurst:burst)(ip))return tooFast();
   if(!(submit && guardSubmissions)){
    // Keep the old counters for likes and owner checks, separate from comments.
    const limits=ownership?'limits/ownership':'limits';
    if(ip && secret && !await reserveCount(store,limits+'/address/'+addressKey(secret,ip)+'/'+Math.floor(now()/600000),30))return tooFast();
    if(!await reserveCount(store,limits+'/'+owner+'/'+Math.floor(now()/60000),20))return tooFast();
   }
   if(ownership)return json({errno:0,data:await Promise.all(body.map(report=>service.owns(cookie,report)))});
   if(submit && guardSubmissions){
    const reason=await reserveSubmission({store,secret,owner,ip,body,now:now()});
    if(reason)return json({errno:1,errmsg:reason},429);
   }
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
   const headers={'content-type':'application/json',origin};
   if(!update){
    for(const key of Object.keys(body))if(!['nick','comment','url','pid','rid','at','ua','turnstile'].includes(key))delete body[key];
    if(service.anonymousName&&automaticName(body.nick)){
     try{
      body.nick=await service.anonymousName(cookie,body.url,()=>readHistory({origin,waline:target.origin,transport},body.url));
     }catch{return json({errno:1,errmsg:'暂时无法分配匿名编号，内容尚未发送，请稍后重试。'},503);}
    }
   }
   const endpoint=target.origin+'/api/comment'+(update?'/'+editingId:'')+'?lang=zh-CN';
   const upstream=await transport(endpoint,{method:update?'PUT':'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)});
   let result;
   try {
    const text=await upstream.text();
    if(text.length>100000)throw Error('response too large');
    result=JSON.parse(text);
    if(!result||typeof result!=='object')throw Error('invalid reply');
   }catch{
    return json({errno:1,errmsg:'评论服务返回异常，发送结果未确认，请先查看评论是否出现。'},upstream.ok?502:upstream.status);
   }
   if(!upstream.ok||result.errno||result.errmsg)return json(commentRejection(result,upstream.status),upstream.status);
   result=privacy.clean(result);
   // Waline inserts a successful response immediately. Sanitize old nicknames
   // on this path too, without delaying an already accepted write for a lookup.
   labelRows(Array.isArray(result.data)?result.data:[result.data],null);
   if(update)return json(result);
   const id=String(result.data?.objectId??'');
   try{
    await service.bind(cookie,{id,path:body.url});
    if(body.pid&&result.data?.status==='approved')await service.event({id:'reply-'+id,commentId:id,parentId:String(body.pid),path:body.url,text:body.comment});
   }catch{result.notificationWarning='评论已成功提交，但通知关联尚未确认。请勿重复发送评论。';}
   return json(result);
  }catch(e){return json({errno:1,errmsg:e instanceof SyntaxError?'请求格式无效。':'发送结果未确认，请先查看评论是否出现。'},e instanceof SyntaxError?400:503);}
 };
}
