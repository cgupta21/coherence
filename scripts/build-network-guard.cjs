/** Build-test transport boundary, not a machine-wide firewall. Native HTTP also uses the denying proxy. */
const net = require('node:net');
const dns = require('node:dns');
const fs = require('node:fs');
const local = host => !host || ['localhost', '127.0.0.1', '::1', '[::1]'].includes(String(host).toLowerCase());
function denied(host) {
  const error = Object.assign(new Error('Build network guard refuses external host: ' + host), { code: 'EACCES' });
  if (process.env.FONT_BUILD_GUARD_LOG) fs.appendFileSync(process.env.FONT_BUILD_GUARD_LOG, JSON.stringify({ pid: process.pid, host, code: error.code }) + '\n');
  return error;
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  // net.connect passes its normalized [options, callback] tuple to Socket.connect.
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options.host : typeof args[1] === 'string' ? args[1] : undefined;
  if (!local(host)) throw denied(host);
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function (host, ...args) {
  if (!local(host)) { const error = denied(host); const callback = args.at(-1); if (typeof callback === 'function') return queueMicrotask(() => callback(error)); throw error; }
  return lookup.call(this, host, ...args);
};
const promiseLookup = dns.promises.lookup;
dns.promises.lookup = async function (host, ...args) { if (!local(host)) throw denied(host); return promiseLookup.call(this, host, ...args); };
