declare module 'cloudflare:node' {
  import type { Server } from 'node:http';
  export function httpServerHandler(server: Server | { port: number }): ExportedHandler;
}

declare module 'cloudflare:workers' {
  export const env: {
    HYPERDRIVE: {
      connectionString: string;
    };
  };
}

interface ExportedHandler {
  fetch(request: Request): Promise<Response> | Response;
}
