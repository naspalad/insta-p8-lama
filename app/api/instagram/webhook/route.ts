/* @ts-nocheck */

import crypto from "crypto"
import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseServerClient } from "@/lib/supabase-server"
import { ensureSchema } from "@/lib/supabase-migrate"
import {
  sendTextDM,
  sendCardDM,
  sendMediaDM,
  sendButtonDM,
  sendSenderAction,
  replyToComment,
  fetchProfile,
  verifyIdOwnership,
  sleep,
} from "@/lib/instagram-api"
import { generateAIReply } from "@/lib/ai-reply"

const WEBHOOK_VERIFY_TOKEN = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN
const APP_SECRET = process.env.INSTAGRAM_APP_SECRET

function isValidSignature(rawBody: string, signatureHeader: string | null): boolean {
  if (!APP_SECRET || !signatureHeader?.startsWith("sha256=")) return false
  const received = signatureHeader.slice("sha256=".length)
  const expected = crypto.createHmac("sha256", APP_SECRET).update(rawBody, "utf8").digest("hex")
  return (
    received.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(received, "utf8"), Buffer.from(expected, "utf8"))
  )
}

const DEFAULT_PUBLIC_REPLIES = ["Check your DMs! 📥", "Sent! 🔥", "Check inbox! ✨"]

// ============================================================
// FOLLOW GATE — teks bisa diubah lewat response_content aturan:
//   gate_text          : pesan pertama ("follow dulu ya")
//   not_follow_text    : pesan kalau klik "Udah follow" tapi belum follow
//   gate_button_label  : tulisan tombol utama (maks 20 karakter)
//   gate_link_label    : tulisan tombol link ke profil (maks 20 karakter)
//   gate_show_follow_link : false untuk menyembunyikan tombol link profil
// Pakai {username} di teks untuk menyisipkan nama akun kamu.
// ============================================================
const DEFAULT_GATE_TEXT =
  "Haii 👋 Makasih sudah tertarik!\n\nSebelum aku kirim aksesnya, follow Instagram @{username} dulu yaa ✅\n(Jangan Private Account!)\n\nKalau udah, klik tombol di bawah ini ya 👇"
const DEFAULT_NOT_FOLLOW_TEXT =
  "Yah, kamu belum follow @{username} nih 😅\n\nFollow dulu ya, terus klik tombol di bawah ini lagi 👇"
const DEFAULT_GATE_BUTTON = "Udah follow ✅"
const DEFAULT_LINK_BUTTON = "Follow dulu"
const DEFAULT_BUTTON_HINT = "Kalau sudah follow, klik tombol di bawah ya 👇"

function fillUsername(text: string, username: string): string {
  return String(text).replace(/\{username\}/g, username || "")
}

