# Install Dimbledime at home

This sets up Dimbledime on one computer. Phones and tablets on your home Wi-Fi can then open it in a browser.

Allow about an hour. Most of that is waiting for downloads. If a step goes wrong, [an AI assistant can help](use-ai.md).

## Before you start

You need a computer with at least 8 GB of memory that can stay on:

- **Windows:** Windows 11 with current updates. Windows Home generally works, but Docker's official list names only the Pro, Education and Enterprise editions.
- **Mac:** one of the three newest versions of macOS.

A Linux computer works too. Install Docker Engine with Compose, then start at step 2.

## 1. Install Docker Desktop

Docker Desktop is the program that runs Dimbledime. It's free for personal use.

1. Go to [Docker's download page for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) or [for Mac](https://docs.docker.com/desktop/setup/install/mac-install/).
   - On a Mac, open **Apple menu > About This Mac** first. If it says **Chip: Apple**, choose Apple silicon. If it says **Intel**, choose Intel.
2. Download it, open the file and follow the steps. Keep the choices it suggests. Restart if it asks.
3. Open **Docker Desktop** and accept the terms. You can skip creating an account.
4. In Docker Desktop, open **Settings > General** and turn on **Start Docker Desktop when you sign in to your computer**. It's off unless you change it.

**You're done when** Docker Desktop is open and says it's running.

## 2. Download Dimbledime

1. Open [the newest release](https://github.com/jaggster74/dimbledime/releases/latest). Under **Assets**, choose **Source code (zip)**.
2. Unzip it. On Windows, right-click the file and choose **Extract All**.
3. Move the unzipped folder somewhere you'll find it again, such as Documents.
4. Open the folder until you can see a file called `compose.yml`. Some computers put a folder inside a folder.

## 3. Open a terminal in that folder

- **Windows:** right-click an empty part of the folder and choose **Open in Terminal**.
- **Mac:** open **Terminal**, type `cd` and a space, drag the folder onto the window, and press Return.

To check you're in the right place, type this and press Enter:

```
ls compose.yml
```

**You're done when** it shows `compose.yml` and no error.

## 4. Set your time zone

1. Make your settings file. Paste the line for your computer:

   Windows:

   ```
   Copy-Item .env.example .env
   ```

   Mac or Linux:

   ```
   cp .env.example .env
   ```

2. Open it:

   Windows:

   ```
   notepad .env
   ```

   Mac:

   ```
   open -e .env
   ```

3. Find the line that starts with `TZ=` and change it to your time zone. This makes allowances arrive on the right day.

   | Where you live | Use |
   | --- | --- |
   | US Eastern | `TZ=America/New_York` |
   | US Central | `TZ=America/Chicago` |
   | US Mountain | `TZ=America/Denver` |
   | Arizona | `TZ=America/Phoenix` |
   | US Pacific | `TZ=America/Los_Angeles` |
   | UK | `TZ=Europe/London` |

   Somewhere else? Ask an AI assistant: "What is the IANA time zone name for my city?"

4. Leave everything else alone. Save and close.

## 5. Start it

Paste this and press Enter:

```
docker compose up -d
```

The first time takes a few minutes while it downloads. **You're done when** it says `Started`. If it says it can't download the image, it builds its own, which takes a little longer.

## 6. Get your setup code

```
docker compose logs dimbledime
```

Look for **First-time setup code**. Only someone with this code can create the first parent account, so don't share it or put it in a screenshot. If you see more than one, use the last one.

## 7. Create your account

On the same computer, open this address in a browser:

```
http://localhost:8420
```

<img src="images/setup.png" alt="The first-time setup screen" width="320">

Type the setup code, your first name, a username and a password of at least 10 characters. Save the password somewhere safe, such as a password manager.

**You're done when** you see the Dimbledime home screen.

## 8. Open it on phones

1. Find your computer's address on your home network:
   - **Windows:** paste `ipconfig` in the terminal and look for **IPv4 Address**. If there's more than one, use the one under Wi-Fi or Ethernet.
   - **Mac:** open **System Settings > Wi-Fi**, choose **Details** beside your network, and look for **IP address**.
2. On a phone using the same Wi-Fi, open `http://`, then that address, then `:8420`. For example, `http://YOUR-COMPUTER-ADDRESS:8420`.
3. If Windows asks whether to allow Docker through the firewall, allow it on **private** networks only.

Save the page as a bookmark. Your router may change the computer's address now and then. If the bookmark stops working, look it up again.

## Good to know

- **The computer must be on and awake** for the app to work. If it was off on payday, the allowance is added when it starts again.
- **This setup is for your home Wi-Fi only.** Passwords aren't scrambled on their way across it, so don't use it on Wi-Fi you share with strangers.
- **Never "open a port" or set up "port forwarding" on your router** to reach it from outside. [There's a safer way](anywhere.md).
- Phones can't install it as an app this way. The [away-from-home setup](anywhere.md) allows that too.

Next: **[Use it with your family](family-guide.md)**
