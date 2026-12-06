import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = join(process.cwd(), "tests", "fixtures");
mkdirSync(root, { recursive: true });

const platformDir = `${process.platform === "win32" ? "win" : "mac"}-${process.arch === "arm64" ? "arm64" : "x64"}`;
const suffix = process.platform === "win32" ? ".exe" : "";
const ffmpeg = join(process.cwd(), "resources", "bin", platformDir, `ffmpeg${suffix}`);

interface Fixture {
  name: string;
  args: string[];
}

const fixtures: Fixture[] = [
  {
    name: "counter-24.mp4",
    args: [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=640x360:rate=24:duration=2",
      "-vf",
      "drawtext=text='%{n}':fontsize=72:fontcolor=white:x=20:y=20",
      "-c:v",
      "libx264",
      "-g",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-y",
    ],
  },
  {
    name: "counter-2997.mp4",
    args: [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=30000/1001:duration=3",
      "-c:v",
      "libx264",
      "-g",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-y",
    ],
  },
  {
    name: "counter-10bit.mov",
    args: [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=25:duration=2",
      "-c:v",
      "prores_ks",
      "-profile:v",
      "3",
      "-pix_fmt",
      "yuv422p10le",
      "-y",
    ],
  },
  {
    name: "counter-4k.mp4",
    args: [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=3840x2160:rate=24:duration=2",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "20",
      "-g",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-y",
    ],
  },
  {
    name: "markers-30.mp4",
    args: [
      "-f",
      "lavfi",
      "-i",
      "color=c=black:size=320x180:rate=30:duration=8",
      "-vf",
      "format=gray,geq=lum='if(lt(X,40),255*bitand(N,1),if(lt(X,80),255*bitand(floor(N/2),1),if(lt(X,120),255*bitand(floor(N/4),1),if(lt(X,160),255*bitand(floor(N/8),1),if(lt(X,200),255*bitand(floor(N/16),1),if(lt(X,240),255*bitand(floor(N/32),1),if(lt(X,280),255*bitand(floor(N/64),1),255*bitand(floor(N/128),1))))))))'",
      "-c:v",
      "libx264",
      "-qp",
      "0",
      "-g",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-y",
    ],
  },
  {
    name: "markers-1000.mp4",
    args: [
      "-f",
      "lavfi",
      "-i",
      "color=c=black:size=320x180:rate=30:duration=33.34",
      "-vf",
      "format=gray,geq=lum='if(lt(X,40),255*bitand(N,1),if(lt(X,80),255*bitand(floor(N/2),1),if(lt(X,120),255*bitand(floor(N/4),1),if(lt(X,160),255*bitand(floor(N/8),1),if(lt(X,200),255*bitand(floor(N/16),1),if(lt(X,240),255*bitand(floor(N/32),1),if(lt(X,280),255*bitand(floor(N/64),1),255*bitand(floor(N/128),1))))))))'",
      "-c:v",
      "libx264",
      "-qp",
      "0",
      "-g",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-y",
    ],
  },
  {
    name: "counter-vfr.mp4",
    args: [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=30:duration=2",
      "-vf",
      "select='not(eq(mod(n,5),0))'",
      "-fps_mode",
      "vfr",
      "-c:v",
      "libx264",
      "-g",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-y",
    ],
  },
  {
    name: "counter-audio.mp4",
    args: [
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=30:duration=2",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:v",
      "libx264",
      "-g",
      "1",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      "-y",
    ],
  },
];

function createFixture(name: string, args: string[]): void {
  const output = join(root, name);
  if (existsSync(output)) return;
  const result = spawnSync(ffmpeg, [...args, output], { encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(`fixture ${name} failed: ${result.stderr}\n`);
    process.exit(1);
  }
  process.stdout.write(`created ${name}\n`);
}

for (const fixture of fixtures) {
  createFixture(fixture.name, fixture.args);
}

createFixture("counter-rotation.mp4", ["-display_rotation", "90", "-i", join(root, "counter-24.mp4"), "-c", "copy"]);
