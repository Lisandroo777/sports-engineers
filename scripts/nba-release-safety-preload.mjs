import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { syncBuiltinESMExports } from 'node:module';

const denied = () => { throw new Error('Release validation: outbound network disabled.'); };
globalThis.fetch = async () => { throw new Error('Release validation: outbound fetch disabled.'); };
http.request = denied;
http.get = denied;
https.request = denied;
https.get = denied;
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = args[0];
  if (typeof options === 'string' && options.startsWith('/') || options?.path) {
    return connect.apply(this, args);
  }
  return denied();
};
syncBuiltinESMExports();