import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as counters from '../static/js/waline-counts.js';
import {createSearch} from '../static/js/search-tools.js';

test('the same counter path shares pending work and short-lived results; failed rows can retry', async()=>{
  const calls=[];
  let now=0;
  const counts=counters.createCounterCache(async (url)=>{
    const paths=new URL(url).searchParams.get('url').split(',');
    calls.push(paths);
    return Response.json({data:paths.map(path=>path==='/bad/' && calls.length===1 ? -1 : 7)});
  },()=>now);
  const update=nodes=>counts(nodes,'https://example.test','comments');
  const node=path=>({dataset:{path},textContent:'0'});
  const a=node('/a/'), b=node('/a/'), c=node('/bad/'), d=node('/new/');
  await Promise.all([update([a,c]),update([b])]);
  assert.equal(calls.length,1);
  assert.deepEqual([a.textContent,b.textContent,c.textContent],['7','7','—']);
  await update([a,b,c,d]);
  assert.deepEqual(calls[1],['/bad/','/new/']);
  assert.equal(c.textContent,'7');
  now+=61000;
  await update([a]);
  assert.deepEqual(calls[2],['/a/']);
});

test('the keyword in a late paragraph of a term produces a direct source link',()=>{
 const row={title:'姐妹战疫安心行动',section:'lexicon',url:'/lexicon/action/',content:'文字'.repeat(410)+'全国妇联参与。'};
 const query=createSearch('全国妇联');
 assert.deepEqual(query.rank([row]),[row]);
 assert.match(query.excerpt(row),/search-hit.*全国妇联/);
});

test('only a fresh, empty inbox for the same edition may skip public revalidation',async()=>{
  const {canReuseBaseline}=await import('../static/js/notification-state.js');
  const state={version:'a', known:['a'],items:[],checked:50};
  assert.equal(canReuseBaseline(state,'a',500),true);
  assert.equal(canReuseBaseline(state,'b',500),false);
  assert.equal(canReuseBaseline({...state,items:[{id:'removed'}]},'a',500),false);
  assert.equal(canReuseBaseline(state,'a',700000),false);
  assert.equal(canReuseBaseline(state,'a',0),false);
  assert.equal(canReuseBaseline({},'',500),false);
});

test('report lookup of a notification comes before the ordinary list and preserves incomplete rows', async()=>{
  const {loadReportPage}=await import('../static/js/feedback.js');
  const source={path:'/posts/1/',page:2,total:3};
  const rows=await loadReportPage(source,async q=>{
    assert.ok(q.includes('page=2&'));
    assert.ok(q.includes('path=%2Ffeedback%2Fposts%2F1%2F'));
    return {data:[{objectId:22}],totalPages:4};
  });
  assert.deepEqual(rows,[{path:'/posts/1/',comment:{objectId:22}}]);
  assert.equal(source.page,3);
  assert.equal(source.total,4);
  await assert.rejects(loadReportPage(source,async()=>({data:null})));
  assert.equal(source.page,3);
});

test('one homepage pool supplies categories and limits without losing the activity order',async()=>{
  const {visibleCards}=await import('../static/js/article-activity.js');
  const cards=[{categories:['甲','乙']},{categories:['甲']},{categories:['乙']}];
  assert.deepEqual(visibleCards(cards,'乙',2),[cards[0],cards[2]]);
  assert.deepEqual(visibleCards(cards,'未收录',2),[]);
  assert.deepEqual(visibleCards(cards,'',1),[cards[0]]);
  assert.equal(cards.length,3);
});

test('paragraph navigation avoids web addresses and noisy headings and includes the discussion boundary',async()=>{
 const {paragraphStops}=await import('../static/js/reading.js');
 const rows=['https://example.test/', '甲'.repeat(720),'乙'.repeat(730),'丙'.repeat(400),'评论交流区'];
 const stops=paragraphStops(rows);
 assert.ok(stops.every(i=>i>0));
 assert.equal(stops[0],1);
 assert.ok(stops.includes(2));
 assert.equal(stops.at(-1),4);
});

test('report counts accept decimal strings but never turn missing or invalid data into an empty discussion',async()=>{
  const {reportCounts,loadReportPage}=await import('../static/js/feedback.js');
  assert.deepEqual(reportCounts(['1',0],2),[1,0]);
  assert.deepEqual(reportCounts('3',1),[3]);
  for(const bad of [[],null,'',false,'1.5',-1,['2',null],['1','0']]){
    assert.throws(()=>reportCounts(bad,1));
  }
  const source={path:'/posts/1/',page:1,total:1};
  await loadReportPage(source,async()=>({data:[{objectId:1}],totalPages:'3'}));
  assert.equal(source.total,3);
});
