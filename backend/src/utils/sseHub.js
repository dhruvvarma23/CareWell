// Lightweight shared SSE broadcaster (avoids circular imports between bookings, cut & coupons routes)
const sseClients = new Set();

function addSseClient(clientMeta) {
  sseClients.add(clientMeta);
}

function removeSseClient(clientMeta) {
  sseClients.delete(clientMeta);
}

function broadcastEvent(eventName, payload, targetFilter = null) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      if (targetFilter && !targetFilter(client)) continue;
      client.res.write(frame);
    } catch {
      sseClients.delete(client);
    }
  }
}

module.exports = {
  addSseClient,
  removeSseClient,
  broadcastEvent,
};
