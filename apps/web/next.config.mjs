/** @type {import('next').NextConfig} */
export default {
  // Links from our emails carry signed tokens: never pass them on. Set here
  // because production runs on Railway, which does not read vercel.json.
  headers: async () => [
    { source: '/:path*', headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }] },
  ],
};
