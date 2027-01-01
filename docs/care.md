# Look after Dimbledime

Run every command on this page in a terminal opened in your Dimbledime folder, as you did in [step 3 of the install](install.md#3-open-a-terminal-in-that-folder).

## Back up

Dimbledime saves a copy of its records once a day and keeps the last seven. They're on the same computer, so if it breaks, they're gone too. Keep a copy somewhere else, and make a new one about once a month.

1. Sign in as a parent, open **Settings** and tap **Downloads and backup**.
2. Beside **Full backup**, choose **Download**, then type your password.
3. Move the file to another device, a USB stick or a private cloud folder.

Keep backups private, because they hold your family's records.

**The daily copies.** If you can't sign in, or want one from a few days ago, this command copies all seven into a **my-backups** folder inside your Dimbledime folder:

```
docker compose cp dimbledime:/data/snapshots/. ./my-backups
```

**If Home says the daily copy isn't working,** download a full backup first. Then free up space on the computer that runs Dimbledime, and restart the app with `docker compose restart`. If the warning is still there a few minutes later, [get help](use-ai.md).

## Get a spreadsheet

In **Settings > Downloads and backup**, choose **Download** beside **Spreadsheet**. It lists every entry for every child, with the balance after each one, and opens in Excel or Google Sheets. Children can download their own, in **Settings**.

A spreadsheet can't be used to restore the app, because it leaves out chores, goals, sign-ins and settings. Use a full backup for that.

## Restore a backup

This replaces what's in the app now with what was in the backup. Anything added since then is lost.

1. Put the backup in a folder named **my-backups** inside your Dimbledime folder. Note its name, such as `dimbledime-2027-01-15.db`.
2. Stop the app:

   ```
   docker compose stop
   ```

3. Change the name in this command to match your file, then run it:

   ```
   docker compose run --rm --no-deps -v "${PWD}/my-backups:/backup:ro" --entrypoint sh dimbledime -c "cd /data && cp /backup/dimbledime-2027-01-15.db restored.db && mv dimbledime.db before-restore.db && rm -f dimbledime.db-wal dimbledime.db-shm && mv restored.db dimbledime.db && echo Restored"
   ```

4. If it says `Restored`, start the app and check the jars:

   ```
   docker compose up -d
   ```

After a restore, everyone signs in again.

If it doesn't say `Restored`, stop and [get help](use-ai.md). The records from just before the restore are kept inside the app as `before-restore.db`, until the next restore.

## Update

1. Let everyone know. In **Settings**, under **Note to the family**, post something like "Updating at 8 PM." Nothing can be changed while the app is down, and it says so.
2. [Back up](#back-up).
3. Download [the newest release](https://github.com/jaggster74/dimbledime/releases/latest) and unzip it into a **new** folder.
4. Copy your `.env` file from the old folder to the new one. On a Mac, press Command+Shift+Period to see it.
5. Open a terminal in the new folder and run:

   ```
   docker compose up -d
   ```

6. Check the jars, and remove the note. Your records carry over, because Docker keeps them outside the folder.
7. Once you're happy, delete the old folder. If it has a **my-backups** folder, move that to the new one first.

## Once a month

- Download a full backup and keep it on another device.
- Install updates for Docker Desktop and your computer.
- Check for a new version of Dimbledime. The [revision history](../CHANGELOG.md) says what changed.

## Forgotten password

- **A child's PIN:** a parent can choose **Settings > Edit** beside the child and set a new one.
- **A parent's password:** run this, with their username at the end:

  ```
  docker compose exec dimbledime node src/reset-password.js USERNAME
  ```

  It prints a new password. Sign in with it, then change it in **Settings**.

Both also unlock an account that had too many wrong tries.

## Fix a problem

Start with these three checks:

1. Is the computer on, and is Docker Desktop running?
2. Run `docker compose ps`. It should say `healthy`.
3. If it doesn't, run `docker compose up -d` and wait a minute.

| What you see | What to try |
| --- | --- |
| "Cannot connect to the Docker daemon" | Open Docker Desktop and wait until it says it's running. |
| "no configuration file provided" | Your terminal is in the wrong folder. Open it in the folder that has `compose.yml`. |
| "Set DATA_PATH in .env" | Your `.env` file is missing. Repeat [step 4 of the install](install.md#4-set-your-time-zone). On Windows, check it isn't named `.env.txt`. |
| "port is already allocated" | Another program is using that port. In `.env`, change `HOST_PORT=8420` to `HOST_PORT=8425`, start again, and use `8425` in the address. |
| It works on the computer but not on phones | Check the phone is on the same Wi-Fi and not a guest network. Then [look up the computer's address](install.md#8-open-it-on-phones) again. |
| The app looks the same after an update | Close the app completely and open it again. Coming from a version before 0.6.1, also clear **Cached images and files** in your browser. You can leave cookies alone. Then check the version at the bottom of **Settings**. |
| "Can't reach Dimbledime" or "being updated or is off right now" in the app | The computer is off, asleep or offline, or Dimbledime is stopped. The app reconnects by itself. |
| Too many tries | Wait 15 minutes, or longer if it keeps happening. Setting a new password also unlocks it. |

Still stuck? [Ask an AI assistant](use-ai.md) and give it the message you see. You can also [send a question](https://docs.google.com/forms/d/e/1FAIpQLScJDmNFfGXT0JyIJRpKBih8eh6hMg5JcSNaFqvTfK7HEzeC9Q/viewform) with a short private Google Form that needs no account, but replies aren't guaranteed.

## Turn it off for good

To stop the app and keep your records:

```
docker compose down
```

**Don't add `-v` to that command.** It deletes every record permanently.
