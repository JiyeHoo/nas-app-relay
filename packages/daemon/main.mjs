import { createStore } from '../core/state-store.mjs';
import { createServer } from './server.mjs';
import { createServices } from './services.mjs';

const store = createStore(process.env.NAS_RELAY_ROOT || '/srv/nas-apps', {lanOrigin: process.env.NAS_RELAY_LAN_ORIGIN});
const services = createServices(store);
services.ready = false;
const server = createServer(store,services);
const managed = process.env.NAS_RELAY_GATEWAY_MANAGED === '1' && typeof process.send === 'function';
let stopping;

function stop() {
  if (!stopping) {
    services.ready = false;
    server.close();
    server.closeAllConnections();
    stopping = services.close().finally(() => {
      if (managed && process.connected) process.disconnect();
    });
  }
  return stopping;
}

function tellGateway(type) {
  return new Promise(resolve => {
    if (managed && process.connected) process.send({type}, () => resolve());
    else resolve();
  });
}

process.once('SIGINT',stop);
process.once('SIGTERM',async()=>{
  try {
    if (managed && services.consoleUpdate.restarting()) await tellGateway('relay-self-update-restart');
  } finally { await stop(); }
});
if (managed) process.once('disconnect', () => {
  // A killed Gateway cannot enforce its normal SIGTERM deadline. The next
  // daemon recovers incomplete operations from the on-disk transaction markers.
  const deadline = setTimeout(() => process.exit(1), 8000);
  deadline.unref();
  void stop();
});

try {
  if (managed && !process.connected) await stop();
  else {
    // Acquire the listener before touching tasks or starting child processes.
    await new Promise((resolve,reject) => {
      server.once('error',reject);
      server.listen(store.config().daemon.port, '127.0.0.1',resolve);
    });
    if (!stopping) {
      services.consoleUpdate.startup();
      await services.recover();
    }
    if (!stopping) {
      services.ready = true;
      await tellGateway('relay-ready');
      process.stdout.write(`nas-relayd listening on 127.0.0.1:${server.address().port}\n`);
    } else server.close();
  }
} catch (error) {
  if (error.code === 'EADDRINUSE') await tellGateway('relay-port-in-use');
  process.stderr.write(`nas-relayd: ${error.code || 'START_FAILED'}\n`);
  await stop();
  process.exitCode = 1;
}
