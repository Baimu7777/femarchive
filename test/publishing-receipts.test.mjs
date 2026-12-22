import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { createReceipts, createR2Objects } from '../publishing/lib/receipts.mjs';
import { createReceiver } from '../publishing/lib/receiver.mjs';
import { createConfiguredReceiver } from '../api/publishing.mjs';
import { catalog, token, request, gitService } from './helpers.mjs';

const id = randomUUID(), bucket = 'test-private';
const error = (name, status) => Object.assign(new Error('private-provider-canary'), { name, $metadata: { httpStatusCode: status } });
const storage = send => createR2Objects({ client: { send }, bucket });
function handler(send) {
  return createReceiver({ token, catalog, forumOrigins: ['https://deny.example'],
    repository: { publicOrigin: 'https://website.example', read() { assert.fail('unexpected repository access'); } },
    receipts: createReceipts(storage(send)) });
}
const check = (headers = {}, body) => new Request('https://website.example/api/publishing?operation=check-receipts',
  { method: 'POST', headers: { authorization: 'Bearer ' + token, 'x-publishing-check': 'receipts', ...headers }, body });

test('only a missing object counts as a missing receipt, never a missing bucket or an opaque 404', async () => {
  const get = err => storage(async () => { throw err; }).get('articles/' + id);
  assert.equal(await get(error('NoSuchKey',404)), null);
  await assert.rejects(get(error('NoSuchBucket',404)), { status:503, reason:'R2_BUCKET_MISSING' });
  await assert.rejects(get(error('NotFound',404)), { status:503, reason:'R2_UNAVAILABLE' });
  await assert.rejects(get(error('NoSuchKey',403)), { status:503, reason:'R2_READ_DENIED' });
});
test('authorized callers get a fixed cause without any private provider detail or write on failed reads', async () => {
  for(const [name,status,reason] of [
    ['InvalidAccessKeyId',403,'R2_AUTH'], ['SignatureDoesNotMatch',403,'R2_SIGNATURE'],
    ['AccessDenied',403,'R2_READ_DENIED'], ['NoSuchBucket',404,'R2_BUCKET_MISSING'],
    ['SlowDown',429,'R2_RATE_LIMIT'], ['TimeoutError',undefined,'R2_TIMEOUT'],
    ['Other',undefined,'R2_UNAVAILABLE'],
  ]){
    let writes=0;
    const receive=handler(async cmd=>{ if (cmd.input.Body) writes++; throw error(name,status); });
    const response=await receive(request('article&articleId='+id+'&section=posts'));
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{error:'UNAVAILABLE',message:'Publishing unavailable.',reason});
    assert.equal(writes,0);
  }
});
test('a corrupted receipt cannot be mistaken for a new publication', async () => {
  for(const raw of ['null','[{}]','"secret"','{','x'.repeat(32769)]){
    const store=storage(async()=>({Body:{transformToString:async()=>raw}}));
    await assert.rejects(store.get('articles/'+id),{status:503,reason:'R2_RECORD_INVALID'});
  }
});
test('a dropped connection permits one bounded reread and a lost write acknowledgement can be recovered without another write', async () => {
  let reads=0, writes=0, value;
  const store=storage(async cmd=>{
    if(cmd.input.Body){writes++;value=cmd.input.Body;throw error('TimeoutError');}
    if(++reads===1) throw Object.assign(new Error('private-provider-canary'),{code:'ECONNRESET'});
    if(!value)throw error('NoSuchKey',404);
    return {Body:{transformToString:async()=>value}};
  });
  const service=createReceipts(store);
  const plan=await service.reserve('publish',id,'a'.repeat(64),async()=>({path:'one.md'}));
  assert.deepEqual(plan,{path:'one.md'});assert.equal(writes,1);assert.equal(reads,3);
  await assert.rejects(service.reserve('publish',id,'b'.repeat(64),async()=>({})),{status:409});
});
test('failed conditional writes with no recovered record stay uncertain', async()=>{
  let puts=0;
  const service=createReceipts(storage(async cmd=>{
    if(cmd.input.Body){puts++;throw error('TimeoutError');}
    throw error('NoSuchKey',404);
  }));
  await assert.rejects(service.saveArticle(id,{path:'a.md'}),{status:503,reason:'R2_TIMEOUT'});
  assert.equal(puts,1);
});
test('a separate authenticated check uses a single constant immutable marker and never publishes content',async()=>{
  const data=new Map();let calls=0;
  const receive=handler(async cmd=>{
    calls++;
    const {Key,Body,IfNoneMatch}=cmd.input;
    if(Body){
      assert.equal(IfNoneMatch,'*');
      if(data.has(Key))throw error('PreconditionFailed',412);
      data.set(Key,Body);return {};
    }
    if(!data.has(Key))throw error('NoSuchKey',404);
    return {Body:{transformToString:async()=>data.get(Key)}};
  });
  assert.equal((await receive(check({authorization:'Bearer wrong'}))).status,401);
  assert.equal((await receive(request('check-receipts'))).status,405);
  assert.equal((await receive(check({origin:'https://deny.example'}))).status,403);
  assert.equal((await receive(check({},'not a draft'))).status,400);
  assert.equal((await receive(check({'x-publishing-check':'wrong'}))).status,400);
  assert.equal(calls,0);
  for (const req of [check(), check({}, '')]) assert.deepEqual(await (await receive(req)).json(), { receipts: 'ok' });
  assert.deepEqual([...data],[['publishing/v1/checks/receipts','{"version":1}']]);
  assert.equal(calls,4);
  const denied=handler(async cmd=>{if(cmd.input.Body)throw error('AccessDenied',403);throw error('NoSuchKey',404);});
  assert.equal((await (await denied(check())).json()).reason,'R2_WRITE_DENIED');
});
test('the production R2 client addresses the bucket through the account endpoint and accepts no padded credentials',async t=>{
  let settings, timeouts;
  t.mock.method(S3Client.prototype,'send',async function(cmd){
    const creds=await this.config.credentials();
    timeouts = await this.config.requestHandler.configProvider;
    settings={bucket:cmd.input.Bucket,access:creds.accessKeyId,secret:creds.secretAccessKey,path:this.config.forcePathStyle};
    throw error('NoSuchKey',404);
  });
  const env={ WEBSITE_PUBLISHING_ENABLED:'true',WEBSITE_PUBLISHING_FORUM_ORIGINS:'https://deny.example',
    WEBSITE_PUBLISHING_TOKEN:token,WEBSITE_GITHUB_TOKEN:'test',WEBSITE_GITHUB_OWNER:'site-owner',WEBSITE_GITHUB_REPO:'site-repo',
    WEBSITE_GITHUB_BRANCH:'main',WEBSITE_PUBLIC_ORIGIN:'https://website.example',WEBSITE_R2_ENDPOINT:'https://synthetic.r2.cloudflarestorage.com',
    WEBSITE_R2_BUCKET:bucket,WEBSITE_R2_ACCESS_KEY_ID:' example ',WEBSITE_R2_SECRET_ACCESS_KEY:' synthetic ' };
  const receive=createConfiguredReceiver(env,{fetch:gitService().fetch});
  assert.equal((await receive(request('article&articleId='+id+'&section=posts'))).status,404);
  assert.deepEqual(settings,{bucket,access:'example',secret:'synthetic',path:true});
  assert.equal(timeouts.throwOnRequestTimeout, true);
});
