import { type NextRequest, NextResponse } from "next/server"

export async function GET(request: NextRequest) {
  const appId = process.env.NEXT_PUBLIC_INSTAGRAM_APP_ID
  const redirectUri = process.env.NEXT_PUBLIC_INSTAGRAM_REDIRECT_URI
  const configId =
    process.env.NEXT_PUBLIC_INSTAGRAM_CONFIG_ID || "2987540034960717"

  if (!appId || !redirectUri) {
    return NextResponse.json(
      { error: "Missing Instagram App ID or Redirect URI" },
      { status: 500 },
    )
  }

  const params = new URLSearchParams({
    client_id: appId,
    redirect_uri: redirectUri,
    config_id: configId,
    response_type: "code",
    override_default_response_type: "true",
  })

  const loginUrl = `https://www.facebook.com/v26.0/dialog/oauth?${params.toString()}`

  return NextResponse.redirect(loginUrl)
}
