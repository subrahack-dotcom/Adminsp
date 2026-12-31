import http from 'node:http';

// How long a connection may take, so slow or idle connections (slowloris) cannot use the server up. A request that has fully arrived may
// still be worked on for longer: a purchase waits up to 60 seconds for the supplier.
export const TIMEOUTS = { headersTimeout: 15000, requestTimeout: 30000, connectionsCheckingInterval: 5000, keepAliveTimeout: 5000 };
export function createHttpServer(app) {
  const server = http.createServer({ ...TIMEOUTS, maxHeaderSize: 16384 }, app);
  server.maxRequestsPerSocket = 1000;
  server.maxConnections = 5000;
  return server;
}
