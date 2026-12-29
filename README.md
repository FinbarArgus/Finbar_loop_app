# Loop app

A static page for answering questions and reviewing work posted by Claude agents. It has no server.
The page reads the items from a private GitHub repository through the GitHub API, using a token
that is kept only in your browser. It writes each answer, and each request for more detail, back to
that repository as a new file.

This repository holds code only. The items, figures and answers are in the private data repository.

## Use

1. Open the GitHub Pages URL of this repository, on the phone or the computer. On a phone, add it to
   the home screen.
2. Sign in (⚙). Use a fine-grained personal access token that can reach only the data repository,
   with **Contents: read and write** and nothing else. Give the repository as `owner/name`.
3. The board has two tabs, Questions and Review, each split into **Now** (opens first), **Sending** and **Later**.
   Anything you send on an item (an answer, verdicts, a comment, a detail request, a revisit) moves it to
   **Sending** at once; its card says what you sent, when, and which session it waits on. It goes back to Now
   when the session responds (a new version, a detail added, a reopen), and leaves for good when it is closed
   or answered with nothing more expected from you. Sending items never count as blocking.
   **Later** on an item's card or page sets it aside (it writes `labels/<id>/<time>-later.json`; **Move to
   Now** writes `-now.json`, and the newest file wins). The Later tab shows in red how many of its items
   still block an agent. Questions and Review each list their entries **By priority** or **By topic**, kept on each
   device: a heading per project (what the title starts with, or the PR's repo; **Other** when no review entry has
   that project), the highest total first (high 3, med 2, low 1, not yet ready to review 0), in priority order
   under each heading. **Next** on an item goes through what its tab lists, in that order and with the filter
   chosen there. Each item has:
   - its content: text with maths, figures, file excerpts, a provenance schematic, a quiz, a checklist;
   - **More detail**: ask what you want to know before answering. Enter sends, and you can paste,
     drop or attach images and files. The agent's reply (text, figures) appears under your request; the page
     checks for it every 20 seconds;
   - **Your answer**: pick an option and/or write your answer. **+ image or file** attaches pictures or any file up to
     25 MB, e.g. a PDF from the phone; the agent gets its path.
4. **Research**, right of Issues, holds one page per topic with everything found out on it, to read at any time. The
   sessions write them (`loop research`, the data repo's README). A page links the entries it was made from, and at its
   top any entry posted on the topic that is not merged in yet; an entry links its research page.

## Files

| File | Purpose |
|---|---|
| `render.js` | Block templates (`text`, `figure`, `file`, `provenance`, `outside_workflow`, `quiz`, `checklist`) |
| `openapps.js` | The `open-in-apps` block: sends the page's study and model to the CUFLynx server on this computer, which passes the model to PhLynx, and shows how each window got on |
| `app.js` | GitHub client, board, item view, answer and detail boxes |
| `collab.html`, `collab.js` | A collab entry's shared page: decrypts `collab/<page>/page.bin` with the key in the link's #fragment, renders it with each section's thread (people's messages and Finbar's replies), and sends recipients' entries to the feedback relay (the loop repo's README, "Collab entries") |
| `collab/` | The shared pages, written by `loop collab-sync`: ciphertext and an open/closed flag only |
| `style.css` | Light and dark themes, phone-first layout |
| `vendor/katex` | KaTeX 0.16.11 (MIT), for the maths |
| `tests/app_check.py` | Headless check against a fake GitHub API (Playwright) |
| `tests/tab_speed.py` | Times switching the top tabs, with a delay per API request |
| `tests/later_speed.py` | Times a Later / Move to Now click until the card moves, with a delay per request and per write |
| `tests/send_speed.py` | Times Send review and Next on the live ledger's tree and index, with a delay per request and per write; `--profile` lists the slowest functions |

The content-security policy lets the page run only its own scripts and talk only to `api.github.com` and to CUFLynx on this computer (`127.0.0.1`, ports 8787 to 8791). `collab.html` talks only to this site and the relay (`*.workers.dev`).

## Check

    python tests/app_check.py --loop <data repo>/bin/loop [--graph provenance_graph.json] [--shots DIR]
    python tests/tab_speed.py --loop <data repo>/bin/loop [--delay 0.15] [--entries 60] [--width 390]

Views draw from the last loaded repo tree and the JSON files cached by blob sha, then reload the tree in the
background and redraw if it changed. A write adds its file to the loaded tree, so the next view draws at once; the
background reload picks up what the ledger does with it. An item page also fetches the next item's item.json, so
Next opens without a request.

    python tests/send_speed.py --ledger <data repo checkout> --tree tree.json --index index.json [--cpu 4] [--profile]

times Send review and Next on the live ledger's tree and index (sizes as Finbar has them), with a phone-like CPU.
