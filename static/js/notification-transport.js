import {wantSession} from './notification-state.js';
import {commentSizeError} from './comment-limits.js';

// Check once before asking for a challenge, then include the actual token
// when checking the serialized request. Neither failure sends the draft.
export function assertCommentFits(body, raw) {
  const message = commentSizeError(body.comment, raw ?? JSON.stringify(body));
  if (message) throw Error(message);
}
export async function submitComment(url,options){
 if(document.body.dataset.notificationBridge!=='true')throw Error('暂时无法确认评论的公开范围，请稍后再试。');
 assertCommentFits(JSON.parse(options.body), options.body);
 wantSession(localStorage);
 const session=await fetch('/api/notifications?operation=session',{credentials:'same-origin',cache:'no-store'});
 if(!session.ok)throw Error('通知身份暂时无法建立，请稍后再试。');
 let target='/api/community';
 if(options.method==='PUT'){
  const id=new URL(url).pathname.split('/').pop();
  target+='?operation=comment-edit&id='+encodeURIComponent(id);
 }
 return fetch(target,{...options,credentials:'same-origin',redirect:'error'});
}
