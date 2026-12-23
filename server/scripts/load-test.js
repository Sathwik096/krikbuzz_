const WebSocket = require('ws');

const baseUrl = process.env.BASE_URL || 'http://127.0.0.1:3000';
const wsUrl = process.env.WS_URL || 'ws://127.0.0.1:3000';
const clientCount = Number(process.env.CLIENT_COUNT || 50);

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  return response.json();
}

async function openClient(index, since) {
  const url = `${wsUrl}/ws?matchId=demo&since=${since}`;
  const socket = new WebSocket(url);
  const sequences = [];
  const latencies = [];
  let opened = false;

  await new Promise((resolve, reject) => {
    socket.once('open', () => {
      opened = true;
      resolve();
    });
    socket.once('error', reject);
  });

  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type !== 'ball') return;
    sequences.push(message.seq);
    if (message.ts) {
      latencies.push(Date.now() - Date.parse(message.ts));
    }
  });

  return {
    index,
    socket,
    sequences,
    latencies,
    get opened() {
      return opened;
    },
  };
}

async function main() {
  const health = await fetchJson(`${baseUrl}/api/health`);
  if (health.status !== 'ok') throw new Error(`Unexpected health response: ${JSON.stringify(health)}`);

  const initial = await fetchJson(`${baseUrl}/api/matches/demo`);
  const since = initial.lastSeq;
  const clients = [];
  for (let i = 0; i < clientCount; i++) {
    clients.push(await openClient(i, since));
  }

  await wait(300);

  let received = 0;
  let maxLatency = 0;
  const observedSeqs = new Set();
  await wait(2800);

  for (const client of clients) {
    const unique = [...new Set(client.sequences)];
    if (unique.length !== client.sequences.length) {
      throw new Error(`Client ${client.index} received duplicate seq values`);
    }
    if (unique.some((seq, position) => position > 0 && seq !== unique[position - 1] + 1)) {
      throw new Error(`Client ${client.index} received missing or out-of-order seq values`);
    }
    received += unique.length;
    maxLatency = Math.max(maxLatency, ...client.latencies, 0);
    for (const seq of unique) observedSeqs.add(seq);
  }

  if (received === 0) throw new Error('No ball messages were received');

  for (const seq of observedSeqs) {
    const count = clients.filter((client) => client.sequences.includes(seq)).length;
    if (count !== clientCount) {
      throw new Error(`Seq ${seq} reached ${count}/${clientCount} clients`);
    }
  }

  const reconnectClient = clients[0];
  const reconnectFrom = reconnectClient.sequences.at(-1);
  reconnectClient.socket.close();
  await wait(100);
  if (reconnectFrom === undefined) throw new Error('Cannot test reconnect without a received ball');

  const reconnected = await openClient(1000, reconnectFrom);
  await wait(3200);
  if (reconnected.sequences.some((seq, position) =>
    position > 0 && seq !== reconnected.sequences[position - 1] + 1)) {
    throw new Error('Reconnect replay contained missing or out-of-order seq values');
  }
  const reconnectUnique = [...new Set(reconnected.sequences)];
  if (reconnectUnique.length !== reconnected.sequences.length) {
    throw new Error('Reconnect replay contained duplicate seq values');
  }

  for (const client of clients) client.socket.close();
  reconnected.socket.close();

  console.log(JSON.stringify({
    clients: clientCount,
    ballMessagesReceived: received,
    maxSendToReceiveMs: maxLatency,
    reconnectFromSeq: reconnectFrom,
    reconnectMessages: reconnected.sequences.length,
  }, null, 2));

  if (maxLatency >= 1000) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
