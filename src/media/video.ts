// Watching a video (a recipe, a how-to, a product review): from a link
// (YouTube, Instagram, any page yt-dlp understands) or a video the person
// sent. On the person's private computer the video is fetched, its audio
// transcribed (any language) and frames sampled, so the agent hears it and
// sees what is on screen (ingredient lists, quantities, steps).
import type { Tool } from '../agent/claude.ts'
import { e2b } from '../computer/machines.ts'
import { getObject } from '../storage/r2.ts'
import { extOf } from '../storage/keys.ts'
import { shq } from '../computer/shell.ts'
import { transcribe } from '../voice/speech.ts'

type Run = { stdout: string; stderr: string; exitCode: number }
const FRAMES = 10

export function videoTools(userId: string): Tool[] {
  return [
    {
      name: 'watch_video',
      description: 'Watch a video: a link (YouTube, Instagram reel, etc.) or a video the person sent (attachment id r2:inbound/…). Returns its title and description, a transcript of what is said, and frames showing what is on screen. Use it for recipes (to list ingredients and quantities), how-tos, and reviews.',
      input_schema: { type: 'object', properties: { source: { type: 'string' } }, required: ['source'], additionalProperties: false },
      async run(i) {
        const source = String(i.source)
        const sbx = await e2b().ensure(userId, 'computer')
        const sh = async (cmd: string, timeoutMs = 300_000) => {
          try {
            return (await sbx.commands.run(cmd, { timeoutMs })) as Run
          } catch (err) {
            const e = err as Partial<Run> & { message?: string }
            return { stdout: e.stdout ?? '', stderr: e.stderr ?? e.message ?? '', exitCode: e.exitCode ?? 1 }
          }
        }
        await sh('rm -rf /home/user/video && mkdir -p /home/user/video')
        let meta = ''
        if (source.startsWith('r2:')) {
          const key = source.slice(3)
          if (!key.startsWith(`inbound/${userId}/`)) throw new Error('No such video for this person.')
          const o = await getObject(key)
          if (!o) throw new Error('The video is gone.')
          await sbx.files.write(`/home/user/video/v.${extOf(key, 'mp4')}`, new Blob([Buffer.from(o.data)]))
        } else {
          if (!/^https?:\/\//.test(source)) throw new Error('Give a link or an attachment id.')
          const ytdlp = 'command -v yt-dlp >/dev/null || python3 -m pip install --quiet --user --break-system-packages -U yt-dlp >/dev/null 2>&1; export PATH="$HOME/.local/bin:$PATH"'
          const dl = await sh(`${ytdlp}; cd /home/user/video && yt-dlp --no-playlist -f "b[height<=720]/bv*[height<=720]+ba/b" -o "v.%(ext)s" --print-to-file "%(title)s\n%(uploader)s\n%(description).2000s" meta.txt ${shq(source)} 2>&1 | tail -5`, 600_000)
          if (!(await sh('ls /home/user/video/v.* 2>/dev/null')).stdout.trim()) throw new Error(`Couldn't download that video: ${dl.stdout.slice(-300)}`)
          meta = (await sh('cat /home/user/video/meta.txt 2>/dev/null')).stdout.trim()
        }
        const dur = Number((await sh('cd /home/user/video && ffprobe -v error -show_entries format=duration -of csv=p=0 v.*')).stdout.trim()) || 60
        await sh(`cd /home/user/video && ffmpeg -y -loglevel error -i v.* -vn -ac 1 -ar 16000 -b:a 32k a.mp3 && ffmpeg -y -loglevel error -i v.* -vf "fps=${(FRAMES / Math.max(dur, 1)).toFixed(4)},scale=640:-2" -frames:v ${FRAMES} -q:v 4 f_%02d.jpg`)
        let transcript = '(no speech)'
        const audio = await sbx.files.read('/home/user/video/a.mp3', { format: 'bytes' }).catch(() => undefined)
        if (audio && audio.length > 2000) {
          if (audio.length > 24 * 1024 * 1024) transcript = '(the audio is too long to transcribe in one go; rely on the frames and description)'
          else transcript = (await transcribe(audio, 'audio/mpeg').catch((e) => ({ text: `(transcription failed: ${String(e).slice(0, 120)})` }))).text || '(no speech)'
        }
        const frames = (await sh('ls /home/user/video/f_*.jpg 2>/dev/null')).stdout.trim().split('\n').filter(Boolean)
        const blocks: Array<Record<string, unknown>> = [
          { type: 'text', text: `${meta ? `Title, channel and description:\n${meta}\n\n` : ''}Length: ${Math.round(dur)} s\n\nTranscript:\n${transcript.slice(0, 20_000)}\n\nFrames, in order (${frames.length}):` },
        ]
        for (const f of frames) {
          const img = await sbx.files.read(f, { format: 'bytes' }).catch(() => undefined)
          if (img) blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(img).toString('base64') } })
        }
        return blocks as unknown as Awaited<ReturnType<Tool["run"]>>
      },
    },
  ]
}
