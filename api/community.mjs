import {configuredCommentReader, configuredNotifications, webRequest, send, trustedAddress, RequestSizeError} from '../notifications/config.mjs';
import {createCommentBridge} from '../notifications/comments.mjs';
import {TOO_LARGE} from '../static/js/comment-limits.js';

const error = (status, errmsg) => Response.json({errno:1, errmsg}, {
  status, headers:{'cache-control':'no-store'},
});

export default async function handler(req, res) {
  try {
    const publicRead = req.method==='GET' &&
      new URL(req.url,'https://archive.example').searchParams.get('operation')==='comments';
    const config = publicRead ? configuredCommentReader() : configuredNotifications();
    if (!config) return send(res, error(503, '通知评论接入尚未启用。'));
    const request = await webRequest(req);
    return send(res, await createCommentBridge(config)(request, trustedAddress(req)));
  } catch (err) {
    if (err instanceof RequestSizeError) return send(res, error(413, TOO_LARGE));
    return send(res, error(503, '发送暂时不可用。'));
  }
}
