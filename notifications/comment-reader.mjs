import {visibleRows} from './comment-moderation.mjs';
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
    const signal=AbortSignal.timeout(17000);
    const load=async params=>{
      const res=await transport(waline+'/api/comment?'+params,{headers,redirect:'error',signal});
      if (!res.ok) throw Error();
      const payload=await res.json();
      if (payload.errno || !Array.isArray(recent ? payload.data : payload.data?.data)) throw Error();
      return payload;
    };
    const payload=await load(params);
    if(recent)payload.data=visibleRows(payload.data);
    else {
      const thread=payload.data;
      let rows=visibleRows(thread.data);
      if(rows.length!==thread.data.length){
        // Compact a flooded page only if the whole thread fits in one bounded
        // read. Never truncate a longer discussion, or walk unbounded pages.
        let complete=thread.totalPages===1 && Number(page)===1;
        if(!complete && thread.count>0 && thread.count<=100){
          const all=new URLSearchParams(params);
          all.set('page','1');
          all.set('pageSize','100');
          const full=(await load(all)).data;
          if(full.totalPages<=1 && full.count===full.data.length){
            rows=visibleRows(full.data);
            complete=true;
          }
        }
        if(complete){
          thread.count=rows.length;
          thread.totalPages=Math.ceil(rows.length/Number(pageSize));
          rows=rows.slice((Number(page)-1)*Number(pageSize),Number(page)*Number(pageSize));
        }
      }
      thread.data=rows;
    }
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
