import {collectHistory,labelThread} from './comment-names.js?v=2';

// Route comment bodies through the library. Totals contain no reader text.
export function commentReadURL(url) {
  const params=new URL(url).searchParams;
  if (params.get('type')==='count') return url;
  params.set('operation','comments');
  return '/api/community?'+params;
}

export async function readComments(url,options) {
  const settings={...options,cache:'no-store',redirect:'error'};
  const response=await fetch(commentReadURL(url),settings);
  if(!response.ok||response.headers.get('x-archive-comment-names')==='1'||new URL(url).searchParams.has('type'))return response;
  // Cached/preview services can still return the old anonymous nicknames.
  // Normal numbered responses need no follow-up requests.
  const reply=await response.clone().json();
  if(!Array.isArray(reply?.data?.data))return response;
  const changed=await labelThread(reply.data,()=>collectHistory(async page=>{
    const next=new URL(url);
    next.searchParams.set('page',page);
    next.searchParams.set('pageSize','50');
    next.searchParams.set('sortBy','insertedAt_asc');
    const result=await fetch(commentReadURL(next),settings);
    if(!result.ok)throw Error('History unavailable');
    return result.json();
  }));
  return changed?Response.json(reply,{headers:{'cache-control':'no-store'}}):response;
}
