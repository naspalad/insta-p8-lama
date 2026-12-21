import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseServerClient } from "@/lib/supabase-server"

const GRAPH_API = "https://graph.facebook.com/v26.0"
const REQUEST_TIMEOUT_MS = 15_000

interface SendMessageBody {
  user_id?: string | number
  recipient_id?: string | number
  message?: string
}

interface GraphApiResponse {
  message_id?: string
  recipient_id?: string
  error?: {
    message?: string
    type?: string
    code?: number
    error_subcode?: number
    fbtrace_id?: string
  }
}

export async function POST(request: NextRequest) {
  try {
    // 1. Validate request body
    const body = (await request.json().catch(() => null)) as
      | SendMessageBody
      | null

    if (!body) {
      return NextResponse.json(
        { error: "Invalid JSON request body" },
        { status: 400 },
      )
    }

    const userId = String(body.user_id ?? "").trim()
    const recipientId = String(body.recipient_id ?? "").trim()
    const message = typeof body.message === "string"
      ? body.message
      : ""

    if (!userId || !recipientId || !message.trim()) {
      return NextResponse.json(
        {
          error:
            "Missing required fields: user_id, recipient_id, message",
        },
        { status: 400 },
      )
    }

    // 2. Get the connected Instagram account from Supabase
    const supabase = await getSupabaseServerClient()

    // id and business_account_id are Postgres bigint columns. Over
    // PostgREST that comes back as a JSON number, and Instagram/Facebook
    // ids are 17 digits — past what a JS number can hold exactly — so
    // both must be cast to text here, or some ids get silently rounded
    // to a different id (String() below would then just stringify the
    // already-wrong number).
    const { data: user, error: userError } = await supabase
      .from("users")
      .select("id::text, access_token, business_account_id::text, username")
      .eq("id", userId)
      .single()

    if (userError || !user) {
      console.error(
        "[Instagram Send Message] User lookup failed:",
        userError?.message,
      )

      return NextResponse.json(
        { error: "Instagram user not found" },
        { status: 404 },
      )
    }

    // 3. Validate Page Access Token and Instagram Business Account ID
    if (!user.access_token || !user.business_account_id) {
      return NextResponse.json(
        {
          error:
            "Instagram connection is incomplete. Please reconnect your account.",
        },
        { status: 401 },
      )
    }

    const pageAccessToken = user.access_token
    const businessAccountId = user.business_account_id

    // 4. Send DM using Meta Unified Login / Graph API v26.0
    // Endpoint:
    // POST /{ig-business-account-id}/messages
    //
    // Authentication:
    // Page Access Token stored in users.access_token

    const sendUrl = new URL(
      `${GRAPH_API}/${encodeURIComponent(businessAccountId)}/messages`,
    )

    sendUrl.searchParams.set("access_token", pageAccessToken)

    const response = await fetch(sendUrl.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        recipient: {
          id: recipientId,
        },
        message: {
          text: message,
        },
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    const data = (await response.json().catch(() => ({}))) as
      GraphApiResponse

    // 5. Handle Meta Graph API errors
    if (!response.ok || data.error) {
      console.error("[Instagram Send Message] Graph API error:", {
        status: response.status,
        message: data.error?.message,
        code: data.error?.code,
        error_subcode: data.error?.error_subcode,
      })

      return NextResponse.json(
        {
          error:
            data.error?.message || "Failed to send Instagram message",
          code: data.error?.code,
          error_subcode: data.error?.error_subcode,
        },
        { status: response.status || 502 },
      )
    }

    console.log(
      "[Instagram Send Message] Message sent successfully:",
      {
        username: user.username,
        message_id: data.message_id,
      },
    )

    // 6. Store sent message in Supabase
    const { data: conversation, error: conversationError } =
      await supabase
        .from("conversations")
        .select("id")
        .eq("user_id", userId)
        .eq("recipient_id", recipientId)
        .maybeSingle()

    if (conversationError) {
      console.warn(
        "[Instagram Send Message] Conversation lookup warning:",
        conversationError.message,
      )
    }

    if (conversation) {
      const { error: insertError } = await supabase
        .from("messages")
        .insert({
          id: data.message_id,
          conversation_id: conversation.id,
          user_id: userId,
          sender_id: businessAccountId,
          sender_username: user.username,
          content: message,
          is_from_instagram: false,
        })

      if (insertError) {
        console.error(
          "[Instagram Send Message] Message database insert failed:",
          insertError.message,
        )
      }
    }

    // 7. Return success response
    return NextResponse.json({
      success: true,
      message_id: data.message_id,
      recipient_id: data.recipient_id || recipientId,
    })
  } catch (error) {
    if (
      error instanceof Error &&
      error.name === "TimeoutError"
    ) {
      return NextResponse.json(
        { error: "Instagram API request timed out" },
        { status: 504 },
      )
    }

    console.error("[Instagram Send Message] Server error:", error)

    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    )
  }
}
