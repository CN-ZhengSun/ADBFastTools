const net = require('net');

const port = Number.parseInt(process.argv[2] || '3000', 10);
const timeoutMs = Number.parseInt(process.argv[3] || '30000', 10);
const start = Date.now();

function check() {
  const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
    socket.destroy();
    process.exit(0);
  });

  socket.on('error', () => {
    socket.destroy();
    if (Date.now() - start >= timeoutMs) {
      console.error(`Port ${port} not ready in ${timeoutMs}ms.`);
      process.exit(1);
      return;
    }
    setTimeout(check, 250);
  });
}

check();
