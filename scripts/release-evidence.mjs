// Local build only. The public receipt contains only the public revision
// and anonymous path hashes, never a source-site URL or publishing request.
import {createHash} from 'node:crypto';
import {readdir,readFile,writeFile,mkdir,stat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve,join} from 'node:path';

const hash=s=>createHash('sha256').update(s).digest('hex');
const managed=/\b[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webp\b/gi;
export async function writeEvidence(root,commit){
 if(!/^[0-9a-f]{40}$/.test(commit??''))throw Error('Missing public revision');
 const owners=Object.create(null);
 async function scan(dir){
  for(const entry of await readdir(join(root,dir),{withFileTypes:true})){
   const path=dir+'/'+entry.name;
   if(entry.isSymbolicLink())throw Error('A link cannot prove exclusive ownership');
   if(entry.isDirectory()){await scan(path);continue;}
   if(!entry.isFile())throw Error('Unexpected file');
   if(/\.(?:woff2?|ttf|otf|webp|avif|gif|ico|jpe?g|png|mp3|mp4|zip|pdf|gz)$/i.test(path))continue;
   const file=join(root,path);
   if((await stat(file)).size>32*1024*1024)throw Error('Source exceeds safe indexing limit');
   const raw=await readFile(file,'utf8');
   let value=raw;
   for(let i=0;i<3;i++){
     const decoded=value.replace(/%([a-f0-9]{2})/ig,(_,hex)=>String.fromCharCode(parseInt(hex,16)))
       .replace(/&#(?:x([a-f0-9]+)|(\d+));/ig,(_,h,d)=>String.fromCharCode(h?parseInt(h,16):Number(d)));
     if(decoded===value)break;
     value=decoded;
   }
   const owner=path.startsWith('content/')&&path.endsWith('.md')?hash(path):null;
   for(const name of new Set(value.match(managed)??[])){
     const key=hash('/images/articles/'+name.toLowerCase());
     if(Object.hasOwn(owners,key)&&owners[key]!==owner)owners[key]=null;
     else owners[key]=owner;
   }
  }
 }
 for(const folder of ['content','data','layouts','assets','static','config'])await scan(folder);
 const bytes=JSON.stringify({version:1,commit,owners});
 if(Buffer.byteLength(bytes)>3000000)throw Error('Index exceeds the publication limit');
 const dir=join(root,'public','.well-known');
 await mkdir(dir,{recursive:true});
 await writeFile(join(dir,'library-revision.json'),bytes,{flag:'wx'});
 return {owners};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const id=process.env.VERCEL_GIT_COMMIT_SHA;
 if(!id)console.warn('No Git revision. Public page confirmation stays disabled.');
 else await writeEvidence(process.cwd(),id);
}
