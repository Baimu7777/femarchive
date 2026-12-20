import {wantSession} from './notification-state.js';
import {commentSizeError} from './comment-limits.js';

// Check once before asking for a challenge, then include the actual token
// when checking the serialized request. Neither failure sends the draft.
export function assertCommentFits(body, raw) {
  if (document.body.dataset.notificationBridge !== 'true') return;
  const message = commentSizeError(body.comment, raw ?? JSON.stringify(body));
  if (message) throw Error(message);
}
export async function submitComment(url,options){
 if(document.body.dataset.notificationBridge!=='true')return fetch(url,options);
 assertCommentFits(JSON.parse(options.body), options.body);
 wantSession(localStorage);
 const session=await fetch('/api/notifications?operation=session',{credentials:'same-origin',cache:'no-store'});
 if(!session.ok)throw Error('通知身份暂时无法建立，请稍后再试。');
 return fetch('/api/community',{...options,credentials:'same-origin',redirect:'error'});
}
