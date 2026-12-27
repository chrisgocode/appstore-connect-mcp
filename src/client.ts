/** Authenticated HTTP client for Apple's App Store Connect API. */

import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const BASE_URL = 'https://api.appstoreconnect.apple.com';
const TIMEOUT_MS = 60_000;
const RETRY_DELAYS_MS = [500, 2000];
// Apple rejects tokens that are valid for more than 20 minutes.
const TOKEN_SECONDS = 20 * 60;
const REFRESH_SECONDS = 2 * 60;

export interface Credentials {
  keyId: string;
  issuerId: string;
  /** The .p8 file's contents, raw, with escaped newlines, or Base64-encoded. */
  privateKey: string;
}

export interface RequestOptions {
  body?: unknown;
  accept?: string;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function parseKey(value: string): KeyObject {
  const pem = value.includes('BEGIN') ? value : Buffer.from(value, 'base64').toString('utf8');
  try {
    return createPrivateKey(pem.replace(/\\n/g, '\n').trim());
  } catch {
    throw new Error('The private key is not valid. Use the .p8 file from App Store Connect unchanged.');
  }
}

export class AppleClient {
  private readonly key: KeyObject;
  private token = '';
  private tokenExpires = 0;

  constructor(private readonly credentials: Credentials) {
    this.key = parseKey(credentials.privateKey);
  }

  private authorization(): string {
    const now = Math.floor(Date.now() / 1000);
    if (now > this.tokenExpires - REFRESH_SECONDS) {
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      this.tokenExpires = now + TOKEN_SECONDS;
      const content = `${encode({ alg: 'ES256', kid: this.credentials.keyId, typ: 'JWT' })}.${encode({
        iss: this.credentials.issuerId, iat: now, exp: this.tokenExpires, aud: 'appstoreconnect-v1',
      })}`;
      this.token = `${content}.${sign('sha256', Buffer.from(content), { key: this.key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    }
    return `Bearer ${this.token}`;
  }

  /**
   * Sends a request and returns the successful response. Only GET is retried: after a timeout or a
   * server error, a write may already have been applied.
   */
  async send(method: string, endpoint: string, { body, accept = 'application/json' }: RequestOptions = {}): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const delay = method === 'GET' ? RETRY_DELAYS_MS[attempt] : undefined;
      let response: Response;
      try {
        response = await fetch(BASE_URL + endpoint, {
          method,
          headers: {
            Authorization: this.authorization(),
            Accept: accept,
            ...(body !== undefined && { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error: any) {
        if (delay !== undefined) {
          await sleep(delay);
          continue;
        }
        const reason = error.cause?.message ?? error.message;
        throw new Error(`No response from Apple: ${reason}${method === 'GET' ? '' : '. The change may have been applied, so check before repeating it.'}`);
      }
      if (response.ok) return response;

      const quota = response.headers.get('x-rate-limit') ?? '';
      const quotaSpent = /user-hour-rem:0\b/.test(quota);
      if (delay !== undefined && (response.status >= 500 || (response.status === 429 && !quotaSpent))) {
        await response.body?.cancel();
        await sleep(delay);
        continue;
      }
      let message = describeError(response.status, await response.text());
      if (response.status === 401) message += `\nApple rejected the API key ${this.credentials.keyId}. Check that it has not been revoked and that APPLE_ISSUER_ID belongs to the same team.`;
      if (response.status === 429) message += `\nApple's request limit is per rolling hour (${quota || 'quota unknown'}), so wait before trying again.`;
      throw new ApiError(response.status, message);
    }
  }

  /** Sends a request and returns the parsed body, or null if there is none. */
  async json(method: string, endpoint: string, body?: unknown): Promise<any> {
    const text = await (await this.send(method, endpoint, { body })).text();
    return text ? JSON.parse(text) : null;
  }

  get(endpoint: string): Promise<any> {
    return this.json('GET', endpoint);
  }

  /** Like get, but null when the resource does not exist. */
  async find(endpoint: string): Promise<any> {
    try {
      return await this.get(endpoint);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }
}

/** Reports every error Apple lists, with the field it concerns. */
function describeError(status: number, text: string): string {
  let detail = text;
  try {
    detail = JSON.parse(text).errors.map((e: any) => {
      const source = e.source?.pointer ?? e.source?.parameter;
      const related = Object.values<any>(e.meta?.associatedErrors ?? {}).flat().map((r) => r.detail ?? r.title);
      return [`${e.code}: ${e.detail ?? e.title}${source ? ` (${source})` : ''}`, ...related].join('\n  ');
    }).join('\n');
  } catch {
    // Not Apple's error format, so show the response as it came.
  }
  return `App Store API error ${status}\n${detail}`;
}
