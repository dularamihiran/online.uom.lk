# Study Assistant

A Moodle-style web app that answers questions and multiple-choice questions from your own PDF and PowerPoint files. Everything runs in the browser. After one visit it works with no internet.

It is a revision tool. Don't use it during closed-book assessments.

## Run it on your computer

You need [Node.js](https://nodejs.org) 20 or newer. All libraries are already in `vendor/`, so there is nothing to install.

```powershell
npm start
```

Open http://localhost:8080. Opening `index.html` by double-clicking doesn't work, because browsers block offline storage features for `file://` pages.

## Change the course files

Your files are built into the app as `data/knowledge_base.json`, so nobody has to add anything. To change them, run this with a folder or a list of files:

```powershell
node tools/build-kb.mjs "E:\Academic sem 07\multimedia"
```

This replaces the whole set. People who already have the app get the new files the next time they open it online.

| File type | Supported |
| --- | --- |
| `.pdf` with real text | Yes |
| `.pptx` | Yes, including speaker notes |
| Scanned PDF | No, run OCR on it first |
| Old `.ppt` | No, save it as `.pptx` first |

## Publish on GitHub Pages

**Check first:** everyone with the link can read all the text in `data/knowledge_base.json`, including speaker notes. Make sure you may share your lecturers' material. If you're not sure, use a private way to share the folder instead.

1. Create an empty repository on GitHub.
2. In this folder, run these one at a time, with your own repository address:

   ```powershell
   git init -b main
   ```
   ```powershell
   git add .
   ```
   ```powershell
   git commit -m "Study Assistant"
   ```
   ```powershell
   git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
   ```
   ```powershell
   git push -u origin main
   ```
3. On GitHub, open **Settings > Pages**. Choose **Deploy from a branch**, then `main` and `/ (root)`, and save.
4. After a minute or two the site is at `https://YOUR-NAME.github.io/YOUR-REPO/`.

Netlify also works: drag this folder onto https://app.netlify.com/drop, without `node_modules`.

**For people using the link:** open it once online and wait until Offline Status says "Saved on this device". After that it opens with no internet. In Chrome or Edge it can also be installed from the address bar. On an iPhone or iPad, use Share > Add to Home Screen, because Safari can delete the data of sites that aren't opened for a while.

## Change something

| To change | Edit |
| --- | --- |
| Course name | `<h1>` and `<title>` in `index.html`, and `name` in `manifest.json` |
| Initials in the corner | `J2` in `index.html` |
| Colours | The top of `css/style.css` |
| Chunk size | `CHUNK_WORDS` in `js/extract.js`, then build the knowledge base again |

After editing any file, run this so people who already have the app get the update. They see it the second time they open the app online:

```powershell
npm run stamp
```

Run the automated tests with `npm test`.

## How answers are found

- Each page or slide is one chunk, so page numbers are exact. Pages over 250 words are split into chunks of about 200 words with a 40-word overlap.
- Questions are ranked with MiniSearch (BM25) plus how much of the question each passage covers. Misspelt words are corrected to words that are in your files.
- For an MCQ, each option is scored by how closely its keywords appear with the question's keywords.
- **It matches words and doesn't understand them.** It can be wrong when options are nearly identical, when the answer needs a calculation or comparison, or on NOT / EXCEPT questions. Always read the evidence.

## Folders

```
index.html, css/, js/     the app
  js/engine.js            search and MCQ scoring
  js/mcq.js               recognises pasted MCQs
  js/text.js              word handling
  js/db.js                IndexedDB storage
  js/results.js           answer display
  js/app.js               page controls
vendor/                   PDF.js, MiniSearch, fflate and their licences
data/knowledge_base.json  the pre-built files
sw.js, manifest.json      offline support
tools/                    local server, knowledge base builder, tests
  (uses js/extract.js     to read PDF and PPTX files)
```

To update the libraries: `npm update`, then `npm run vendor`, then `npm run stamp`.
