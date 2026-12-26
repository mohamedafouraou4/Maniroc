# Running Maniroc locally

## Quick start

After installing the system packages (section 1), run from the project root:

```
./run.sh
```

The first run installs the Python and npm dependencies and creates the main admin account
(email `MANIROC_ADMIN_EMAIL`; it asks for your name and a password).
Every run rebuilds the frontend if it changed, then starts the web server and one render
worker at http://127.0.0.1:8000. Ctrl+C stops both. Use `PORT=9000 ./run.sh` for another port.

Sections 2 and 3 describe the same steps done by hand, for development.

## 1. System packages (Fedora)

```
sudo dnf install -y bubblewrap ffmpeg-free texlive-latex texlive-amsmath texlive-amsfonts \
  texlive-jknapltx texlive-dvisvgm texlive-standalone texlive-preview \
  texlive-pgf texlive-pgfplots \
  cairo-devel pango-devel python3-devel gcc pkgconf-pkg-config nodejs
```

- `bubblewrap` isolates every render, audio transcode and mix (see `docs/ARCHITECTURE.md` §10).
  Without it the worker refuses to render, and audio uploads are refused, unless
  `MANIROC_ALLOW_UNSANDBOXED=1` is set (development only).
- `texlive-pgf` (TikZ) and `texlive-pgfplots` draw figure objects. `run.sh` stops without TikZ
  and warns without pgfplots (then only figures with `\begin{axis}` fail). The pgfplots render
  test is skipped while pgfplots is missing.
