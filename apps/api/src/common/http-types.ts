import type { ServerResponse } from 'node:http';

export interface HttpRequest {
  headers: Record<string, string | string[] | undefined> & {
    range?: string;
    authorization?: string;
    cookie?: string;
    'user-agent'?: string;
    'last-event-id'?: string;
  };
  method: string;
  url: string;
  path: string;
  ip?: string;
  query: Record<string, unknown>;
  requestId?: string;
}

export interface HttpResponse extends ServerResponse {
  status(code: number): this;
  json(body: unknown): this;
  sendFile(path: string): void;
}

export type HttpNext = () => void;
