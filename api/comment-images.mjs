import {configuredNotifications, send} from '../notifications/config.mjs';
import {createImageUpload, imageConfig, IMAGE_BODY_LIMIT, readCommentImage} from '../notifications/comment-images.mjs';
export const config = {api:{bodyParser:false}};
const unavailable = (error, status = 503) => Response.json({error},{status,headers:{'cache-control':'no-store'}});
export default async function handler(req,res) {
  try {
    const settings = imageConfig();
    if (req.method === 'GET') {
      const path = new URL(req.url, 'https://local.invalid').searchParams.get('attachment');
      if (path !== null) {
        try {
          const bytes = await readCommentImage(path, settings?.cloud);
          if (!bytes) return send(res,unavailable('图片不存在。',404));
          res.statusCode = 200;
          res.setHeader('Content-Type','image/jpeg');
          res.setHeader('X-Content-Type-Options','nosniff');
          res.setHeader('Cross-Origin-Resource-Policy','same-origin');
          res.setHeader('Cache-Control','public, max-age=3600, s-maxage=3600');
          return res.end(bytes);
        } catch { return send(res,unavailable('图片暂时无法加载。',502)); }
      }
    }
    const notifications = settings && configuredNotifications();
    if (!settings || !notifications) return send(res,unavailable('图片上传暂未开放。'));
    const chunks = []; let size = 0;
    const input = req.body === undefined ? req : [Buffer.isBuffer(req.body) ? req.body : typeof req.body === 'string' ? req.body : JSON.stringify(req.body)];
    for await (const chunk of input) {
      const bytes = Buffer.from(chunk); size += bytes.length;
      if (size > IMAGE_BODY_LIMIT) return send(res,unavailable('图片不能超过 2MB。',413));
      chunks.push(bytes);
    }
    const request = new Request(notifications.origin+'/api/comment-images',{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)?{body:Buffer.concat(chunks)}:{})});
    // Vercel overwrites this header at its edge. Do not fall back to client-
    // supplied x-forwarded-for; alternative hosts need a trusted IP adapter.
    const ip = process.env.VERCEL === '1' ? req.headers['x-vercel-forwarded-for']?.split(',')[0].trim() : null;
    return send(res,await createImageUpload({...notifications,config:settings})(request,ip));
  } catch { return send(res,unavailable('图片上传暂不可用。')); }
}