async function sendGate(
  token: string,
  recipient: { id?: string; comment_id?: string },
  user: any,
  ruleId: string,
  content: any,
  variant: "first" | "retry",
  commenterId?: string,
) {
  const rawText =
    variant === "retry"
      ? content.not_follow_text || DEFAULT_NOT_FOLLOW_TEXT
      : content.gate_text || DEFAULT_GATE_TEXT
  const text = fillUsername(rawText, user.username).slice(0, 640)

  const buttons: any[] = []
  if (content.gate_show_follow_link !== false) {
    buttons.push({
      type: "web_url",
      title: String(content.gate_link_label || DEFAULT_LINK_BUTTON).slice(0, 20),
      url: `https://instagram.com/${user.username}`,
    })
  }
  buttons.push({
    type: "postback",
    title: String(content.gate_button_label || DEFAULT_GATE_BUTTON).slice(0, 20),
    payload: `UNLOCK_CONTENT_${ruleId}`,
  })

  const errInfo = (r: any) => ({
    code: r?.error?.code,
    sub: r?.error?.error_subcode,
  })

  // Balasan privat ke komentar: kirim TEKS dulu (format ini paling stabil di Meta),
  // lalu tombolnya menyusul sebagai DM biasa ke ID pengguna.
  if (recipient.comment_id && commenterId) {
    const first = await sendTextDM(token, recipient, text)
    if (!first.ok) return first
    await sleep(600)
    const hint = String(content.gate_button_hint || DEFAULT_BUTTON_HINT)
    let second = await sendButtonDM(token, { id: commenterId }, hint, buttons)
    if (!second.ok) {
      console.warn("[webhook] tombol gate gagal dikirim setelah teks:", JSON.stringify(second.error).slice(0, 200))
      second = await sendCardDM(token, { id: commenterId }, { title: hint.slice(0, 80), buttons })
    }
    return second.ok ? second : first
  }

  let result = await sendButtonDM(token, recipient, text, buttons)

  // Error sementara dari Meta (code 2 / 1 / 4 / 17): tunggu sebentar lalu coba lagi satu kali.
  // Kalau kiriman pertama ternyata sudah masuk, percobaan kedua akan ditolak 2534025 (aman).
  if (!result.ok && [1, 2, 4, 17].includes(Number(errInfo(result).code))) {
    console.warn("[webhook] error sementara dari Meta, coba kirim ulang sekali")
    await sleep(1500)
    const retry = await sendButtonDM(token, recipient, text, buttons)
    if (retry.ok || errInfo(retry).sub === 2534025) return retry.ok ? retry : result
    result = retry
  }

  // Fallback ke kartu hanya kalau formatnya yang ditolak.
  // Jangan fallback kalau komentar sudah dibalas / tidak valid (2534025) atau error sementara.
  if (!result.ok) {
    const { code, sub } = errInfo(result)
    if (sub !== 2534025 && ![1, 2, 4, 17].includes(Number(code))) {
      console.warn("[webhook] button template gagal, fallback ke kartu biasa")
      result = await sendCardDM(token, recipient, { title: text.slice(0, 80), buttons })
    }
  }
  return result
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams
  const mode = searchParams.get("hub.mode")
  const token = searchParams.get("hub.verify_token")
  const challenge = searchParams.get("hub.challenge")

  if (mode === "subscribe" && WEBHOOK_VERIFY_TOKEN && token === WEBHOOK_VERIFY_TOKEN && challenge) {
    return new NextResponse(challenge, { status: 200 })
  }
  return NextResponse.json({ error: "Invalid token" }, { status: 403 })
}

// ============================================================
// Content parsing — response_content may be object or JSON string
// ============================================================
function parseContent(raw: any) {
  if (!raw) return {}
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw)
    } catch {
      return { message: raw }
    }
  }
  return raw
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

function keywordMatches(triggerValue: string, text: string): boolean {
  if (!triggerValue) return false
  const keywords = triggerValue
    .split(",")
    .map((k: string) => k.trim())
    .filter(Boolean)

  // Wildcard "*" membalas semua komentar / DM yang masuk
  if (keywords.includes("*")) return true

  return keywords.some((k: string) => {
    try {
      return new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)
    } catch {
      return text.includes(k.toLowerCase())
    }
  })
}

