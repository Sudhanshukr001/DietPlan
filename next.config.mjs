// Plain JS on purpose: a TypeScript config forces Next to run SWC at server
// start, and the native SWC binary crashes with SIGBUS on this machine.
const nextConfig = {
  reactStrictMode: true,
  // TypeScript 5.x exposes the compiler API directly. Next's CLI adapter
  // launches the extensionless bin wrapper with Node, which can exit silently
  // on this Node version and makes production builds fail to parse --showConfig.
  experimental: {
    useTypeScriptCli: false,
  },
};

export default nextConfig;
