import {labelRows,labelThread,readHistory} from './anonymous.mjs';
import {validPath} from './service.mjs';

// Only the public Waline thread endpoint is proxied. Never forward the
// caller's cookies, arbitrary query parameters, or an upstream redirect.
export async function readThread({request,origin,waline,privacy,transport,json,numberService}) {
  const query=new URL(request.url).searchParams;
  const recent=query.get('type')==='recent';
  const count=query.get('count')??'10';
  const path=query.get('path');
  const page=query.get('page')??'1';
  const pageSize=query.get('pageSize')??'10';
  const sortBy=query.get('sortBy')??'insertedAt_desc';
  if ((recent ? !/^(?:[1-9]\d?|100)$/.test(count) : !validPath(path)) || !/^[1-9]\d{0,5}$/.test(page) ||
      !/^(?:[1-9]|[1-9]\d|100)$/.test(pageSize) || !['insertedAt_asc','insertedAt_desc','like_desc'].includes(sortBy)) {
    return json({errno:1,errmsg:'评论查询参数无效。'},400);
  }
  const headers={origin};
  try {
    const params=new URLSearchParams(recent ? {type:'recent',count,lang:'zh-CN'} : {path,page,pageSize,sortBy,lang:'zh-CN'});
    const res=await transport(waline+'/api/comment?'+params,{headers,redirect:'error',signal:AbortSignal.timeout(17000)});
    if (!res.ok) throw Error();
    const payload=await res.json();
    if (payload.errno || !Array.isArray(recent ? payload.data : payload.data?.data)) throw Error();
    if(recent)labelRows(payload.data,null);
    else await labelThread(payload.data,()=>readHistory({origin,waline,transport},path),
      (rows,history)=>numberService?.()?.anonymousIndex?.(path,rows,history));
    const response=json({errno:0,data:privacy.clean(payload.data)});
    // The browser must not assign its own numbers to unnumbered fallbacks.
    response.headers.set('x-archive-comment-names','1');
    return response;
  } catch {
    return json({errno:1,errmsg:'评论暂时无法读取。'},502);
  }
}