// ============================================================
// Unified response sender — handles text, card, media, quick
// replies, typing indicators, and human-like delays.
// ============================================================
async function sendAutomationResponse(
  token: string,
  recipient: { id?: string; comment_id?: string },
  content: any,
  opts: { skipTyping?: boolean; userId?: string } = {},
) {
  const delaySeconds = Number(content.delay_seconds) || 0
  const useTyping = content.typing_indicator === true && recipient.id && !opts.skipTyping

  if (useTyping) await sendSenderAction(token, recipient.id!, "typing_on")
  if (delaySeconds > 0) await sleep(delaySeconds * 1000)

  const quickReplies = Array.isArray(content.quick_replies)
    ? content.quick_replies
        .filter((q: any) => q?.title)
        .map((q: any) => ({ title: q.title, payload: q.payload || `QR_${q.title.toUpperCase().replace(/\s+/g, "_")}` }))
    : undefined

  let result
  if (content.media?.url) {
    result = await sendMediaDM(token, recipient, content.media.type || "image", content.media.url)
    if (result.ok && content.message) {
      result = await sendTextDM(token, recipient, content.message, quickReplies)
    }
  } else if (content.text_buttons) {
    const tb = content.text_buttons
    const tbButtons = (tb.buttons || []).filter((b: any) => b?.title && (b.type !== "web_url" || b.url))
    if (tbButtons.length > 0 && recipient.comment_id && opts.userId) {
      // Komentar: teks dulu lewat balasan privat, tombol menyusul lewat DM biasa
      result = await sendTextDM(token, recipient, tb.text || "")
      if (result.ok) {
        await sleep(600)
        const hint = String(content.buttons_hint || "Klik tombol di bawah ya 👇")
        const second = await sendButtonDM(token, { id: opts.userId }, hint, tbButtons)
        if (!second.ok) {
          console.warn("[webhook] tombol konten gagal:", JSON.stringify(second.error).slice(0, 200))
          await sendCardDM(token, { id: opts.userId }, { title: hint.slice(0, 80), buttons: tbButtons })
        }
      }
    } else if (tbButtons.length > 0) {
      result = await sendButtonDM(token, recipient, tb.text || "", tbButtons)
    } else {
      result = await sendTextDM(token, recipient, tb.text || "", quickReplies)
    }
  } else if (content.card) {
    result = await sendCardDM(token, recipient, content.card)
  } else if (content.message) {
    result = await sendTextDM(token, recipient, content.message, quickReplies)
  } else {
    result = { ok: false, error: "empty content" }
  }

  if (useTyping) await sendSenderAction(token, recipient.id!, "typing_off")
  return result
}

function responsePreviewText(content: any): string {
  if (content.message) return content.message
  if (content.text_buttons) return content.text_buttons.text || "[Text + Button]"
  if (content.card) return `[Card] ${content.card.title}`
  if (content.media?.url) return `[${content.media.type || "media"}]`
  return "[automation]"
}

