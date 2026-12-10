const unavailable=()=>{throw Error('Esta operação exige Node.js e não faz parte do envio pelo site.');};
export const createReadStream=unavailable,createWriteStream=unavailable,exec=unavailable;
export const mkdir=unavailable,readFile=unavailable,stat=unavailable,unlink=unavailable,writeFile=unavailable;
export const promises=new Proxy({},{get:()=>unavailable});
export class WriteStream {}
export class BlockList {addSubnet(){} addAddress(){} check(){return false;}}
export const isIP=()=>0,tmpdir=()=>'/tmp',platform=()=>'browser',release=()=>'';
export const pipeline=unavailable;
export const parseBuffer=unavailable,parseStream=unavailable,getLinkPreview=unavailable,Jimp=unavailable;
export default {Agent:class {},request:unavailable,get:unavailable};
