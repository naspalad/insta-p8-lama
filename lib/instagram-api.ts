
import { getSupabaseServerClient } from "@/lib/supabase-server"

const GRAPH_VERSION = "v26.0"
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`

// ============================================================
// TYPES
// ============================================================

export interface IGButton {
  type: "web_url" | "postback"
  title: string
  url?: string
  payload?: string
}

export interface IGCard {
  title: string
  subtitle?: string
  image_url?: string
  buttons: IGButton[]
}

export interface QuickReply {
  title: string
  payload: string
}

export interface SendResult {
  ok: boolean
  id?: string
  error?: any
}

export type IGRecipient = {
  id?: string
  comment_id?: string
}

// ============================================================
// ACCOUNT RESOLUTION
// ============================================================

/**
 * Resolve the Instagram Business Account ID from the Page Access Token.
 *
 * Existing webhook callers only pass the Page Access Token.
 * This keeps the existing function signatures compatible while
 * ensuring that Instagram Messaging requests use the correct
 * Instagram Professional Account ID.
 *
 * The token is never logged.
 */
async function resolveInstagramBusinessAccountId(
  pageAccessToken: string,
  providedBusinessAccountId?: string,
): Promise<string> {
  if (providedBusinessAccountId) {
    return providedBusinessAccountId
  }

  if (!pageAccessToken) {
    throw new Error("Missing Page Access Token")
  }

  const supabase = await getSupabaseServerClient()

  const { data: user, error } = await supabase
    .from("users")
    .select("business_account_id")
    .eq("access_token", pageAccessToken)
    .maybeSingle()

  if (error) {
    console.error(
      "[ig-api] Failed to resolve Instagram Business Account ID:",
      error.message,
    )
    throw new Error("Unable to resolve Instagram account")
  }

  if (!user?.business_account_id) {
    throw new Error(
      "Instagram Business Account ID not found for this Page Access Token",
    )
  }

  return String(user.business_account_id)
}

// ============================================================
// GRAPH API REQUEST
// ============================================================

/**
 * Send a POST request to Facebook Graph API.
 *
 * All requests use:
 * - graph.facebook.com
 * - Graph API v26.0
 * - Page Access Token
 *
 * The access token is sent as a query parameter and never logged.
 */
async function post(
  path: string,
  pageAccessToken: string,
  body: any,
): Promise<SendResult> {
  try {
    if (!pageAccessToken) {
      return {
        ok: false,
        error: "Missing Page Access Token",
      }
    }

    const url = new URL(`${GRAPH}/${path}`)
    url.searchParams.set("access_token", pageAccessToken)

    const response = await fetch(url.toString(), {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    })

    const json = await response.json().catch(() => ({}))

    if (!response.ok || json.error) {
      console.error("[ig-api] Graph API request failed:", {
        path,
        status: response.status,
        error: json.error?.message || json.error || "Unknown Graph API error",
        code: json.error?.code,
        subcode: json.error?.error_subcode,
      })

      return {
        ok: false,
        error: json.error || `HTTP ${response.status}`,
      }
    }

    return {
      ok: true,
      id: json.id || json.message_id,
    }
  } catch (error: any) {
    console.error("[ig-api] Graph API network error:", {
      message: error?.message || String(error),
    })

    return {
      ok: false,
      error: error?.message || error,
    }
  }
}

// ============================================================
// GRAPH API GET REQUEST
// ============================================================

async function get(
  path: string,
  pageAccessToken: string,
): Promise<any | null> {
  try {
    if (!pageAccessToken) {
      return null
    }

    const url = new URL(`${GRAPH}/${path}`)
    url.searchParams.set("access_token", pageAccessToken)

    const response = await fetch(url.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
    })

    const json = await response.json().catch(() => ({}))

    if (!response.ok || json.error) {
      console.error("[ig-api] Graph API GET failed:", {
        path,
        status: response.status,
        error: json.error?.message || json.error || "Unknown Graph API error",
        code: json.error?.code,
      })

      return null
    }

    return json
  } catch (error: any) {
    console.error("[ig-api] Graph API GET network error:", {
      message: error?.message || String(error),
    })

    return null
  }
}

// ============================================================
// CARD ATTACHMENT
// ============================================================

export function buildCardAttachment(card: IGCard) {
  const buttons = (card.buttons || [])
    .filter((button) => button.title)
    .map((button) => ({
      type: button.type,
      title: button.title,
      ...(button.type === "web_url"
        ? { url: button.url }
        : { payload: button.payload }),
    }))

  const element: any = {
    title: card.title,
    buttons,
  }

  if (card.subtitle) {
    element.subtitle = card.subtitle
  }

  if (card.image_url?.startsWith("http")) {
    element.image_url = card.image_url
  }

  return {
    attachment: {
      type: "template",
      payload: {
        template_type: "generic",
        elements: [element],
      },
    },
  }
}

// ============================================================
// FOLLOW GATE CARD
// ============================================================

/**
 * Kept for backward compatibility with existing webhook code.
 *
 * Unified Login migration bypasses the actual follow verification.
 * The webhook should use verifyFollowStatus() returning true.
 */
export function buildFollowGateCard(params: {
  username: string
  ruleId: string
  title?: string
  subtitle?: string
}): IGCard {
  return {
    title: params.title ?? "Before you lose me",
    subtitle:
      params.subtitle ??
      `Follow @${params.username} to unlock this content!`,
    buttons: [
      {
        type: "web_url",
        url: `https://instagram.com/${params.username}`,
        title: "Follow",
      },
      {
        type: "postback",
        title: "I Followed! ✅",
        payload: `UNLOCK_CONTENT_${params.ruleId}`,
      },
    ],
  }
}

