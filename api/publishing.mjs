// This address is retired. Do not load configuration, read requests or redirect.
export default {
  async fetch() {
    return new Response(null, {
      status: 410,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    });
  },
};
