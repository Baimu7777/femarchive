import {GetObjectCommand,PutObjectCommand} from '@aws-sdk/client-s3';

// An inbox holds 500 messages. A 600-unit excerpt can use 3600 bytes in
// escaped JSON, plus IDs, labels and the reply link. Read legacy boxes at
// the same limit used for new writes. Keep the smaller cap on other records.
const byteLimit = key => key.startsWith('inboxes/') ? 3 * 1024 * 1024 : 1_000_000;

export function createNotificationStore(client,bucket) {
  const location = key => ({Bucket:bucket, Key:'notifications/v1/'+key});
  return {
    async read(key) {
      try {
        const result=await client.send(new GetObjectCommand(location(key)));
        if(result.ContentLength>byteLimit(key))throw Error('record too large');
        const text=await result.Body.transformToString();
        if(Buffer.byteLength(text)>byteLimit(key))throw Error('record too large');
        return {value:JSON.parse(text),etag:result.ETag};
      } catch(error) {
        if(error.name==='NoSuchKey'||error.$metadata?.httpStatusCode===404)return null;
        throw error;
      }
    },
    async write(key,value,etag) {
      const body=JSON.stringify(value);
      if(Buffer.byteLength(body)>byteLimit(key))throw Error('record too large');
      try {
        await client.send(new PutObjectCommand({
          ...location(key), Body:body, ContentType:'application/json', CacheControl:'no-store',
          ...(etag ? {IfMatch:etag} : {IfNoneMatch:'*'}),
        }));
        return true;
      } catch(error) {
        if(error.$metadata?.httpStatusCode===412)return false;
        throw error;
      }
    },
  };
}
