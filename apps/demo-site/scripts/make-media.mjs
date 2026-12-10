// Generates the video banner clip and its poster with ffmpeg (self-made test pattern, no third-party footage).
// The outputs are committed, so this only needs to run again if you want to change the clip.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '..', 'public', 'media');
mkdirSync(out, { recursive: true });
const webm = path.join(out, 'banner.webm');
const poster = path.join(out, 'banner-poster.jpg');
const SECONDS = 12;

function run(args) {
  const r = spawnSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
  if (r.error) {
    console.error('ffmpeg was not found on PATH. Install it (e.g. `winget install Gyan.FFmpeg`) and retry.');
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(r.stderr.split('\n').slice(-15).join('\n'));
    process.exit(r.status ?? 1);
  }
}

run([
  '-y',
  '-f', 'lavfi',
  '-i', `gradients=s=1280x720:nb_colors=3:c0=0x0b3d91:c1=0x1f8a70:c2=0xf5a623:speed=0.02:duration=${SECONDS}:rate=24`,
  '-f', 'lavfi',
  '-i', `sine=frequency=220:sample_rate=48000:duration=${SECONDS}`,
  '-filter:a', 'volume=0.08',
  '-c:v', 'libvpx-vp9', '-b:v', '400k', '-deadline', 'good', '-cpu-used', '4', '-pix_fmt', 'yuv420p',
  '-c:a', 'libopus', '-b:a', '48k',
  '-shortest',
  webm,
]);
run(['-y', '-ss', '1', '-i', webm, '-frames:v', '1', '-q:v', '5', poster]);
console.log(`Wrote ${path.relative(process.cwd(), webm)} and ${path.relative(process.cwd(), poster)}`);
