# Use Dimbledime away from home

Do this only after the [home setup](install.md) works. It's a harder step, and a good time to [use an AI assistant](use-ai.md).

It also gives you a secure `https://` address, which phones need before they can install Dimbledime like an app.

**Never use port forwarding on your router.** Use one of these instead:

| | Tailscale | Cloudflare |
| --- | --- | --- |
| Best for | Most families | People comfortable with websites and domains |
| How it works | A private network that only your devices can join | A web address with a sign-in page in front |
| You need | A free account, and the Tailscale app on every device | Your own domain name, which costs money each year |
| Kids do | Leave the Tailscale app turned on | Sign in with an emailed code, about once a month |
| Difficulty | Medium | Hard |

Back up first. See [Look after it](care.md#back-up).

## Tailscale

Tailscale's free plan is for personal use, with a limit on how many people can join. Check [their pricing page](https://tailscale.com/pricing) first.

1. Create an account at [tailscale.com](https://tailscale.com) and install Tailscale on the computer that runs Dimbledime.
2. Install the Tailscale app on each phone and tablet, and sign each one in to your Tailscale network.
3. On the computer, open a terminal and run:

   ```
   tailscale serve --bg --https=443 8420
   ```

   If it asks you to turn on HTTPS, open the link it shows and agree. Your computer's Tailscale name then appears in a public list of certificates, so give the computer a name you don't mind strangers seeing.

4. It shows an address that starts with `https://` and ends in `ts.net`. Copy it.
5. Open your `.env` file and change these lines, using your own address:

   ```
   BIND_ADDRESS=127.0.0.1
   PUBLIC_URL=https://THE-ADDRESS-TAILSCALE-SHOWED-YOU
   CLIENT_IP_HEADER=X-Forwarded-For
   ```

6. Open a terminal in your Dimbledime folder and run:

   ```
   docker compose up -d --build
   ```

7. Open that address on a phone with Wi-Fi turned off.

**You're done when** you can sign in from that phone. From now on, everyone uses this address, even at home. The old `localhost` address no longer lets you sign in.

To undo it, run `tailscale serve reset`, put the three lines back as they were in `.env.example`, and run step 6 again. The reset removes anything else you share with Tailscale Serve too.

## Cloudflare

This puts Dimbledime on the internet, behind Cloudflare's sign-in page. **The order matters: the lock goes on before the door exists.** Cloudflare changes its menus now and then, so names may differ a little.

You need a domain name that's already set up in Cloudflare.

### 1. Put the lock on

1. In the Cloudflare dashboard, open **Zero Trust > Integrations > Identity providers**. If **One-time PIN** isn't listed, add it. This sends sign-in codes by email.
2. Go to **Zero Trust > Access controls > Applications**, choose **Create new application**, then **Self-hosted and private**, then **Add public hostname**.
3. Enter the address you'll use, such as `jars` at your domain. Leave the path empty. Use one word before your domain.
4. Add a policy with the action **Allow** and the selector **Emails**. List each family member's email address. Don't choose "Everyone".
5. Select **One-time PIN**, set the session to one month, and create it.

### 2. Make the tunnel

1. Go to **Networking > Tunnels** and create a tunnel. Don't add an address to it yet.
2. Cloudflare shows a command. Don't run it. The long code in it that starts with `eyJ` is your **tunnel token**. Treat it like a password: never put it in a chat, an email or a screenshot.

### 3. Connect Dimbledime

1. Find the newest numbered version on [cloudflared's page](https://hub.docker.com/r/cloudflare/cloudflared/tags). It looks like a date.
2. Open `.env` and set these. Remove the `#` in front of `COMPOSE_FILE`:

   ```
   PUBLIC_URL=https://YOUR-ADDRESS
   COMPOSE_FILE=compose.yml:compose.cloudflare.yml
   CLOUDFLARED_IMAGE=cloudflare/cloudflared:THE-VERSION
   TUNNEL_TOKEN=YOUR-TOKEN
   ```

   **On Windows,** use a semicolon instead: `COMPOSE_FILE=compose.yml;compose.cloudflare.yml`

3. In your Dimbledime folder, run:

   ```
   docker compose up -d --build
   docker compose ps
   ```

   Both `dimbledime` and `dimbledime-cloudflared` should be running. The list must not show `->` beside either one. If it does, `COMPOSE_FILE` isn't set correctly.

### 4. Open the door

1. In the tunnel's **Routes** tab, choose **Add route**, then **Published application**.
2. Enter the same address as in part 1. For the service, enter `http://dimbledime:8420`.
3. **Before you save,** open **Additional application settings**, turn on **Protect with Access**, and choose your application. If you can't find it, don't save. Ask for help first.
4. Save.

### 5. Check the lock

Open your address in a private browser window. **You must see Cloudflare's sign-in page, not Dimbledime's.** If you see Dimbledime first, run this at once, then ask for help:

```
docker compose stop cloudflared
```

Also try an email address that isn't on your list. It should never receive a code that works.

## Install it on a phone

Open your `https://` address and sign in first.

- **Android:** in Chrome, open the **⋮** menu and choose **Install app** or **Add to Home screen**.
- **iPhone or iPad:** in Safari, tap **Share**, then **Add to Home Screen**.

When Cloudflare's sign-in runs out, the app sends you back to its sign-in page. If a **Sign in again** button appears, tap it.
