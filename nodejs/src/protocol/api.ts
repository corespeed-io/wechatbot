import { randomUUID } from 'node:crypto'
import { ApiError } from '../core/errors.js'
import type { HttpClient } from '../transport/http.js'
import { sanitizeBotAgent } from './bot-agent.js'
import {
  VERIFY_PIN_BUSINESS_DATA,
  buildAuthHeaders,
  buildCommonHeaders,
  buildPostHeaders,
  cradleHostname,
} from './headers.js'
import {
  CHANNEL_VERSION,
  MessageItemType,
  MessageState,
  MessageType,
  type BaseInfo,
  type GetConfigResponse,
  type GetUpdatesResponse,
  type GetUploadUrlRequest,
  type GetUploadUrlResponse,
  type QrCodeResponse,
  type QrStatusResponse,
  type SendMessageRequest,
  type SendMessageResponse,
  type WireMessageItem,
} from './types.js'

/** Explanation appended to sendmessage `ret=-2` errors. */
export const SEND_REJECTED_HINT =
  'WeChat rejected the send (ret=-2). Usual causes: the user has not messaged ' +
  'the bot in the last 24 hours, or the bot sent too many messages since the ' +
  "user's last message. The user must message the bot again. A malformed " +
  'item_list also returns ret=-2.'

export interface ILinkApiOptions {
  /**
   * Deployment route tag. Sent as the `SKRouteTag` header and as
   * `_cradle_hostname=g<routeTag>` on every iLink API URL.
   */
  routeTag?: string
  /**
   * Ask WeChat to require the phone PIN for this bind: adds
   * `bot_spam_business_data` (base64 of `{"verify_pin":1}`) to get_bot_qrcode.
   */
  verifyPin?: boolean
}

/** Client timeout for one `get_qrcode_status` long poll. */
const QR_STATUS_TIMEOUT_MS = 40_000

/**
 * Low-level iLink API calls.
 * Each method maps 1:1 to an API endpoint.
 * No business logic — just wire protocol.
 */
export class ILinkApi {
  private readonly botAgent: string
  private readonly routeTag?: string
  private readonly verifyPin: boolean

  constructor(
    private readonly http: HttpClient,
    botAgent?: string,
    options: ILinkApiOptions = {},
  ) {
    this.botAgent = sanitizeBotAgent(botAgent)
    this.routeTag = options.routeTag?.trim() || undefined
    this.verifyPin = options.verifyPin ?? false
  }

  /** Add `_cradle_hostname=g<routeTag>` to an API path when a route tag is set. */
  private route(path: string): string {
    const cradle = cradleHostname(this.routeTag)
    if (!cradle) return path
    return `${path}${path.includes('?') ? '&' : '?'}_cradle_hostname=${encodeURIComponent(cradle)}`
  }

  private baseInfo(): BaseInfo {
    return { channel_version: CHANNEL_VERSION, bot_agent: this.botAgent }
  }

  // ── Auth ──────────────────────────────────────────────────────────────

  /**
   * Request a login QR code.
   * `localTokenList` carries up to 10 known local bot tokens (newest first) so
   * the server can answer `binded_redirect` for an already-bound bot instead
   * of issuing a duplicate session.
   */
  async getQrCode(baseUrl: string, localTokenList: string[] = []): Promise<QrCodeResponse> {
    return this.http.apiPost<QrCodeResponse>(
      baseUrl,
      this.route('/ilink/bot/get_bot_qrcode?bot_type=3'),
      {
        local_token_list: localTokenList,
        ...(this.verifyPin ? { bot_spam_business_data: VERIFY_PIN_BUSINESS_DATA } : {}),
      },
      buildPostHeaders(undefined, this.routeTag),
    )
  }

  /**
   * Poll the QR scan status.
   * `verifyCode` submits a pairing code after the server answered
   * `need_verifycode` (the digits shown in WeChat on the user's phone).
   */
  async pollQrStatus(
    baseUrl: string,
    qrcode: string,
    verifyCode?: string,
  ): Promise<QrStatusResponse> {
    let path = `/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`
    if (verifyCode) {
      path += `&verify_code=${encodeURIComponent(verifyCode)}`
    }
    try {
      // The server holds this long poll for ~30–35 s. Wait longer than that,
      // and treat a timeout or network error as `wait` (same as upstream).
      return await this.http.apiGet<QrStatusResponse>(baseUrl, this.route(path), buildCommonHeaders(this.routeTag), {
        timeoutMs: QR_STATUS_TIMEOUT_MS,
        maxRetries: 0,
      })
    } catch (error) {
      if (error instanceof ApiError) throw error
      return { status: 'wait' }
    }
  }

