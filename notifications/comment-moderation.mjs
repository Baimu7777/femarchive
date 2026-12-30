import {createHash, createHmac} from 'node:crypto';

// Only fingerprints of the verified body and attachment. Never publish
// abusive text, attachment URLs, account names or a block of comment IDs.
const bodyHash = '3c6b5811af5d41cf7c3cca70c1b3e07d815a5ffe53c69078a9d5fad54e0c5ec5';
const imageHash = 'b3a546974c6f33c28c79ee3d1e110042a667ba23b20700f4655b469acd6066a9';
const textHash = 'd731257577a7cc0bb0257f26a63b3ef03b3d270032510ddedc7bda364c1baa64';
const hash = value => createHash('sha256').update(value).digest('hex');
const normalized = value => value.normalize('NFKC').replace(/[\s\p{Cf}]+/gu,'').toLowerCase();

export function blockedBody(value) {
  if (typeof value !== 'string' || !value) return false;
  if (hash(value) === bodyHash || hash(normalized(value)) === textHash) return true;
  for (const [url] of value.matchAll(/https:\/\/res\.cloudinary\.com\/[^\s"'<>\)]+/gi)) {
    if (hash(url.split(/[?#]/)[0]) === imageHash) return true;
  }
  return false;
}

export function visibleRows(rows, depth = 0) {
  if (depth > 30) throw Error('Excessive reply nesting');
  const result = [];
  for (const row of rows) {
    const children = Array.isArray(row?.children) ? visibleRows(row.children, depth + 1) : null;
    if (blockedBody(row?.comment) || blockedBody(row?.orig)) {
      // Keep legitimate replies accessible without forwarding the parent or its metadata.
      if (children?.length) result.push({objectId:row.objectId, time:row.time,
        nick:'已隐藏', comment:'原评论已隐藏。', children});
      continue;
    }
    result.push(children ? {...row, children} : row);
  }
  return result;
}

// Shards keep the number of objects bounded. Store only HMACs and timestamps.
// Conditional writes serialize competing requests even on different instances.
async function claim(store,secret,kind,value,now,ttl,rate=false) {
  const id=createHmac('sha256',secret).update(kind+'|'+value).digest('hex');
  const key='limits/post/'+kind+'/'+id.slice(0,3);
  for(let attempt=0;attempt<5;attempt++){
    const record=await store.read(key);
    const next=Object.create(null);
    for(const [k,times] of Object.entries(record?.value??{})){
      const fresh=times.filter(t=>now-t<ttl);
      if(fresh.length) next[k]=fresh;
    }
    const hits=next[id]??[];
    if(rate ? hits.length>=15 || hits.filter(t=>now-t<60000).length>=3 : hits.length>0)return false;
    if(!hits.length && Object.keys(next).length>=256)return false;
    next[id]=[...hits,now];
    if(await store.write(key,next,record?.etag??null))return true;
  }
  return false;
}

export async function reserveSubmission({store,secret,owner,ip,body,now}) {
  const limited='评论提交过于频繁，请稍后重试。';
  // Stop a single address before allocating per-visitor storage.
  for(const id of [...(ip ? ['address:'+ip] : []),'browser:'+owner]){
    if(!await claim(store,secret,'rate',id,now,3600000,true))return limited;
  }
  // Waline validates the challenge itself. Never redeem the same token twice.
  if(!await claim(store,secret,'challenge',body.turnstile,now,360000))
    return '请重新完成人机验证。';
  const content=normalized(body.comment);
  // Let different readers independently submit short replies.
  const scope=content.length>=12 ? 'shared:' : 'browser:'+owner+':';
  if(!await claim(store,secret,'duplicate',scope+content,now,60000))
    return '刚刚已经收到相同内容，请稍后查看。';
  const image=body.comment.match(/https:\/\/res\.cloudinary\.com\/[^\s<>"'()?#]+/i)?.[0];
  if(image && !await claim(store,secret,'image',image,now,60000))
    return '相同图片刚刚已提交，请稍后再试。';
  return null;
}
