// ZIP32, UTF-8, stored entries. Images are already compressed. Keep each file
// in its own Blob so a large export does not need one contiguous output buffer.
const utf8 = new TextEncoder();
const table = Uint32Array.from({length:256}, (_, value) => {
  for (let bit=0;bit<8;bit++) value = (value>>>1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});
function crc32(bytes) {
  let value=0xffffffff;
  for (let i=0;i<bytes.length;i++) value=(value>>>8)^table[(value^bytes[i])&255];
  return (value^0xffffffff)>>>0;
}
function block(size,signature) {
  const view=new DataView(new ArrayBuffer(size));
  view.setUint32(0,signature,true);
  return view;
}
export class Zip {
  #files=[];
  #directory=[];
  #names=new Set();
  #offset=0;
  #size=0;
  #date=new Date();
  add(path, content) {
    if (this.#names.has(path) || path.includes('\\') || path.split('/').some(part=>!part||part==='..'||part==='.')) {
      throw Error('文件名重复或不正确。');
    }
    const name=utf8.encode(path);
    const bytes=typeof content==='string' ? utf8.encode(content) : content;
    const length=bytes.byteLength;
    const next=this.#offset+30+name.length+length;
    const size=this.#size+46+name.length;
    if (name.length>65535 || next+size+22>=0xffffffff || this.#names.size>=65534) {
      throw Error('所选内容过多，请分批下载。');
    }
    const local=block(30,0x04034b50);
    local.setUint16(4,20,true);
    local.setUint16(6,0x0800,true);
    const d=this.#date;
    local.setUint16(10,(d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1),true);
    local.setUint16(12,((d.getFullYear()-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate(),true);
    local.setUint32(14,crc32(bytes),true);
    local.setUint32(18,length,true);
    local.setUint32(22,length,true);
    local.setUint16(26,name.length,true);
    const central=block(46,0x02014b50);
    central.setUint16(4,20,true);
    new Uint8Array(central.buffer,6,26).set(new Uint8Array(local.buffer,4,26));
    central.setUint32(42,this.#offset,true);
    this.#files.push(new Blob([local,name,bytes]));
    this.#directory.push(central,name);
    this.#offset=next;
    this.#size=size;
    this.#names.add(path);
  }
  finish() {
    const end=block(22,0x06054b50);
    end.setUint16(8,this.#names.size,true);
    end.setUint16(10,this.#names.size,true);
    end.setUint32(12,this.#size,true);
    end.setUint32(16,this.#offset,true);
    return new Blob([...this.#files,...this.#directory,end],{type:'application/zip'});
  }
}
