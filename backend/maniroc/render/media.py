"""ffmpeg commands: normalising uploaded audio, mixing a slide's audio, joining slides.

Every command here runs inside the sandbox (see ``sandbox.run_sandboxed``); paths
are relative to the job directory, which is the sandboxed process's working dir.
Video streams are never re-encoded: Manim's H.264 output is copied as is.
"""

from __future__ import annotations

from ..schema import AudioClip

AUDIO_RATE = 48000
AUDIO_ARGS = ["-c:a", "aac", "-b:a", "160k", "-ar", str(AUDIO_RATE), "-ac", "2"]
FFMPEG = ["ffmpeg", "-nostdin", "-y", "-hide_banner", "-loglevel", "error"]


def transcode_audio(src: str, dst: str, max_seconds: float) -> list[str]:
    """Any audio (or the audio of a video) -> stereo 48 kHz AAC in .m4a."""
    return [*FFMPEG, "-i", src, "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1",
            "-t", f"{max_seconds:.3f}", *AUDIO_ARGS, "-movflags", "+faststart", dst]


def probe_duration(path: str) -> list[str]:
    return ["ffprobe", "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", path]


def mux_slide(video: str, clips: list[tuple[AudioClip, str]], total: float, out: str) -> list[str]:
    """Video of one slide + its audio clips mixed at their positions -> one segment.

    ``clips`` pairs each clip with its normalised audio file. The audio is cut or
    padded with silence to the slide length, so all segments can be concatenated."""
    inputs = ["-i", video]
    total_s = f"{total:.6f}"
    if not clips:
        inputs += ["-f", "lavfi", "-t", total_s, "-i", f"anullsrc=r={AUDIO_RATE}:cl=stereo"]
        return [*FFMPEG, *inputs, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", *AUDIO_ARGS,
                "-t", total_s, out]
    parts = []
    labels = []
    for k, (clip, path) in enumerate(clips, start=1):
        inputs += ["-i", path]
        delay_ms = int(round(clip.start * 1000))
        parts.append(
            f"[{k}:a]atrim=start={clip.trim:.6f}:duration={clip.duration:.6f},asetpts=PTS-STARTPTS,"
            f"aformat=sample_rates={AUDIO_RATE}:channel_layouts=stereo,"
            f"volume={clip.volume:.3f},adelay={delay_ms}:all=1,"
            # FFmpeg 6.1 loses the timestamps after adelay, which breaks the export; count them again.
            f"asetpts=N/SR/TB[c{k}]")
        labels.append(f"[c{k}]")
    parts.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:duration=longest,"
                 f"apad,atrim=duration={total_s}[aout]")
    return [*FFMPEG, *inputs, "-filter_complex", ";".join(parts), "-map", "0:v:0", "-map", "[aout]",
            "-c:v", "copy", *AUDIO_ARGS, "-t", total_s, out]


def concat(list_file: str, out: str) -> list[str]:
    """Join segments with identical encodings, without re-encoding."""
    return [*FFMPEG, "-f", "concat", "-safe", "0", "-i", list_file, "-c", "copy",
            "-movflags", "+faststart", out]
