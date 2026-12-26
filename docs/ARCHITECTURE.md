# Maniroc — Architecture

Maniroc is a website where tutors build math explainer videos with [Manim](https://www.manim.community/).
They write LaTeX (or import a whole course from a `.tex` file), arrange effects on a timeline, add
their voice per slide, preview the result quickly, and export a finished MP4, in landscape (16:9) or
vertical Reel (9:16) format. Tutors can let colleagues see their projects.

Status: **phases 1–4 built** (editor, audio, LaTeX import, export, sharing). Decisions marked *(open)*
still need the owner's input.

## 1. Goals and constraints

| Requirement | What it means in practice |
|---|---|
| LaTeX input, documented | A supported, documented subset of LaTeX, checked before rendering; an in-app guide (`#/guide`) with examples, and an LLM prompt to convert existing courses. |
| Import a formatted course | A `.tex` file in the Maniroc format (or Beamer) becomes a base presentation: one slide per `slide`/`frame`, animated in reading order. |
| Editable timeline with effects | Each effect in the editor maps 1:1 to a real Manim animation with parameters. |
| Result viewed "in real time" | Manim renders frame by frame (seconds, not milliseconds), so preview has two layers: instant browser approximation, then a real low-quality Manim render of only the changed slide. |
| Audio per slide | The tutor's voice recorded in the browser, or uploaded audio files, placed as clips on an audio track. No text-to-speech. |
| French | Interface, guide and error messages in French only. |
| Instagram Reels | Projects are 16:9 or 9:16; the frame, preview, render and export all follow the project format. |
| Styling | App pages: one stylesheet of our own (`frontend/src/styles/`, the dark "Console" theme: graphite, Host Grotesk, Atkinson Hyperlegible Mono, amber for people and the main action). The video editor uses Adobe Spectrum 2 (dark), as in video tools. |
| Light, minimal requirements | Light browser bundle; server is a single Python process + worker + SQLite, no Redis or Postgres needed. |
| Multi-tutor, opt-in visibility | Accounts, per-project visibility setting. |

## 2. Overall shape

```
Browser (app pages: Lit + own stylesheet; editor: Spectrum Web Components + KaTeX)
   │  HTTPS (REST; the editor polls job status)
   ▼
FastAPI app ── SQLite (users, projects, assets, jobs)
   │                 ▲
   │ enqueue job     │ job status, progress
   ▼                 │
Render worker(s) ── Manim (Cairo) + LaTeX + FFmpeg, inside bubblewrap
   │
   ▼
media/ (cached slide renders, audio assets, exports)
```

- **One source of truth:** a project is a JSON document (see §4). The browser edits it; the server validates it.
- **No user code is executed, and no code is generated from user input.** A fixed render program (`backend/maniroc/render/runtime.py`) reads the validated slide JSON and builds the Manim scene from it; user text reaches Manim only as string arguments. Users never send Python.
- **Rendering is per slide and cached** by a hash of (slide JSON + frame size + runtime and Manim versions + quality). Editing slide 7 re-renders only slide 7, and an export reuses final-quality slide renders.

## 3. Stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Python 3.12+, FastAPI, Uvicorn | Same language as Manim; small and fast. |
| Database | SQLite (WAL mode) via SQLAlchemy | Zero setup, enough for a team of tutors. Can move to Postgres later without code changes beyond the URL. |
| Job queue | A `render_jobs` table in SQLite, polled by worker processes | Avoids running Redis/Celery on a small server. |
| Rendering | Manim Community Edition, Cairo renderer, `dvisvgm`, FFmpeg | Standard Manim toolchain; no GPU needed. |
| Audio | FFmpeg (system build): uploads transcoded to AAC in the sandbox; per-slide mix with `amix`, then concat | No extra services. |
| Frontend | TypeScript, Lit, Vite; app pages in plain HTML elements (light DOM) on `styles/app.css`, Spectrum Web Components (editor) | No component library on the app pages: native `<dialog>`, `<select>` and inputs, one stylesheet. The editor and its Spectrum code load only when a project is opened. |
| Math preview | KaTeX | Fast in-browser LaTeX rendering for instant preview (formulas and inline `$…$` in text). |
| Docs page | `marked` renders `frontend/public/guide/*.md` | The guide stays plain Markdown, easy to edit. |
| Auth | Email + password (Argon2), httpOnly session cookie, invite-only sign-up | Tutors are a known group. |

## 4. Project data model (JSON)

```jsonc
{
  "version": 1,
  "settings": { "aspect": "9:16", "resolution": "1080p", "fps": 30, "background": "#1e1e1e" },
  "slides": [
    {
      "id": "s1",
      "title": "Définition",
      "notes": "Rappeler le dessin de l'aire sous la courbe…",
      "objects": [
        { "id": "o1", "type": "math", "latex": "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1",
          "position": [0, 1], "scale": 1.2, "color": "#ffffff" },
        { "id": "o2", "type": "text", "text": "Soit $f$ continue sur $[a,b]$.",
          "width": 6.5, "align": "center", "position": [0, -1], "scale": 1, "color": "#ffffff" }
      ],
      "timeline": [
        { "id": "a1", "effect": "Write", "target": "o1", "start": 0.0, "duration": 2.0, "easing": "smooth" },
        { "id": "a2", "effect": "Indicate", "target": "o1", "start": 3.0, "duration": 1.0, "params": { "color": "#ffcc00" } },
        { "id": "a3", "effect": "FadeIn", "target": "o2", "start": 2.0, "duration": 1.0, "params": { "shift": "up" } }
      ],
      "audio": [
        { "id": "c1", "asset": "<asset id>", "start": 0.5, "trim": 0.0, "duration": 6.2, "volume": 1.0 }
      ],
      "duration": "auto"
    }
  ]
}
```

- Positions are `[x, y]` in Manim units (both within ±8). The frame is 14.222 × 8 units in 16:9 and 8 × 14.222 in 9:16.
- `text` objects are LaTeX text with inline `$…$` math, set in a minipage `width` units wide (whatever the scale).
- `figure` objects hold one `tikzpicture` (`tikz`, at most 6000 characters; pgfplots `axis` allowed) and a default ink `color`; colours named in the TikZ code are kept. The runtime compiles them on their own (`standalone` with pgf's dvisvgm driver → `latex` → `dvisvgm --no-fonts`), loads the SVG with its own colours and stroke widths, and sizes it like TeX does (1 pt = 0.04981 units, times `scale`). The editor's preview comes from the same compile, through `POST /api/latex/figure` (sandboxed, cached by source and colour, two at a time).
- Times are in seconds from the slide start. `duration: "auto"` = max(last effect end, last audio clip end, 1 s). A fixed duration is never shorter than the effects; in the editor it is set by dragging the dashed end line of the timeline (double-click: automatic again).
- A picture is an object of type `image` that references an uploaded asset (`media/assets/<id>.webp`); at scale 1 its longest side is 4 units. It has its own effects (`schema.PICTURE_EFFECTS`), since most of Manim's draw strokes. Their motion is written twice with the same formulas, for the preview (`frontend/src/editor/pictures.ts`) and the render (`runtime.picture_state`): change both together. The render draws pictures itself, because Manim places images at whole pixels and degrees. On a slide with pictures the order of `objects` is the order from back to front.
- Audio clips reference an uploaded **asset** (`assets` table, file `media/assets/<id>.m4a`). Clips may overlap; they are mixed.
- `notes` are the narration script, shown while recording; they are not rendered.
- Every field is validated with Pydantic before saving or rendering. Unknown fields are rejected. Older documents (with `font` or `language`) are upgraded on read.

## 5. Effects catalogue

Each effect is a whitelisted Manim animation with typed parameters:

| Group | Effects (Manim class) | Parameters |
|---|---|---|
| Enter | Write, Create, FadeIn, GrowFromCenter, GrowFromEdge, SpinInFromNothing, SpiralIn, AddTextLetterByLetter, DrawInOrder (Maniroc's own), DrawBorderThenFill | duration, easing, shift direction (GrowFromEdge: the edge) |
| Exit | Unwrite, Uncreate, FadeOut, ShrinkToCenter | duration, easing, shift direction |
| Emphasis | Indicate, Circumscribe, Flash, Wiggle, FocusOn, ApplyWave, Blink, FadeToColor, ShowPassingFlash | duration, color, scale |
| Transform | TransformMatchingShapes, ReplacementTransform, FadeTransform | duration, easing, `into` (the object it becomes) |

`DrawInOrder` (the default entrance of figures) draws the parts of an object one after another in source order (a TikZ figure's SVG keeps the order of its code), each for a share of the time proportional to its length: lines are traced, filled shapes fade in. Figures are centred on their TikZ frame (the SVG viewBox), not on their drawing, so figures sharing a `\useasboundingbox` placed at one position line up; the importer stacks consecutive such figures as steps of one drawing.

A transform turns its target into another object of the slide (`params.into`). That object appears through the transform: it has no entrance of its own, comes from one transform only, and its own effects start after the transform ends; the transform is its target's last effect. The runtime builds the Manim transform when its start time is reached (so it reads the source's shape at that moment) and swaps the two objects in the scene when it ends, inside the slide's single `play()`.

Texts and formulas may colour parts with `\textcolor[HTML]{RRGGBB}{…}` or an xcolor base name; the object's colour applies to the rest. The editor writes these when the tutor selects words and picks a colour.

Easing maps to Manim rate functions (`smooth`, `linear`, `rush_into`, `rush_from`, `there_and_back`, `ease_in_out_cubic`, …). Emphasis effects keep Manim's own rate function.

**Scene building:** one Manim `Scene` per slide, built at render time from the slide JSON by the fixed runtime. All timeline items play inside a single `Scene.play()` lasting the whole slide; each is wrapped so it starts at its own start time. Effects that bring an object in (and helper-shape effects such as Circumscribe) are begun at time 0 so their object stays hidden until it starts.

## 6. Preview, render and export

1. **Instant (≤ 50 ms):** the browser draws the slide with KaTeX and CSS approximations of each effect while scrubbing or playing the timeline; audio clips play in step through `<audio>` elements.
2. **Draft render (a few seconds):** the server checks the cache, otherwise enqueues a 480p, 15 fps render of one slide. The tutor clicks *Rendu de la diapositive* and the browser polls the job status every second.
3. **Export (on demand):** one `export` job renders every slide at final quality (720p or 1080p, in the project's format), reusing cached renders. Each slide's length is rounded **up** to a whole number of frames, its audio clips are trimmed, delayed, mixed and padded to exactly that length, and muxed into the slide's clip without re-encoding the video. Clips are then concatenated into one MP4 (`faststart`), so audio cannot drift across slides. The job reports progress per slide; the file is downloaded as `<titre>.mp4`.

Only the newest draft job per slide, and the newest export per project, is kept: older queued jobs are cancelled, and a superseded job that is already running is stopped (the worker kills the render process group), so stale renders never occupy a CPU on a small server.

## 7. Audio

- **Record:** the browser's `MediaRecorder` records the microphone while the slide plays, so the voice follows the animation. The slide's notes replace the inspector during recording. The recording is uploaded and placed as a clip where recording started.
- **Upload:** any audio (or video) file FFmpeg can read, up to `MANIROC_MAX_UPLOAD_MB` (50 MB by default) and one hour. Uploads are transcoded in the sandbox to AAC 48 kHz stereo; unreadable or silent-length files are rejected.
- **Pictures:** any format Pillow reads (not HEIC or SVG), turned in the sandbox into WebP of at most 2560 px, upright and without metadata.
- Assets belong to a project (max 200) and can be reused on several slides; an asset still used by a clip cannot be deleted.
- **Clip editing:** move, change length, skip the start of the file (`trim`), volume 0–200 %.

## 8. LaTeX import

`backend/maniroc/importer.py` reads the Maniroc format (documented for tutors in `frontend/public/guide/format-latex.md`): `\title`, `\format{16:9|reel}`, `\section` (title slide), `\begin{slide}{Titre}` or Beamer `frame`. Paragraphs, display math (`\[…\]`, `equation`, `align`, …), `tikzpicture` figures (alone or in a `figure` float, whose `\caption` becomes an italic text under it), lists and theorem-like blocks become objects laid out top to bottom, animated one after another; `\pause`, `\wait{s}`, `\effect{…}`, `\emphasize{…}` and `\note{…}` control timing, effects and narration notes. A slide that overflows continues on a "(suite)" slide. Everything outside slides (preamble) is ignored.

Nothing is compiled as is: each paragraph and formula is checked by the same allowlist as the editor, and errors are returned with their line numbers.

`frontend/public/guide/prompt-llm.md` is a prompt tutors give to an LLM, with a PDF or LaTeX course, to produce a file in this format.

`backend/maniroc/convert.py` does the same on the server when an AI service is configured: it sends the PDF with that prompt and the format description, runs the answer through the importer, compiles its figures in the sandbox, and returns errors to the service for correction, at most twice. The tutor then reads the LaTeX in the import dialog before the project is created. The PDF is only held in memory; the `conversions` table keeps who asked, the file name, the instructions and the outcome for 90 days, for admins and for the daily limit; the answer is untrusted text that goes through the same allowlist as any import.

## 9. Tutors and sharing

- **Roles:** `admin` (invites tutors, manages accounts, makes password reset links), `tutor`. The
  account with the `MANIROC_ADMIN_EMAIL` email is the main admin: created on the server only, and
  other admins cannot demote, deactivate or reset it.
- **Forgotten passwords:** no email is sent; an admin makes a one-time link (48 h) and sends it.
- **Project visibility** (project settings):
  - `private` — only the owner.
  - `team` — all tutors can view the project, its renders and exports (read-only).
  - `team_copy` — like `team`, and others may duplicate it into their own projects.
  - *(open)* co-editing with named collaborators — later phase.
- Every API call checks ownership/visibility server-side.

## 10. Security (hosted site)

- **No Python from users.** The scene is built from validated JSON only.
- **LaTeX is dangerous on its own** (`\input`, `\write18`, `\openin`, `\catcode`, `\def`, `\csname` can read files or loop forever). Defence in layers:
  1. **Tokenising allowlist:** LaTeX is tokenised (not regex-matched) and only allowlisted math and text-formatting commands and environments pass; macro definition and indirection are always rejected. Errors point to the guide.
     Figures have their own, wider list (`\draw`, `\node`, `\foreach`, `\addplot`…, single-letter loop variables) and two more refusals: pgfkeys handlers that store or run code (`.code`, `.store in`, `.initial`, `.get`, `.expanded`…) and the pgfplots/TikZ forms that read files or run programs (`table`, `file`, `function` (gnuplot), `shell`, `graphics`). A figure is exactly one `tikzpicture`.
  2. **TeX settings:** `-no-shell-escape`, plus kpathsea variables `openin_any=p` and `openout_any=p` set as **environment variables** of the render process.
  3. **OS sandbox:** every render, transcode and mix runs under **bubblewrap** (`bwrap`): read-only system directories, a fresh writable per-job directory only, no network, no access to the app's code, database, media of other projects or secrets.
- **Resource limits:** CPU time, memory and wall-clock limits per render (process group killed on expiry), and caps on slides, objects, clips and durations per project.
- **Uploads:** streamed with a size limit, then re-encoded by FFmpeg in the sandbox; the original file is never served.
- Rate limits per tutor on renders and exports; CSRF protection on cookie sessions; secure headers (CSP, `microphone=(self)` only).

## 11. Language

- The interface, the guide and the error messages are in French; all strings live in `frontend/src/i18n/fr.ts`.
- Text in videos is set by LaTeX (French accents, ’, « », … are supported).

## 12. Resource budget ("minimal requirements")

- **Browser:** any recent Chrome/Firefox/Edge/Safari. About 190 KB gzipped JS for the app pages; the editor (Spectrum + KaTeX, about 245 KB gzipped) and the admin and guide pages load on demand.
- **Server (small team):** 2 vCPU, 4 GB RAM, ~5 GB disk (TeX Live subset + Manim + media). One worker per spare CPU core.
- **Local development:** the same stack runs on a laptop (`./run.sh`).

## 13. Repository layout

```
backend/
  maniroc/
    api/          # FastAPI routers: auth, admin, projects (+ import), renders (+ exports), assets, latex
    render/       # job queue, worker, sandbox, Manim runtime, FFmpeg commands
    importer.py   # Maniroc LaTeX format → project document
    latex.py      # LaTeX allowlist (math and text modes)
    schema.py     # Pydantic project document
    models.py     # SQLAlchemy tables
  tests/
frontend/
  src/
    styles/       # tokens.css, base.css, app.css: the app pages' stylesheet
    views/        # login, register, projects, guide, admin (light DOM, ui.ts helpers); editor (Spectrum)
    editor/       # stage, timeline, inspector, model, text preview, history
    i18n/fr.ts    # interface strings
  public/guide/   # format-latex.md, prompt-llm.md, exemple.tex
docs/             # this file, development notes
run.sh            # one-command local start
```

## 14. Delivery phases

| Phase | Delivers | Status |
|---|---|---|
| 1. Foundation | Accounts (invite-only), project CRUD, app shell, one end-to-end render of a LaTeX slide. | Done |
| 2. Editor core | Video-editor layout, LaTeX allowlist + errors, KaTeX instant preview, effects, timeline, draft renders with cache. | Done |
| 3. Audio | Recording, upload, audio track, mixed into renders. | Done |
| 4. Team + export | Visibility settings, team view, full export with audio, 9:16 Reels, LaTeX import, guide and LLM prompt. | Done (activity feed, subtitles and project duplication not yet) |
| 5. Hosting | Production config, deployment guide, backups, limits tuning. | *(open: where to host)* |

## 15. Open questions

1. Where the site will be hosted (own server, VPS provider, school server) — decides deployment in phase 5.
2. Whether tutors need real-time co-editing of the same project, or view + duplicate is enough.
3. Whether subtitles (from slide notes) should be added to exports.

## 16. Licences to respect

- Manim Community: MIT. KaTeX: MIT. Spectrum Web Components: Apache-2.0. IBM Plex Mono, Host Grotesk and Atkinson Hyperlegible Mono fonts: OFL-1.1. marked: MIT.
