import { type NextRequest, NextResponse } from "next/server"
import { getSupabaseServerClient } from "@/lib/supabase-server"

const GRAPH = "https://graph.facebook.com/v26.0"

export async function GET(request: NextRequest) {
  try {
    const userId = request.nextUrl.searchParams.get("userId")

    if (!userId) {
      return NextResponse.json(
        { error: "Missing userId" },
        { status: 400 },
      )
    }

    const supabase = await getSupabaseServerClient()

    // business_account_id is a Postgres bigint. Over PostgREST that comes
    // back as a JSON number, and Instagram/Facebook ids are 17 digits —
    // past what a JS number can hold exactly — so it must be cast to
    // text here, or some ids get silently rounded to a different id.
    const { data: user, error: userError } = await supabase
      .from("users")
      .select("access_token, business_account_id::text")
      .eq("id", userId)
      .single()

    if (userError || !user?.access_token || !user?.business_account_id) {
      return NextResponse.json(
        { error: "Instagram not connected" },
        { status: 401 },
      )
    }

    const url = new URL(
      `${GRAPH}/${user.business_account_id}/media`,
    )

    url.searchParams.set(
      "fields",
      "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp",
    )
    url.searchParams.set("limit", "24")
    url.searchParams.set("access_token", user.access_token)

    const response = await fetch(url.toString(), {
      cache: "no-store",
    })

    const data = await response.json()

    if (!response.ok || data.error) {
      console.error("[Instagram Media] Graph API error:", {
        message: data.error?.message,
        code: data.error?.code,
      })

      if (data.error?.code === 190) {
        return NextResponse.json(
          { error: "Session expired. Please reconnect Instagram." },
          { status: 401 },
        )
      }

      return NextResponse.json(
        { error: data.error?.message || "Unable to fetch Instagram media" },
        { status: response.status || 500 },
      )
    }

    const normalized = (data.data || [])
      .map((media: any) => ({
        ...media,
        image_url: media.thumbnail_url || media.media_url || null,
      }))
      .filter(
        (media: any) =>
          typeof media.image_url === "string" &&
          media.image_url.length > 0,
      )

    return NextResponse.json({ data: normalized })
  } catch (error) {
    console.error("[Instagram Media] Server error:", error)

    return NextResponse.json(
      { error: "Server error" },
      { status: 500 },
    )
  }
}