  // ── Messages ──────────────────────────────────────────────────────────

  async getUpdates(
    baseUrl: string,
    token: string,
    cursor: string,
    signal?: AbortSignal,
  ): Promise<GetUpdatesResponse> {
    // The poller owns retries so each attempt reuses its current cursor.
    return this.http.apiPost<GetUpdatesResponse>(
      baseUrl,
      this.route('/ilink/bot/getupdates'),
      { get_updates_buf: cursor, base_info: this.baseInfo() },
      buildAuthHeaders(token, this.routeTag),
      { timeoutMs: 40_000, signal },
    )
  }

  async sendMessage(
    baseUrl: string,
    token: string,
    msg: SendMessageRequest['msg'],
  ): Promise<SendMessageResponse> {
    try {
      return await this.http.apiPost<SendMessageResponse>(
        baseUrl,
        this.route('/ilink/bot/sendmessage'),
        { msg, base_info: this.baseInfo() },
        buildAuthHeaders(token, this.routeTag),
      )
    } catch (error) {
      if (error instanceof ApiError && error.isSendRejected) {
        throw new ApiError(`${error.message} — ${SEND_REJECTED_HINT}`, {
          httpStatus: error.httpStatus,
          errcode: error.errcode,
          payload: error.payload,
        })
      }
      throw error
    }
  }

  // ── Typing ────────────────────────────────────────────────────────────

  async getConfig(
    baseUrl: string,
    token: string,
    userId: string,
    contextToken: string,
  ): Promise<GetConfigResponse> {
    return this.http.apiPost<GetConfigResponse>(
      baseUrl,
      this.route('/ilink/bot/getconfig'),
      { ilink_user_id: userId, context_token: contextToken, base_info: this.baseInfo() },
      buildAuthHeaders(token, this.routeTag),
      { retry: true },
    )
  }

  async sendTyping(
    baseUrl: string,
    token: string,
    userId: string,
    ticket: string,
    status: 1 | 2,
  ): Promise<Record<string, unknown>> {
    return this.http.apiPost<Record<string, unknown>>(
      baseUrl,
      this.route('/ilink/bot/sendtyping'),
      { ilink_user_id: userId, typing_ticket: ticket, status, base_info: this.baseInfo() },
      buildAuthHeaders(token, this.routeTag),
    )
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────

  async notifyStart(baseUrl: string, token: string): Promise<Record<string, unknown>> {
    return this.http.apiPost<Record<string, unknown>>(
      baseUrl,
      this.route('/ilink/bot/msg/notifystart'),
      { base_info: this.baseInfo() },
      buildAuthHeaders(token, this.routeTag),
    )
  }

  async notifyStop(baseUrl: string, token: string): Promise<Record<string, unknown>> {
    return this.http.apiPost<Record<string, unknown>>(
      baseUrl,
      this.route('/ilink/bot/msg/notifystop'),
      { base_info: this.baseInfo() },
      buildAuthHeaders(token, this.routeTag),
    )
  }

  // ── Media ─────────────────────────────────────────────────────────────

  async getUploadUrl(
    baseUrl: string,
    token: string,
    params: Omit<GetUploadUrlRequest, 'base_info'>,
  ): Promise<GetUploadUrlResponse> {
    return this.http.apiPost<GetUploadUrlResponse>(
      baseUrl,
      this.route('/ilink/bot/getuploadurl'),
      { ...params, base_info: this.baseInfo() },
      buildAuthHeaders(token, this.routeTag),
    )
  }

  // ── Helpers ───────────────────────────────────────────────────────────

  buildTextMessagePayload(
    userId: string,
    contextToken: string,
    text: string,
  ): SendMessageRequest['msg'] {
    return {
      from_user_id: '',
      to_user_id: userId,
      client_id: randomUUID(),
      message_type: MessageType.BOT,
      message_state: MessageState.FINISH,
      context_token: contextToken,
      item_list: [{ type: MessageItemType.TEXT, text_item: { text } }],
    }
  }

  buildMediaMessagePayload(
    userId: string,
    contextToken: string,
    items: WireMessageItem[],
  ): SendMessageRequest['msg'] {
    return {
      from_user_id: '',
      to_user_id: userId,
      client_id: randomUUID(),
      message_type: MessageType.BOT,
      message_state: MessageState.FINISH,
      context_token: contextToken,
      item_list: items,
    }
  }
}
