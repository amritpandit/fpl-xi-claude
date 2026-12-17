# Put FPL XI online (about 10 minutes, no coding)

You need two things: a free Cloudflare account and the file **worker.js** from this folder.
Cloudflare will give you a web address that opens on your Android phone like an app.

## Steps (best done on a computer)

1. Go to **cloudflare.com** and create a free account (email and password).
2. In the Cloudflare dashboard, open **Workers & Pages**, then choose **Create** and **Create Worker**
   (if you see a "Hello World" option, pick that). Give it a name such as `fpl-xi`, then press **Deploy**.
3. Press **Edit code**. Select everything in the editor and delete it.
4. Open **worker.js** in Notepad (or any text editor), select all, copy, and paste it into the Cloudflare editor.
5. Press **Deploy** again. Cloudflare shows your address, which looks like `https://fpl-xi.yourname.workers.dev`.

Button names in Cloudflare change from time to time, so a label may differ slightly. The idea is always the same:
create a Worker, replace its code with the contents of worker.js, and deploy.

## On your Android phone

1. Open your address in **Chrome**.
2. Tap the menu (three dots) and choose **Install app** (or **Add to Home screen**).
3. Open FPL XI, tap the gear, and enter your FPL team id. It is the number in the address when you open the
   Points page on the FPL website: `fantasy.premierleague.com/entry/1234567/event/1`.

## If something goes wrong

| What you see | What to do |
|---|---|
| "FPL refused the request (403)" | FPL sometimes blocks a server for a while. Wait a few minutes and tap Try again. If it never works, tell me and I will set it up on another host. |
| "The FPL game may be updating" | FPL goes offline briefly around deadlines and after matches. Try again in a few minutes. |
| "Could not load the optimiser" | Check your internet connection and reload. |
| Old screens after an update | Close the app completely and open it again. |

## Good to know

- Anyone with your address can open the site, so keep it to yourself and friends. The free Cloudflare plan allows 100,000 requests a day, which is far more than you need.
- To update later, repeat steps 3 to 5 with the new worker.js.
- Your team id and settings stay on your phone only.
