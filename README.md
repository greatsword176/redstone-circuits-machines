# Redstone Log

A website for recording Minecraft redstone circuits and machines with screenshots, videos and notes. It runs free on GitHub Pages.

## Set it up (once)

1. On GitHub, make a new **public** repository called `redstone-log`.
2. On the new repository's page, choose **uploading an existing file**. Drag in everything from inside this folder, including the `fonts` folder, and choose **Commit changes**.
3. Go to **Settings > Pages**. Under **Branch**, pick `main` and `/ (root)`, then **Save**.
4. Wait a minute or two, then open `https://YOUR-NAME.github.io/redstone-log/`.
5. On the site, choose **Owner sign-in** and follow the steps to connect it to GitHub with a key. The **Add a circuit or machine** button then appears.

## Add a circuit or machine

Choose **Add a circuit or machine**, fill in the form, drop in your files and choose **Publish build**. Visitors see it a minute or two later. To teach people how to build it, add a **Video tutorial**, a **Step-by-step tutorial** with a picture for each step, or both. To change or delete one, open it while connected and use the buttons under the notes.

## Good to know

- **Only the owner can publish.** Adding, editing and deleting need your key, and GitHub rejects changes without it. Anyone you add as a collaborator on the repository can also make changes.
- **Everything is public.** Check screenshots and videos for real names, chat messages, server addresses and coordinates before publishing.
- **Deleting isn't total.** Deleted files leave the site but stay in the repository's history.
- **Videos can be up to 100 MB each.** GitHub refuses big uploads, so a video over 20 MB is stored in parts (`.bin` files), and the site joins them again when someone presses play. It has to load fully before it starts. The site checks that a video plays when you add it, and uses its starting frame as the cover. H.264 MP4 works in the most browsers. For longer videos, upload to YouTube and paste the link.
- **Space:** GitHub Pages sites can be up to 1 GB. Large screenshots are shrunk automatically to save room.
- **Keep the key private.** It acts like a password for this repository. If someone else gets it, delete it on GitHub under **Settings > Developer settings > Personal access tokens**.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page |
| `styles.css` | Colors, fonts and layout. Change `--dust` near the top to recolor the redstone |
| `app.js` | How the site works. Build types and size limits are at the top |
| `projects.json` | Your circuits and machines, written by the site |
| `media/` | Your screenshots and videos, created with your first upload |

Font: [Monocraft](https://github.com/IdreesInc/Monocraft) by Idrees Hassan, free to use under the SIL Open Font License (see `fonts/monocraft-license.txt`).
