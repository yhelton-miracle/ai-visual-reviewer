import type { SlackMessage } from '@air/shared';
import { IntegrationError, requestJson, type HttpOptions } from './http.ts';

// ── Slack ───────────────────────────────────────────────────────────────────
interface SlackResponse {
  ok: boolean;
  error?: string;
}

/** Minimal Slack Web API client; the bot token lives only in the orchestrator env. */
export class SlackClient {
  private readonly token: string;
  private readonly base: string;
  private readonly http: HttpOptions;
  constructor(token: string, base = 'https://slack.com/api', http: HttpOptions = {}) {
    this.token = token;
    this.base = base;
    this.http = http;
  }

  private async call<T extends SlackResponse>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await requestJson<T>(
      `${this.base}/${method}`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify(body),
      },
      this.http,
    );
    if (!res.ok)
      throw new IntegrationError(
        `Slack ${method}: ${res.error ?? 'unknown error'}`,
        res.error === 'ratelimited',
      );
    return res;
  }

  authTest() {
    return this.call<SlackResponse & { team?: string; user?: string; user_id?: string }>('auth.test', {});
  }

  async channelInfo(channel: string) {
    const r = await this.call<
      SlackResponse & { channel: { id: string; name: string; is_member?: boolean; is_private?: boolean } }
    >('conversations.info', { channel });
    return r.channel;
  }

  async post(channel: string, msg: SlackMessage, threadTs?: string) {
    const r = await this.call<SlackResponse & { ts: string; channel: string }>('chat.postMessage', {
      channel,
      text: msg.text,
      blocks: msg.blocks,
      unfurl_links: false,
      unfurl_media: false,
      ...(threadTs ? { thread_ts: threadTs } : {}),
    });
    return { ts: r.ts, channel: r.channel };
  }

  async update(channel: string, ts: string, msg: SlackMessage) {
    await this.call('chat.update', { channel, ts, text: msg.text, blocks: msg.blocks });
  }

  async permalink(channel: string, ts: string): Promise<string | null> {
    try {
      const r = await this.call<SlackResponse & { permalink: string }>('chat.getPermalink', {
        channel,
        message_ts: ts,
      });
      return r.permalink;
    } catch {
      return null;
    }
  }
}

// ── ClickUp ─────────────────────────────────────────────────────────────────
export interface ClickupTask {
  id: string;
  name: string;
  url: string;
  status?: { status: string };
}

/** `ABC-123` style ids are custom task ids and need `custom_task_ids=true&team_id=…`. */
export const isCustomTaskId = (id: string) => /^[A-Z]{2,10}-\d+$/.test(id);

export class ClickupClient {
  private readonly token: string;
  private readonly base: string;
  private readonly http: HttpOptions;
  constructor(token: string, base = 'https://api.clickup.com/api/v2', http: HttpOptions = {}) {
    this.token = token;
    this.base = base;
    this.http = http;
  }

  private req<T>(method: string, path: string, body?: unknown): Promise<T> {
    return requestJson<T>(
      `${this.base}${path}`,
      {
        method,
        headers: { authorization: this.token, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      this.http,
    );
  }

  private taskPath(id: string, workspaceId: string | undefined, suffix = '') {
    const q =
      isCustomTaskId(id) && workspaceId
        ? `?custom_task_ids=true&team_id=${encodeURIComponent(workspaceId)}`
        : '';
    return `/task/${encodeURIComponent(id)}${suffix}${q}`;
  }

  teams() {
    return this.req<{ teams: { id: string; name: string }[] }>('GET', '/team');
  }

  task(id: string, workspaceId?: string) {
    return this.req<ClickupTask>('GET', this.taskPath(id, workspaceId));
  }

  async comment(taskId: string, text: string, workspaceId?: string): Promise<string> {
    const r = await this.req<{ id: string | number }>(
      'POST',
      this.taskPath(taskId, workspaceId, '/comment'),
      {
        comment_text: text,
        notify_all: false,
      },
    );
    return String(r.id);
  }

  async updateComment(commentId: string, text: string) {
    await this.req('PUT', `/comment/${encodeURIComponent(commentId)}`, { comment_text: text });
  }
}

export interface Integrations {
  slack: SlackClient | null;
  clickup: ClickupClient | null;
}

export function integrationsFromEnv(env: {
  SLACK_BOT_TOKEN?: string | undefined;
  SLACK_API_BASE: string;
  CLICKUP_API_TOKEN?: string | undefined;
  CLICKUP_API_BASE: string;
}): Integrations {
  return {
    slack: env.SLACK_BOT_TOKEN ? new SlackClient(env.SLACK_BOT_TOKEN, env.SLACK_API_BASE) : null,
    clickup: env.CLICKUP_API_TOKEN ? new ClickupClient(env.CLICKUP_API_TOKEN, env.CLICKUP_API_BASE) : null,
  };
}
