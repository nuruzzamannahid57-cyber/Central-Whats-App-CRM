/**
 * Vercel serverless entry — one catch-all function for /api/*.
 *
 * Vercel's Node runtime passes real http.IncomingMessage/ServerResponse objects,
 * and an Express app is just a request listener, so we invoke it directly
 * (no serverless-http shim needed). The ESM app is loaded lazily on the first
 * request and reused for the lifetime of the warm instance.
 */
let handlerPromise = null;

function getHandler() {
  if (!handlerPromise) {
    handlerPromise = import('../server/src/index.js').then(async ({ createApp }) => {
      const app = await createApp();
      return (req, res) => app(req, res);
    });
  }
  return handlerPromise;
}

module.exports = async (req, res) => {
  const handler = await getHandler();
  return handler(req, res);
};
