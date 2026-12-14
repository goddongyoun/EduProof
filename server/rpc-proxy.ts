import express from 'express';

/** Shared by the development and public preview servers, independently of the school API. */
export function createReadOnlyRpcProxy(rpcUrl = 'http://127.0.0.1:8545') {
  const app = express();
  app.disable('x-powered-by');
  const allowed = new Set(['eth_chainId', 'eth_blockNumber', 'eth_call']);
  app.post('/rpc', express.json({ limit: '128kb' }), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const call = req.body;
    const id = typeof call?.id === 'number' || typeof call?.id === 'string' ? call.id : null;
    if (!call || Array.isArray(call) || call.jsonrpc !== '2.0' || !Array.isArray(call.params)) {
      res
        .status(400)
        .json({ jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid RPC request' } });
      return;
    }
    if (!allowed.has(call.method)) {
      res
        .status(403)
        .json({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: 'Only verification reads are allowed' }
        });
      return;
    }
    try {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method: call.method, params: call.params }),
        signal: AbortSignal.timeout(5000)
      });
      if (!response.ok) throw new Error('RPC unavailable');
      res.json(await response.json());
    } catch {
      res
        .status(502)
        .json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Blockchain unavailable' } });
    }
  });
  app.all('/rpc', (_req, res) => res.sendStatus(405));
  return app;
}