// ============================================================
// FOLLOW CHECK
// GET /{IGSID}?fields=is_user_follow_business  (token akun yang sudah login)
//   follows: true  -> sudah follow
//   follows: false -> belum follow
//   follows: null  -> Meta tidak mengizinkan / gagal dicek
// ============================================================
async function verifyFollowStatus(
  igScopedId: string,
  accessToken: string,
): Promise<{ follows: boolean | null; error?: "auth" | "transient" }> {
  try {
    const url = `https://graph.facebook.com/v26.0/${igScopedId}?fields=is_user_follow_business&access_token=${accessToken}`
    const res = await fetch(url, { signal: AbortSignal.timeout(5000), cache: "no-store" })
    const data = await res.json().catch(() => ({}))
    if (data?.error) {
      console.warn("[follow-check] error", data.error.code, data.error.message)
      return { follows: null, error: data.error.code === 190 ? "auth" : "transient" }
    }
    if (typeof data.is_user_follow_business === "boolean") {
      console.log(`[follow-check] ${igScopedId} follows=${data.is_user_follow_business}`)
      return { follows: data.is_user_follow_business }
    }
    console.warn("[follow-check] respons tanpa is_user_follow_business", JSON.stringify(data).slice(0, 200))
    return { follows: null, error: "transient" }
  } catch (e: any) {
    console.warn("[follow-check] gagal:", e?.message)
    return { follows: null, error: "transient" }
  }
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text()
    const signature = request.headers.get("x-hub-signature-256")
    if (!isValidSignature(rawBody, signature)) {
      const computed = APP_SECRET
        ? `IG:${crypto.createHmac("sha256", APP_SECRET).update(rawBody, "utf8").digest("hex").slice(0, 12)}`
        : "NONE"
      console.error(
        `[webhook] 401: ${!signature ? "no x-hub-signature-256 header" : "signature mismatch"}; ` +
          `secret configured: ${Boolean(APP_SECRET)}; received=${signature?.slice(7, 19) ?? "-"} computed=[${computed}] bodyLen=${rawBody.length}`,
      )
      if (process.env.DISABLE_WEBHOOK_SIGNATURE_CHECK === "true") {
        console.warn("[webhook] SIGNATURE CHECK BYPASSED — remove DISABLE_WEBHOOK_SIGNATURE_CHECK after debugging")
      } else {
        return NextResponse.json({ error: "Invalid signature" }, { status: 401 })
      }
    }
    const body = JSON.parse(rawBody)
    if (!body.entry) return NextResponse.json({ ok: true })
    // Ensure schema is up-to-date on every cold start (idempotent, no-op if all tables exist)
    ensureSchema().catch((e) => console.warn("[webhook] ensureSchema failed:", e?.message))
    const supabase = await getSupabaseServerClient()

    for (const entry of body.entry) {
      // Clear pure system events (echo / read / delivery) without skipping comment changes
      if (entry.messaging) {
        const isSystemEvent = entry.messaging.every(
          (event: any) => event.read || event.delivery || (event.message && event.message.is_echo),
        )
        if (isSystemEvent) {
          entry.messaging = []
        }
      }

      const webhookId = entry.id

      // ---------- User resolution: direct, payload fallback, token verify ----------
      let { data: user } = await supabase
        .from("users")
        .select("*")
        .or(`business_account_id.eq.${webhookId},page_id.eq.${webhookId}`)
        .single()

      if (!user) {
        const candidateIds = new Set<string>()
        if (entry.changes) {
          for (const change of entry.changes) {
            if (change.value?.media?.owner?.id) candidateIds.add(String(change.value.media.owner.id))
          }
        }
        if (entry.messaging) {
          for (const event of entry.messaging) {
            if (event.recipient?.id) candidateIds.add(String(event.recipient.id))
          }
        }
        for (const candidateId of candidateIds) {
          if (candidateId === webhookId) continue
          const { data: fallbackUser } = await supabase
            .from("users")
            .select("*")
            .or(`business_account_id.eq.${candidateId},page_id.eq.${candidateId}`)
            .single()
          if (fallbackUser) {
            await supabase.from("users").update({ page_id: webhookId }).eq("id", fallbackUser.id)
            user = fallbackUser
            break
          }
        }
      }

      if (!user) {
        const { data: allUsers } = await supabase.from("users").select("*")
        if (allUsers) {
          for (const candidate of allUsers) {
            if (!candidate.access_token) continue
            if (await verifyIdOwnership(candidate.access_token, webhookId)) {
              await supabase.from("users").update({ page_id: webhookId }).eq("id", candidate.id)
              user = candidate
              break
            }
          }
        }
      }

      if (!user) {
        console.log(`[webhook] ❌ Could not resolve user for ID ${webhookId}`)
        continue
      }

      const { data: automations } = await supabase
        .from("automations")
        .select("*")
        .eq("user_id", user.id)
        .eq("is_active", true)

      if (!automations?.length) continue

      // ============================================================
      //  PART A: COMMENTS
      // ============================================================
      if (entry.changes) {
        for (const change of entry.changes) {
          if (change.field !== "comments" || !change.value?.text) continue

          const commentId = change.value.id
          const commentText = change.value.text.toLowerCase().trim()
          const senderId = change.value.from.id
          const mediaId = change.value.media.id
          const parentId = change.value.parent_id || null

          if (senderId === webhookId || senderId === user.business_account_id || senderId === user.page_id) continue

          const commentAutomations = automations.filter((a: any) => a.trigger_source === "comment")

          // Priority: specific post reply-all → specific post keyword → global keyword
          let match = commentAutomations.find(
            (a: any) => a.specific_media_id === mediaId && a.trigger_type === "reply_all",
          )
          if (!match) {
            match = commentAutomations.find(
              (a: any) =>
                a.specific_media_id === mediaId &&
                a.trigger_type === "keyword" &&
                keywordMatches(a.trigger_value, commentText),
            )
          }
          if (!match) {
            match = commentAutomations.find(
              (a: any) =>
                !a.specific_media_id &&
                a.trigger_type === "keyword" &&
                keywordMatches(a.trigger_value, commentText),
            )
          }
          if (!match) continue

          const content = parseContent(match.response_content)

          // Skip nested replies unless user opted in
          if (parentId && content.include_replies !== true) continue

          console.log(`[webhook] ✅ Comment match: "${match.name}"`)

          // reply_mode: 'both' (default) | 'dm_only' | 'public_only'
          const replyMode = content.reply_mode || "both"

          const getPublicReply = (): string => {
            const pool: string[] =
              Array.isArray(content.public_replies) && content.public_replies.filter(Boolean).length > 0
                ? content.public_replies.filter(Boolean)
                : DEFAULT_PUBLIC_REPLIES
            return pickRandom(pool)
          }

          if (replyMode !== "dm_only") {
            await replyToComment(user.access_token, commentId, getPublicReply())
          }

          if (replyMode === "public_only") continue

          // ===== FOLLOW GATE UNTUK KOMENTAR =====
          // Sudah follow (terverifikasi)  -> langsung kirim konten
          // Belum follow / tidak bisa dicek -> kirim pesan "follow dulu" + tombol
          if (content.check_follow === true) {
            const followResult = await verifyFollowStatus(senderId, user.access_token)
            if (followResult.follows === true) {
              console.log(`[webhook] ✅ Komentar: @${senderId} sudah follow — kirim konten`)
              await sendAutomationResponse(user.access_token, { comment_id: commentId }, content, {
                skipTyping: true,
                userId: senderId,
              })
            } else {
              console.log(
                `[webhook] 🔒 Komentar: @${senderId} follow=${followResult.follows} — kirim pesan follow dulu + tombol`,
              )
              const gate = await sendGate(user.access_token, { comment_id: commentId }, user, match.id, content, "first", senderId)
              if (!gate.ok) console.error("[webhook] gagal kirim gate:", JSON.stringify(gate.error).slice(0, 300))
            }
          } else {
            await sendAutomationResponse(user.access_token, { comment_id: commentId }, content, {
              skipTyping: true,
              userId: senderId,
            })
          }
        }
      }

      // ============================================================
      //  PART A.5: STORY AUTOMATIONS (mention / reaction / reply)
      // ============================================================
      if (entry.messaging) {
        for (const event of entry.messaging) {
          const senderId = event.sender.id
          const recipientId = event.recipient.id
          if (event.read || event.delivery || event.message?.is_echo || senderId === recipientId) continue

          const storyAutomations = automations.filter((a: any) => a.trigger_source === "story")
          if (storyAutomations.length === 0) continue

          let match = null
          let storyMediaId: string | null = null

          if (event.message?.attachments?.[0]?.type === "story_mention") {
            storyMediaId = event.message.attachments[0].payload?.url || null
            match = storyAutomations.find(
              (a: any) => a.trigger_type === "mention" && (!a.specific_media_id || a.specific_media_id === storyMediaId),
            )
          } else if (event.reaction) {
            const reactionEmoji = event.reaction.emoji
            storyMediaId = event.reaction.mid || null
            match = storyAutomations.find((a: any) => {
              if (a.trigger_type !== "reaction") return false
              if (a.specific_media_id && a.specific_media_id !== storyMediaId) return false
              const triggers = a.trigger_value?.split(",").map((t: string) => t.trim()) || []
              if (triggers.length > 0 && triggers[0] !== "ALL" && triggers[0] !== "ALL_REACTIONS" && triggers[0] !== "") {
                return triggers.includes(reactionEmoji)
              }
              return true
            })
          } else if (event.message?.reply_to?.story) {
            const messageText = event.message.text || ""
            storyMediaId = event.message.reply_to.story.id || null
            match = storyAutomations.find((a: any) => {
              if (a.trigger_type !== "reply") return false
              if (a.specific_media_id && a.specific_media_id !== storyMediaId) return false
              const triggers = a.trigger_value?.split(",").map((t: string) => t.trim()) || []
              if (
                triggers.length > 0 &&
                triggers[0] !== "ALL" &&
                triggers[0] !== "ALL_MENTIONS" &&
                triggers[0] !== ""
              ) {
                return keywordMatches(a.trigger_value, messageText)
              }
              return true
            })
          }

          if (match) {
            console.log(`[webhook] ✨ Story match: "${match.name}"`)
            const content = parseContent(match.response_content)

            if (content.check_follow === true) {
              const followResult = await verifyFollowStatus(senderId, user.access_token)
              if (followResult.follows === true) {
                await sendAutomationResponse(user.access_token, { id: senderId }, content)
              } else {
                await sendGate(user.access_token, { id: senderId }, user, match.id, content, "first")
              }
            } else {
              await sendAutomationResponse(user.access_token, { id: senderId }, content)
            }
          }
        }
      }

      // ============================================================
      //  PART B: DIRECT MESSAGES (termasuk klik tombol "Udah follow")
      // ============================================================
      if (entry.messaging) {
        for (const event of entry.messaging) {
          if (event.read || event.delivery || event.reaction || event.message?.is_echo) continue

          const senderId = event.sender.id
          if (senderId === webhookId || senderId === user.business_account_id || senderId === user.page_id) continue

          let triggerType = ""
          let triggerValue = ""

          if (event.message?.quick_reply?.payload) {
            triggerType = "postback"
            triggerValue = event.message.quick_reply.payload
          } else if (event.message?.text) {
            triggerType = "keyword"
            triggerValue = event.message.text.toLowerCase().trim()
          } else if (event.postback?.payload) {
            triggerType = "postback"
            triggerValue = event.postback.payload
          } else {
            continue
          }

          console.log(`[webhook] 📩 DM from ${senderId}: "${triggerValue}"`)

          const incomingSaved = (async () => {
            let conv = null
            try {
              const { data: existing } = await supabase
                .from("conversations")
                .select("id")
                .eq("user_id", user.id)
                .eq("recipient_id", senderId)
                .single()

              if (!existing) {
                let realUsername = `cnt_${senderId.slice(0, 5)}...`
                const profile = await fetchProfile(user.access_token, senderId)
                if (profile?.username) realUsername = profile.username

                const { data: newConv } = await supabase
                  .from("conversations")
                  .insert({
                    user_id: user.id,
                    recipient_id: senderId,
                    recipient_username: realUsername,
                    last_message_at: new Date().toISOString(),
                  })
                  .select("id")
                  .single()
                conv = newConv
              } else {
                conv = existing
                await supabase
                  .from("conversations")
                  .update({ last_message_at: new Date().toISOString() })
                  .eq("id", existing.id)
              }

              if (conv) {
                await supabase.from("messages").insert({
                  id: event.message?.mid || `mid_${Date.now()}_${Math.random()}`,
                  conversation_id: conv.id,
                  user_id: user.id,
                  sender_id: senderId,
                  sender_username: "User",
                  content: triggerValue,
                  is_from_instagram: true,
                })
              }
            } catch (err) {
              console.error("[webhook] Failed to save incoming message", err)
            }
            return conv
          })()

          // Simpan pesan keluar ke inbox
          const saveOutgoing = async (result: any, text: string) => {
            const conv = await incomingSaved
            if (result?.ok && conv) {
              try {
                await supabase.from("messages").insert({
                  id: `mid_reply_${Date.now()}_${Math.random()}`,
                  conversation_id: conv.id,
                  user_id: user.id,
                  sender_id: user.business_account_id,
                  sender_username: user.username,
                  content: text,
                  is_from_instagram: false,
                })
              } catch (e) {
                console.error("[webhook] Failed to save outgoing message", e)
              }
            }
          }

          try {
            const dmAutomations = automations.filter((a: any) => a.trigger_source === "dm" || !a.trigger_source)
            let match = null

            const isUnlockEvent = triggerType === "postback" && triggerValue.startsWith("UNLOCK_CONTENT_")

            if (triggerType === "postback") {
              if (isUnlockEvent) {
                const ruleId = triggerValue.replace("UNLOCK_CONTENT_", "")
                match = automations.find((a) => a.id === ruleId)
              } else if (triggerValue.startsWith("ICE_BREAKER_")) {
                const iceBreakerId = triggerValue.replace("ICE_BREAKER_", "")
                const { data: ib } = await supabase
                  .from("ice_breakers")
                  .select("*")
                  .eq("id", iceBreakerId)
                  .eq("user_id", user.id)
                  .single()
                if (ib) {
                  match = { name: "Ice Breaker: " + ib.question, response_content: { message: ib.response } }
                }
              } else {
                match = automations.find((a) => a.trigger_type === "postback" && a.trigger_value === triggerValue)
                if (!match) {
                  match = dmAutomations.find(
                    (a) => a.trigger_type === "keyword" && keywordMatches(a.trigger_value, triggerValue.toLowerCase()),
                  )
                }
              }
            } else {
              match = dmAutomations.find(
                (a) => a.trigger_type === "keyword" && keywordMatches(a.trigger_value, triggerValue),
              )
            }

            if (!match) {
              if (user.groq_auto_reply_enabled && triggerType !== "postback") {
                console.log(`[webhook] 🤖 No rule match — trying AI auto-reply for DM from ${senderId}`)
                await sendSenderAction(user.access_token, senderId, "mark_seen")
                const conv = await incomingSaved
                const { data: recentMessages } = conv
                  ? await supabase
                      .from("messages")
                      .select("content, is_from_instagram")
                      .eq("conversation_id", conv.id)
                      .order("created_at", { ascending: false })
                      .limit(10)
                  : { data: [] }
                const history = (recentMessages || []).reverse().map((message: any) => ({
                  role: message.is_from_instagram ? ("user" as const) : ("assistant" as const),
                  content: message.content,
                }))
                const aiReply = await generateAIReply(triggerValue, user.ai_context || "", history, user.groq_api_key, user.ai_base_url, user.ai_model)
                if (aiReply) {
                  await sendSenderAction(user.access_token, senderId, "typing_on")
                  const result = await sendTextDM(user.access_token, { id: senderId }, aiReply)
                  await saveOutgoing(result, aiReply)
                }
              }
              continue
            }

            console.log(`[webhook] ✅ DM match: "${match.name}"`)
            const content = parseContent(match.response_content)

            if (content.mark_seen !== false) {
              await sendSenderAction(user.access_token, senderId, "mark_seen")
            }

            // ---------- Follow gate ----------
            if (content.check_follow === true) {
              const followResult = await verifyFollowStatus(senderId, user.access_token)

              if (isUnlockEvent) {
                // User menekan tombol "Udah follow"
                if (followResult.follows === false) {
                  console.log(`[webhook] ❌ Unlock ditolak: @${senderId} belum follow`)
                  const result = await sendGate(user.access_token, { id: senderId }, user, match.id, content, "retry")
                  await saveOutgoing(result, "[Belum follow — pesan follow dikirim ulang]")
                } else {
                  if (followResult.follows === null) {
                    console.warn(`[webhook] ⚠️ Follow tidak bisa dicek untuk ${senderId}; konten tetap dikirim`)
                  } else {
                    console.log(`[webhook] ✅ Unlock berhasil untuk @${senderId}`)
                  }
                  const result = await sendAutomationResponse(user.access_token, { id: senderId }, content)
                  await saveOutgoing(result, responsePreviewText(content))
                }
              } else {
                // Pemicu DM biasa (bukan tombol)
                if (followResult.follows === true) {
                  const result = await sendAutomationResponse(user.access_token, { id: senderId }, content)
                  await saveOutgoing(result, responsePreviewText(content))
                } else {
                  const result = await sendGate(user.access_token, { id: senderId }, user, match.id, content, "first")
                  await saveOutgoing(result, "[Pesan follow dulu + tombol]")
                }
              }
            } else {
              // Tanpa pengecekan follow
              const result = await sendAutomationResponse(user.access_token, { id: senderId }, content)
              await saveOutgoing(result, responsePreviewText(content))
            }
          } finally {
            await incomingSaved
          }
        }
      }
    }
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error("[webhook] Error", error)
    return NextResponse.json({ ok: true })
  }
}