- `ffmpeg-free` (Fedora's build) is enough: Maniroc uses its AAC encoder and never re-encodes
  Manim's H.264 video.
- `cairo-devel`, `pango-devel` and `python3-devel` are needed to build Manim's Python bindings.
- LaTeX packages: Maniroc's own template loads only `amsmath`, `amssymb`, `mathrsfs`. Text in
  videos (French included) is set by LaTeX, so no extra fonts are needed.

## 2. Backend

```
cd backend
python3 -m venv .venv
.venv/bin/pip install -e '.[dev]'
.venv/bin/python -m pytest            # tests
```

Create the main admin (email `MANIROC_ADMIN_EMAIL`, see the settings table), then start the API
server and one render worker (two terminals):

```
.venv/bin/python -m maniroc.cli create-admin --name "Your name"
MANIROC_SECURE_COOKIES=0 .venv/bin/uvicorn maniroc.main:app --port 8000
.venv/bin/python -m maniroc.render.worker
```

`MANIROC_SECURE_COOKIES=0` is needed on plain `http://localhost`; leave it unset behind HTTPS.

## 3. Frontend

```
cd frontend
npm install
npm run dev        # http://localhost:5173, proxies /api to :8000
npm run build      # writes frontend/dist, which the backend serves at http://localhost:8000
```

## 4. Inviting tutors

Admins invite from the **Administration** page, or from the command line:

```
.venv/bin/python -m maniroc.cli invite --email tutor@example.com --base-url http://localhost:8000
```

The printed link is shown once; send it to the tutor. The **Rôle** field (or an invitation with
the admin role) lets you invite another admin, and **Rendre admin / Rendre tuteur** changes the
role of an existing account.

## 5. Forgotten passwords

The site sends no email. An admin makes a reset link and sends it themselves (WhatsApp, email…):

- **Administration → Comptes → Lien mot de passe** on the tutor's row. The link is valid 48 hours,
  works once, and replaces any older link for that account. Using it signs the account out
  everywhere and signs the tutor in with the new password.
- If the main admin is locked out, from the server:
  `.venv/bin/python -m maniroc.cli reset-link --base-url https://your-site` (add `--email E` for
  another account).

## 6. The main admin

The account whose email is `MANIROC_ADMIN_EMAIL` is the main admin. Other admins cannot demote it,
deactivate it or make a reset link for it, and nobody can sign up with that email: it is created
on the server only (`run.sh` or `create-admin`). All other admins have equal rights.

## 7. Converting PDF lessons (optional)

"Convertir un PDF" sends a lesson to an external AI service, which writes it in Maniroc's LaTeX
format. It is off until these are set, for example in a `.env` file at the root of the project
(git-ignored, read by `run.sh`):

```
MANIROC_AI_URL=https://…          # the service must offer POST {url}/models/{model}:generateContent
MANIROC_AI_KEY=…
MANIROC_AI_MODELS=first,second    # tried in order when one is busy
MANIROC_AI_NAME="Name shown to tutors"
```

The prompt is the guide's own (`frontend/public/guide/prompt-llm.md` and `format-latex.md`). Check the
service's terms before opening it to tutors: free offers often reuse what they receive, and may not
cover users in some countries.

The admin page lists the conversions of the last 90 days: tutor, date, file name, instructions, result,
models and tokens. The PDF and the LaTeX are never stored. The daily limit counts these records, so it
survives a restart.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `MANIROC_DATA_DIR` | `backend/data` | Database, render cache, job folders |
| `MANIROC_DATABASE_URL` | SQLite in the data dir | Any SQLAlchemy URL |
| `MANIROC_ADMIN_EMAIL` | `mohamed.afouraou4@gmail.com` | Email of the main admin (section 6) |
| `MANIROC_SECURE_COOKIES` | `1` | Secure flag on the session cookie |
| `MANIROC_SESSION_DAYS` | `14` | Session lifetime |
| `MANIROC_ALLOW_UNSANDBOXED` | `0` | Render without bubblewrap (development only) |
| `MANIROC_RENDER_PYTHON` | the running Python | Python with Manim installed, used inside the sandbox |
| `MANIROC_RENDER_TIMEOUT` | `180` | Wall-clock seconds per render |
| `MANIROC_RENDER_CPU` | `240` | CPU seconds per render |
| `MANIROC_RENDER_MEMORY_MB` | `3072` | Address-space limit per render |
| `MANIROC_MAX_ACTIVE_JOBS` | `4` | Queued + running renders and exports per tutor |
| `MANIROC_MAX_UPLOAD_MB` | `50` | Largest audio file a tutor can upload |
| `MANIROC_AI_URL`, `_KEY`, `_MODELS`, `_NAME` | none | PDF conversion (section 7) |
| `MANIROC_AI_DAILY_LIMIT` | `10` | PDF conversions per tutor in 24 hours |
| `MANIROC_FRONTEND_DIST` | `frontend/dist` | Built frontend to serve |

## Where things are

- Interface strings: `frontend/src/i18n/fr.ts` (French only).
- Tutor guide and LLM prompt: `frontend/public/guide/format-latex.md`, `prompt-llm.md` and
  `exemple.tex`, shown on the **Guide LaTeX** page. When you change the import format in
  `backend/maniroc/importer.py`, update the guide and the prompt too;
  `tests/test_importer.py` imports the example file.
- Media: `MANIROC_DATA_DIR/media/` holds the render cache, `assets/` (uploaded audio, AAC) and
  `exports/` (finished videos). Deleting a project deletes its assets and exports.

## Testing online (GitHub Codespaces)

`.devcontainer/` runs Maniroc on a free GitHub machine, for test sessions with tutors. It is not
always on: it stops when idle (at most 4 hours) and after 12 hours at the latest.

1. Create the machine: `gh codespace create -R mohamedafouraou4/Maniroc -b main -m basicLinux32gb --idle-timeout 240m`
   (or on GitHub: Code > Codespaces). The first build takes several minutes.
2. Create the main admin, once, in a terminal of the codespace:
   `cd backend && .venv/bin/python -m maniroc.cli create-admin --name "Your name"`,
   then start the site: `cd .. && bash .devcontainer/start.sh`. Later starts are automatic.
3. Open the site to people without a GitHub account:
   `gh codespace ports visibility 8000:public -c <codespace name>`. Check this after each restart.
   The address is `https://<codespace name>-8000.app.github.dev`.
4. Invite the tutors from the Administration page.

The database, uploads and videos are in `backend/data/` inside the codespace. They survive a stop,
but not the deletion of the codespace, which GitHub also does after a long time without use.
The log is `backend/data/server.log`.
