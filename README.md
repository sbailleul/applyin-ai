<img src="icons/icon128.png" alt="" width="72">

# ApplyIn AI

A Chrome extension (Manifest V3) for LinkedIn and Indeed: a match score on the job page, a CV
tailored to the offer as a PDF, and a pre-filled application. The analysis is done by a **local**,
free model served by [LM Studio](https://lmstudio.ai): no API key, no subscription.

**[Documentation](https://sbailleul.github.io/applyin-ai/)**

![The ApplyIn AI panel on a job offer](docs/images/panel-score.png)

> Not affiliated with, or endorsed by, LinkedIn or Indeed. Both sites forbid extensions and scripts
> that read or automate their pages: using this one may get your account restricted. Use it at your
> own risk.

## Features

- **Match score** on the offer page, with strengths and gaps. Your last three experiences count for
  70%, and you can boost or penalise any experience or skill.
- **Tailored CV** entirely in the language of the offer, shown in full for you to proofread, in four
  designs. It shows the skills most relevant to the offer (6 by default), and your links in full, with
  the logo of the sites it recognises (GitHub and others).
- **CV without an offer**: describe the CV you want (position, language, what to put forward or leave
  out) and download it as a PDF.
- **Assisted application**: contact fields filled, PDF attached. You answer the questions and you
  press send.
- **Recent jobs**: reads new offers, summarises them and ranks them by match and pay, with the
  filters of LinkedIn's job search.
- **Your language**: the interface, verdicts and summaries follow your browser's language (English
  or French).

## Install

1. `git clone https://github.com/sbailleul/applyin-ai.git`
2. In Chrome, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and
   select the cloned folder.
3. In LM Studio, *Discover* tab: download a text model (9 to 12 billion parameters on a 16 GB
   graphics card). With an AMD card, pick the Vulkan engine under *Runtime*.
4. Start the server: *Developer* tab, or `lms server start`. Leave CORS disabled.
5. Click the extension icon, import your profile (your LinkedIn profile address, or pasted CV text),
   check it and **Save**. Then open or reload a job offer.

To update: `git pull`, reload the extension in `chrome://extensions`, then reload the job pages.
Usage, languages and troubleshooting are covered in the
[documentation](https://sbailleul.github.io/applyin-ai/).

## Dependencies

Only one at run time: **LM Studio**, on the same machine. No package to install, no build step, no
file loaded from the Internet. For development only, the test needs Python 3 and Chromium.

## Test

```sh
python3 test/e2e.py
```

The job pages and LM Studio are faked, so the test says nothing about the quality of a model.

## Status

Built and tried with a French LinkedIn account and `google/gemma-4-12b`.

- Checked on the real site (December 2026), read only: LinkedIn offers, result lists, search
  filters, company selection and the pages of an Easy Apply form.
- **Not checked on the real sites**: uploading the CV, sending an application, and anything on
  Indeed (blocked by an anti-bot check).
- Job site labels are recognised in French and English only. Pay is read in euros only. Indeed searches
  use `fr.indeed.com`.

## Credits and licence

[MIT](LICENSE). Technology and site logos come from [Simple Icons](https://simpleicons.org) (CC0); the
trademarks belong to their owners. LinkedIn and Indeed are trademarks of their respective owners.
The icon evokes the LinkedIn logo: that mark is not covered by the MIT licence.
