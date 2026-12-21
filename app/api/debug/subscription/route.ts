import { NextResponse } from "next/server"
import { getSupabaseServerClient } from "@/lib/supabase-server"

const GRAPH_VERSION = "v26.0"
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`

// TEMPORARY diagnostic route. Checks whether Meta actually has our app
// subscribed to each connected Instagram account's webhook events, and
// what scopes the stored page access token currently carries. Does NOT
// return any token value. Delete this file once debugging is done.
export async function GET() {
  const supabase = await getSupabaseServerClient()
  const { data: users, error } = await supabase
    .from("users")
    .select("id::text, username, access_token, page_id")

  if (error || !users) {
    return NextResponse.json({ error: error?.message || "no users" }, { status: 500 })
  }

  const results = []

  for (const user of users as any[]) {
    const entry: Record<string, any> = { username: user.username, id: user.id }

    try {
      const subUrl = new URL(`${GRAPH}/${user.id}/subscribed_apps`)
      subUrl.searchParams.set("access_token", user.access_token)
      const subRes = await fetch(subUrl.toString(), { cache: "no-store" })
      entry.subscribed_apps = await subRes.json()
    } catch (e: any) {
      entry.subscribed_apps_error = e?.message
    }

    try {
      const debugUrl = new URL(`${GRAPH}/debug_token`)
      debugUrl.searchParams.set("input_token", user.access_token)
      debugUrl.searchParams.set("access_token", user.access_token)
      const debugRes = await fetch(debugUrl.toString(), { cache: "no-store" })
      const debugData = await debugRes.json()
      entry.token_scopes = debugData?.data?.scopes || debugData
    } catch (e: any) {
      entry.token_debug_error = e?.message
    }

    results.push(entry)
  }

  return NextResponse.json({ results })
}