// ============================================================
// SEND TEXT DM / PRIVATE REPLY
// ============================================================

/**
 * Send a normal Instagram Direct Message when recipient.id is supplied.
 *
 * Send a Private Reply to an Instagram comment when recipient.comment_id
 * is supplied.
 *
 * Both use:
 * POST /{ig-business-account-id}/messages
 *
 * The existing webhook function calls remain compatible.
 */
export async function sendTextDM(
  pageAccessToken: string,
  recipient: IGRecipient,
  text: string,
  quickReplies?: QuickReply[],
): Promise<SendResult> {
  try {
    const igBusinessAccountId =
      await resolveInstagramBusinessAccountId(pageAccessToken)

    if (!recipient?.id && !recipient?.comment_id) {
      return {
        ok: false,
        error: "Missing recipient ID or comment ID",
      }
    }

    const message: any = {
      text,
    }

    if (quickReplies?.length) {
      message.quick_replies = quickReplies.slice(0, 13).map((reply) => ({
        content_type: "text",
        title: reply.title.slice(0, 20),
        payload: reply.payload,
      }))
    }

    return post(
      `${igBusinessAccountId}/messages`,
      pageAccessToken,
      {
        recipient,
        message,
      },
    )
  } catch (error: any) {
    console.error("[ig-api] sendTextDM failed:", error?.message)

    return {
      ok: false,
      error: error?.message || error,
    }
  }
}

// ============================================================
// SEND CARD DM / PRIVATE REPLY
// ============================================================

export async function sendCardDM(
  pageAccessToken: string,
  recipient: IGRecipient,
  card: IGCard,
): Promise<SendResult> {
  try {
    const igBusinessAccountId =
      await resolveInstagramBusinessAccountId(pageAccessToken)

    if (!recipient?.id && !recipient?.comment_id) {
      return {
        ok: false,
        error: "Missing recipient ID or comment ID",
      }
    }

    return post(
      `${igBusinessAccountId}/messages`,
      pageAccessToken,
      {
        recipient,
        message: buildCardAttachment(card),
      },
    )
  } catch (error: any) {
    console.error("[ig-api] sendCardDM failed:", error?.message)

    return {
      ok: false,
      error: error?.message || error,
    }
  }
}

// ============================================================
// SEND MEDIA DM / PRIVATE REPLY
// ============================================================

