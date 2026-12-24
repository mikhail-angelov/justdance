"""Build a local HLS VOD from a 720p24 H.264/AAC MP4 with aligned keyframes."""
import argparse
import subprocess
from pathlib import Path


def build(source, output):
    output.mkdir(parents=True, exist_ok=True)
    command = [
        "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-y", "-i", str(source.resolve()),
        "-map", "0:v:0", "-map", "0:a:0", "-c:v:0", "copy", "-c:a", "copy",
    ]
    for index, (width, height, bitrate, peak) in enumerate(
        [(854, 480, 1275, 1400), (640, 360, 575, 650)], start=1
    ):
        command += [
            "-map", "0:v:0", "-map", "0:a:0",
            f"-filter:v:{index}", f"scale={width}:{height},setsar=1",
            f"-c:v:{index}", "libx264", f"-preset:v:{index}", "veryfast",
            f"-g:v:{index}", "96", f"-sc_threshold:v:{index}", "0",
            f"-b:v:{index}", f"{bitrate}k", f"-maxrate:v:{index}", f"{peak}k",
            f"-bufsize:v:{index}", f"{2 * peak}k",
        ]
    subprocess.run(command + [
        "-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod",
        "-hls_flags", "single_file+independent_segments",
        "-var_stream_map", "v:0,a:0,name:720p v:1,a:1,name:480p v:2,a:2,name:360p",
        "-master_pl_name", "master.m3u8", "%v.m3u8",
    ], cwd=output, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build(args.source, args.output)
