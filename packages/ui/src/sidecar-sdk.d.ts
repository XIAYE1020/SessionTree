declare module 'sidecar_sdk' {
  export interface ResponseInitOptions {
    status?: number;
    contentType?: string;
    headers?: Record<string, string>;
  }

  export class Response {
    constructor(body: string | Buffer | Uint8Array, init?: ResponseInitOptions);
  }

  export class SidecarApp {
    readonly config: {
      conversationId?: string;
      [key: string]: unknown;
    };
    page(path: string, handler: () => string | Promise<string>): void;
    api(
      path: string,
      handler: (data: Record<string, unknown>) => unknown | Promise<unknown>,
      method?: 'GET' | 'POST',
    ): void;
    run(): void;
  }
}
