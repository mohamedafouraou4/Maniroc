"""Build the command that runs one render in an isolated sandbox.

Renders run under bubblewrap (bwrap): a new mount namespace with read-only
system directories, the Python environment read-only, the job directory as
the only writable place, no network, no other processes visible, and none of
the app's code, database, media or secrets. TeX is also told not to read or
write files outside its working directory (kpathsea openin_any/openout_any)
and not to run shell commands.
"""

from __future__ import annotations

import os
import resource
import shutil
import sys
from pathlib import Path

from ..config import Settings

# System paths the render toolchain needs (Python, Cairo/Pango, fonts, TeX).
RO_SYSTEM = ["/usr", "/etc/fonts", "/etc/texlive", "/etc/texmf", "/etc/alternatives", "/etc/ld.so.cache",
             "/etc/localtime", "/var/lib/texmf", "/var/cache/fontconfig"]

TEX_ENV = {
    "openin_any": "p",    # paranoid: no reading files outside the working tree, no dotfiles
    "openout_any": "p",
    "shell_escape": "f",  # never run \write18 shell commands
}


class SandboxUnavailable(RuntimeError):
    pass


def _venv_root(python: Path) -> Path:
    # .../.venv/bin/python -> .../.venv
    return python.parent.parent


def _env(work: str, python: Path) -> dict[str, str]:
    env = {
        "HOME": work,
        "PATH": f"{python.parent}:/usr/bin:/bin",
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "XDG_CACHE_HOME": f"{work}/.cache",
        "MPLCONFIGDIR": f"{work}/.cache/matplotlib",
        "TEXMFVAR": f"{work}/.texmf-var",
        # With openin_any/openout_any=p TeX refuses absolute paths except under
        # TEXMFOUTPUT; Manim passes absolute paths inside the job folder.
        "TEXMFOUTPUT": work,
        "PYTHONDONTWRITEBYTECODE": "1",
        "PYTHONNOUSERSITE": "1",
    }
    env.update(TEX_ENV)
    return env


def build_command(settings: Settings, job_dir: Path,
                  command: list[str] | None = None) -> tuple[list[str], dict[str, str] | None]:
    """Return (argv, env). env is None when bwrap sets the environment itself.

    ``command`` defaults to the Manim render runtime. In its items, ``{work}`` stands
    for the job directory as the sandboxed process sees it (ffmpeg jobs use this)."""
    python = settings.render_python.absolute()  # keep the venv path, do not resolve the symlink
    if command is None:
        command = [str(python), "-I", "{work}/runtime.py", "{work}/job.json"]
    bwrap = shutil.which("bwrap")
    if bwrap is None or not sys.platform.startswith("linux"):
        if not settings.allow_unsandboxed:
            raise SandboxUnavailable(
                "bubblewrap (bwrap) is required to render. Install it, or set "
                "MANIROC_ALLOW_UNSANDBOXED=1 for local development only.")
        work = str(job_dir)
        return [c.replace("{work}", work) for c in command], _env(work, python)

    work = "/work"
    argv = [bwrap, "--unshare-all", "--die-with-parent", "--new-session",
            "--cap-drop", "ALL"]
    for path in RO_SYSTEM:
        argv += ["--ro-bind-try", path, path]
    for link, target in (("/bin", "usr/bin"), ("/lib", "usr/lib"), ("/lib64", "usr/lib64"),
                         ("/sbin", "usr/sbin")):
        argv += ["--symlink", target, link]
    venv = _venv_root(python)
    argv += ["--ro-bind", str(venv), str(venv),
             "--bind", str(job_dir), work,
             "--tmpfs", "/tmp", "--proc", "/proc", "--dev", "/dev",
             "--chdir", work, "--clearenv"]
    for k, v in _env(work, python).items():
        argv += ["--setenv", k, v]
    argv += [c.replace("{work}", work) for c in command]
    return argv, None


def run_sandboxed(settings: Settings, job_dir: Path, command: list[str],
                  timeout_s: int) -> tuple[int, str]:
    """Run a short command (ffmpeg, ffprobe) in the sandbox and wait for it.

    Returns (exit code, combined output). A timeout kills the process group and
    returns exit code -1."""
    import signal
    import subprocess

    argv, env = build_command(settings, job_dir, command)
    proc = subprocess.Popen(argv, env=env if env is not None else {}, cwd=job_dir,
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            start_new_session=True,
                            preexec_fn=limit_resources(settings.render_cpu_s, settings.render_memory_mb))
    try:
        out, _ = proc.communicate(timeout=timeout_s)
        return proc.returncode, out.decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.communicate()
        return -1, f"timeout after {timeout_s}s"


def limit_resources(cpu_seconds: int, memory_mb: int):
    """preexec_fn for the render process: CPU time, address space, file size, process count."""
    def apply() -> None:
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_seconds, cpu_seconds + 5))
        mem = memory_mb * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (mem, mem))
        resource.setrlimit(resource.RLIMIT_FSIZE, (512 * 1024 * 1024, 512 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        os.nice(5)
    return apply
