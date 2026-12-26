import {wantSession} from './notification-state.js?v=2';
import {commentSizeError} from './comment-limits.js';

// Check once before asking for a challenge, then include the actual token
// when checking the serialized request. Neither failure sends the draft.
export function assertCommentFits(body, raw) {
  const message = commentSizeError(body.comment, raw ?? JSON.stringify(body));
  if (message) throw Error(message);
}
export async function submitComment(url,options){
 if(document.body.dataset.notificationBridge!=='true')throw Error('暂时无法确认评论的公开范围，请稍后再试。');
 const draft=JSON.parse(options.body);
 assertCommentFits(draft, options.body);
 wantSession(localStorage);
 const session=await fetch('/api/notifications?operation=session',{credentials:'same-origin',cache:'no-store'});
 if(!session.ok)throw Error('通知身份暂时无法建立，请稍后再试。');
 let target='/api/community';
 if(options.method==='PUT'){
  const id=new URL(url).pathname.split('/').pop();
  target+='?operation=comment-like&id='+encodeURIComponent(id);
 }
 const response=await fetch(target,{...options,credentials:'same-origin',redirect:'error'});
 if(options.method==='POST' && response.ok){
  // The widget and report form still consume the original successful response.
  // A notice failure must never turn that success into a second submission.
  try{
   const result=await response.clone().json();
   if(!result.errno && !result.errmsg && result.data && result.notificationWarning){
    const kind=draft.url?.startsWith('/feedback/')?'申报':'评论';
    window.alert(kind+'已提交，但未能确认回复通知是否已关联。请勿重复提交。');
   }
  }catch{ /* Parsing and UI errors cannot invalidate an accepted comment. */ }
 }
 return response;
}
