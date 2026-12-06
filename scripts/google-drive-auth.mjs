// One-time helper: obtain a Google Drive refresh token for the account that
// should own application docs (hsconnexus@gmail.com).
//
//   GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... node scripts/google-drive-auth.mjs
//
// The OAuth client must be a "Web application" client with
// http://localhost:53682/callback as an authorized redirect URI. Sign in as
// hsconnexus@gmail.com when Google asks. The refresh token is printed to this
// terminal only; put it in Vercel as GOOGLE_DRIVE_REFRESH_TOKEN. Never commit it.
import http from "node:http"
import { randomBytes } from "node:crypto"

const clientId = process.env.GOOGLE_CLIENT_ID
const clientSecret = process.env.GOOGLE_CLIENT_SECRET
if (!clientId || !clientSecret) {
    console.error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the environment first.")
    process.exit(1)
}

const PORT = 53682
const redirectUri = `http://localhost:${PORT}/callback`
const state = randomBytes(16).toString("hex")

const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth")
authUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/drive.file",
    access_type: "offline",
    prompt: "consent",
    state,
}).toString()

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${PORT}`)
    if (url.pathname !== "/callback") {
        res.writeHead(404).end()
        return
    }
    const code = url.searchParams.get("code")
    if (url.searchParams.get("state") !== state || !code) {
        res.writeHead(400, { "Content-Type": "text/plain" }).end("Invalid or missing code/state.")
        console.error("Callback had a bad state or no code.")
        server.close()
        process.exit(1)
    }
    try {
        const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                code,
                client_id: clientId,
                client_secret: clientSecret,
                redirect_uri: redirectUri,
                grant_type: "authorization_code",
            }),
        })
        const json = await tokenRes.json()
        if (!tokenRes.ok || !json.refresh_token) {
            res.writeHead(500, { "Content-Type": "text/plain" }).end("Token exchange failed. See the terminal.")
            console.error("Token exchange failed:", json.error_description ?? json.error ?? tokenRes.status)
            if (tokenRes.ok) console.error("No refresh token returned. Revoke the app at myaccount.google.com/permissions and retry.")
            server.close()
            process.exit(1)
        }
        res.writeHead(200, { "Content-Type": "text/plain" }).end("Done. You can close this tab and return to the terminal.")
        console.log("\nRefresh token (keep secret):\n")
        console.log(json.refresh_token)
        console.log("\nAdd it in Vercel (Project > Settings > Environment Variables) as GOOGLE_DRIVE_REFRESH_TOKEN,")
        console.log("alongside GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then redeploy.")
        server.close()
    } catch (err) {
        res.writeHead(500, { "Content-Type": "text/plain" }).end("Token exchange failed.")
        console.error("Token exchange failed:", err instanceof Error ? err.message : err)
        server.close()
        process.exit(1)
    }
})

server.listen(PORT, "127.0.0.1", () => {
    console.log("Open this URL in a browser and sign in as the Google account that should own the docs:\n")
    console.log(authUrl.toString())
    console.log(`\nWaiting for the callback on ${redirectUri} ...`)
})