export async function sendMediaDM(
  pageAccessToken: string,
  recipient: IGRecipient,
  mediaType: "image" | "video" | "audio",
  url: string,
): Promise<SendResult> {
  try {
    const igBusinessAccountId =
      await resolveInstagramBusinessAccountId(pageAccessToken)

    if (!recipient?.id && !recipient?.comment_id) {
      return {
        ok: false,
        error: "Missing recipient ID or comment ID",
      }
    }

    if (!url || !url.startsWith("https://")) {
      return {
        ok: false,
        error: "Media URL must be a valid HTTPS URL",
      }
    }

    return post(
      `${igBusinessAccountId}/messages`,
      pageAccessToken,
      {
        recipient,
        message: {
          attachment: {
            type: mediaType,
            payload: {
              url,
            },
          },
        },
      },
    )
  } catch (error: any) {
    console.error("[ig-api] sendMediaDM failed:", error?.message)

    return {
      ok: false,
      error: error?.message || error,
    }
  }
}

// ============================================================
// SENDER ACTIONS
// ============================================================

export async function sendSenderAction(
  pageAccessToken: string,
  recipientId: string,
  action: "typing_on" | "typing_off" | "mark_seen",
): Promise<SendResult> {
  try {
    const igBusinessAccountId =
      await resolveInstagramBusinessAccountId(pageAccessToken)

    if (!recipientId) {
      return {
        ok: false,
        error: "Missing recipient ID",
      }
    }

    return post(
      `${igBusinessAccountId}/messages`,
      pageAccessToken,
      {
        recipient: {
          id: recipientId,
        },
        sender_action: action,
      },
    )
  } catch (error: any) {
    console.error("[ig-api] sendSenderAction failed:", error?.message)

    return {
      ok: false,
      error: error?.message || error,
    }
  }
}

// ============================================================
// MESSAGE REACTION
// ============================================================

export async function sendMessageReaction(
  pageAccessToken: string,
  recipientId: string,
  messageId: string,
  reaction = "love",
): Promise<SendResult> {
  try {
    const igBusinessAccountId =
      await resolveInstagramBusinessAccountId(pageAccessToken)

    if (!recipientId || !messageId) {
      return {
        ok: false,
        error: "Missing recipient ID or message ID",
      }
    }

    return post(
      `${igBusinessAccountId}/messages`,
      pageAccessToken,
      {
        recipient: {
          id: recipientId,
        },
        sender_action: "react",
        payload: {
          message_id: messageId,
          reaction,
        },
      },
    )
  } catch (error: any) {
    console.error("[ig-api] sendMessageReaction failed:", error?.message)

    return {
      ok: false,
      error: error?.message || error,
    }
  }
}

// ============================================================
// PUBLIC COMMENT REPLY
// ============================================================

/**
 * Publicly reply to an Instagram comment.
 *
 * Endpoint:
 * POST /{ig-comment-id}/replies
 *
 * Uses the Page Access Token associated with the Instagram account.
 * The comment ID is the endpoint identifier, so the Instagram
 * Business Account ID is not inserted into this URL.
 */
export async function replyToComment(
  pageAccessToken: string,
  commentId: string,
  message: string,
): Promise<SendResult> {
  if (!commentId || !message?.trim()) {
    return {
      ok: false,
      error: "Missing comment ID or reply message",
    }
  }

  return post(
    `${commentId}/replies`,
    pageAccessToken,
    {
      message: message.trim(),
    },
  )
}

// ============================================================
// INSTAGRAM PROFILE
// ============================================================

export async function fetchProfile(
  pageAccessToken: string,
  igUserId: string,
): Promise<{ username?: string; name?: string } | null> {
  if (!igUserId) {
    return null
  }

  const data = await get(
    `${igUserId}?fields=id,username,name`,
    pageAccessToken,
  )

  if (!data) {
    return null
  }

  return {
    username: data.username,
    name: data.name,
  }
}

// ============================================================
// VERIFY INSTAGRAM ACCOUNT OWNERSHIP
// ============================================================

export async function verifyIdOwnership(
  pageAccessToken: string,
  id: string,
): Promise<boolean> {
  if (!id) {
    return false
  }

  const data = await get(
    `${id}?fields=id`,
    pageAccessToken,
  )

  return Boolean(data?.id)
}

// ============================================================
// DELAY HELPER
// ============================================================

export function sleep(ms: number) {
  return new Promise((resolve) =>
    setTimeout(resolve, Math.min(ms, 8000)),
  )
}
