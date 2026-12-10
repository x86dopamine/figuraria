import { EventEmitter } from 'events';
import { Buffer } from 'buffer';

export default class BrowserSocket extends EventEmitter {
  static CONNECTING=0; static OPEN=1; static CLOSING=2; static CLOSED=3;
  constructor(url) {
    super();
    this.socket=new globalThis.WebSocket(url);
    this.socket.binaryType='arraybuffer';
    this.socket.onopen=()=>this.emit('open');
    this.socket.onmessage=event=>this.emit('message',typeof event.data==='string'?event.data:Buffer.from(event.data));
    this.socket.onerror=()=>this.emit('error',new Error('Falha na conexão com o WhatsApp.'));
    this.socket.onclose=event=>this.emit('close',event.code,Buffer.from(event.reason));
  }
  get readyState(){return this.socket.readyState;}
  send(data,callback){try {this.socket.send(data);callback?.();}catch(error){callback?.(error);}}
  close(){this.socket.close();}
  terminate(){this.socket.close();}
}
